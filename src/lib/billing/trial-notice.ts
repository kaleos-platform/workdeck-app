import 'server-only'
// 체험 종료 안내 메일 2종 (공간 OWNER 대상, 업무별).
//  - ENDING_SOON: 체험이 끝나기 1~3일 전(KST 날짜 기준) 그리고 구독하지 않으면 잠길 업무
//  - ENDED: 체험이 끝난 지 7일 이내이고 지금 잠긴 업무
// 잠금 여부는 evaluateDeckAccess(단일 출처)로 판정한다. 중복 방지는 TrialNoticeLog 원장.
import { prisma } from '@/lib/prisma'
import { buildAppUrl } from '@/lib/domain'
import { subscribeLinkPath } from '@/lib/billing/subscribe-link'
import { formatFrom, sendEmail } from '@/lib/email/send'
import { emailBlocks, renderEmail } from '@/lib/email/layout'
import {
  evaluateDeckAccess,
  type DeckAccess,
  type SubscriptionInput,
} from '@/lib/billing/entitlement-core'
import { isCheckoutPausedFor } from '@/lib/billing/entitlement'
import {
  firstChargeAfterTrial,
  formatKstMonthDay,
  formatLockFrom,
  formatTrialUntil,
  retentionUntil,
  trialDaysLeft,
} from '@/lib/billing/trial-days'

export type TrialNoticeKind = 'ENDING_SOON' | 'ENDED'

const DAY_MS = 24 * 60 * 60 * 1000
const ENDED_WINDOW_MS = 7 * DAY_MS
// 한 번에 이 수를 넘게 보내야 하면 판정 오류로 보고 한 통도 보내지 않는다.
export const MAX_SEND_PER_RUN = 20

// ─── 판정 ──────────────────────────────────────────────────────────────────────

/**
 * 안내 종류 판정(순수).
 * accessAtTrialEnd = evaluateDeckAccess(now = trialEndsAt) 결과 — 체험이 끝나는 순간 잠기는지(SOON).
 * accessNow = evaluateDeckAccess(now) 결과 — 지금 잠겨 있는지(ENDED).
 * hasLiveItem = 끝나지 않은(ENDED 아닌) 구독 아이템이 있음 / hasActiveInstance = 활성 DeckInstance 있음.
 */
export function pickTrialNotice(input: {
  trialEndsAt: Date
  now: Date
  accessAtTrialEnd: DeckAccess
  accessNow: DeckAccess
  hasLiveItem: boolean
  hasActiveInstance: boolean
}): TrialNoticeKind | null {
  const { trialEndsAt, now } = input
  if (!input.hasActiveInstance || input.hasLiveItem) return null
  const end = trialEndsAt.getTime()
  if (end > now.getTime()) {
    const days = trialDaysLeft(end, now.getTime())
    return days >= 1 && days <= 3 && input.accessAtTrialEnd.reason === 'LOCKED'
      ? 'ENDING_SOON'
      : null
  }
  return end > now.getTime() - ENDED_WINDOW_MS && input.accessNow.reason === 'LOCKED'
    ? 'ENDED'
    : null
}

// ─── 메일 ──────────────────────────────────────────────────────────────────────

const OWNER_NOTICE = '작업 공간 소유자에게 보내는 안내입니다.'
const CONTACT = '문의: cs@workdeck.work'
const SIGNATURE = 'Workdeck · workdeck.work'

/** 본문은 now 에 의존하지 않는다 — 같은 idempotencyKey 로 다시 보내도 내용이 같아야 한다. */
export function buildTrialNoticeEmail(input: {
  kind: TrialNoticeKind
  deckName: string
  spaceName: string
  trialEndsAt: Date
  url: string
}) {
  const { kind, deckName, spaceName, trialEndsAt, url } = input
  const until = formatTrialUntil(trialEndsAt)
  const retention = retentionUntil(trialEndsAt)
  const soon = kind === 'ENDING_SOON'
  // 마지막 이용일 — 종료 시각은 exclusive 라 1ms 앞의 KST 날짜
  const lastDay = formatKstMonthDay(trialEndsAt.getTime() - 1)
  const rows: Array<[string, string]> = [
    ['업무', deckName],
    ['작업 공간', spaceName],
    soon ? ['체험 종료', until] : ['체험 종료일', lastDay],
  ]
  const title = soon ? `${deckName} 체험이 곧 끝납니다` : `${deckName} 무료 체험이 종료되었습니다`
  const subject = soon
    ? `[워크덱] ${deckName} 무료 체험이 곧 끝납니다 (${until})`
    : `[워크덱] ${title}`
  const preheader = soon
    ? `구독하면 ${deckName} 업무를 끊김 없이 계속 쓸 수 있습니다.`
    : `입력한 데이터는 ${retention}까지 보관합니다. 구독하면 바로 이어서 쓸 수 있습니다.`
  const lead = soon
    ? `${spaceName}의 ${deckName} 무료 체험은 ${until} 이용할 수 있습니다. 계속 쓰려면 그 전에 구독을 시작해 주세요.`
    : `${spaceName}의 ${deckName} 무료 체험이 ${lastDay}에 종료되어, 지금은 이용할 수 없습니다.`
  const detail = soon
    ? `지금 구독해도 남은 체험 기간은 그대로 쓰고, 첫 결제는 ${formatKstMonthDay(new Date(firstChargeAfterTrial(trialEndsAt)).getTime())}에 진행됩니다.`
    : `입력한 데이터는 ${retention}까지 보관한 뒤 삭제합니다. 그 전에 구독하면 바로 이어서 쓸 수 있습니다.`
  const button = '구독하고 계속 쓰기'
  const footer = [
    ...(soon
      ? [
          `구독하지 않으면 ${formatLockFrom(trialEndsAt)} 이 업무를 이용할 수 없고, 입력한 데이터는 ${retention}까지 30일간 보관한 뒤 삭제합니다. 그 안에 구독하면 그대로 이어서 쓸 수 있습니다.`,
        ]
      : []),
    OWNER_NOTICE,
    CONTACT,
    SIGNATURE,
  ]
  const text = [
    title,
    '',
    lead,
    detail,
    '',
    ...rows.map(([label, value]) => `${label}: ${value}`),
    '',
    `${button}: ${url}`,
    '',
    ...footer,
  ].join('\n')
  const html = renderEmail({
    preheader,
    header: { kind: 'workdeck', label: '구독 안내' },
    body: [
      emailBlocks.heading(title),
      emailBlocks.paragraph(lead),
      emailBlocks.paragraph(detail, { muted: true }),
      emailBlocks.details(rows),
      emailBlocks.button(button, url),
      emailBlocks.fallbackLink(url),
    ],
    footer,
  })
  return { subject, html, text }
}

// ─── 발송 ──────────────────────────────────────────────────────────────────────

type Decision = {
  kind: TrialNoticeKind
  trialEndsAt: Date
  spaceName: string
  deckName: string
  owners: Array<{ userId: string; email: string }>
}

/** (공간, 업무) 한 건을 DB 에서 새로 읽어 안내 대상인지 판정한다. 대상이 아니면 null. */
async function decide(spaceId: string, deckAppId: string, now: Date): Promise<Decision | null> {
  const [access, subscription, instance, owners] = await Promise.all([
    prisma.spaceDeckAccess.findUnique({
      where: { spaceId_deckAppId: { spaceId, deckAppId } },
      select: {
        trialEndsAt: true,
        exemptFlag: true,
        space: { select: { name: true } },
        product: true,
      },
    }),
    prisma.spaceSubscription.findUnique({
      where: { spaceId },
      select: {
        status: true,
        trialEndsAt: true,
        currentPeriodEnd: true,
        exemptFlag: true,
        items: { where: { type: 'DECK' }, select: { deckAppId: true, status: true } },
      },
    }),
    prisma.deckInstance.findFirst({
      where: { spaceId, deckAppId, isActive: true },
      select: { createdAt: true },
    }),
    prisma.spaceMember.findMany({
      // 탈퇴 신청한 소유자에게는 체험 안내를 보내지 않는다
      where: { spaceId, role: 'OWNER', user: { withdrawalStatus: null } },
      select: { userId: true, user: { select: { email: true } } },
    }),
  ])
  if (!access?.trialEndsAt || access.exemptFlag) return null
  const { product } = access
  if (!product.isActive || product.pricingMode !== 'SUBSCRIPTION') return null

  const subInput: SubscriptionInput | null = subscription
    ? {
        status: subscription.status,
        trialEndsAt: subscription.trialEndsAt,
        currentPeriodEnd: subscription.currentPeriodEnd,
        exemptFlag: subscription.exemptFlag,
        activeDeckItemIds: subscription.items
          .filter((i) => i.status === 'ACTIVE' || i.status === 'CANCEL_AT_PERIOD_END')
          .map((i) => i.deckAppId),
      }
    : null
  const evaluate = (at: Date) =>
    evaluateDeckAccess({
      product,
      deckAccess: { trialEndsAt: access.trialEndsAt, exemptFlag: access.exemptFlag },
      subscription: subInput,
      deckInstanceCreatedAt: instance?.createdAt ?? null,
      now: at,
      checkoutPaused: isCheckoutPausedFor(spaceId),
    })
  const kind = pickTrialNotice({
    trialEndsAt: access.trialEndsAt,
    now,
    accessAtTrialEnd: evaluate(access.trialEndsAt),
    accessNow: evaluate(now),
    hasLiveItem: Boolean(
      subscription?.items.some((i) => i.deckAppId === deckAppId && i.status !== 'ENDED')
    ),
    hasActiveInstance: Boolean(instance),
  })
  if (!kind || owners.length === 0) return null
  return {
    kind,
    trialEndsAt: access.trialEndsAt,
    spaceName: access.space.name,
    deckName: product.name,
    owners: owners.map((o) => ({ userId: o.userId, email: o.user.email })),
  }
}

export function isUniqueViolation(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002'
}

// Resend 가 4xx 로 거절한 경우만 확정 실패다(409=같은 키 처리 중 제외). 5xx·타임아웃·네트워크 오류는
// 접수됐을 수 있어 불확실로 본다.
export const isDefiniteRejection = (error: unknown) =>
  error instanceof Error && /^resend 4\d\d/.test(error.message) && error.message !== 'resend 409'

type Recipient = { spaceId: string; deckAppId: string; userId: string; decision: Decision }

/**
 * 체험 종료 안내 메일 발송. 로그에는 spaceId·deckAppId·kind·오류 메시지만 남긴다(이메일·userId 금지).
 * enabled=false 이거나 dryRun 이면 보내지도 원장을 쓰지도 않고 건수만 센다.
 */
export async function runTrialNoticeSweep({
  now = new Date(),
  dryRun = false,
  enabled = false,
}: { now?: Date; dryRun?: boolean; enabled?: boolean } = {}) {
  const candidates = await prisma.spaceDeckAccess.findMany({
    where: {
      trialEndsAt: {
        gt: new Date(now.getTime() - ENDED_WINDOW_MS),
        lte: new Date(now.getTime() + 4 * DAY_MS),
      },
      exemptFlag: false,
      product: { isActive: true, pricingMode: 'SUBSCRIPTION' },
    },
    select: { spaceId: true, deckAppId: true },
  })

  let soon = 0
  let ended = 0
  let skipped = 0
  const targets: Recipient[] = []
  const list: Array<{
    spaceName: string
    deckAppId: string
    deckName: string
    kind: TrialNoticeKind
  }> = []
  for (const c of candidates) {
    const decision = await decide(c.spaceId, c.deckAppId, now)
    if (!decision) continue
    if (decision.kind === 'ENDING_SOON') soon++
    else ended++
    list.push({
      spaceName: decision.spaceName,
      deckAppId: c.deckAppId,
      deckName: decision.deckName,
      kind: decision.kind,
    })
    for (const owner of decision.owners) {
      const logged = await prisma.trialNoticeLog.findUnique({
        where: { spaceId_deckAppId_kind_trialEndsAt_userId: unique(c, decision, owner.userId) },
        select: { id: true },
      })
      if (logged) skipped++
      else targets.push({ ...c, userId: owner.userId, decision })
    }
  }

  if (dryRun || !enabled) {
    return {
      soon,
      ended,
      skipped,
      sent: 0,
      failed: 0,
      wouldSend: targets.length,
      dryRun,
      enabled,
      ...(dryRun && { candidates: list }),
    }
  }
  if (targets.length > MAX_SEND_PER_RUN) {
    console.error('[trial-notice] 발송 상한 초과 — 발송 중단', { wouldSend: targets.length })
    return {
      soon,
      ended,
      skipped,
      sent: 0,
      failed: 1,
      wouldSend: targets.length,
      reason: 'cap-exceeded',
    }
  }

  let sent = 0
  let failed = 0
  for (const t of targets) {
    const { decision } = t
    let logId: string
    try {
      logId = (
        await prisma.trialNoticeLog.create({
          data: {
            spaceId: t.spaceId,
            deckAppId: t.deckAppId,
            kind: decision.kind,
            trialEndsAt: decision.trialEndsAt,
            userId: t.userId,
          },
          select: { id: true },
        })
      ).id
    } catch (error) {
      if (!isUniqueViolation(error)) throw error
      skipped++
      continue
    }
    const release = () =>
      prisma.trialNoticeLog.delete({ where: { id: logId } }).catch(() => undefined)
    const tag = { spaceId: t.spaceId, deckAppId: t.deckAppId, kind: decision.kind }
    try {
      // 선점 직후 재판정 — 조회~발송 사이에 구독·체험 연장·면제·업무 제거가 있었을 수 있다.
      const fresh = await decide(t.spaceId, t.deckAppId, now)
      const owner = fresh?.owners.find((o) => o.userId === t.userId)
      if (
        !fresh ||
        !owner ||
        fresh.kind !== decision.kind ||
        fresh.trialEndsAt.getTime() !== decision.trialEndsAt.getTime()
      ) {
        await release()
        skipped++
        continue
      }
      let delivered: boolean
      try {
        delivered = await sendEmail({
          from: formatFrom('Workdeck'),
          to: owner.email,
          ...buildTrialNoticeEmail({
            kind: fresh.kind,
            deckName: fresh.deckName,
            spaceName: fresh.spaceName,
            trialEndsAt: fresh.trialEndsAt,
            url: buildAppUrl(subscribeLinkPath(t.deckAppId, t.spaceId)),
          }),
          idempotencyKey: `trial-notice/${fresh.kind}/${t.spaceId}/${t.deckAppId}/${fresh.trialEndsAt.getTime()}/${t.userId}`,
        })
      } catch (error) {
        failed++
        console.error('[trial-notice] 발송 실패', {
          ...tag,
          error: error instanceof Error ? error.message : 'unknown',
        })
        // 확정 거절이면 다음 실행에서 재시도, 접수 여부가 불확실하면 행을 남겨 자동 재발송을 막는다.
        if (isDefiniteRejection(error)) await release()
        continue
      }
      if (!delivered) {
        failed++
        console.error('[trial-notice] 발송 실패', { ...tag, error: 'RESEND_API_KEY 미설정' })
        await release()
        continue
      }
      sent++
      try {
        await prisma.trialNoticeLog.update({ where: { id: logId }, data: { sentAt: new Date() } })
      } catch (error) {
        // 이미 나갔다 — 행을 남겨 중복 발송을 막고 운영자가 대조하게 한다.
        failed++
        console.error('[trial-notice] 발송 기록 실패', {
          ...tag,
          error: error instanceof Error ? error.message : 'unknown',
        })
      }
    } catch (error) {
      // 재판정 조회 등 발송 전 오류 — 보내지 않았으니 선점을 풀어 다음 실행에서 재시도한다.
      failed++
      console.error('[trial-notice] 처리 실패', {
        ...tag,
        error: error instanceof Error ? error.message : 'unknown',
      })
      await release()
    }
  }
  return { soon, ended, skipped, sent, failed, wouldSend: targets.length }
}

function unique(c: { spaceId: string; deckAppId: string }, d: Decision, userId: string) {
  return {
    spaceId: c.spaceId,
    deckAppId: c.deckAppId,
    kind: d.kind,
    trialEndsAt: d.trialEndsAt,
    userId,
  }
}
