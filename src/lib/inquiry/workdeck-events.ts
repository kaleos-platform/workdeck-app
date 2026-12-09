/**
 * 워크덱 기본 발송 — Resend 웹훅 이벤트 반영·자동 중지.
 * 서명 검증을 통과한 이벤트를 먼저 원장(ResendWebhookEvent)에 저장하고, delivery 에는 앞으로만 가는 조건부 update 로 반영한다.
 * 발송 응답보다 웹훅이 먼저 오면(delivery 에 providerId 가 아직 없음) 미처리로 남기고, providerId 저장 때 reconcileEvents 가 반영한다.
 */
import { prisma } from '@/lib/prisma'
import { sendSystemNotification } from '@/lib/slack/send-notification'

export const DELIVERY_TAG = { name: 'kind', value: 'inquiry_reply' } as const

const TARGET = {
  'email.delivered': 'DELIVERED',
  'email.bounced': 'BOUNCED',
  'email.complained': 'COMPLAINED',
} as const
type Target = (typeof TARGET)[keyof typeof TARGET]

/** 이 상태에서만 target 으로 넘어간다 — 이미 BOUNCED·COMPLAINED 인 행을 DELIVERED 로 덮지 않는다 */
const ALLOWED_FROM: Record<Target, string[]> = {
  DELIVERED: ['SENT'],
  BOUNCED: ['SENT', 'DELIVERED'],
  COMPLAINED: ['SENT', 'DELIVERED', 'BOUNCED'],
}

export const SUSPEND_WINDOW_MS = 30 * 24 * 60 * 60 * 1000
export const SUSPEND_DURATION_MS = 7 * 24 * 60 * 60 * 1000

/** 스팸 신고 ≥ 2건, 또는 (반송 ≥ 5건이고 반송률 ≥ 5%) */
export function shouldSuspend(c: { total: number; bounced: number; complained: number }): boolean {
  if (c.complained >= 2) return true
  return c.bounced >= 5 && c.total > 0 && c.bounced / c.total >= 0.05
}

async function evaluateSuspension(spaceId: string, now: Date) {
  const groups = await prisma.inquiryReplyDelivery.groupBy({
    by: ['status'],
    where: {
      spaceId,
      createdAt: { gte: new Date(now.getTime() - SUSPEND_WINDOW_MS) },
      status: { in: ['SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED'] },
    },
    _count: { _all: true },
  })
  const n = (s: string) => groups.find((g) => g.status === s)?._count._all ?? 0
  const counts = {
    total: groups.reduce((a, g) => a + g._count._all, 0),
    bounced: n('BOUNCED'),
    complained: n('COMPLAINED'),
  }
  if (!shouldSuspend(counts)) return
  // 설정 행이 없으면 만든다(기본값은 getInquirySettings 가 행이 없을 때 쓰는 값과 같다)
  await prisma.inquirySettings.createMany({ data: [{ spaceId }], skipDuplicates: true })
  // 이미 중지된 Space 는 기한을 늘리지 않고, 조건부 update 가 1건일 때만 알린다(중복 전달·동시 이벤트에도 한 번)
  const flipped = await prisma.inquirySettings.updateMany({
    where: {
      spaceId,
      OR: [{ workdeckSendSuspendedUntil: null }, { workdeckSendSuspendedUntil: { lt: now } }],
    },
    data: { workdeckSendSuspendedUntil: new Date(now.getTime() + SUSPEND_DURATION_MS) },
  })
  if (flipped.count !== 1) return
  const space = await prisma.space.findUnique({ where: { id: spaceId }, select: { name: true } })
  await alertOps(
    `문의 답장 워크덱 기본 발송 자동 중지 — ${space?.name ?? spaceId}: 최근 30일 ${counts.total}통 중 반송 ${counts.bounced}건·스팸 신고 ${counts.complained}건. 7일간 멈춥니다.`
  )
}

/** 운영 Slack 알림 — 실패는 흡수한다(sendSystemNotification 규약) */
export async function alertOps(text: string) {
  await sendSystemNotification({
    text,
    blocks: [{ type: 'section', text: { type: 'mrkdwn', text } }],
  }).catch(() => undefined)
}

type EventRow = { id: string; emailId: string; type: string }

/** delivery 에 반영 — delivery 가 아직 없으면 false(미처리로 남김) */
async function applyEvent(ev: EventRow, now: Date): Promise<boolean> {
  const target = TARGET[ev.type as keyof typeof TARGET]
  if (!target) return true
  const delivery = await prisma.inquiryReplyDelivery.findUnique({
    where: { providerId: ev.emailId },
    select: { id: true, spaceId: true },
  })
  if (!delivery) return false
  await prisma.inquiryReplyDelivery.updateMany({
    where: { id: delivery.id, status: { in: ALLOWED_FROM[target] } },
    data: { status: target },
  })
  // 상태가 이미 같거나 더 나아가 있어도 한도 평가는 한다(멱등)
  if (target !== 'DELIVERED') await evaluateSuspension(delivery.spaceId, now)
  await prisma.resendWebhookEvent.update({ where: { id: ev.id }, data: { processedAt: now } })
  return true
}

export type IngestResult = 'ignored' | 'duplicate' | 'pending' | 'applied'

export async function ingestResendEvent(
  input: {
    svixId: string
    type: string
    emailId: string
    occurredAt: Date
    tags: Record<string, string> | null
    /** email.bounced 의 data.bounce.type — Permanent·Temporary·Undetermined */
    bounceType?: string | null
  },
  now = new Date()
): Promise<IngestResult> {
  // 다른 시스템 메일(인증·모집) 이벤트와 관심 없는 이벤트는 저장하지 않는다
  if (input.tags?.[DELIVERY_TAG.name] !== DELIVERY_TAG.value) return 'ignored'
  if (!(input.type in TARGET)) return 'ignored'
  // 일시 반송(Temporary, 받는 쪽 메일함 가득 참 등)은 반송으로 세지 않는다 — 상태는 그대로 두고 저장하지 않는다
  if (input.type === 'email.bounced' && input.bounceType === 'Temporary') return 'ignored'
  let ev: (EventRow & { processedAt: Date | null }) | null
  try {
    ev = await prisma.resendWebhookEvent.create({
      data: {
        svixId: input.svixId,
        emailId: input.emailId,
        type: input.type,
        occurredAt: input.occurredAt,
      },
      select: { id: true, emailId: true, type: true, processedAt: true },
    })
  } catch (err) {
    if ((err as { code?: string } | null)?.code !== 'P2002') throw err
    // 같은 svix-id 재전달 — 이미 처리됐으면 끝, 앞서 반영 중 실패했으면 이어서 처리한다
    ev = await prisma.resendWebhookEvent.findUnique({
      where: { svixId: input.svixId },
      select: { id: true, emailId: true, type: true, processedAt: true },
    })
    if (!ev || ev.processedAt) return 'duplicate'
  }
  return (await applyEvent(ev, now)) ? 'applied' : 'pending'
}

/** 발송 성공으로 providerId 를 저장한 직후 — 먼저 도착해 있던 미처리 이벤트를 반영한다 */
export async function reconcileEvents(emailId: string, now = new Date()) {
  const rows = await prisma.resendWebhookEvent.findMany({
    where: { emailId, processedAt: null },
    orderBy: { occurredAt: 'asc' },
    select: { id: true, emailId: true, type: true },
  })
  for (const ev of rows) await applyEvent(ev, now)
}
