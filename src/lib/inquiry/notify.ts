/**
 * 초안 없는 새 문의 Slack 알림 + 게시 적격성.
 * 초안이 있으면 알림은 createPendingAction 안의 notifyPendingAction 한 곳이 소유한다(계획 구현 메모 7).
 * 로그에는 사유 코드만 남긴다 — 본문·연락처 금지.
 */
import { prisma } from '@/lib/prisma'
import { buildAppUrl } from '@/lib/domain'
import { decryptBotToken } from '@/lib/slack/token-crypto'
import { postMessage } from '@/lib/slack/client'
import { escapeMrkdwn } from '@/lib/slack/mrkdwn'
import { decryptInquiryContact } from '@/lib/inquiry/pii'
import { getInquirySettings } from '@/lib/inquiry/categories'

export const NOTIFY_MAX_ATTEMPTS = 3
const BODY_PREVIEW_CHARS = 300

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

export type NoDraftResult = { ok: true } | { ok: false; reason: string }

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
export async function postInquiryChannelNote(
  spaceId: string,
  text: string
): Promise<NoDraftResult> {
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

export async function postInquiryNoDraft(conversationId: string): Promise<NoDraftResult> {
  try {
    const conv = await prisma.inquiryConversation.findUnique({
      where: { id: conversationId },
      select: {
        id: true,
        spaceId: true,
        status: true,
        source: true,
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
    if (conv.notifiedAt || conv.slackMessageTs) return { ok: false, reason: 'already_notified' }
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

    const installation = await prisma.slackInstallation.findUnique({
      where: { spaceId: conv.spaceId },
      select: { botToken: true, botTokenIv: true },
    })
    if (!installation) return { ok: false, reason: 'no_installation' }
    const channel = await findInquiryChannel(conv.spaceId)
    if (!channel) return { ok: false, reason: 'no_channel' }

    const { email } = decryptInquiryContact(conv)
    const { categories } = await getInquirySettings(conv.spaceId)
    const categoryLabel = categories.find((c) => c.key === conv.category)?.label ?? '미분류'
    const body = Array.from(inbound?.bodyText ?? '')
    const preview =
      body.slice(0, BODY_PREVIEW_CHARS).join('') + (body.length > BODY_PREVIEW_CHARS ? '…' : '')
    const blocks = [
      { type: 'header', text: { type: 'plain_text', text: '📩 새 문의', emoji: true } },
      {
        type: 'section',
        fields: [
          { type: 'mrkdwn', text: `*폼*\n${escapeMrkdwn(conv.form.name)}` },
          { type: 'mrkdwn', text: `*브랜드*\n${escapeMrkdwn(conv.brand?.name ?? '공통')}` },
          { type: 'mrkdwn', text: `*출처*\n${escapeMrkdwn(conv.source ?? '-')}` },
          { type: 'mrkdwn', text: `*분류*\n${escapeMrkdwn(categoryLabel)}` },
          { type: 'mrkdwn', text: `*수신자*\n${escapeMrkdwn(maskEmail(email))}` },
        ],
      },
      { type: 'section', text: { type: 'mrkdwn', text: escapeMrkdwn(preview) } },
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
      const saved = await prisma.inquiryConversation.updateMany({
        where: { id: conv.id, rawPurgedAt: null },
        data: { slackChannelId: res.channel, slackMessageTs: res.ts, notifiedAt: new Date() },
      })
      if (saved.count === 0) {
        await prisma.inquirySlackTombstone.upsert({
          where: { channelId_ts: { channelId: res.channel, ts: res.ts } },
          create: { spaceId: conv.spaceId, channelId: res.channel, ts: res.ts },
          update: {},
        })
        return { ok: false, reason: 'purged' }
      }
      return { ok: true }
    }
    return { ok: false, reason: 'post_failed' }
  } catch (err) {
    console.error('[inquiry-notify] 초안 없는 알림 실패', {
      name: err instanceof Error ? err.name : typeof err,
    })
    return { ok: false, reason: 'error' }
  }
}
