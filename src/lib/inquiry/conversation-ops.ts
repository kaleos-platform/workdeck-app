/**
 * 문의 대화 조작(웹) — 분류 변경·스팸 해제·답장 없이 완료·다시 열기·웹 수정 발송.
 * 모든 함수는 spaceId 소유를 where 로 강제한다. 이 대화의 PENDING 답장 action 은 감사 기록이 남는
 * 기존 결정 함수(decideAction → rejectAction)로만 거절한다(직접 상태 갱신 금지).
 */
import { prisma } from '@/lib/prisma'
import { decideAction } from '@/lib/agent/actions/decide'
import { rejectPendingReplies } from '@/lib/inquiry/reply-actions'
import { ToolUserError } from '@/lib/agent/tools/errors'
import {
  customerTextOf,
  findUnsupportedFigures,
  findUnsupportedLinks,
  linkKnowledgeOf,
} from '@/lib/inquiry/ai-triage'
import { loadBrandSetting } from '@/lib/inquiry/brand-setting'
import { loadKnowledgeItems, knowledgeTexts } from '@/lib/inquiry/knowledge'
import { getInquirySettings } from '@/lib/inquiry/categories'
import { proposeInquiryReply } from '@/lib/inquiry/reply'
import { sha256Hex } from '@/lib/inquiry/reply-rules'
import { SLACK_ALREADY_APPROVED } from '@/lib/inquiry/slack-approved'

export type OpResult<T = object> =
  | ({ ok: true } & T)
  | { ok: false; status: number; message: string }
const fail = (status: number, message: string): { ok: false; status: number; message: string } => ({
  ok: false,
  status,
  message,
})

export { SLACK_ALREADY_APPROVED }

export async function setCategory(
  spaceId: string,
  id: string,
  category: string
): Promise<OpResult> {
  const { categories } = await getInquirySettings(spaceId)
  if (!categories.some((c) => c.active && c.key === category)) {
    return fail(400, '사용할 수 없는 분류입니다')
  }
  const r = await prisma.inquiryConversation.updateMany({
    where: { id, spaceId },
    data: { category },
  })
  return r.count === 1 ? { ok: true } : fail(404, '문의를 찾을 수 없습니다')
}

/** 직원용 내부 메모 — 고객 화면·메일·AI 입력에는 쓰지 않는다 */
export async function setInternalMemo(
  spaceId: string,
  id: string,
  memo: string | null
): Promise<OpResult> {
  const r = await prisma.inquiryConversation.updateMany({
    // 파기와 메모 저장을 같은 행의 조건부 갱신으로 직렬화한다.
    where: { id, spaceId, rawPurgedAt: null },
    data: { internalMemo: memo },
  })
  if (r.count === 1) return { ok: true }
  const existing = await prisma.inquiryConversation.findFirst({
    where: { id, spaceId },
    select: { id: true },
  })
  return existing
    ? fail(409, '원문이 파기된 문의에는 메모를 저장할 수 없습니다')
    : fail(404, '문의를 찾을 수 없습니다')
}

/** 스팸 의심 해제 → 정상 접수로 돌리고 분석 대기 상태로 되돌린다(호출자가 after(triage) 실행) */
export async function releaseSpam(spaceId: string, id: string): Promise<OpResult> {
  const r = await prisma.inquiryConversation.updateMany({
    where: { id, spaceId, status: 'SPAM_SUSPECTED', rawPurgedAt: null },
    data: { status: 'NEEDS_REPLY', triageState: 'PENDING', triageAttempts: 0 },
  })
  return r.count === 1 ? { ok: true } : fail(409, '스팸 의심 상태의 문의가 아닙니다')
}

export async function resolveWithoutReply(
  spaceId: string,
  id: string,
  userId: string,
  note: string
): Promise<OpResult> {
  const conv = await prisma.inquiryConversation.findFirst({
    where: { id, spaceId },
    select: { status: true, sendState: true },
  })
  if (!conv) return fail(404, '문의를 찾을 수 없습니다')
  if (conv.sendState !== 'IDLE')
    return fail(409, '답장 발송 중이거나 결과 확인이 필요한 문의입니다')
  if (!['NEEDS_REPLY', 'DRAFT_READY', 'ON_HOLD'].includes(conv.status)) {
    return fail(409, '완료 처리할 수 없는 상태입니다')
  }
  // 진행 중인 승인 요청을 먼저 닫는다 — 이미 승인·실행 중이면 완료 처리를 중단
  if (!(await rejectPendingReplies(id, userId))) return fail(409, SLACK_ALREADY_APPROVED)
  const r = await prisma.inquiryConversation.updateMany({
    where: {
      id,
      spaceId,
      status: { in: ['NEEDS_REPLY', 'DRAFT_READY', 'ON_HOLD'] },
      sendState: 'IDLE',
    },
    data: {
      status: 'RESOLVED_NO_REPLY',
      resolvedNote: note,
      lastHandledAt: new Date(),
      closedAt: new Date(),
      holdReason: null,
      heldAt: null,
    },
  })
  return r.count === 1 ? { ok: true } : fail(409, '문의 상태가 바뀌었습니다. 새로고침해 주세요')
}

/**
 * 보류 — 대화 행을 FOR UPDATE 로 잠근 트랜잭션 하나에서 상태 확인과 갱신을 끝낸다(답장 승인 요청 생성의 lockCreate 와 직렬화).
 * replyCycle +1 로 보류 전에 만든 승인 요청은 출처와 무관하게 실행할 수 없다. lastHandledAt 은 건드리지 않는다(원문 보관 기준 유지).
 * PENDING 거절은 decideAction 이 자기 트랜잭션·Slack 동기화를 가져 커밋 뒤에 한다 — 실패해도 위 replyCycle 로 실행은 막힌다.
 */
export async function holdConversation(
  spaceId: string,
  id: string,
  userId: string,
  reason: string
): Promise<OpResult> {
  const r = await prisma.$transaction(async (tx): Promise<OpResult> => {
    const rows = await tx.$queryRaw<
      { status: string; sendState: string; rawPurgedAt: Date | null }[]
    >`
      SELECT status, "sendState", "rawPurgedAt" FROM "InquiryConversation"
      WHERE id = ${id} AND "spaceId" = ${spaceId} FOR UPDATE`
    const cur = rows[0]
    if (!cur) return fail(404, '문의를 찾을 수 없습니다')
    if (
      !['NEEDS_REPLY', 'DRAFT_READY'].includes(cur.status) ||
      cur.sendState !== 'IDLE' ||
      cur.rawPurgedAt
    ) {
      return fail(409, '보류할 수 없는 상태입니다')
    }
    await tx.inquiryConversation.update({
      where: { id },
      data: {
        status: 'ON_HOLD',
        holdReason: reason,
        heldAt: new Date(),
        replyCycle: { increment: 1 },
      },
    })
    return { ok: true }
  })
  if (r.ok) {
    // 보류는 이미 커밋됐다 — 카드 정리 실패가 성공을 500 으로 바꾸지 않게 한다(replyCycle 로 실행은 막혀 있다)
    try {
      await rejectPendingReplies(id, userId)
    } catch (err) {
      console.error('[inquiry-hold] PENDING 거절 실패', {
        conversationId: id,
        error: err instanceof Error ? err.name : 'unknown',
      })
    }
  }
  return r
}

/** 보류 해제 — 답장 대기로 돌린다(보류 중 만들어진 초안은 그대로 남아 직원이 확인·발송하거나 다시 만든다) */
export async function unholdConversation(spaceId: string, id: string): Promise<OpResult> {
  const r = await prisma.inquiryConversation.updateMany({
    where: { id, spaceId, status: 'ON_HOLD' },
    data: { status: 'NEEDS_REPLY', holdReason: null, heldAt: null },
  })
  return r.count === 1 ? { ok: true } : fail(409, '보류 중인 문의가 아닙니다')
}

/** 다시 열기 — 응대 주기 +1·게이트 초기화를 조건부 updateMany 한 번(원자)으로 하고, 이전 주기 PENDING 은 거절 */
export async function reopenConversation(
  spaceId: string,
  id: string,
  userId: string
): Promise<OpResult> {
  const r = await prisma.inquiryConversation.updateMany({
    where: {
      id,
      spaceId,
      status: { in: ['REPLIED', 'RESOLVED_NO_REPLY'] },
      rawPurgedAt: null, // 파기된 문의는 다시 열지 않는다
      // SENDING·UNKNOWN 은 결과 확인(복구)이 먼저다
      sendState: { in: ['IDLE', 'SENT'] },
    },
    data: {
      replyCycle: { increment: 1 },
      sendState: 'IDLE',
      sendLockActionId: null,
      status: 'NEEDS_REPLY',
      closedAt: null,
      lastHandledAt: new Date(), // 다시 연 시점이 새 보관 기준일
    },
  })
  if (r.count !== 1) {
    const cur = await prisma.inquiryConversation.findFirst({
      where: { id, spaceId },
      select: { rawPurgedAt: true },
    })
    if (cur?.rawPurgedAt) return fail(409, '원문이 파기된 문의는 다시 열 수 없습니다')
    return fail(409, '다시 열 수 없는 상태입니다')
  }
  // 이전 주기 action 이 거절되지 않아도 replyCycle 불일치로 실행이 막힌다(assertDraftMatches·게이트)
  await rejectPendingReplies(id, userId)
  return { ok: true }
}

/**
 * 웹 수정 발송(supersede).
 * ponytail: ①거절 ②메시지 저장 ③action 생성 ④승인 실행은 createPendingAction·decideAction 이 각자 트랜잭션을 가져
 * 한 트랜잭션으로 묶을 수 없다. ①이 실패하면 ②부터 하지 않는 것만 보장하며, ②~③ 사이 실패 시 초안만 남고
 * action 이 없는 상태가 될 수 있다(문의함의 "초안 다시 만들기"·다시 보내기로 복구, 중복 발송은 대화 게이트가 막는다).
 */
class PurgedDuringReply extends Error {}

export async function sendWebReply(
  spaceId: string,
  id: string,
  userId: string,
  body: string
): Promise<OpResult<{ outcome: 'SENT' | 'FAILED'; message: string | null; actionId: string }>> {
  const conv = await prisma.inquiryConversation.findFirst({
    where: { id, spaceId },
    select: { status: true, sendState: true, brandId: true, rawPurgedAt: true },
  })
  if (!conv) return fail(404, '문의를 찾을 수 없습니다')
  if (['REPLIED', 'RESOLVED_NO_REPLY', 'SPAM_SUSPECTED'].includes(conv.status)) {
    return fail(409, '답장할 수 없는 문의 상태입니다')
  }
  if (conv.sendState !== 'IDLE')
    return fail(409, '이미 발송 중이거나 결과 확인이 필요한 문의입니다')
  if (conv.rawPurgedAt) return fail(409, '원문이 파기된 문의입니다')

  // ① 기존 PENDING action 거절 — 실패(이미 승인·실행 중)면 아무것도 만들지 않고 중단
  if (!(await rejectPendingReplies(id, userId))) return fail(409, SLACK_ALREADY_APPROVED)

  // ② 새 초안 메시지(본문 그대로) — 수치 대조는 응대 지식 기준
  const brand = await loadBrandSetting(spaceId, conv.brandId)
  const knowledge = knowledgeTexts(await loadKnowledgeItems(spaceId, conv.brandId)).allMd
  // 사람이 직접 쓴 본문이라 경고는 표시용 — 웹 발송은 webReviewed 라 막히지 않는다(실행 시 재계산과 같은 값이 aiMeta 에 남는다)
  const inbound = await prisma.inquiryMessage.findFirst({
    where: { conversationId: id, direction: 'INBOUND' },
    orderBy: { createdAt: 'asc' },
    select: { bodyText: true, aiMeta: true },
  })
  const customerText = inbound
    ? customerTextOf({
        body: inbound.bodyText,
        aiMeta: (inbound.aiMeta ?? {}) as Record<string, unknown>,
      })
    : ''
  const warnings = [
    ...findUnsupportedFigures(body, knowledge, customerText),
    ...findUnsupportedLinks(
      body,
      linkKnowledgeOf(
        brand
          ? { ...brand, knowledgeMd: knowledge }
          : { knowledgeMd: knowledge, replyTemplateMd: '', signatureMd: '' }
      )
    ),
  ]
  const message = await prisma
    .$transaction(async (tx) => {
      // 파기와 직렬화 — 조건부 갱신이 행 잠금을 잡고, 파기됐으면 초안을 저장하지 않는다
      const live = await tx.inquiryConversation.updateMany({
        where: { id, spaceId, rawPurgedAt: null },
        data: { replyCycle: { increment: 0 } },
      })
      if (live.count !== 1) throw new PurgedDuringReply()
      await tx.inquiryConversation.updateMany({
        where: { id, status: 'NEEDS_REPLY' },
        data: { status: 'DRAFT_READY' },
      })
      return tx.inquiryMessage.create({
        data: {
          conversationId: id,
          direction: 'OUTBOUND_DRAFT',
          channel: 'EMAIL',
          bodyText: body,
          bodySha256: sha256Hex(body),
          aiMeta: { source: 'web', missingInfo: warnings },
          createdBy: userId,
        },
        select: { id: true },
      })
    })
    .catch((err) => {
      if (err instanceof PurgedDuringReply) return null
      throw err
    })
  if (!message) return fail(409, '원문이 파기된 문의입니다')

  // ③ 새 승인 action
  let actionId: string
  try {
    const proposed = await proposeInquiryReply({
      spaceId,
      conversationId: id,
      messageId: message.id,
      actor: { type: 'user', id: userId },
      source: 'WEB',
      requesterUserId: userId,
      skipNotify: true, // 곧바로 아래 ④에서 웹 승인 — Slack 카드를 만들었다가 바로 닫지 않는다
    })
    actionId = proposed.actionId
  } catch (err) {
    if (err instanceof ToolUserError) return fail(400, err.message)
    throw err
  }

  // ④ 같은 사용자가 전문을 확인한 웹 승인으로 실행 — 실제 발송은 대화 게이트를 다시 통과한다
  const res = await decideAction(userId, actionId, 'approve', { webReviewed: true })
  const out = res.outcome
  if (!out) return fail(res.status, res.error ?? '승인하지 못했습니다')
  if (out.status === 'EXECUTED') return { ok: true, outcome: 'SENT', message: null, actionId }
  if (out.status === 'FAILED') {
    return { ok: true, outcome: 'FAILED', message: out.error, actionId }
  }
  return fail(res.status, 'message' in out ? out.message : '승인하지 못했습니다')
}

/** RELEASE("보낸편지함 확인했고 안 갔음")는 발송 시도 뒤 이 시간이 지나야 허용 — 늦게 끝나는 기존 실행과 겹치지 않게 */
export const SEND_RELEASE_WAIT_MS = 30 * 60 * 1000

/**
 * 결과 불명(UNKNOWN) 수동 복구 — 화면이 본 잠금 actionId·replyCycle 일치를 조건부 updateMany 로 확인한다(0건이면 거부).
 * MARK_SENT: 잠긴 action 의 초안을 OUTBOUND_SENT·대화 SENT/REPLIED. RELEASE: IDLE·락 해제(상태 유지, 새 초안으로 다시 보냄).
 */
export async function recoverUnknownSend(
  spaceId: string,
  id: string,
  userId: string,
  input: { resolution: 'MARK_SENT' | 'RELEASE'; actionId: string }
): Promise<OpResult> {
  const now = new Date()
  return prisma.$transaction(async (tx): Promise<OpResult> => {
    const conv = await tx.inquiryConversation.findFirst({
      where: { id, spaceId },
      select: { replyCycle: true, sendState: true, sendLockActionId: true, sendAttemptAt: true },
    })
    if (!conv) return fail(404, '문의를 찾을 수 없습니다')
    if (conv.sendState !== 'UNKNOWN' || conv.sendLockActionId !== input.actionId) {
      return fail(409, '발송 상태가 바뀌었습니다. 새로고침해 주세요')
    }
    if (input.resolution === 'RELEASE') {
      // 워크덱 기본 발송은 서버가 같은 키로 결과를 확정한다 — 새 초안은 새 키라 원래 발송과 중복을 막을 수 없으니 그동안 막는다
      const delivery = await tx.inquiryReplyDelivery.findFirst({
        where: {
          status: {
            in: ['SENDING', 'SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED', 'FAILED_UNKNOWN'],
          },
          message: { conversationId: id, pendingActionId: input.actionId },
        },
        select: { status: true },
      })
      // 이미 나간 것으로 기록된 행(성공 기록만 못 남긴 경우)은 sweep 이 성공 기록을 맞춘다 — 다시 보내면 중복 발송
      if (delivery?.status === 'FAILED_UNKNOWN')
        return fail(409, '발송 결과를 확인하지 못했습니다. 운영 확인이 필요합니다')
      if (delivery && delivery.status !== 'SENDING')
        return fail(409, '이미 발송된 기록이 있어 다시 보낼 수 없습니다. 잠시 뒤 새로고침해 주세요')
      if (delivery)
        return fail(
          409,
          '워크덱 기본 발송 결과를 자동으로 확인하는 중입니다. 잠시 뒤 다시 확인해 주세요'
        )
      const waitMs =
        (conv.sendAttemptAt?.getTime() ?? now.getTime()) + SEND_RELEASE_WAIT_MS - now.getTime()
      if (waitMs > 0) {
        return fail(
          409,
          `발송 시도 후 30분이 지나야 다시 보낼 수 있습니다(${Math.ceil(waitMs / 60000)}분 남음)`
        )
      }
    }
    const gate = await tx.inquiryConversation.updateMany({
      where: {
        id,
        spaceId,
        sendState: 'UNKNOWN',
        sendLockActionId: input.actionId,
        replyCycle: conv.replyCycle,
      },
      data:
        input.resolution === 'RELEASE'
          ? { sendState: 'IDLE', sendLockActionId: null }
          : {
              sendState: 'SENT',
              status: 'REPLIED',
              repliedAt: now,
              closedAt: now,
              lastHandledAt: now,
              holdReason: null,
              heldAt: null,
            },
    })
    if (gate.count !== 1) return fail(409, '발송 상태가 바뀌었습니다. 새로고침해 주세요')

    // 잠긴 action 의 초안 — 복구 기록(by·at·resolution)을 aiMeta 에 병합
    const draft = await tx.inquiryMessage.findFirst({
      where: { conversationId: id, pendingActionId: input.actionId },
      select: { id: true, aiMeta: true },
    })
    if (draft) {
      const meta = (draft.aiMeta as Record<string, unknown> | null) ?? {}
      const late = typeof meta.lateSentMessageId === 'string' ? meta.lateSentMessageId : null
      await tx.inquiryMessage.update({
        where: { id: draft.id },
        data: {
          aiMeta: {
            ...meta,
            recovery: { by: userId, at: now.toISOString(), resolution: input.resolution },
          },
          ...(input.resolution === 'MARK_SENT'
            ? { direction: 'OUTBOUND_SENT' as const, sentMessageId: late }
            : {}),
        },
      })
    }
    return { ok: true }
  })
}
