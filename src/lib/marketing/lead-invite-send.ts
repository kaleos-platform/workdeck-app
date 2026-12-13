import { createHash } from 'node:crypto'
import { writeAuditLog } from '@/lib/admin/auth'
import { prisma } from '@/lib/prisma'
import { sendEmail } from '@/lib/email/send'
import { listReleasedDeckIdsStrict } from '@/lib/billing/deck-release'
import { DECK_META } from '@/lib/deck-meta'
import { kstMidnightSec, leadSignupUrl } from '@/lib/marketing/lead-signup'
import {
  LEAD_INVITE_TITLE,
  leadInviteText,
  renderLeadInviteEmail,
} from '@/lib/marketing/lead-invite-content'
import { CONTACT_EMAIL } from '@/lib/marketing/company'

export type SendLeadInviteResult =
  | { kind: 'sent' }
  | { kind: 'alreadySent' }
  | { kind: 'notFound' }
  | { kind: 'dropped' }
  | { kind: 'notReleased' }
  | { kind: 'alreadyJoined' }
  | { kind: 'linkError' }
  | { kind: 'mailDisabled' }
  | { kind: 'conflict' }
  | { kind: 'mailFailed' }
  | { kind: 'recordFailed' }

/**
 * 도입 신청자에게 가입 링크를 재발송하고 발송 이력을 남긴다(어드민 화면·Slack 버튼 공용).
 * 신청 상태는 바꾸지 않는다. 링크는 같은 주소의 첫 활성 공개 업무 신청 기준(없으면 notReleased).
 * 하루 1통 멱등(Resend 키 + invitedAt 확인 + 조건부 claim). 메일 주소는 반환·로그에 넣지 않는다.
 */
export async function sendLeadInvite(input: {
  leadId: string
  /** 없으면 신청자 본인의 만료 링크 재발송(invitedBy='self', 감사 기록 없음 — 운영자 행위가 아님) */
  actorUserId?: string
  message: string
  via?: 'slack'
}): Promise<SendLeadInviteResult> {
  const { leadId: id, actorUserId, message } = input
  // 링크 iat 와 invitedAt 이 같은 KST 날짜가 되도록 링크 생성 전에 정한다.
  const now = new Date()
  const lead = await prisma.marketingLead.findUnique({ where: { id } })
  if (!lead) return { kind: 'notFound' }
  if (lead.status === 'DROPPED') return { kind: 'dropped' }

  const email = lead.email.trim().toLowerCase()
  // 같은 주소의 중복 신청도 동일한 링크를 쓴다. 동일 메시지 재시도 시 Resend 본문 충돌을 막는다.
  // 공개 판정은 fallback 없는 직접 조회 — 실패하면 예외가 올라가 발송되지 않는다.
  const releasedIds = new Set(await listReleasedDeckIdsStrict())
  // 「운영 중 업무 있음」은 공개 API 와 같게 DECK_META 에 있는 업무만 센다
  const runningNames = [...releasedIds].flatMap((id) =>
    id in DECK_META ? [DECK_META[id as keyof typeof DECK_META].name] : []
  )
  const activeLeads = await prisma.marketingLead.findMany({
    where: { email: { equals: email, mode: 'insensitive' }, status: { not: 'DROPPED' } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  })
  if (activeLeads.length === 0) return { kind: 'dropped' }
  const releasedLead = activeLeads.find((l) => releasedIds.has(l.deck))
  // 공개 업무 리드가 없으면 준비중 신청자에게도 보낸다(운영 중 업무가 있을 때만, 미가입자만).
  const firstLead = releasedLead ?? (runningNames.length > 0 ? activeLeads[0] : undefined)
  if (!firstLead) return { kind: 'notReleased' }
  // 가입자에게는 공개 업무 리드가 있어도 가입 링크를 보내지 않는다.
  const joined = await prisma.user.findFirst({
    where: { email: { equals: email, mode: 'insensitive' } },
    select: { id: true },
  })
  if (joined) return { kind: 'alreadyJoined' }
  const runningDecks = releasedLead ? undefined : runningNames
  let signupUrl: string
  try {
    signupUrl = leadSignupUrl(firstLead, '/my-deck', now)
  } catch (err) {
    console.error('[lead-invite] 가입 링크 생성 실패:', (err as Error)?.message)
    return { kind: 'linkError' }
  }
  const dayStart = new Date(kstMidnightSec(now) * 1000)
  const date = new Date(dayStart.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10)
  // 같은 날 이미 남은 발송 이력은 수신자·최초 운영자·발송 시간을 그대로 보존한다.
  // 주소 단위로 본다 — 하루 중 링크 대상 리드가 바뀌어도(공개 전환·새 신청) Resend 409 대신 alreadySent.
  if (activeLeads.some((l) => l.invitedAt && l.invitedAt >= dayStart))
    return { kind: 'alreadySent' }
  const recipientHash = createHash('sha256').update(email).digest('hex')
  try {
    const sent = await sendEmail({
      from: process.env.LEAD_NOTIFY_FROM ?? 'Workdeck <noreply@workdeck.work>',
      to: email,
      replyTo: CONTACT_EMAIL,
      subject: `[워크덱] ${LEAD_INVITE_TITLE}`,
      html: renderLeadInviteEmail(message, signupUrl, { runningDecks }),
      text: leadInviteText(message, signupUrl, { runningDecks }),
      idempotencyKey: `lead-invite:${recipientHash}:${date}`,
    })
    if (!sent) return { kind: 'mailDisabled' }
  } catch (error) {
    if (error instanceof Error && error.message === 'resend 409') return { kind: 'conflict' }
    return { kind: 'mailFailed' }
  }

  try {
    const recorded = await prisma.$transaction(async (tx) => {
      // 동시 요청은 canonical 행의 조건부 갱신을 얻은 한 요청만 기록한다.
      // 뒤의 상태·감사 저장이 실패하면 이 claim도 롤백되어 동일 본문 재시도로 복구된다.
      const claimed = await tx.marketingLead.updateMany({
        where: { id: firstLead.id, OR: [{ invitedAt: null }, { invitedAt: { lt: dayStart } }] },
        data: { invitedAt: now, invitedBy: actorUserId ?? 'self' },
      })
      if (claimed.count !== 1) return false
      // 신청 상태는 건드리지 않고, 같은 수신 주소의 발송 이력만 함께 표시한다.
      await tx.marketingLead.updateMany({
        where: { email: { equals: email, mode: 'insensitive' }, status: { not: 'DROPPED' } },
        data: { invitedAt: now, invitedBy: actorUserId ?? 'self' },
      })
      if (actorUserId)
        await writeAuditLog(
          actorUserId,
          'marketingLead.sendInvite',
          'marketingLead',
          id,
          input.via ? { via: input.via } : undefined,
          tx
        )
      return true
    })
    if (!recorded) return { kind: 'alreadySent' }
  } catch {
    return { kind: 'recordFailed' }
  }
  return { kind: 'sent' }
}
