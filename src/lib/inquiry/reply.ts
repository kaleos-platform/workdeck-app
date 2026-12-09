/**
 * 문의 답장 승인 요청 생성 — params 는 서버가 메시지·대화에서 계산한다(본문·연락처는 넣지 않는다).
 * 시스템(분석 후)·웹(수정 후) 두 경로가 같은 함수를 쓴다.
 */
import { prisma } from '@/lib/prisma'
import { ToolUserError } from '@/lib/agent/tools/errors'
import { createPendingAction } from '@/lib/agent/actions/create'
import type { PendingActionDraft, PendingActionResult } from '@/lib/agent/actions/types'
import {
  loadReplyMailContext,
  replyMailContextHash,
  resolveReplySender,
} from '@/lib/inquiry/brand-setting'
import { replyToHash, workdeckFromAddress } from '@/lib/inquiry/workdeck-config'
import {
  REPLY_SUMMARY,
  computeRequiresWebReview,
  missingInfoOf,
  sha256Hex,
} from '@/lib/inquiry/reply-rules'

export async function proposeInquiryReply(input: {
  spaceId: string
  conversationId: string
  messageId: string
  actor: PendingActionDraft['actor']
  source: PendingActionDraft['source']
  requesterUserId?: string | null
  /** 곧바로 웹 승인하는 경로 — Slack 승인 카드를 만들지 않는다 */
  skipNotify?: boolean
}): Promise<PendingActionResult> {
  const msg = await prisma.inquiryMessage.findFirst({
    where: {
      id: input.messageId,
      conversationId: input.conversationId,
      direction: 'OUTBOUND_DRAFT',
      conversation: { spaceId: input.spaceId },
    },
    select: {
      bodyText: true,
      aiMeta: true,
      conversation: {
        select: {
          replyCycle: true,
          rawPurgedAt: true,
          contactEmailHash: true,
          brandId: true,
          brand: { select: { name: true } },
        },
      },
    },
  })
  if (!msg) throw new ToolUserError('답장 초안을 찾을 수 없습니다')
  const conv = msg.conversation
  if (conv.rawPurgedAt) throw new ToolUserError('원문이 파기된 문의입니다')
  if (!conv.contactEmailHash) throw new ToolUserError('수신자 정보가 없습니다')

  // 발신 경로는 생성 시 서버가 결정해 params 에 묶는다(브랜드 → 공통). 실행은 이 값만 쓴다.
  const sender = await resolveReplySender(input.spaceId, conv.brandId)
  const mailboxId = sender.kind === 'gmail' ? sender.mailboxId : null
  // 메일 머리·하단(로고·연락처·링크·안내 문구)도 생성 시점 값으로 묶는다 — 실행 때 달라졌으면 재승인
  const mail = await loadReplyMailContext(input.spaceId, conv.brandId)
  const mailSha256 = replyMailContextHash(mail)

  // 워크덱 기본 발송 — 켜져 있어야 하고 회신 주소(브랜드 이메일 → 회사 대표 이메일)가 있어야 한다.
  // 회신 주소 해시·발신 주소를 따로 묶는다(mailSha256 은 하단 연락처를 끄면 이메일이 빠질 수 있다)
  let workdeckParams: { via: 'workdeck'; replyToSha256: string; fromAddress: string } | null = null
  if (sender.kind === 'workdeck') {
    const fromAddress = workdeckFromAddress(input.spaceId)
    if (!fromAddress) throw new ToolUserError('워크덱 기본 발송을 쓸 수 없습니다')
    const replyTo = mail.identity.contactEmail
    if (!replyTo) throw new ToolUserError('회사·브랜드에 대표 이메일을 입력해 주세요')
    workdeckParams = { via: 'workdeck', replyToSha256: replyToHash(replyTo), fromAddress }
  }

  const result = await createPendingAction({
    spaceId: input.spaceId,
    actionType: 'inquiry.reply.send',
    params: {
      conversationId: input.conversationId,
      messageId: input.messageId,
      replyCycle: conv.replyCycle,
      bodySha256: sha256Hex(msg.bodyText),
      recipientHash: conv.contactEmailHash,
      requiresWebReview: computeRequiresWebReview(msg.bodyText, missingInfoOf(msg.aiMeta)),
      mailboxId,
      mailSha256,
      ...(workdeckParams ?? {}),
    },
    summary: REPLY_SUMMARY(conv.brand?.name ?? null),
    source: input.source,
    actor: input.actor,
    requesterUserId: input.requesterUserId ?? null,
    idempotencyKey: `inquiry-reply:${input.messageId}`,
    ...(input.skipNotify ? { skipNotify: true } : {}),
  })

  await prisma.inquiryMessage.update({
    where: { id: input.messageId },
    data: { pendingActionId: result.actionId },
  })
  return result
}
