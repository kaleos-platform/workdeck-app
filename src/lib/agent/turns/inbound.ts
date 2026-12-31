import { decryptBotToken } from '@/lib/slack/token-crypto'
import { getBotId, postMessage } from '@/lib/slack/client'
import { resolveEventSpace } from '@/lib/slack/tenant'
import { resolveSlackMember } from '@/lib/slack/member-link'
import { routeAgentMessage } from '@/lib/agent/router'
import { unescapeSlackText } from '@/lib/slack/mrkdwn'
import { prisma } from '@/lib/prisma'
import { loadConversation } from '@/lib/agent/llm/conversation'
import {
  canUseAgent,
  findThreadAgent,
  loadChannelDefaultAgentId,
  loadMessengerAgents,
  selectAgent,
  threadCompatOn,
} from './gate'
import {
  HISTORY_LIMIT,
  extractFiles,
  fetchThreadHistory,
  isUntrusted,
  othersSinceAgentReply,
  type SlackFileRef,
} from './context'
import { deliverJobCard } from '@/lib/agent/jobs/card'
import { createJobWithTurn, jobsEnabledFor } from '@/lib/agent/jobs/job'
import { createTurn, drainThread } from './queue'
import { deliverReply, postGateNotice } from './reply'
import { runAndFinishTurn } from './workdeck-executor'
import { AgentCreditExceededError } from '@/lib/agent/billing/credit-ledger'
import {
  CREDIT_EXHAUSTED,
  CREDIT_NOT_CONFIGURED,
  NOT_ALLOWED,
  turnThreadTs,
  type Deadline,
  type TurnHistoryMessage,
  type TurnInput,
} from './types'

export interface InboundEvent {
  teamId: string
  kind: 'mention' | 'message'
  channel: string
  user: string
  text: string
  ts: string
  threadTs?: string
  files?: SlackFileRef[]
}

export const UNMAPPED_CHANNEL_HINT =
  '이 채널은 워크덱에 등록되어 있지 않아 응답할 수 없습니다. 워크덱 설정 → 연동에서 이 채널을 승인·알림 채널로 등록한 뒤 불러 주세요.'
export const NOT_LINKED =
  'Slack 계정이 워크덱 계정과 연결되어 있지 않아 에이전트를 쓸 수 없어요. 워크덱에서 Slack 계정을 연결한 뒤 다시 불러 주세요.'

// "<@U123> 안녕" → "안녕". 특정 봇 멘션과 임의 멘션 토큰을 모두 제거한다.
function stripMention(text: string, botUserId: string): string {
  return text
    .replace(new RegExp(`<@${botUserId}>`, 'g'), '')
    .replace(/<@[A-Z0-9]+>/g, '')
    .trim()
}

// 안내·내장 봇 답글은 최선 노력이다: 게시 뒤 실패(타임아웃·5xx)로 수신함이 재시도하면 중복 게시되므로 삼킨다.
async function bestEffort(label: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn()
  } catch (e) {
    console.error(`[messenger] ${label} 게시 실패(무시):`, e)
  }
}

export async function handleInbound(
  ev: InboundEvent,
  deadline: Deadline
): Promise<'ignored' | 'handled'> {
  const threadTs = turnThreadTs(ev)
  const isMention = ev.kind === 'mention'

  // 1. team + 채널 → Space. 등록된 채널에서만 응답한다.
  const route = await resolveEventSpace(ev.teamId, ev.channel)
  if (route.status === 'not_installed') return 'ignored'
  if (route.status === 'unmapped') {
    if (!isMention) return 'ignored'
    await bestEffort('미등록 채널 안내', () =>
      postMessage(decryptBotToken(route.botToken, route.botTokenIv), {
        channel: ev.channel,
        text: UNMAPPED_CHANNEL_HINT,
        thread_ts: threadTs,
      })
    )
    return 'handled'
  }
  const installation = route.installation
  const spaceId = installation.spaceId

  // 2. message 에 봇 멘션이 있으면 app_mention 이벤트가 따로 오므로 무시한다.
  if (!isMention && ev.text.includes(`<@${installation.botUserId}>`)) return 'ignored'

  // 3. 에이전트 선택
  const [agents, defaultAgentId] = await Promise.all([
    loadMessengerAgents(spaceId),
    loadChannelDefaultAgentId(spaceId, ev.channel),
  ])
  const jobsOn = jobsEnabledFor(spaceId)
  const compat = jobsOn && threadCompatOn()
  let sel = selectAgent({ text: ev.text, isMention, defaultAgentId, agents })
  let continued = false
  if (sel.kind === 'ignore' && !isMention && ev.threadTs && compat) {
    // 호출어 없는 스레드 답글: 요청자가 연 스레드의 에이전트로 이어 간다(Job 허용 Space 만).
    const threadAgent = await findThreadAgent({
      spaceId,
      teamId: ev.teamId,
      channel: ev.channel,
      threadTs: ev.threadTs,
      user: ev.user,
      defaultAgentId,
      agents,
    })
    if (threadAgent) {
      sel = { kind: 'agent', agent: threadAgent }
      continued = true
    }
  }
  if (sel.kind === 'ignore') return 'ignored'

  const getBotToken = () => decryptBotToken(installation.botToken, installation.botTokenIv)
  const notice = (label: string, text: string) =>
    bestEffort(label, () =>
      postGateNotice({
        botToken: getBotToken(),
        channel: ev.channel,
        user: ev.user,
        threadTs,
        text,
      })
    )

  // 4. Slack 사용자 → 워크덱 구성원
  const member = await resolveSlackMember({
    spaceId,
    teamId: ev.teamId,
    slackUserId: ev.user,
    getBotToken,
  })
  if (!member) {
    // 호출어만 부른 일반 메시지는 조용히 넘긴다(멘션일 때만 안내).
    if (!isMention) return 'ignored'
    await notice('미연결 안내', NOT_LINKED)
    return 'handled'
  }

  // 5. 내장 봇
  const cleanText = unescapeSlackText(stripMention(ev.text, installation.botUserId))
  if (sel.kind === 'builtin') {
    const { text } = await routeAgentMessage({
      spaceId,
      requesterSlackUserId: ev.user,
      channelId: ev.channel,
      threadTs,
      text: cleanText,
    })
    await bestEffort('내장 봇 답글', () =>
      postMessage(getBotToken(), { channel: ev.channel, text, thread_ts: threadTs })
    )
    return 'handled'
  }

  // 6. 사용 권한
  const agent = sel.agent
  if (!canUseAgent(agent, member.userId)) {
    if (!isMention) return 'ignored'
    await notice('권한 없음 안내', NOT_ALLOWED)
    return 'handled'
  }

  // 7. 맥락 수집
  const botToken = getBotToken()
  const thread = await fetchThreadHistory(
    botToken,
    installation.botUserId,
    {
      channel: ev.channel,
      ts: ev.ts,
      threadTs: ev.threadTs,
    },
    compat
  )
  // 호출어 없이 이어 쓴 글은 에이전트의 마지막 답 뒤에 다른 사람 글이 없을 때만 받는다 —
  // 다른 사람이 끼어든 뒤의 글은 그 사람에게 하는 말일 수 있어 끼어들지 않는다(다시 부르면 답한다).
  if (continued) {
    const replies = await prisma.agentTurn.findMany({
      where: {
        spaceId,
        channelId: ev.channel,
        threadTs,
        agentId: agent.id,
        replyTs: { not: null },
      },
      select: { replyTs: true },
    })
    const agentReplyTs = new Set(replies.flatMap((r) => (r.replyTs ? [r.replyTs] : [])))
    if (othersSinceAgentReply(thread, ev.user, agentReplyTs, ev.ts)) return 'ignored'
  }
  let history = thread.history
  let historySource: TurnInput['historySource'] = thread.historySource
  if (historySource === 'unavailable') {
    // 스레드 이력을 읽을 수 없으면(채널 이력 권한 없음 등) 저장된 대화로 대체한다. 항상 untrusted.
    const stored = ev.threadTs
      ? await loadConversation(spaceId, ev.channel, threadTs, agent.id)
      : []
    if (stored.length > 0) {
      historySource = 'stored'
      history = stored.map(
        (t): TurnHistoryMessage => ({
          slackUserId: null,
          author: null,
          text: t.content,
          ts: '',
          isBot: t.role === 'assistant',
          edited: false,
        })
      )
    }
  }
  const { files, notes } = extractFiles(ev.files)

  // 8. 신뢰 판정은 자르기 전 전체 이력으로 한다.
  // 같은 에이전트가 trusted 로 게시한 답글만 요청자 본인 글처럼 센다(스위치가 꺼져 있거나 Job 없는 Space 면 비운다).
  const trustedReplyTs = new Set<string>()
  if (compat && ev.threadTs) {
    const rows = await prisma.agentTurn.findMany({
      where: {
        spaceId,
        channelId: ev.channel,
        threadTs,
        agentId: agent.id,
        requesterSlackUserId: ev.user,
        untrustedContext: false,
        replyStatus: 'POSTED',
        replyTs: { not: null },
      },
      select: { replyTs: true },
    })
    for (const r of rows) if (r.replyTs) trustedReplyTs.add(r.replyTs)
  }
  // username 답글은 user 없이 bot_id 만 온다 — 우리 trusted 답글이 이력에 있을 때만 auth.test 로 bot_id 를 얻는다.
  const needsBotId = history.some((m) => m.isBot && trustedReplyTs.has(m.ts))
  const botId = needsBotId ? await getBotId(botToken, installation.botUserId) : null
  const untrustedContext = isUntrusted(
    { history, historySource, files, notes },
    ev.user,
    trustedReplyTs,
    { userId: installation.botUserId, botId }
  )
  const input: TurnInput = {
    text: cleanText,
    history: history.slice(-HISTORY_LIMIT),
    historySource,
    files,
    notes,
  }

  // 9. 작업 생성(이미 있으면 이어서 진행). 코디네이터는 위 selectAgent 결과로 1명에게 라우팅만 한다(LLM 없음).
  // Job 허용 Space 면 Job+턴을 한 트랜잭션으로 만든다.
  const create = jobsOn ? createJobWithTurn : createTurn
  let turn
  try {
    turn = await create({
      spaceId,
      agentId: agent.id,
      executor: agent.executor,
      channelId: ev.channel,
      threadTs,
      messageTs: ev.ts,
      requesterUserId: member.userId,
      requesterSlackUserId: ev.user,
      input,
      untrustedContext,
    })
  } catch (e) {
    // 강제 모드에서 크레딧 예약이 거부되면 생성 트랜잭션이 롤백돼 Job·턴이 없다. 요청자에게만 알린다.
    if (!(e instanceof AgentCreditExceededError)) throw e
    await notice(
      e.reason === 'quota' ? '크레딧 소진 안내' : '크레딧 설정 안내',
      e.reason === 'quota' ? CREDIT_EXHAUSTED : CREDIT_NOT_CONFIGURED
    )
    return 'handled'
  }

  // 이미 종료된 Job 의 고아 복구: 만들어진 턴이 없어 실행할 것이 없다(카드는 tick 이 갱신한다).
  if (turn.id === null) return 'handled'

  // 9-1. 작업 카드 첫 게시(실패해도 흐름을 막지 않는다. 못 보내면 tick 이 이어받는다).
  const jobId = 'jobId' in turn ? (turn.jobId as string | null) : null
  if (jobId) await deliverJobCard(jobId, deadline)

  // 10. workdeck 실행기는 여기서 돌린다(hermes 는 외부 워커가 가져간다).
  if (agent.executor === 'workdeck') {
    await drainThread({ spaceId, channelId: ev.channel, threadTs }, deadline, (t) =>
      runAndFinishTurn(t, deadline)
    )
    // 안전망: drain 이 마감으로 멈췄거나 이 작업을 건너뛴 경우에도 답글이 PENDING 이면 게시를 시도한다(멱등).
    await deliverReply(turn.id, deadline)
  }
  return 'handled'
}
