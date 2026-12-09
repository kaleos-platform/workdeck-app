/**
 * 문의 답장 「워크덱 기본 발송」 — Resend(reply.workdeck.work). 로그·오류 메시지에 본문·이메일 원문을 넣지 않는다.
 *
 * 분류는 Gmail 경로와 같다: 요청 전 확정 실패 → InquirySendPreRequestError, 결과 불명 → 일반 Error(호출부가 UNKNOWN).
 * Gmail 과 달리 보낸편지함을 볼 수 없으므로, 결과 불명은 sweep(confirmWorkdeckSends)이 같은 키·같은 본문으로 다시 POST 해
 * (Resend Idempotency-Key: 이미 나갔으면 첫 성공 응답을 돌려주고 다시 보내지 않는다) 서버가 확정한다.
 */
import type { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { buildResendBody, formatFrom, sendEmailWithId, type SendEmailInput } from '@/lib/email/send'
import { decryptInquiryContact } from '@/lib/inquiry/pii'
import { InquirySendPreRequestError, isSingleAddress } from '@/lib/inquiry/gmail-send'
import { renderReplyMail, type ReplyMailContext } from '@/lib/inquiry/reply-mail'
import { sha256Hex } from '@/lib/inquiry/reply-rules'
import { recordReplySent } from '@/lib/inquiry/reply-sent'
import {
  WORKDECK_DAILY_LIMIT,
  workdeckFromAddress,
  workdeckResendApiKey,
} from '@/lib/inquiry/workdeck-config'
import { DELIVERY_TAG, alertOps, reconcileEvents } from '@/lib/inquiry/workdeck-events'

const DAY = 24 * 60 * 60 * 1000
const MIN = 60 * 1000
/** 자동 확정 시작(발송 직후 진행 중인 요청과 겹치지 않게)·포기 시각(Resend 멱등키 보존 24시간보다 짧게) */
export const CONFIRM_AFTER_MS = 2 * MIN
export const CONFIRM_GIVE_UP_MS = 23 * 60 * MIN
const CONFIRM_BATCH = 10

export const NO_WORKDECK_MESSAGE = '워크덱 기본 발송을 쓸 수 없습니다'
export const NO_REPLY_TO_MESSAGE = '회사·브랜드에 대표 이메일을 입력해 주세요'

export const deliveryKey = (messageId: string) => `inquiry-reply/${messageId}`

// ── 분류(순수 함수) ──────────────────────────────────────────────────

export type ResendFailClass = 'PRE_REQUEST' | 'CONFLICT' | 'UNKNOWN'

/** status null = 타임아웃·네트워크 오류. 4xx 는 메일이 안 나간 것이 확실하다(409·408·429 제외). */
export function classifyResendFailure(status: number | null, code: string | null): ResendFailClass {
  if (status === null) return 'UNKNOWN'
  if (status === 409) return code === 'invalid_idempotent_request' ? 'CONFLICT' : 'UNKNOWN'
  if (status === 408 || status === 429 || status >= 500) return 'UNKNOWN'
  if (status >= 400) return 'PRE_REQUEST'
  return 'UNKNOWN'
}

/** Resend 로 보낼 요청 — 발송과 자동 확정이 같은 입력에서 같은 값을 만든다 */
export function buildWorkdeckEmail(input: {
  fromAddress: string
  mail: ReplyMailContext
  fallbackName: string | null
  to: string
  bodyText: string
  messageId: string
}): SendEmailInput {
  const name = input.mail.identity.name || input.fallbackName || ''
  const rendered = renderReplyMail({ ...input.mail, body: input.bodyText })
  return {
    from: formatFrom(name, input.fromAddress),
    to: input.to,
    subject: name ? `[${name}] 문의하신 내용에 답변드립니다` : '문의하신 내용에 답변드립니다',
    html: rendered.html,
    text: rendered.text,
    replyTo: input.mail.identity.contactEmail ?? undefined,
    idempotencyKey: deliveryKey(input.messageId),
    tags: [{ ...DELIVERY_TAG }],
  }
}

const requestHash = (email: SendEmailInput) => sha256Hex(JSON.stringify(buildResendBody(email)))

// ── 발송 ─────────────────────────────────────────────────────────────

export interface WorkdeckSendInput {
  spaceId: string
  conversationId: string
  messageId: string
  actionId: string
  /** 승인 요청에 묶인 발신 주소 — 현재 env 와 같아야 한다 */
  fromAddress: string
  bodySha256?: string
  /** 승인 요청에 묶여 실행 때 다시 검증된 메일 컨텍스트(필수 — 기본 발송은 메일 틀이 필수) */
  mail: ReplyMailContext
}

const sourceSelect = {
  bodyText: true,
  conversation: {
    select: {
      replyCycle: true,
      rawPurgedAt: true,
      contactNameEnc: true,
      contactNameIv: true,
      contactEmailEnc: true,
      contactEmailIv: true,
      contactPhoneEnc: true,
      contactPhoneIv: true,
      sendState: true,
      sendLockActionId: true,
      brand: { select: { name: true } },
      space: { select: { name: true } },
    },
  },
} as const

type Failure = { message: string }

export async function sendInquiryReplyViaWorkdeck(
  input: WorkdeckSendInput
): Promise<{ sentMessageId: string }> {
  // ① 설정 — env 3종 + 허용 Space + 승인에 묶인 발신 주소와 일치
  const fromAddress = workdeckFromAddress(input.spaceId)
  if (!fromAddress || fromAddress !== input.fromAddress)
    throw new InquirySendPreRequestError(NO_WORKDECK_MESSAGE)

  // ② 본문·수신자 — Gmail 경로와 같은 검사
  const msg = await prisma.inquiryMessage.findFirst({
    where: {
      id: input.messageId,
      conversationId: input.conversationId,
      conversation: { spaceId: input.spaceId },
    },
    select: sourceSelect,
  })
  if (!msg) throw new InquirySendPreRequestError('답장 초안을 찾을 수 없습니다')
  if (input.bodySha256 && sha256Hex(msg.bodyText) !== input.bodySha256)
    throw new InquirySendPreRequestError('답장 본문이 승인 요청 이후 바뀌었습니다')
  if (msg.conversation.rawPurgedAt) throw new InquirySendPreRequestError('원문이 파기된 문의입니다')
  const recipient = decryptInquiryContact(msg.conversation).email
  if (!recipient) throw new InquirySendPreRequestError('수신자 정보가 없습니다')
  if (!isSingleAddress(recipient))
    throw new InquirySendPreRequestError('수신자 주소 형식이 올바르지 않습니다')

  // ③ 회신 주소
  const replyTo = input.mail.identity.contactEmail
  if (!replyTo || !isSingleAddress(replyTo))
    throw new InquirySendPreRequestError(NO_REPLY_TO_MESSAGE)

  // 렌더링은 트랜잭션·락 밖에서 — 실패하면 요청 전 실패
  let email: SendEmailInput
  try {
    email = buildWorkdeckEmail({
      fromAddress,
      mail: input.mail,
      fallbackName: msg.conversation.brand?.name || msg.conversation.space?.name || null,
      to: recipient,
      bodyText: msg.bodyText,
      messageId: input.messageId,
    })
  } catch {
    throw new InquirySendPreRequestError('메일 모양을 만들지 못해 발송하지 않았습니다')
  }
  const requestSha256 = requestHash(email)
  const key = deliveryKey(input.messageId)
  const snapshot = input.mail as unknown as Prisma.InputJsonValue

  // ④ 중지·한도 확인과 기록 — Space 단위 advisory lock 아래 한 트랜잭션
  const reserved = await prisma
    .$transaction(
      async (tx): Promise<{ id: string } | Failure> => {
        const now = new Date()
        await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${`inquiry-workdeck-send:${input.spaceId}`}))`
        const settings = await tx.inquirySettings.findUnique({
          where: { spaceId: input.spaceId },
          select: { workdeckSendSuspendedUntil: true },
        })
        if (settings?.workdeckSendSuspendedUntil && settings.workdeckSendSuspendedUntil > now)
          return {
            message:
              '반송·스팸 신고가 많아 워크덱 기본 발송이 잠시 멈췄습니다. Gmail을 연결하면 바로 보낼 수 있습니다',
          }
        // 확정 실패(FAILED)는 한도에서 뺀다 — 결과 불명(SENDING)은 포함
        const used = await tx.inquiryReplyDelivery.count({
          where: {
            spaceId: input.spaceId,
            createdAt: { gte: new Date(now.getTime() - DAY) },
            status: { not: 'FAILED' },
          },
        })
        if (used >= WORKDECK_DAILY_LIMIT)
          return {
            message: `하루 워크덱 기본 발송 한도(${WORKDECK_DAILY_LIMIT}통)에 도달했습니다. Gmail을 연결해 보내 주세요`,
          }
        const existing = await tx.inquiryReplyDelivery.findUnique({
          where: { idempotencyKey: key },
          select: { id: true, status: true },
        })
        if (!existing) {
          const row = await tx.inquiryReplyDelivery.create({
            data: {
              spaceId: input.spaceId,
              messageId: input.messageId,
              idempotencyKey: key,
              requestSha256,
              mailSnapshot: snapshot,
              status: 'SENDING',
            },
            select: { id: true },
          })
          return row
        }
        // 확정 실패 행만 조건부로 되돌려 재사용한다(설정을 고친 뒤 다시 보내기)
        const reuse =
          existing.status === 'FAILED'
            ? await tx.inquiryReplyDelivery.updateMany({
                where: { id: existing.id, status: 'FAILED' },
                data: {
                  status: 'SENDING',
                  requestSha256,
                  mailSnapshot: snapshot,
                  providerId: null,
                  createdAt: now,
                },
              })
            : { count: 0 }
        if (reuse.count !== 1) return { message: '이미 발송 중이거나 발송된 답장입니다' }
        return { id: existing.id }
      },
      { timeout: 15_000, maxWait: 10_000 }
    )
    .catch(() => {
      throw new InquirySendPreRequestError('발송을 시작하지 못했습니다')
    })
  if ('message' in reserved) throw new InquirySendPreRequestError(reserved.message)

  // ⑤ 발송 — 트랜잭션 밖
  const res = await sendEmailWithId(email, workdeckResendApiKey())
  if (res.ok) {
    await markSent(reserved.id, res.id)
    return { sentMessageId: res.id }
  }
  const cls = classifyResendFailure(res.status, res.code)
  console.error('[workdeck-send] Resend 거부', { status: res.status, code: res.code, cls })
  if (cls === 'UNKNOWN') throw new Error('워크덱 기본 발송 결과를 확인하지 못했습니다')
  // 확정 실패 — 행을 FAILED 로(한도에서 빠지고 같은 행을 다시 쓴다). 기록 실패여도 발송 안 됨은 확정이다.
  await prisma.inquiryReplyDelivery
    .updateMany({ where: { id: reserved.id, status: 'SENDING' }, data: { status: 'FAILED' } })
    .catch(() => undefined)
  if (cls === 'CONFLICT') {
    await alertOps(
      `문의 답장 워크덱 발송: 같은 멱등키에 다른 본문이 들어왔습니다(Space ${input.spaceId}, 키 ${key}). 설계상 생기면 안 되는 경우입니다.`
    )
    throw new InquirySendPreRequestError('발송 요청이 중복·충돌해 보내지 않았습니다')
  }
  throw new InquirySendPreRequestError(
    res.status === 422
      ? '발송 서비스가 메일 내용을 거부했습니다. 회신 주소와 수신자 형식을 확인해 주세요'
      : '발송 서비스가 요청을 거부해 보내지 않았습니다'
  )
}

/** 성공 기록 — providerId 저장 뒤 먼저 도착해 있던 웹훅 이벤트를 반영한다. 기록 실패는 흡수(sweep 재확인이 같은 id 를 돌려받는다) */
async function markSent(deliveryId: string, providerId: string) {
  try {
    await prisma.inquiryReplyDelivery.updateMany({
      where: { id: deliveryId, status: 'SENDING' },
      data: { status: 'SENT', providerId },
    })
    await reconcileEvents(providerId)
  } catch (err) {
    console.error('[workdeck-send] 발송 기록 실패', {
      name: err instanceof Error ? err.name : typeof err,
    })
  }
}

// ── 결과 불명 자동 확정(sweep) ───────────────────────────────────────

export type ConfirmSummary = {
  confirmed: number
  released: number
  gaveUp: number
  repaired: number
}

/**
 * SENDING 으로 남은 행을 확정한다.
 * - 23시간이 지났거나 메시지가 사라졌으면 FAILED_UNKNOWN + 운영 알림(더는 같은 키로 안전하게 확인할 수 없다)
 * - 2분 이상 지난 행은 같은 입력을 다시 그려 requestSha256 이 같을 때만 같은 키로 POST
 *   → 성공(이미 나갔거나 이번에 나감)이면 SENT + 성공 기록, 확정 실패면 FAILED + 대화 잠금 해제, 아직 불명이면 다음 sweep
 */
export async function confirmWorkdeckSends(now = new Date()): Promise<ConfirmSummary> {
  const out: ConfirmSummary = { confirmed: 0, released: 0, gaveUp: 0, repaired: 0 }
  const stale = await prisma.inquiryReplyDelivery.findMany({
    where: {
      status: 'SENDING',
      OR: [
        { createdAt: { lt: new Date(now.getTime() - CONFIRM_GIVE_UP_MS) } },
        { messageId: null, createdAt: { lt: new Date(now.getTime() - CONFIRM_AFTER_MS) } },
      ],
    },
    take: CONFIRM_BATCH,
    select: { id: true, spaceId: true },
  })
  for (const row of stale) await giveUp(row.id, row.spaceId, '시간 초과·메시지 없음', out)

  // 발송은 성공(SENT 이후)했는데 성공 기록만 못 남겨 대화가 UNKNOWN 으로 남은 건 — 성공 기록을 맞춘다(다시 보내지 않는다)
  const unrecorded = await prisma.inquiryReplyDelivery.findMany({
    where: {
      status: { in: ['SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED'] },
      providerId: { not: null },
      message: { conversation: { sendState: 'UNKNOWN' } },
    },
    take: CONFIRM_BATCH,
    select: { id: true, spaceId: true, messageId: true, providerId: true, mailSnapshot: true },
  })
  for (const row of unrecorded) {
    try {
      await repairOne(row, out)
    } catch (err) {
      console.error('[workdeck-confirm] 성공 기록 보정 실패', {
        name: err instanceof Error ? err.name : typeof err,
      })
    }
  }

  const rows = await prisma.inquiryReplyDelivery.findMany({
    where: {
      status: 'SENDING',
      messageId: { not: null },
      createdAt: {
        lt: new Date(now.getTime() - CONFIRM_AFTER_MS),
        gte: new Date(now.getTime() - CONFIRM_GIVE_UP_MS),
      },
    },
    orderBy: { createdAt: 'asc' },
    take: CONFIRM_BATCH,
    select: {
      id: true,
      spaceId: true,
      messageId: true,
      requestSha256: true,
      mailSnapshot: true,
    },
  })
  for (const row of rows) {
    try {
      await confirmOne(row, out)
    } catch (err) {
      console.error('[workdeck-confirm] 확정 실패', {
        name: err instanceof Error ? err.name : typeof err,
      })
    }
  }
  return out
}

async function repairOne(
  row: {
    spaceId: string
    messageId: string | null
    providerId: string | null
    mailSnapshot: unknown
  },
  out: ConfirmSummary
) {
  if (!row.messageId || !row.providerId) return
  const msg = await prisma.inquiryMessage.findFirst({
    where: { id: row.messageId, conversation: { spaceId: row.spaceId } },
    select: {
      conversationId: true,
      pendingActionId: true,
      conversation: { select: sourceSelect.conversation.select },
    },
  })
  // 대화가 이 action 에 잠겨 있을 때만(recordReplySent 도 같은 조건으로 조건부 갱신한다)
  if (!msg?.pendingActionId || msg.conversation.sendLockActionId !== msg.pendingActionId) return
  await recordReplySent({
    spaceId: row.spaceId,
    conversationId: msg.conversationId,
    messageId: row.messageId,
    actionId: msg.pendingActionId,
    replyCycle: msg.conversation.replyCycle,
    sentMessageId: row.providerId,
    mail: (row.mailSnapshot as ReplyMailContext | null) ?? undefined,
    via: 'workdeck',
  })
  out.repaired++
}

async function giveUp(id: string, spaceId: string, reason: string, out: ConfirmSummary) {
  const r = await prisma.inquiryReplyDelivery.updateMany({
    where: { id, status: 'SENDING' },
    data: { status: 'FAILED_UNKNOWN' },
  })
  if (r.count !== 1) return
  out.gaveUp++
  await alertOps(
    `문의 답장 워크덱 발송 결과를 확정하지 못했습니다(${reason}) — Space ${spaceId}, 발송 기록 ${id}. 수신 여부를 직접 확인해 주세요.`
  )
}

async function confirmOne(
  row: {
    id: string
    spaceId: string
    messageId: string | null
    requestSha256: string
    mailSnapshot: unknown
  },
  out: ConfirmSummary
) {
  if (!row.messageId) return
  const msg = await prisma.inquiryMessage.findFirst({
    where: { id: row.messageId, conversation: { spaceId: row.spaceId } },
    select: { ...sourceSelect, conversationId: true, pendingActionId: true },
  })
  const fromAddress = workdeckFromAddress(row.spaceId)
  const mail = row.mailSnapshot as ReplyMailContext | null
  if (!msg || !fromAddress || !mail || msg.conversation.rawPurgedAt) {
    // 다시 그릴 입력이 없거나 기능이 꺼졌다 — 안전하게 재확인할 수 없다(23시간 뒤 FAILED_UNKNOWN)
    return
  }
  // 대화가 이 action 에 계속 잠겨 있을 때만 다시 보낸다 — 풀렸거나 다른 action 이면 중복 발송 위험
  if (
    !msg.pendingActionId ||
    msg.conversation.sendLockActionId !== msg.pendingActionId ||
    !['SENDING', 'UNKNOWN'].includes(msg.conversation.sendState)
  ) {
    await giveUp(row.id, row.spaceId, '대화 잠금이 풀리거나 달라짐', out)
    return
  }
  const recipient = decryptInquiryContact(msg.conversation).email
  if (!recipient) return
  const email = buildWorkdeckEmail({
    fromAddress,
    mail,
    fallbackName: msg.conversation.brand?.name || msg.conversation.space?.name || null,
    to: recipient,
    bodyText: msg.bodyText,
    messageId: row.messageId,
  })
  // 같은 입력이 아니면 다시 보내지 않는다(Resend 가 409 로 거부하거나 다른 메일이 나간다)
  if (requestHash(email) !== row.requestSha256) {
    await giveUp(row.id, row.spaceId, '요청 본문이 달라짐', out)
    return
  }

  const res = await sendEmailWithId(email, workdeckResendApiKey())
  if (res.ok) {
    await markSent(row.id, res.id)
    if (msg.pendingActionId) {
      await recordReplySent({
        spaceId: row.spaceId,
        conversationId: msg.conversationId,
        messageId: row.messageId,
        actionId: msg.pendingActionId,
        replyCycle: msg.conversation.replyCycle,
        sentMessageId: res.id,
        mail,
        via: 'workdeck',
      })
    }
    out.confirmed++
    return
  }
  const cls = classifyResendFailure(res.status, res.code)
  if (cls === 'UNKNOWN') return // 다음 sweep 에서 다시
  // 확정 실패 — 안 나갔음이 확실하니 행을 FAILED 로, 대화 잠금을 풀어 다시 보낼 수 있게 한다
  const failed = await prisma.inquiryReplyDelivery.updateMany({
    where: { id: row.id, status: 'SENDING' },
    data: { status: 'FAILED' },
  })
  if (failed.count !== 1) return
  if (msg.pendingActionId) {
    await prisma.inquiryConversation.updateMany({
      where: {
        id: msg.conversationId,
        spaceId: row.spaceId,
        sendLockActionId: msg.pendingActionId,
        sendState: { in: ['SENDING', 'UNKNOWN'] },
      },
      data: { sendState: 'IDLE', sendLockActionId: null },
    })
  }
  if (cls === 'CONFLICT')
    await alertOps(
      `문의 답장 워크덱 재확인: 같은 멱등키에 다른 본문 충돌(Space ${row.spaceId}, 발송 기록 ${row.id}).`
    )
  out.released++
}
