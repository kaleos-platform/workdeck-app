/**
 * 승인 대기 액션이 생성되면 해당 Space의 Slack 승인 채널로 Block Kit 알림을 보낸다.
 *
 * 규약(중요):
 *  - 모든 실패는 try/catch로 삼켜 console.error만 남긴다. 알림 실패가 절대 액션 생성을
 *    막지 않는다(createPendingAction이 이 함수를 await하므로 client.ts의 타임아웃과 함께
 *    동작해 무한 대기도 방지된다).
 *  - registry/create/execute를 import하지 않는다(순환 import 방지). 필요한 값은 전부
 *    AgentPendingAction 행에 있다.
 */
import { prisma } from '@/lib/prisma'
import { buildAppUrl } from '@/lib/domain'
import { decryptBotToken } from './token-crypto'
import { postMessage } from './client'
import { describeActors } from '@/lib/agent/actions/actor-label'
import { escapeMrkdwn } from './mrkdwn'
import { maskParams, maskSecrets } from '@/lib/agent/audit'
import {
  needsWebReview,
  slackDetailBlocksOf,
  slackNotifyHints,
  slackThreadOf,
} from '@/lib/agent/actions/decision-policy'

// 승인 UI에서도 쓰는 deck 라벨(한국어).
const DECK_LABELS: Record<string, string> = {
  finance: '자산·부채 관리',
  'seller-ops': '브랜드 운영',
  'seller-hub': '브랜드 운영',
  'coupang-ads': '쿠팡 광고 관리',
  'meta-ads': '메타 광고',
  'google-marketing': '구글 마케팅',
  inquiry: '문의 관리',
}

function deckLabel(deckKey: string): string {
  return DECK_LABELS[deckKey] ?? deckKey
}

function formatKst(date: Date): string {
  return date.toLocaleString('ko-KR', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

// Slack section text 한도(3000자) 안에 들도록 파라미터 블록은 2500자까지만.
const PARAMS_MAX = 2500
const PARAM_VALUE_MAX = 300

/** 실제 실행될 파라미터를 `키: 값` 줄로 — 마스킹 → 자르기 → 이스케이프 순서. 파라미터가 없으면 null. */
export function formatParamsForSlack(payload: unknown): string | null {
  const masked = maskParams(payload)
  if (masked == null) return null
  const entries =
    typeof masked === 'object' && !Array.isArray(masked)
      ? Object.entries(masked as Record<string, unknown>)
      : [['값', masked] as [string, unknown]]
  if (entries.length === 0) return null

  const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s)
  const lines: string[] = []
  let length = 0
  let truncated = false
  for (const [key, value] of entries) {
    const raw = typeof value === 'string' ? value : JSON.stringify(value)
    if (raw.length > PARAM_VALUE_MAX) truncated = true
    const line = `*${escapeMrkdwn(maskSecrets(cut(key, 100)))}*: ${escapeMrkdwn(maskSecrets(cut(raw, PARAM_VALUE_MAX)))}`
    if (length + line.length + 1 > PARAMS_MAX) {
      truncated = true
      break
    }
    lines.push(line)
    length += line.length + 1
  }
  if (truncated) lines.push('_…일부 생략 — 웹에서 전체 보기_')
  return lines.join('\n')
}

export type NotifyPendingResult =
  | { ok: true; channelId: string; ts: string }
  | { ok: false; reason: string }

export async function notifyPendingAction(actionId: string): Promise<NotifyPendingResult> {
  try {
    const action = await prisma.agentPendingAction.findUnique({
      where: { id: actionId },
      select: {
        id: true,
        spaceId: true,
        deckKey: true,
        actionType: true,
        summary: true,
        payload: true,
        actorType: true,
        actorId: true,
        requesterUserId: true,
        requesterSlackUserId: true,
        expiresAt: true,
      },
    })
    if (!action) return { ok: false, reason: 'not_found' }

    // 설치 + 승인 채널이 있어야 알림을 보낸다(없으면 조용히 반환).
    const installation = await prisma.slackInstallation.findUnique({
      where: { spaceId: action.spaceId },
      select: { botToken: true, botTokenIv: true },
    })
    if (!installation) return { ok: false, reason: 'no_installation' }

    // 정의의 slackChannelKind 채널을 먼저, 없으면 approvals 로 폴백.
    const hints = slackNotifyHints(action)
    const findChannel = (kind: string) =>
      prisma.spaceSlackChannel.findFirst({
        where: { spaceId: action.spaceId, kind },
        orderBy: { createdAt: 'desc' }, // Space당 1개는 앱(registerSpaceChannel)이 지킨다 — 어긋나도 최신 행
        select: { channelId: true },
      })
    const channel =
      (hints.channelKind && hints.channelKind !== 'approvals'
        ? await findChannel(hints.channelKind)
        : null) ?? (await findChannel('approvals'))
    if (!channel) return { ok: false, reason: 'no_channel' }

    const token = decryptBotToken(installation.botToken, installation.botTokenIv)
    // 표시 이름과 요약은 사용자·에이전트 입력이라 mrkdwn 제어 문자(<!channel> 등)를 이스케이프한다.
    const esc = escapeMrkdwn
    const [who] = (await describeActors([action])).map(esc)
    const summary = esc(action.summary)
    // 정의가 상세 블록을 주면(예: 문의 답장 초안 전문) 파라미터 덤프 대신 쓴다. 없거나 실패하면 기존 동작.
    const detail = await slackDetailBlocksOf(action)
    const params = detail ? null : formatParamsForSlack(action.payload)

    const blocks = [
      { type: 'header', text: { type: 'plain_text', text: '🔔 에이전트 승인 요청', emoji: true } },
      { type: 'section', text: { type: 'mrkdwn', text: summary } },
      {
        type: 'section',
        fields: [
          { type: 'mrkdwn', text: `*Deck*\n${deckLabel(action.deckKey)}` },
          { type: 'mrkdwn', text: `*액션*\n${action.actionType}` },
          { type: 'mrkdwn', text: `*요청*\n${who}` },
          { type: 'mrkdwn', text: `*만료*\n${formatKst(action.expiresAt)}` },
        ],
      },
      ...(detail ??
        (params
          ? [{ type: 'section', text: { type: 'mrkdwn', text: `*요청 파라미터*\n${params}` } }]
          : [])),
      {
        type: 'actions',
        block_id: `agent_action_${action.id}`,
        elements: [
          // 전문 확인이 필요한 액션은 승인 버튼을 빼고 웹으로 보낸다(기존 메시지 클릭은 서버가 막는다).
          ...(needsWebReview(action)
            ? []
            : [
                {
                  type: 'button',
                  text: { type: 'plain_text', text: '승인', emoji: true },
                  style: 'primary',
                  action_id: 'agent_action_approve',
                  value: action.id,
                },
              ]),
          {
            type: 'button',
            text: { type: 'plain_text', text: '거부', emoji: true },
            style: 'danger',
            action_id: 'agent_action_reject',
            value: action.id,
          },
          {
            type: 'button',
            // 전용 확인 화면이 있는 액션은 그 화면으로(전문 확인·수정이 거기서 된다)
            text: {
              type: 'plain_text',
              text: hints.reviewPath ? '웹에서 확인·수정' : '웹에서 보기',
              emoji: true,
            },
            action_id: 'agent_action_open_web',
            url: buildAppUrl(
              hints.reviewPath ?? `/approvals?spaceId=${action.spaceId}&action=${action.id}`
            ),
          },
        ],
      },
    ]

    // thread_ts 는 같은 채널에서만 유효하다
    const thread = await slackThreadOf(action)
    const base = { channel: channel.channelId, text: `에이전트 승인 요청: ${summary}`, blocks }
    const threadTs = thread?.channelId === channel.channelId ? thread.ts : undefined
    let res = await postMessage(token, threadTs ? { ...base, thread_ts: threadTs } : base)
    // 루트가 Slack 에서 지워졌으면 최상위로 다시 올린다 — 스레드 때문에 카드가 영구히 막히면 안 된다
    if (threadTs && !res.ok && res.error === 'thread_not_found')
      res = await postMessage(token, base)

    if (res.ok && typeof res.ts === 'string' && typeof res.channel === 'string') {
      // 발송 성공 시 메시지 좌표를 저장 → 웹/Slack 결정 시 chat.update 동기화에 사용.
      await prisma.agentPendingAction.update({
        where: { id: action.id },
        data: { slackChannelId: res.channel, slackMessageTs: res.ts },
      })
      return { ok: true, channelId: res.channel, ts: res.ts }
    }
    if (!res.ok) console.error(`[slack] 승인 알림 전송 실패: ${res.error}`)
    return { ok: false, reason: 'post_failed' }
  } catch (err) {
    console.error('[slack] notifyPendingAction 에러:', err)
    return { ok: false, reason: 'error' }
  }
}
