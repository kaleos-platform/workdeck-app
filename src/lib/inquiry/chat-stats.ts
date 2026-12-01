/** 대화형 위젯 일별 집계 — 실패해도 본 흐름을 막지 않는다. 질문·답변 원문은 다루지 않는다. */
import { prisma } from '@/lib/prisma'
import { inquiryIpHash } from '@/lib/inquiry/submit'

const KST_MS = 9 * 60 * 60 * 1000

/** KST 달력 날짜를 UTC 자정 Date 로(@db.Date 용). UTC 15:00 부터 다음 날 */
export function kstDay(now: Date): Date {
  const t = new Date(now.getTime() + KST_MS)
  return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()))
}

export type ChatStatField = 'faqAnswered' | 'resolved' | 'intakeStarted' | 'submitted'

export async function incrementChatStat(args: {
  formId: string
  spaceId: string
  field: ChatStatField
  now?: Date
}): Promise<void> {
  try {
    const day = kstDay(args.now ?? new Date())
    await prisma.inquiryChatDailyStat.upsert({
      where: { formId_day: { formId: args.formId, day } },
      create: { formId: args.formId, spaceId: args.spaceId, day, [args.field]: 1 },
      update: { [args.field]: { increment: 1 } },
    })
  } catch (err) {
    console.error('[inquiry-chat-stats] 집계 실패', {
      reason: err instanceof Error ? err.name : 'unknown',
    })
  }
}

export const CHAT_EVENT_IP_1HOUR = 10
export const CHAT_EVENT_FORM_DAILY_CAP = 2000
const EVENT_DUP_MS = 10 * 60 * 1000
const EVENT_KIND = { resolved: 'EVENT_RESOLVED', intake_started: 'EVENT_INTAKE' } as const
const EVENT_KINDS = Object.values(EVENT_KIND)
const EVENT_FIELD = { resolved: 'resolved', intake_started: 'intakeStarted' } as const

/**
 * 익명 건수 이벤트 — 위젯이 보내는 값이라 조작될 수 있다(표시 목적 한정).
 * InquiryFollowupLog 의 EVENT_* 행으로 IP·폼 한도를 advisory lock 안에서 예약하고 같은 트랜잭션에서 증가시킨다.
 * (type 컬럼이 없어 kind 에 type 을 인코딩 — 기존 FOLLOWUP/FAQ kind 필터와 섞이지 않는다)
 */
export async function recordChatEvent(args: {
  formUuid: string
  type: 'resolved' | 'intake_started'
  chatId: string
  headers: Pick<Headers, 'get'>
  now?: Date
}): Promise<'ok' | 'not_found' | 'capped' | 'duplicate'> {
  const now = args.now ?? new Date()
  const nowMs = now.getTime()
  const form = await prisma.inquiryForm.findUnique({
    where: { uuid: args.formUuid },
    select: { id: true, spaceId: true, isActive: true },
  })
  if (!form || !form.isActive) return 'not_found'
  const ipHash = inquiryIpHash(args.headers)
  const kind = EVENT_KIND[args.type]
  const field = EVENT_FIELD[args.type]

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${`inquiry-chat-event:${form.id}`}))`
    const ipHour = await tx.inquiryFollowupLog.count({
      where: {
        formId: form.id,
        ipHash,
        kind: { in: [...EVENT_KINDS] },
        createdAt: { gte: new Date(nowMs - 60 * 60 * 1000) },
      },
    })
    if (ipHour >= CHAT_EVENT_IP_1HOUR) return 'capped' as const
    const formDay = await tx.inquiryFollowupLog.count({
      where: {
        formId: form.id,
        kind: { in: [...EVENT_KINDS] },
        createdAt: { gte: new Date(nowMs - 24 * 60 * 60 * 1000) },
      },
    })
    if (formDay >= CHAT_EVENT_FORM_DAILY_CAP) return 'capped' as const
    const dup = await tx.inquiryFollowupLog.count({
      where: { formId: form.id, ipHash, kind, createdAt: { gte: new Date(nowMs - EVENT_DUP_MS) } },
    })
    if (dup > 0) return 'duplicate' as const
    await tx.inquiryFollowupLog.create({
      data: { spaceId: form.spaceId, formId: form.id, ipHash, kind, createdAt: now },
    })
    const day = kstDay(now)
    await tx.inquiryChatDailyStat.upsert({
      where: { formId_day: { formId: form.id, day } },
      create: { formId: form.id, spaceId: form.spaceId, day, [field]: 1 },
      update: { [field]: { increment: 1 } },
    })
    return 'ok' as const
  })
}
