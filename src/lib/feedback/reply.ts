import 'server-only'
import { writeAuditLog } from '@/lib/admin/auth'
import { formatFrom, sendEmail } from '@/lib/email/send'
import {
  REPLY_MANUAL_FAIL_SENDING_MS,
  REPLY_RETRY_WINDOW_MS,
  REPLY_STALE_SENDING_MS,
  nextClosedAt,
  type replyInputSchema,
} from '@/lib/feedback/policy'
import { renderFeedbackReply } from '@/lib/feedback/reply-content'
import { prisma } from '@/lib/prisma'
import type { Prisma } from '@/generated/prisma/client'
import type { z } from 'zod'
import { CONTACT_EMAIL } from '@/lib/marketing/company'

// 계획: docs/superpowers/plans/2026-12-03-feedback-reply-email.md
// 흐름: claim(tx: 의견 행 잠금 + SENDING insert + 의도 감사) → 발송(tx 밖) → 결과 기록(tx: attempt 일치 조건 + 결과 감사).

type Tx = Prisma.TransactionClient
type ReplyRow = NonNullable<Awaited<ReturnType<typeof prisma.userFeedbackReply.findUnique>>>

export class ReplyError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

const normalize = (email: string) => email.trim().toLowerCase()
const replyToAddress = () =>
  process.env.FEEDBACK_REPLY_TO ?? CONTACT_EMAIL

/** 결과 불명으로 보는 행: UNKNOWN 이거나 staleMs 넘게 SENDING */
const pendingWhere = (
  now: Date,
  staleMs = REPLY_STALE_SENDING_MS
): Prisma.UserFeedbackReplyWhereInput => ({
  OR: [
    { status: 'UNKNOWN' },
    { status: 'SENDING', attemptAt: { lt: new Date(now.getTime() - staleMs) } },
  ],
})

const lockFeedback = (tx: Tx, id: string) =>
  tx.$queryRaw`SELECT id FROM "UserFeedback" WHERE id = ${id} FOR UPDATE`

/** SENT 확정(자동·수동) 시 「보낸 뒤 완료로 바꾸기」 적용. 이미 DONE/ON_HOLD 면 그대로. */
async function applyMarkDone(tx: Tx, feedbackId: string): Promise<boolean> {
  const f = await tx.userFeedback.findUnique({
    where: { id: feedbackId },
    select: { status: true, closedAt: true },
  })
  if (!f || f.status === 'DONE' || f.status === 'ON_HOLD') return false
  await tx.userFeedback.update({
    where: { id: feedbackId },
    data: { status: 'DONE', closedAt: nextClosedAt(f.status, 'DONE', f.closedAt, new Date()) },
  })
  return true
}

type Outcome = { status: 'SENT' | 'FAILED' | 'UNKNOWN'; errorCode: string | null }

/** 확실히 안 보내짐(FAILED)과 보내졌을 수도 있음(UNKNOWN)을 가른다. */
function classify(sent: boolean | Error): Outcome {
  if (sent === true) return { status: 'SENT', errorCode: null }
  if (sent === false) return { status: 'FAILED', errorCode: 'mail_disabled' }
  const code = /^resend (\d{3})$/.exec(sent.message)?.[1]
  if (code) {
    const n = Number(code)
    // 4xx 는 접수 전 거절. 409 는 같은 키·다른 본문이라 이미 접수됐을 수 있는 이상 신호
    return n >= 400 && n < 500 && n !== 409
      ? { status: 'FAILED', errorCode: `resend_${code}` }
      : { status: 'UNKNOWN', errorCode: `resend_${code}` }
  }
  return {
    status: 'UNKNOWN',
    errorCode: sent.name === 'TimeoutError' || sent.name === 'AbortError' ? 'timeout' : 'network',
  }
}

/** 발송 + 결과 기록. 늦게 끝난 이전 시도는 updateMany 0건이라 새 시도 결과를 덮지 못한다. */
async function deliver(actorId: string, reply: ReplyRow) {
  const feedback = await prisma.userFeedback.findUnique({
    where: { id: reply.feedbackId },
    select: { type: true, body: true, createdAt: true },
  })
  if (!feedback) throw new ReplyError('NOT_FOUND', 404, '의견을 찾을 수 없습니다')
  const { subject, html, text } = renderFeedbackReply({ body: reply.body, feedback })

  let outcome = await sendEmail({
    from: formatFrom('워크덱'),
    to: reply.toEmail,
    replyTo: reply.replyTo,
    subject,
    html,
    text,
    idempotencyKey: `feedback-reply/${reply.id}`,
  }).then(classify, (e) => classify(e instanceof Error ? e : new Error(String(e))))
  // 한 번이라도 결과 불명이었던 행(재시도)은 성공 외 결과면 UNKNOWN 유지 — FAILED 로 바뀌면 새 답변으로 중복 발송될 수 있다
  if (reply.attempt >= 2 && outcome.status === 'FAILED') outcome = { ...outcome, status: 'UNKNOWN' }

  return prisma.$transaction(async (tx) => {
    // markDone 이 운영자의 상태 수정(PATCH)과 겹쳐 덮어쓰지 않게 의견 행을 잠근다
    await lockFeedback(tx, reply.feedbackId)
    const res = await tx.userFeedbackReply.updateMany({
      where: { id: reply.id, status: 'SENDING', attempt: reply.attempt },
      data: {
        status: outcome.status,
        errorCode: outcome.errorCode,
        ...(outcome.status === 'SENT' && { sentAt: new Date() }),
      },
    })
    const current = await tx.userFeedbackReply.findUnique({ where: { id: reply.id } })
    if (res.count === 0) return current! // 이미 다른 시도가 결과를 냈다 — 기록하지 않는다
    const doneApplied =
      outcome.status === 'SENT' && reply.markDone
        ? await applyMarkDone(tx, reply.feedbackId)
        : false
    await writeAuditLog(
      actorId,
      'userFeedback.replyResult',
      'userFeedback',
      reply.feedbackId,
      { replyId: reply.id, attempt: reply.attempt, status: outcome.status, doneApplied },
      tx
    )
    return current!
  })
}

export async function sendReply(
  actorId: string,
  feedbackId: string,
  input: z.infer<typeof replyInputSchema>
) {
  const claimed = await prisma.$transaction(async (tx) => {
    await lockFeedback(tx, feedbackId)
    const f = await tx.userFeedback.findUnique({
      where: { id: feedbackId },
      select: { agentLabel: true, user: { select: { email: true } } },
    })
    if (!f) throw new ReplyError('NOT_FOUND', 404, '의견을 찾을 수 없습니다')
    if (f.agentLabel !== null || !f.user?.email)
      throw new ReplyError('NO_RECIPIENT', 400, '답변을 보낼 수신자가 없는 의견입니다')

    const existing = await tx.userFeedbackReply.findUnique({
      where: { clientKey: input.clientKey },
    })
    if (existing) {
      if (existing.feedbackId !== feedbackId)
        throw new ReplyError('CLIENT_KEY_CONFLICT', 409, '잘못된 요청입니다')
      return { reply: existing, send: false }
    }
    const pending = await tx.userFeedbackReply.findFirst({
      where: { feedbackId, status: { in: ['SENDING', 'UNKNOWN'] } },
      select: { id: true },
    })
    if (pending)
      throw new ReplyError(
        'REPLY_PENDING',
        409,
        '결과를 확인하지 못한 답변이 있습니다. 먼저 확인해 주세요'
      )
    const toEmail = normalize(f.user.email)
    if (toEmail !== normalize(input.expectedEmail))
      throw new ReplyError(
        'RECIPIENT_CHANGED',
        409,
        '받는 주소가 바뀌었습니다. 화면을 새로고침한 뒤 다시 확인해 주세요'
      )

    const reply = await tx.userFeedbackReply.create({
      data: {
        feedbackId,
        clientKey: input.clientKey,
        body: input.body,
        senderId: actorId,
        toEmail,
        replyTo: replyToAddress(),
        markDone: input.markDone,
      },
    })
    await writeAuditLog(
      actorId,
      'userFeedback.replySend',
      'userFeedback',
      feedbackId,
      { replyId: reply.id, attempt: reply.attempt },
      tx
    )
    return { reply, send: true }
  })
  return claimed.send ? deliver(actorId, claimed.reply) : claimed.reply
}

export async function resolveReply(
  actorId: string,
  feedbackId: string,
  replyId: string,
  action: 'retry' | 'markSent' | 'markFailed',
  attempt: number
) {
  const now = new Date()
  const claimed = await prisma.$transaction(async (tx) => {
    await lockFeedback(tx, feedbackId)
    const reply = await tx.userFeedbackReply.findFirst({ where: { id: replyId, feedbackId } })
    if (!reply) throw new ReplyError('NOT_FOUND', 404, '답변을 찾을 수 없습니다')
    const conflict = () =>
      new ReplyError('STALE_STATE', 409, '답변 상태가 바뀌었습니다. 새로고침해 주세요')
    const where = { id: replyId, attempt, ...pendingWhere(now) }

    if (action === 'retry') {
      if (now.getTime() - reply.createdAt.getTime() > REPLY_RETRY_WINDOW_MS)
        throw new ReplyError(
          'RETRY_EXPIRED',
          409,
          '재확인 가능 시간이 지났습니다. 발송 여부를 직접 확인해 처리해 주세요'
        )
      const f = await tx.userFeedback.findUnique({
        where: { id: feedbackId },
        select: { user: { select: { email: true } } },
      })
      if (!f?.user?.email || normalize(f.user.email) !== reply.toEmail)
        throw new ReplyError(
          'RECIPIENT_CHANGED',
          409,
          '받는 주소가 바뀌었습니다. 발송 여부를 직접 확인해 처리해 주세요'
        )
      const res = await tx.userFeedbackReply.updateMany({
        where,
        data: { status: 'SENDING', attempt: attempt + 1, attemptAt: now },
      })
      if (res.count === 0) throw conflict()
      await writeAuditLog(
        actorId,
        'userFeedback.replySend',
        'userFeedback',
        feedbackId,
        { replyId, attempt: attempt + 1 },
        tx
      )
      return {
        reply: { ...reply, status: 'SENDING' as const, attempt: attempt + 1, attemptAt: now },
        send: true,
      }
    }

    const sent = action === 'markSent'
    const res = await tx.userFeedbackReply.updateMany({
      // 안 보낸 것으로 처리는 발송 중 행이 10분 지나야 — 늦게 끝난 원래 시도가 보냈을 수 있다
      where: sent
        ? where
        : { id: replyId, attempt, ...pendingWhere(now, REPLY_MANUAL_FAIL_SENDING_MS) },
      data: sent
        ? { status: 'SENT', sentAt: now, errorCode: null }
        : { status: 'FAILED', errorCode: 'manual' },
    })
    if (res.count === 0) throw conflict()
    const doneApplied = sent && reply.markDone ? await applyMarkDone(tx, feedbackId) : false
    await writeAuditLog(
      actorId,
      'userFeedback.replyResolve',
      'userFeedback',
      feedbackId,
      { replyId, attempt, action, doneApplied },
      tx
    )
    return {
      reply: { ...reply, status: sent ? ('SENT' as const) : ('FAILED' as const) },
      send: false,
    }
  })
  return claimed.send ? deliver(actorId, claimed.reply) : claimed.reply
}
