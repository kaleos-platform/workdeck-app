import { prisma } from '@/lib/prisma'
import { getBotId, slackApi, slackGet, type SlackApiResponse } from '@/lib/slack/client'
import { escapeMrkdwn, stripMassMentions } from '@/lib/slack/mrkdwn'
import { decryptBotToken } from '@/lib/slack/token-crypto'
import { remainingMs, type Deadline } from './types'

const EVENT_TYPE = 'workdeck_agent_reply'
export const LEASE_MS = 60_000
export const MAX_ATTEMPTS = 5
const MAX_FIND_PAGES = 10
const MAX_TEXT = 39_000
/** Slack 호출 하나의 타임아웃(client.ts 기본 5초) + 여유. 남은 시간이 이보다 적으면 시작하지 않는다. */
export const CALL_NEEDS_MS = 6_000

export type DeliverResult = 'posted' | 'skipped' | 'retry' | 'unknown' | 'needs_review' | 'failed'
export type FindResult =
  | { kind: 'found'; ts: string }
  | { kind: 'not_found' }
  | { kind: 'unsearchable' }
  | { kind: 'deadline' }

export const hasCustomizeScope = (scope: string | null) =>
  (scope ?? '').split(',').some((s) => s.trim() === 'chat:write.customize')

/**
 * definite: Slack 이 JSON ok:false 로 거부(게시 안 됨이 확실). ambiguous: 보냈지만 응답을 잃었을 수 있음.
 * 서버측 일시 오류(internal_error 등)는 JSON 이라도 처리 여부를 알 수 없어 ambiguous.
 */
export function classifyPostError(r: {
  res?: SlackApiResponse
  httpStatus?: number
  err?: unknown
}): 'definite' | 'ambiguous' {
  if (r.err !== undefined) return 'ambiguous'
  if (r.httpStatus === 429) return 'definite'
  if (r.httpStatus !== undefined && r.httpStatus >= 500) return 'ambiguous'
  if (r.res && !r.res.ok) {
    return /^(internal_error|fatal_error|service_unavailable|request_timeout|accesslimited)$/.test(
      r.res.error ?? ''
    )
      ? 'ambiguous'
      : 'definite'
  }
  return 'ambiguous'
}

/** 메타데이터 `(event_type, 페이로드 key = value)` 가 붙은 메시지를 스레드 전체에서 찾는다. 끝까지 확인하지 못하면 unsearchable. */
export async function findPostedMessage(
  token: string,
  channel: string,
  threadTs: string,
  match: { eventType: string; key: string; value: string; botUserId: string },
  deadline?: Deadline
): Promise<FindResult> {
  try {
    let cursor: string | undefined
    let botId: string | null | undefined // username 답글(user 없음) 비교용 — 처음 필요할 때 한 번만 조회
    for (let page = 0; page < MAX_FIND_PAGES; page++) {
      if (deadline && remainingMs(deadline) < CALL_NEEDS_MS) return { kind: 'deadline' }
      const res = await slackGet(token, 'conversations.replies', {
        channel,
        ts: threadTs,
        limit: '200',
        include_all_metadata: 'true',
        ...(cursor ? { cursor } : {}),
      })
      if (!res.ok) return { kind: 'unsearchable' }
      for (const m of (res.messages as
        | {
            ts: string
            user?: string
            bot_id?: string
            metadata?: { event_type?: string; event_payload?: Record<string, unknown> }
          }[]
        | undefined) ?? []) {
        if (
          m.metadata?.event_type !== match.eventType ||
          m.metadata.event_payload?.[match.key] !== match.value
        )
          continue
        if (m.user === match.botUserId) return { kind: 'found', ts: m.ts }
        if (m.user || !m.bot_id) continue
        if (botId === undefined) {
          if (deadline && remainingMs(deadline) < CALL_NEEDS_MS) return { kind: 'deadline' }
          botId = await getBotId(token, match.botUserId)
        }
        // 확인 못 하면 없다고 단정하지 않는다 — 호출자가 lease 를 풀고 나중에 다시 찾는다(재게시 금지).
        if (botId === null) return { kind: 'deadline' }
        if (m.bot_id === botId) return { kind: 'found', ts: m.ts }
      }
      cursor =
        (res.response_metadata as { next_cursor?: string } | undefined)?.next_cursor || undefined
      if (!cursor) return res.has_more === true ? { kind: 'unsearchable' } : { kind: 'not_found' }
    }
    return { kind: 'unsearchable' }
  } catch {
    return { kind: 'unsearchable' }
  }
}

/** 같은 turn_id 메타데이터가 붙은 답글을 스레드 전체에서 찾는다. */
export const findPostedReply = (
  token: string,
  channel: string,
  threadTs: string,
  turnId: string,
  botUserId: string,
  deadline?: Deadline
) =>
  findPostedMessage(
    token,
    channel,
    threadTs,
    { eventType: EVENT_TYPE, key: 'turn_id', value: turnId, botUserId },
    deadline
  )

/** split 모드에서 신뢰하지 않는 턴은 도구 없는 실행기가 답한다 — 사용자가 차이를 알도록 끝에 붙인다. */
export const UNTRUSTED_REPLY_NOTICE =
  '\n\n_다른 사람의 글이나 첨부가 있는 대화라 기억·Notion·구글 없이 답했습니다._'

export function buildPostBody(
  turn: {
    id: string
    channelId: string
    threadTs: string
    replyText: string | null
    untrustedContext?: boolean
  },
  agent: { name: string; iconUrl: string | null; hermesLaneMode?: string },
  customize: boolean
) {
  const clean = stripMassMentions(turn.replyText ?? '')
  const body = customize ? clean : `[${escapeMrkdwn(agent.name)}] ${clean}`
  const notice =
    turn.untrustedContext && agent.hermesLaneMode === 'split' ? UNTRUSTED_REPLY_NOTICE : ''
  return {
    channel: turn.channelId,
    thread_ts: turn.threadTs,
    text:
      Array.from(body)
        .slice(0, MAX_TEXT - Array.from(notice).length)
        .join('') + notice,
    metadata: { event_type: EVENT_TYPE, event_payload: { turn_id: turn.id } },
    ...(customize
      ? { username: agent.name, ...(agent.iconUrl ? { icon_url: agent.iconUrl } : {}) }
      : {}),
  }
}

type PostOutcome = { kind: 'ok'; ts: string } | { kind: 'definite' | 'ambiguous'; error?: string }

async function post(token: string, body: Record<string, unknown>): Promise<PostOutcome> {
  try {
    const res = await slackApi(token, 'chat.postMessage', body)
    if (res.ok && typeof res.ts === 'string') return { kind: 'ok', ts: res.ts }
    return { kind: classifyPostError({ res }), error: res.error }
  } catch (err) {
    return { kind: classifyPostError({ err }) } // 타임아웃·네트워크·JSON 아님
  }
}

/**
 * 답글 발신함(멱등). Slack 에 멱등 키가 없어, 게시됐을 수 있는 상태(UNKNOWN·점유 만료 POSTING)는
 * 다시 보내기 전에 메타데이터 turn_id 로 찾아본다.
 */
export async function deliverReply(turnId: string, deadline: Deadline): Promise<DeliverResult> {
  const turn = await prisma.agentTurn.findUnique({
    where: { id: turnId },
    include: { agent: { select: { name: true, iconUrl: true, hermesLaneMode: true } } },
  })
  if (!turn) return 'skipped'
  const prev = turn.replyStatus
  const now = new Date()
  const claimable =
    prev === 'PENDING' ||
    prev === 'UNKNOWN' ||
    (prev === 'POSTING' && turn.replyLeaseUntil !== null && turn.replyLeaseUntil < now)
  if (!claimable) return 'skipped'
  if (remainingMs(deadline) < CALL_NEEDS_MS) return 'retry'

  // 점유: 읽은 상태·점유 시각이 그대로일 때만(동시 호출 중 하나만 성공)
  const myLease = new Date(now.getTime() + LEASE_MS)
  const claimed = await prisma.agentTurn.updateMany({
    where: { id: turnId, replyStatus: prev, replyLeaseUntil: turn.replyLeaseUntil },
    data: { replyStatus: 'POSTING', replyLeaseUntil: myLease, replyAttempts: { increment: 1 } },
  })
  if (claimed.count === 0) return 'skipped'
  // 점유를 이긴 쪽만 여기 오므로 이 재조회는 자기 증가분을 포함한다(처음 읽은 값은 낡을 수 있다).
  const attempts =
    (await prisma.agentTurn.findUnique({ where: { id: turnId }, select: { replyAttempts: true } }))
      ?.replyAttempts ?? turn.replyAttempts + 1
  // 마감·점유 만료 중 빠른 쪽까지만 Slack 호출을 시작한다.
  const budget: Deadline = { endsAt: Math.min(deadline.endsAt, myLease.getTime()) }

  // 모든 전이는 자기 점유(myLease)일 때만 적용된다 — 점유가 넘어갔으면 count 0 으로 아무것도 안 바꾼다.
  const release = async (): Promise<DeliverResult> => {
    await prisma.agentTurn.updateMany({
      where: { id: turnId, replyStatus: 'POSTING', replyLeaseUntil: myLease },
      data: {
        replyStatus: prev,
        replyLeaseUntil: turn.replyLeaseUntil,
        replyAttempts: { decrement: 1 },
      },
    })
    return 'retry'
  }
  const finish = (from: string, data: Record<string, unknown>) =>
    prisma.agentTurn.updateMany({
      where: { id: turnId, replyStatus: from, replyLeaseUntil: myLease },
      data: { replyLeaseUntil: null, ...data },
    })

  const install = await prisma.slackInstallation.findUnique({
    where: { spaceId: turn.spaceId },
    select: { botToken: true, botTokenIv: true, scope: true, botUserId: true },
  })
  let token: string
  let botUserId: string
  try {
    if (!install) throw new Error('not_installed')
    token = decryptBotToken(install.botToken, install.botTokenIv)
    botUserId = install.botUserId
  } catch {
    await finish('POSTING', { replyStatus: 'FAILED' })
    return 'failed'
  }

  let from = 'POSTING'
  if (prev === 'UNKNOWN' || prev === 'POSTING') {
    const found = await findPostedReply(
      token,
      turn.channelId,
      turn.threadTs,
      turn.id,
      botUserId,
      budget
    )
    if (found.kind === 'deadline') return release()
    if (found.kind === 'found') {
      await finish('POSTING', { replyStatus: 'POSTED', replyTs: found.ts })
      return 'posted'
    }
    if (found.kind === 'unsearchable') {
      // 게시할 시간이 없으면 사람에게 넘기지 말고 다음 tick 에 다시 찾는다.
      // NEEDS_REVIEW 커밋이 여유를 깎아도 게시 검사를 통과하도록 1초를 더 요구한다.
      if (remainingMs(budget) < CALL_NEEDS_MS + 1_000) return release()
      // 먼저 커밋한 점유자만 1회 더 게시한다. NEEDS_REVIEW 는 점유·크론 대상이 아니라 중단돼도 재게시는 없다.
      // 점유 시각은 유지해 이후 전이도 같은 점유자만 적용한다.
      const moved = await prisma.agentTurn.updateMany({
        where: { id: turnId, replyStatus: 'POSTING', replyLeaseUntil: myLease },
        data: { replyStatus: 'NEEDS_REVIEW' },
      })
      if (moved.count === 0) return 'skipped'
      from = 'NEEDS_REVIEW'
    }
  }

  if (remainingMs(budget) < CALL_NEEDS_MS) return from === 'POSTING' ? release() : 'needs_review'

  const customize = hasCustomizeScope(install!.scope)
  let out = await post(token, buildPostBody(turn, turn.agent, customize))
  if (
    out.kind === 'definite' &&
    out.error === 'missing_scope' &&
    customize &&
    remainingMs(budget) >= CALL_NEEDS_MS
  ) {
    out = await post(token, buildPostBody(turn, turn.agent, false))
  }

  if (out.kind === 'ok') {
    await finish(from, { replyStatus: 'POSTED', replyTs: out.ts })
    return 'posted'
  }
  if (out.kind === 'definite') {
    if (from === 'POSTING' && attempts < MAX_ATTEMPTS) {
      await finish(from, { replyStatus: 'PENDING' })
      return 'retry'
    }
    await finish(from, { replyStatus: 'FAILED' })
    return 'failed'
  }
  // ambiguous: 게시됐을 수 있다. 시도가 다 찼으면 사람이 본다(더 게시하지 않음).
  if (from === 'POSTING' && attempts < MAX_ATTEMPTS) {
    await finish(from, { replyStatus: 'UNKNOWN' })
    return 'unknown'
  }
  await finish(from, { replyStatus: 'NEEDS_REVIEW' })
  return 'needs_review'
}

/** 게이트 거절 안내(요청자에게만 보이는 임시 메시지). 실패해도 흐름을 막지 않는다. */
export async function postGateNotice(i: {
  botToken: string
  channel: string
  user: string
  threadTs: string
  text: string
}): Promise<void> {
  try {
    await slackApi(i.botToken, 'chat.postEphemeral', {
      channel: i.channel,
      user: i.user,
      thread_ts: i.threadTs,
      text: i.text,
    })
  } catch {
    // 안내는 최선 노력
  }
}
