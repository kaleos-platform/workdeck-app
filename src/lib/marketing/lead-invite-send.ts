import { createHash } from 'node:crypto'
import { writeAuditLog } from '@/lib/admin/auth'
import { prisma } from '@/lib/prisma'
import { sendEmail } from '@/lib/email/send'
import { findSignupLead, leadSignupUrl, markLeadsContacted } from '@/lib/marketing/lead-signup'
import {
  LEAD_INVITE_TITLE,
  leadInviteText,
  renderLeadInviteEmail,
} from '@/lib/marketing/lead-invite-content'

export type SendLeadInviteResult =
  | { kind: 'sent' }
  | { kind: 'alreadySent' }
  | { kind: 'notFound' }
  | { kind: 'dropped' }
  | { kind: 'linkError' }
  | { kind: 'mailDisabled' }
  | { kind: 'conflict' }
  | { kind: 'mailFailed' }
  | { kind: 'recordFailed' }

/**
 * 도입 신청자에게 가입 링크 안내 메일을 보내고 발송 이력을 남긴다(어드민 화면·Slack 버튼 공용).
 * 하루 1통 멱등(Resend 키 + invitedAt 확인 + 조건부 claim). 메일 주소는 반환·로그에 넣지 않는다.
 */
export async function sendLeadInvite(input: {
  leadId: string
  actorUserId: string
  message: string
  via?: 'slack'
}): Promise<SendLeadInviteResult> {
  const { leadId: id, actorUserId, message } = input
  const lead = await prisma.marketingLead.findUnique({ where: { id } })
  if (!lead) return { kind: 'notFound' }
  if (lead.status === 'DROPPED') return { kind: 'dropped' }

  const email = lead.email.trim().toLowerCase()
  // 같은 주소의 중복 신청도 동일한 링크를 쓴다. 동일 메시지 재시도 시 Resend 본문 충돌을 막는다.
  const firstLead = await findSignupLead(email)
  if (!firstLead) return { kind: 'dropped' }
  let signupUrl: string
  try {
    signupUrl = leadSignupUrl(firstLead.id, '/my-deck')
  } catch (err) {
    console.error('[lead-invite] 가입 링크 생성 실패:', (err as Error)?.message)
    return { kind: 'linkError' }
  }
  const now = new Date()
  const date = new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10)
  const dayStart = new Date(`${date}T00:00:00+09:00`)
  // 같은 날 이미 남은 발송 이력은 수신자·최초 운영자·발송 시간을 그대로 보존한다.
  if (firstLead.invitedAt && firstLead.invitedAt >= dayStart) return { kind: 'alreadySent' }
  const recipientHash = createHash('sha256').update(email).digest('hex')
  try {
    const sent = await sendEmail({
      from: process.env.LEAD_NOTIFY_FROM ?? 'Workdeck <noreply@workdeck.work>',
      to: email,
      replyTo: process.env.LEAD_NOTIFY_TO ?? 'hello@workdeck.work',
      subject: `[워크덱] ${LEAD_INVITE_TITLE}`,
      html: renderLeadInviteEmail(message, signupUrl),
      text: leadInviteText(message, signupUrl),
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
        data: { invitedAt: now, invitedBy: actorUserId },
      })
      if (claimed.count !== 1) return false
      await markLeadsContacted(email, tx)
      // 전환·종료 상태를 낮추지 않고, 같은 수신 주소의 발송 이력을 함께 표시한다.
      await tx.marketingLead.updateMany({
        where: { email: { equals: email, mode: 'insensitive' }, status: { not: 'DROPPED' } },
        data: { invitedAt: now, invitedBy: actorUserId },
      })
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
