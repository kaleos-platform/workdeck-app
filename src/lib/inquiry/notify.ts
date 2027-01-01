/**
 * 「새 문의」 Slack 알림(루트 메시지) + 게시 적격성.
 * 초안 승인 카드는 createPendingAction 안의 notifyPendingAction 이 보내며, 루트의 스레드로 달린다(inquiryThreadOf).
 * conv.slackMessageTs = 루트 게시됨, conv.notifiedAt = 마지막 알림(초안 있으면 카드, 없으면 루트) 나감.
 * 로그에는 사유 코드만 남긴다 — 본문·연락처 금지.
 */
import { prisma } from '@/lib/prisma'
import { buildAppUrl } from '@/lib/domain'
import { decryptBotToken } from '@/lib/slack/token-crypto'
import { postMessage } from '@/lib/slack/client'
import { escapeMrkdwn } from '@/lib/slack/mrkdwn'
import { decryptInquiryContact, decryptInquiryCustomerContext } from '@/lib/inquiry/pii'
import { getInquirySettings } from '@/lib/inquiry/categories'
import { maskSensitive } from '@/lib/billing/card-fail-message'

export const NOTIFY_MAX_ATTEMPTS = 3
const BODY_PREVIEW_CHARS = 1500
/** Slack section text 한도 3000자 — 이스케이프로 늘어난 길이까지 지킨다(말줄임 1자 포함) */
const SECTION_TEXT_MAX = 3000
const FIELD_CHARS = 200

/** 최초 게시·재시도 공용: 스팸 의심과 폼 시간 상한 초과분은 알리지 않는다(AI 쿼터 초과는 적격). */
export function isNotifyEligible(conv: { status: string }, inboundAiMeta: unknown): boolean {
  if (conv.status === 'SPAM_SUSPECTED') return false
  const skipped = (inboundAiMeta as { aiSkipped?: unknown } | null)?.aiSkipped
  return skipped !== 'form_hourly_cap'
}

/** `kim@gmail.com` → `k***@gmail.com` */
export function maskEmail(email: string | null): string {
  if (!email) return '(없음)'
  const at = email.indexOf('@')
  if (at < 1) return '***'
  return `${Array.from(email)[0]}***${email.slice(at)}`
}

export type NotifyResult = { ok: true } | { ok: false; reason: string }

/** 문의 Slack 채널 — kind inquiry → approvals 순 */
async function findInquiryChannel(spaceId: string) {
  const find = (kind: string) =>
    prisma.spaceSlackChannel.findFirst({
      where: { spaceId, kind },
      orderBy: { createdAt: 'desc' },
      select: { channelId: true },
    })
  return (await find('inquiry')) ?? (await find('approvals'))
}

/** 문의 채널에 한 줄 운영 알림(예: Gmail 다시 연결 필요). 실패해도 던지지 않고 사유만 돌려준다. */
export async function postInquiryChannelNote(spaceId: string, text: string): Promise<NotifyResult> {
  try {
    const installation = await prisma.slackInstallation.findUnique({
      where: { spaceId },
      select: { botToken: true, botTokenIv: true },
    })
    if (!installation) return { ok: false, reason: 'no_installation' }
    const channel = await findInquiryChannel(spaceId)
    if (!channel) return { ok: false, reason: 'no_channel' }
    const token = decryptBotToken(installation.botToken, installation.botTokenIv)
    const res = await postMessage(token, { channel: channel.channelId, text: escapeMrkdwn(text) })
    return res.ok ? { ok: true } : { ok: false, reason: 'post_failed' }
  } catch {
    return { ok: false, reason: 'error' }
  }
}

/** 승인 카드를 달 루트 메시지 좌표. 파기됐거나 루트가 없으면 null */
export async function inquiryThreadOf(
  conversationId: string,
  spaceId: string
): Promise<{ channelId: string; ts: string } | null> {
  const conv = await prisma.inquiryConversation.findUnique({
    where: { id: conversationId },
    select: { spaceId: true, rawPurgedAt: true, slackChannelId: true, slackMessageTs: true },
  })
  if (!conv || conv.spaceId !== spaceId || conv.rawPurgedAt) return null
  if (!conv.slackChannelId || !conv.slackMessageTs) return null
  return { channelId: conv.slackChannelId, ts: conv.slackMessageTs }
}

/** 고객이 쓴 짧은 값 — 가림 → 자르기 → 이스케이프 */
const fieldText = (value: string) =>
  escapeMrkdwn(Array.from(maskSensitive(value)).slice(0, FIELD_CHARS).join(''))

/** 원문 미리보기 — 가림 → 1,500자 → 이스케이프(늘어나도 section 한도 안) */
function bodyPreview(text: string): string {
  const chars = Array.from(maskSensitive(text))
  let out = ''
  let used = 0
  for (const ch of chars.slice(0, BODY_PREVIEW_CHARS)) {
    const escaped = escapeMrkdwn(ch)
    if (out.length + escaped.length >= SECTION_TEXT_MAX) break
    out += escaped
    used++
  }
  return used < chars.length ? `${out}…` : out
}

/**
 * 「💬 새 문의」 게시.
 * final=false: 초안 경로의 루트 — 시도권(notifyAttempts)·notifiedAt 을 건드리지 않는다(카드 몫).
 * final=true: 이 메시지가 마지막 알림 — 시도권을 선점하고 notifiedAt 을 채운다. 루트가 이미 있으면 notifiedAt 만.
 */
export async function postInquiryNew(
  conversationId: string,
  { final }: { final: boolean }
): Promise<NotifyResult> {
  try {
    const conv = await prisma.inquiryConversation.findUnique({
      where: { id: conversationId },
      select: {
        id: true,
        spaceId: true,
        status: true,
        category: true,
        notifyAttempts: true,
        notifiedAt: true,
        slackMessageTs: true,
        rawPurgedAt: true,
        contactNameEnc: true,
        contactNameIv: true,
        contactEmailEnc: true,
        contactEmailIv: true,
        contactPhoneEnc: true,
        contactPhoneIv: true,
        customerContextEnc: true,
        customerContextIv: true,
        form: { select: { name: true } },
        brand: { select: { name: true } },
        messages: {
          where: { direction: 'INBOUND' },
          orderBy: { createdAt: 'asc' },
          take: 1,
          select: { bodyText: true, aiMeta: true },
        },
      },
    })
    if (!conv) return { ok: false, reason: 'not_found' }
    if (conv.rawPurgedAt) return { ok: false, reason: 'purged' }
    const inbound = conv.messages[0]
    if (!isNotifyEligible(conv, inbound?.aiMeta)) return { ok: false, reason: 'not_eligible' }
    if (conv.notifiedAt) return { ok: false, reason: 'already_notified' }
    if (conv.slackMessageTs) {
      if (!final) return { ok: false, reason: 'already_notified' }
      await prisma.inquiryConversation.updateMany({
        where: { id: conv.id, notifiedAt: null },
        data: { notifiedAt: new Date() },
      })
      return { ok: true }
    }

    if (final) {
      if (conv.notifyAttempts >= NOTIFY_MAX_ATTEMPTS) return { ok: false, reason: 'max_attempts' }
      // 시도권 선점 — after·cron 동시 실행을 1건으로 줄인다
      const claim = await prisma.inquiryConversation.updateMany({
        where: {
          id: conv.id,
          notifyAttempts: conv.notifyAttempts,
          notifiedAt: null,
          slackMessageTs: null,
        },
        data: { notifyAttempts: conv.notifyAttempts + 1 },
      })
      if (claim.count !== 1) return { ok: false, reason: 'claimed_elsewhere' }
    }

    const installation = await prisma.slackInstallation.findUnique({
      where: { spaceId: conv.spaceId },
      select: { botToken: true, botTokenIv: true },
    })
    if (!installation) return { ok: false, reason: 'no_installation' }
    const channel = await findInquiryChannel(conv.spaceId)
    if (!channel) return { ok: false, reason: 'no_channel' }

    const { name, email } = decryptInquiryContact(conv)
    const customer = decryptInquiryCustomerContext(conv) // accountId·uid 는 Slack 에 내보내지 않는다
    const { categories } = await getInquirySettings(conv.spaceId)
    const categoryLabel = categories.find((c) => c.key === conv.category)?.label ?? '미분류'
    const field = (title: string, value: string) => ({
      type: 'mrkdwn',
      text: `*${title}*\n${value}`,
    })
    const blocks = [
      { type: 'header', text: { type: 'plain_text', text: '💬 새 문의', emoji: true } },
      {
        type: 'section',
        fields: [
          field('보낸 사람', `${fieldText(name ?? '(없음)')} · ${escapeMrkdwn(maskEmail(email))}`),
          ...(customer?.account ? [field('계정', fieldText(customer.account))] : []),
          ...(customer?.page ? [field('화면', fieldText(customer.page))] : []),
          field(
            '폼 · 브랜드 · 분류',
            escapeMrkdwn(`${conv.form.name} · ${conv.brand?.name ?? '공통'} · ${categoryLabel}`)
          ),
        ],
      },
      { type: 'divider' },
      {
        type: 'section',
        text: { type: 'mrkdwn', text: bodyPreview(inbound?.bodyText ?? '') },
      },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            text: { type: 'plain_text', text: '웹에서 보기', emoji: true },
            action_id: 'inquiry_open_web',
            url: buildAppUrl(`/d/inquiry/c/${conv.id}`),
          },
        ],
      },
    ]
    const token = decryptBotToken(installation.botToken, installation.botTokenIv)
    const res = await postMessage(token, {
      channel: channel.channelId,
      text: '새 문의가 접수되었습니다',
      blocks,
    })
    if (res.ok && typeof res.ts === 'string' && typeof res.channel === 'string') {
      // 게시 사이에 파기·삭제됐으면 좌표를 대화에 둘 수 없다 — 지울 목록(tombstone)에 바로 넣는다
      // 다른 실행이 먼저 루트를 저장했어도 0건 — 방금 올린 중복 메시지를 지울 목록에 넣는다
      const saved = await prisma.inquiryConversation.updateMany({
        where: { id: conv.id, rawPurgedAt: null, slackMessageTs: null },
        data: {
          slackChannelId: res.channel,
          slackMessageTs: res.ts,
          ...(final ? { notifiedAt: new Date() } : {}),
        },
      })
      if (saved.count === 0) {
        await prisma.inquirySlackTombstone.upsert({
          where: { channelId_ts: { channelId: res.channel, ts: res.ts } },
          create: { spaceId: conv.spaceId, channelId: res.channel, ts: res.ts },
          update: {},
        })
        const cur = await prisma.inquiryConversation.findUnique({
          where: { id: conv.id },
          select: { rawPurgedAt: true },
        })
        return { ok: false, reason: !cur || cur.rawPurgedAt ? 'purged' : 'duplicate' }
      }
      return { ok: true }
    }
    return { ok: false, reason: 'post_failed' }
  } catch (err) {
    console.error('[inquiry-notify] 새 문의 알림 실패', {
      name: err instanceof Error ? err.name : typeof err,
    })
    return { ok: false, reason: 'error' }
  }
}
