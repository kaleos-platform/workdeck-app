/**
 * 문의 답장 발송 — Gmail users.messages.send(raw, 새 의존성 없이 fetch).
 * 로그·오류 메시지에 본문·이메일·전화·토큰 원문을 넣지 않는다.
 *
 * 오류 분류(계획 단계 3 메모 5): 요청 전 확정 실패(토큰 갱신 실패·Gmail 4xx)는 InquirySendPreRequestError,
 * 그 밖(5xx·타임아웃·네트워크·응답 해석 실패)은 일반 Error → 호출부가 UNKNOWN 으로 두고 자동 재발송하지 않는다.
 */
import { randomBytes } from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { decryptField } from '@/lib/crypto/field-crypto'
import { decryptInquiryContact } from '@/lib/inquiry/pii'
import { mailboxLockKey } from '@/lib/inquiry/gmail-config'
import { gmailClientForSpace } from '@/lib/inquiry/gmail-client'
import { postInquiryChannelNote } from '@/lib/inquiry/notify'
import { renderReplyMail, type ReplyMailContext } from '@/lib/inquiry/reply-mail'
import { sha256Hex } from '@/lib/inquiry/reply-rules'
import {
  GoogleOAuthError,
  refreshGoogleAccessToken,
} from '@/lib/agent/integrations/google-marketing'

/** 요청을 보내기 전에 확정된 실패(미연결·명확한 4xx 등) — 발송 게이트를 안전하게 되돌릴 수 있다. */
export class InquirySendPreRequestError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InquirySendPreRequestError'
  }
}

export interface InquirySendInput {
  spaceId: string
  conversationId: string
  messageId: string
  actionId: string
  /** 승인 요청에 묶인 발신 메일함 — 실행 시 이 값만 쓴다(대체 없음) */
  mailboxId: string | null
  /** 승인 요청에 묶인 본문 해시 — 있으면 발송 직전 다시 읽은 본문과 비교한다 */
  bodySha256?: string
  /**
   * 승인 요청에 묶여 실행 때 다시 검증된 메일 컨텍스트(머리·하단). 없으면(구버전 승인) 텍스트만 보낸다.
   * 검증 뒤 다시 읽지 않고 이 값 그대로 그린다.
   */
  mail?: ReplyMailContext
}

export const GMAIL_SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send'
const SEND_TIMEOUT_MS = 15_000
const TX_TIMEOUT_MS = 30_000
const SEND_DEADLINE_MARGIN_MS = 3_000

// ── MIME 조립(순수 함수) ─────────────────────────────────────────────

/** 주소 한 개만 허용 — 따옴표·꺾쇠·쉼표·세미콜론·공백 등이 들어 있으면 거부 */
const ADDRESS_RE = /^[^\s@"<>(),;:\\]+@[^\s@"<>(),;:\\]+$/
const HEADER_UNSAFE = /[\u0000-\u001f\u007f\u0085\u2028\u2029]/

/** 헤더 값에서 CR·LF·제어문자를 제거한다(헤더 주입 차단) */
export function stripHeaderControls(value: string): string {
  return Array.from(value)
    .filter((ch) => !HEADER_UNSAFE.test(ch))
    .join('')
    .trim()
}

export function isSingleAddress(value: string): boolean {
  return ADDRESS_RE.test(value) && !HEADER_UNSAFE.test(value)
}

/**
 * RFC 2047 encoded-word(UTF-8 B). 한 단어 75자 이내 — 원문 45바이트 단위로 자르되 문자 중간은 자르지 않는다.
 * 여러 단어는 CRLF+공백으로 접는다.
 */
export function encodeWords(text: string): string {
  const clean = stripHeaderControls(text)
  const words: string[] = []
  let chunk = ''
  let bytes = 0
  for (const ch of clean) {
    const n = Buffer.byteLength(ch, 'utf8')
    if (bytes + n > 45) {
      words.push(chunk)
      chunk = ''
      bytes = 0
    }
    chunk += ch
    bytes += n
  }
  if (chunk) words.push(chunk)
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, 'utf8').toString('base64')}?=`).join('\r\n ')
}

/** 본문 → CRLF 정규화 + base64 76자 줄바꿈 */
function encodeBody(text: string): string {
  const crlf = text.replace(/\r\n|\r|\n/g, '\r\n')
  const b64 = Buffer.from(crlf, 'utf8').toString('base64')
  return (b64.match(/.{1,76}/g) ?? []).join('\r\n')
}

/** Gmail raw(base64url) 한 통. html 이 있으면 multipart/alternative(텍스트 먼저). 주소가 한 개가 아니면 PreRequest. */
export function buildGmailRaw(input: {
  fromName: string | null
  fromAddress: string
  to: string
  subject: string
  bodyText: string
  html?: string
}): string {
  if (!isSingleAddress(input.fromAddress) || !isSingleAddress(input.to)) {
    throw new InquirySendPreRequestError('수신자 또는 발신 주소 형식이 올바르지 않습니다')
  }
  const name = input.fromName ? stripHeaderControls(input.fromName) : ''
  const from = name ? `${encodeWords(name)} <${input.fromAddress}>` : `<${input.fromAddress}>`
  const boundary = `wd_${randomBytes(16).toString('hex')}`
  const headers = [
    `From: ${from}`,
    `To: ${input.to}`,
    `Subject: ${encodeWords(input.subject)}`,
    'MIME-Version: 1.0',
    input.html === undefined
      ? 'Content-Type: text/plain; charset=UTF-8'
      : `Content-Type: multipart/alternative; boundary="${boundary}"`,
    ...(input.html === undefined ? ['Content-Transfer-Encoding: base64'] : []),
  ]
  const part = (type: string, text: string) =>
    `--${boundary}\r\nContent-Type: ${type}; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${encodeBody(text)}\r\n`
  const body =
    input.html === undefined
      ? `${encodeBody(input.bodyText)}\r\n`
      : `${part('text/plain', input.bodyText)}${part('text/html', input.html)}--${boundary}--\r\n`
  const message = `${headers.join('\r\n')}\r\n\r\n${body}`
  return Buffer.from(message, 'utf8').toString('base64url')
}

// ── 오류 분류(순수 함수) ─────────────────────────────────────────────

export interface GmailSendClass {
  outcome: 'ACCEPTED' | 'PRE_REQUEST' | 'UNKNOWN'
  /** 메일함을 REAUTH_REQUIRED 로 바꿀 인증 문제가 확인됐는가 */
  reauth: boolean
  /** lastError 에 남기는 사유 코드(원문 메시지 아님) */
  reason: string
  /** 사람 문구 */
  message: string
}

const REAUTH_REASONS = new Set([
  'autherror',
  'insufficientpermissions',
  'access_token_scope_insufficient',
])

function reasonsOf(body: unknown): string[] {
  const err = (body as { error?: unknown } | null)?.error
  if (!err || typeof err !== 'object') return []
  const e = err as { errors?: unknown; details?: unknown; status?: unknown }
  const out: string[] = []
  for (const list of [e.errors, e.details]) {
    if (!Array.isArray(list)) continue
    for (const item of list) {
      const r = (item as { reason?: unknown } | null)?.reason
      if (typeof r === 'string') out.push(r)
    }
  }
  if (typeof e.status === 'string') out.push(e.status)
  return out
}

const safeReason = (r: string | undefined, fallback: string) =>
  r && /^[A-Za-z0-9_]{1,60}$/.test(r) ? r : fallback

/** status null = 타임아웃·네트워크 오류. body 는 파싱된 JSON(없으면 null). */
export function classifyGmailSendError(status: number | null, body: unknown): GmailSendClass {
  if (status === null) {
    return {
      outcome: 'UNKNOWN',
      reauth: false,
      reason: 'timeout_or_network',
      message: '발송 결과를 확인하지 못했습니다',
    }
  }
  if (status >= 200 && status < 300) {
    return { outcome: 'ACCEPTED', reauth: false, reason: '', message: '' }
  }
  if (status >= 500 || status < 200 || (status >= 300 && status < 400)) {
    return {
      outcome: 'UNKNOWN',
      reauth: false,
      reason: `http_${status}`,
      message: 'Gmail 응답 오류로 발송 결과를 확인하지 못했습니다',
    }
  }
  const reasons = reasonsOf(body)
  if (status === 401) {
    return {
      outcome: 'PRE_REQUEST',
      reauth: true,
      reason: 'unauthorized',
      message: 'Gmail 인증이 만료되었습니다. 메일함을 다시 연결해 주세요',
    }
  }
  if (status === 403) {
    if (reasons.some((r) => REAUTH_REASONS.has(r.toLowerCase()))) {
      return {
        outcome: 'PRE_REQUEST',
        reauth: true,
        reason: safeReason(reasons[0], 'forbidden'),
        message: 'Gmail 권한이 없습니다. 메일함을 다시 연결해 주세요',
      }
    }
    return {
      outcome: 'PRE_REQUEST',
      reauth: false,
      reason: safeReason(reasons[0], 'forbidden'),
      message:
        'Gmail이 발송을 거부했습니다(한도 초과 또는 도메인 정책). 잠시 뒤 다시 시도해 주세요',
    }
  }
  if (status === 429) {
    return {
      outcome: 'PRE_REQUEST',
      reauth: false,
      reason: 'rate_limited',
      message: 'Gmail 발송 한도에 도달했습니다. 잠시 뒤 다시 시도해 주세요',
    }
  }
  if (status === 400) {
    return {
      outcome: 'PRE_REQUEST',
      reauth: false,
      reason: 'bad_request',
      message: 'Gmail이 요청을 거부해 발송되지 않았습니다',
    }
  }
  // 그 밖의 4xx(408·409·499 등)는 접수 여부를 알 수 없다 — 이중 발송보다 결과 불명 쪽이 안전하다
  return {
    outcome: 'UNKNOWN',
    reauth: false,
    reason: `http_${status}`,
    message: 'Gmail 응답으로 발송 결과를 확인하지 못했습니다',
  }
}

// ── 발신 주소(send-as) 확인 ──────────────────────────────────────────

export const GMAIL_SENDAS_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/settings/sendAs'

export type SendAsEntry = {
  sendAsEmail?: unknown
  isPrimary?: unknown
  verificationStatus?: unknown
  signature?: unknown
}
type MailboxToken = {
  refreshTokenEnc: string
  refreshTokenIv: string
  issuedClientId: string | null
}

/** 메일함 토큰으로 Gmail send-as 목록을 읽는다 — 확인(checkSendAsAddress)·서명 불러오기가 같이 쓴다. */
async function fetchSendAsList(
  spaceId: string,
  mailbox: MailboxToken
): Promise<{ status: 'ok'; list: SendAsEntry[] } | { status: 'reconnect' | 'error' }> {
  const client = await gmailClientForSpace(spaceId)
  if (!client) return { status: 'error' }
  if (mailbox.issuedClientId !== client.clientId) return { status: 'reconnect' }
  try {
    const accessToken = await refreshGoogleAccessToken({
      clientId: client.clientId,
      clientSecret: client.clientSecret,
      refreshToken: decryptField('space-secret', mailbox.refreshTokenEnc, mailbox.refreshTokenIv),
    })
    const res = await fetch(GMAIL_SENDAS_URL, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    })
    if (res.status === 401 || res.status === 403) return { status: 'reconnect' }
    if (!res.ok) return { status: 'error' }
    const body = (await res.json().catch(() => null)) as { sendAs?: SendAsEntry[] } | null
    return { status: 'ok', list: Array.isArray(body?.sendAs) ? body.sendAs : [] }
  } catch (err) {
    return {
      status:
        err instanceof GoogleOAuthError && err.code === 'invalid_grant' ? 'reconnect' : 'error',
    }
  }
}

const findSendAs = (list: SendAsEntry[], address: string) =>
  list.find(
    (a) =>
      typeof a.sendAsEmail === 'string' && a.sendAsEmail.toLowerCase() === address.toLowerCase()
  )

export type SendAsCheck = 'ok' | 'not_found' | 'reconnect' | 'error'

/**
 * 메일함 토큰으로 Gmail send-as 목록을 읽어 address 가 쓸 수 있는 발신 주소인지 확인한다(저장 시점 1회).
 * 기본 주소이거나 verificationStatus 가 accepted 일 때만 ok. 권한 부족·토큰 문제는 reconnect.
 */
export async function checkSendAsAddress(
  spaceId: string,
  mailbox: MailboxToken,
  address: string
): Promise<SendAsCheck> {
  const r = await fetchSendAsList(spaceId, mailbox)
  if (r.status !== 'ok') return r.status
  const hit = findSendAs(r.list, address)
  if (!hit) return 'not_found'
  return hit.isPrimary === true || hit.verificationStatus === 'accepted' ? 'ok' : 'not_found'
}

export type GmailSignatureResult =
  | { status: 'ok'; html: string }
  | { status: 'no_signature' | 'reconnect' | 'error' }

/** 발신 주소(sendAsAddress ?? emailAddress)에 해당하는 Gmail 서명(HTML)을 읽는다. 저장하지 않는다. */
export async function fetchGmailSignature(
  spaceId: string,
  mailbox: MailboxToken,
  address: string
): Promise<GmailSignatureResult> {
  const r = await fetchSendAsList(spaceId, mailbox)
  if (r.status !== 'ok') return { status: r.status }
  const sig = findSendAs(r.list, address)?.signature
  return typeof sig === 'string' && sig.trim()
    ? { status: 'ok', html: sig }
    : { status: 'no_signature' }
}

// ── 발송 ─────────────────────────────────────────────────────────────

type TxResult =
  | { kind: 'sent'; sentMessageId: string; clearError: boolean }
  | {
      kind: 'fail'
      message: string
      reason: string | null
      reauth: boolean
      mailbox: { id: string; emailAddress: string; updatedAt: Date } | null
    }

const failEarly = (message: string): TxResult => ({
  kind: 'fail',
  message,
  reason: null,
  reauth: false,
  mailbox: null,
})

export async function sendInquiryReply(
  input: InquirySendInput
): Promise<{ sentMessageId: string }> {
  if (!input.mailboxId) throw new InquirySendPreRequestError('발신 메일함이 연결되지 않았습니다')
  const mailboxId = input.mailboxId

  const msg = await prisma.inquiryMessage.findFirst({
    where: {
      id: input.messageId,
      conversationId: input.conversationId,
      conversation: { spaceId: input.spaceId },
    },
    select: {
      bodyText: true,
      conversation: {
        select: {
          rawPurgedAt: true,
          contactNameEnc: true,
          contactNameIv: true,
          contactEmailEnc: true,
          contactEmailIv: true,
          contactPhoneEnc: true,
          contactPhoneIv: true,
          brand: { select: { name: true } },
          space: { select: { name: true } },
        },
      },
    },
  })
  if (!msg) throw new InquirySendPreRequestError('답장 초안을 찾을 수 없습니다')
  if (input.bodySha256 && sha256Hex(msg.bodyText) !== input.bodySha256)
    throw new InquirySendPreRequestError('답장 본문이 승인 요청 이후 바뀌었습니다')
  if (msg.conversation.rawPurgedAt) throw new InquirySendPreRequestError('원문이 파기된 문의입니다')
  const recipient = decryptInquiryContact(msg.conversation).email
  if (!recipient) throw new InquirySendPreRequestError('수신자 정보가 없습니다')
  if (!isSingleAddress(recipient))
    throw new InquirySendPreRequestError('수신자 주소 형식이 올바르지 않습니다')
  // 보낸 사람 이름·제목 머리 — 브랜드가 없으면(공통) 작업 공간 이름. 둘 다 없으면 주소만 보인다.
  const brandName =
    input.mail?.identity.name ||
    msg.conversation.brand?.name ||
    msg.conversation.space?.name ||
    null

  // 메일 틀 렌더링 — 트랜잭션·락 밖에서 먼저 한다. 실패하면 요청 전 실패(잘못된 메일이 나가지 않는다).
  let rendered: { html: string; text: string } | null = null
  if (input.mail) {
    try {
      rendered = renderReplyMail({ ...input.mail, body: msg.bodyText })
    } catch {
      throw new InquirySendPreRequestError('메일 모양을 만들지 못해 발송하지 않았습니다')
    }
  }

  let attempted = false // Gmail 요청을 실제로 시작했는가 — 이 뒤의 오류는 모두 결과 불명
  let result: TxResult
  try {
    result = await prisma.$transaction(
      async (tx): Promise<TxResult> => {
        const txStart = Date.now()
        // 삭제(exclusive)와 직렬화 — 발송 중엔 삭제가 기다리고, 삭제 뒤엔 행이 없어 실패한다
        await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock_shared(hashtext(${mailboxLockKey(mailboxId)}))`
        const mailbox = await tx.inquiryMailbox.findFirst({
          where: { id: mailboxId, spaceId: input.spaceId },
          select: {
            id: true,
            emailAddress: true,
            sendAsAddress: true,
            status: true,
            lastError: true,
            updatedAt: true,
            refreshTokenEnc: true,
            refreshTokenIv: true,
            issuedClientId: true,
          },
        })
        if (!mailbox) return failEarly('발신 메일함이 삭제되었습니다')
        if (mailbox.status !== 'ACTIVE') return failEarly('발신 메일함을 다시 연결해야 합니다')
        const mb = {
          id: mailbox.id,
          emailAddress: mailbox.emailAddress,
          updatedAt: mailbox.updatedAt,
        }

        // 현재 Space 클라이언트 — 없으면 발송 불가. 토큰을 발급한 클라이언트와 다르면 그 토큰으로는 갱신할 수 없다.
        const client = await gmailClientForSpace(input.spaceId, tx)
        if (!client) return failEarly('Google 연동 정보(Client ID·Secret)가 설정되지 않았습니다')
        if (mailbox.issuedClientId !== client.clientId) {
          return {
            kind: 'fail',
            message: 'Google 연동 정보가 바뀌었습니다. 메일함을 다시 연결해 주세요',
            reason: 'client_changed',
            reauth: true,
            mailbox: mb,
          }
        }

        let accessToken: string
        try {
          accessToken = await refreshGoogleAccessToken({
            clientId: client.clientId,
            clientSecret: client.clientSecret,
            refreshToken: decryptField(
              'space-secret',
              mailbox.refreshTokenEnc,
              mailbox.refreshTokenIv
            ),
          })
        } catch (err) {
          const code = err instanceof GoogleOAuthError ? err.code : 'refresh_failed'
          const reauth = code === 'invalid_grant'
          // 클라이언트 정보(ID·Secret) 문제 — 메일함 상태는 유지하고 설정 확인을 안내한다
          const badClient = code === 'invalid_client' || code === 'unauthorized_client'
          return {
            kind: 'fail',
            message: reauth
              ? 'Gmail 인증이 만료되었습니다. 메일함을 다시 연결해 주세요'
              : badClient
                ? 'Google 연동 정보(Client ID·Secret)를 확인해 주세요'
                : 'Gmail 인증 갱신에 실패해 발송하지 않았습니다',
            reason: badClient ? 'invalid_client' : safeReason(code, 'refresh_failed'),
            reauth,
            mailbox: mb,
          }
        }

        const raw = buildGmailRaw({
          fromName: brandName,
          fromAddress: mailbox.sendAsAddress ?? mailbox.emailAddress,
          to: recipient,
          subject: brandName
            ? `[${brandName}] 문의하신 내용에 답변드립니다`
            : '문의하신 내용에 답변드립니다',
          bodyText: rendered?.text ?? msg.bodyText,
          ...(rendered ? { html: rendered.html } : {}),
        })

        // 트랜잭션 시간 초과 뒤에도 콜백은 계속 돈다 — 발송 요청 전에
        // ① 남은 시간이 발송 타임아웃보다 넉넉한지 ② 트랜잭션이 아직 살아 있는지 확인한다(닫혔으면 여기서 throw → 요청 전 실패).
        if (Date.now() - txStart > TX_TIMEOUT_MS - SEND_TIMEOUT_MS - SEND_DEADLINE_MARGIN_MS) {
          return failEarly('발송 준비가 오래 걸려 중단했습니다. 잠시 뒤 다시 시도해 주세요')
        }
        await tx.$queryRaw`SELECT 1`
        attempted = true
        let status: number | null = null
        let body: unknown = null
        try {
          const res = await fetch(GMAIL_SEND_URL, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ raw }),
            signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
          })
          status = res.status
          body = await res.json().catch(() => null)
        } catch {
          status = null // 원 오류 메시지는 버린다
        }
        const cls = classifyGmailSendError(status, body)
        if (cls.outcome === 'ACCEPTED') {
          const id = (body as { id?: unknown } | null)?.id
          if (typeof id !== 'string' || !id) throw new Error('Gmail 응답을 해석하지 못했습니다')
          return { kind: 'sent', sentMessageId: id, clearError: mailbox.lastError !== null }
        }
        if (cls.outcome === 'UNKNOWN') throw new Error(cls.message)
        return {
          kind: 'fail',
          message: cls.message,
          reason: cls.reason,
          reauth: cls.reauth,
          mailbox: mb,
        }
      },
      { timeout: TX_TIMEOUT_MS, maxWait: 10_000 }
    )
  } catch (err) {
    if (err instanceof InquirySendPreRequestError) throw err
    if (!attempted) throw new InquirySendPreRequestError('발송을 시작하지 못했습니다')
    throw err // 요청 시작 뒤의 모든 오류 = 결과 불명(UNKNOWN)
  }

  if (result.kind === 'sent') {
    if (result.clearError) {
      await prisma.inquiryMailbox
        .updateMany({ where: { id: mailboxId, status: 'ACTIVE' }, data: { lastError: null } })
        .catch(() => undefined)
    }
    return { sentMessageId: result.sentMessageId }
  }

  if (result.mailbox) {
    if (result.reauth) {
      // 인증 문제가 확인될 때만, 조건부 1회 전환 — 전환에 성공한 쪽만 Slack 에 알린다.
      // 기록 실패(DB 오류)여도 발송 안 됨은 확정이므로 아래 PreRequest 를 그대로 던진다(UNKNOWN 으로 잠그지 않음).
      const flipped = await prisma.inquiryMailbox
        .updateMany({
          where: { id: result.mailbox.id, status: 'ACTIVE', updatedAt: result.mailbox.updatedAt },
          data: { status: 'REAUTH_REQUIRED', lastError: result.reason },
        })
        .catch(() => ({ count: 0 }))
      if (flipped.count === 1) {
        await postInquiryChannelNote(
          input.spaceId,
          `Gmail 다시 연결 필요 — ${result.mailbox.emailAddress}`
        ).catch(() => undefined)
      }
    } else if (result.reason) {
      await prisma.inquiryMailbox
        .updateMany({ where: { id: result.mailbox.id }, data: { lastError: result.reason } })
        .catch(() => undefined)
    }
  }
  throw new InquirySendPreRequestError(result.message)
}
