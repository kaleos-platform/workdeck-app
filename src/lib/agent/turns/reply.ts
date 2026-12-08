import { prisma } from '@/lib/prisma'
import { slackApi, slackGet, type SlackApiResponse } from '@/lib/slack/client'
import { escapeMrkdwn, stripMassMentions } from '@/lib/slack/mrkdwn'
import { decryptBotToken } from '@/lib/slack/token-crypto'
import { remainingMs, type Deadline } from './types'

const EVENT_TYPE = 'workdeck_agent_reply'
const LEASE_MS = 60_000
const MAX_ATTEMPTS = 5
const MAX_FIND_PAGES = 10
const MAX_TEXT = 39_000
/** Slack 호출 하나의 타임아웃(client.ts 기본 5초) + 여유. 남은 시간이 이보다 적으면 시작하지 않는다. */
const CALL_NEEDS_MS = 6_000

export type DeliverResult = 'posted' | 'skipped' | 'retry' | 'unknown' | 'needs_review' | 'failed'
export type FindResult =
  | { kind: 'found'; ts: string }
  | { kind: 'not_found' }
  | { kind: 'unsearchable' }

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

/** 같은 turn_id 메타데이터가 붙은 답글을 스레드 전체에서 찾는다. 끝까지 확인하지 못하면 unsearchable. */
export async function findPostedReply(
  token: string,
  channel: string,
  threadTs: string,
  turnId: string
): Promise<FindResult> {
  try {
    let cursor: string | undefined
    for (let page = 0; page < MAX_FIND_PAGES; page++) {
      const res = await slackGet(token, 'conversations.replies', {
        channel,
        ts: threadTs,
        limit: '200',
        include_all_metadata: 'true',
        ...(cursor ? { cursor } : {}),
      })
      if (!res.ok) return { kind: 'unsearchable' }
      for (const m of (res.messages as
        | { ts: string; metadata?: { event_type?: string; event_payload?: { turn_id?: string } } }[]
        | undefined) ?? []) {
        if (m.metadata?.event_type === EVENT_TYPE && m.metadata.event_payload?.turn_id === turnId)
          return { kind: 'found', ts: m.ts }
      }
      cursor =
        (res.response_metadata as { next_cursor?: string } | undefined)?.next_cursor || undefined
      if (!cursor) return { kind: 'not_found' }
    }
    return { kind: 'unsearchable' }
  } catch {
    return { kind: 'unsearchable' }
  }
}

export function buildPostBody(
  turn: { id: string; channelId: string; threadTs: string; replyText: string | null },
  agent: { name: string; iconUrl: string | null },
  customize: boolean
) {
  const clean = stripMassMentions(turn.replyText ?? '')
  const text = customize ? clean : `[${escapeMrkdwn(agent.name)}] ${clean}`
  return {
    channel: turn.channelId,
    thread_ts: turn.threadTs,
    text: text.slice(0, MAX_TEXT),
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
  if (remainingMs(deadline) < CALL_NEEDS_MS) return 'retry'
  const turn = await prisma.agentTurn.findUnique({
    where: { id: turnId },
    include: { agent: { select: { name: true, iconUrl: true } } },
  })
  if (!turn) return 'skipped'
  const prev = turn.replyStatus
  const now = new Date()
  const claimable =
    prev === 'PENDING' ||
    prev === 'UNKNOWN' ||
    (prev === 'POSTING' && turn.replyLeaseUntil !== null && turn.replyLeaseUntil < now)
  if (!claimable) return 'skipped'

  // 점유: 읽은 상태·점유 시각이 그대로일 때만(동시 호출 중 하나만 성공)
  const claimed = await prisma.agentTurn.updateMany({
    where: { id: turnId, replyStatus: prev, replyLeaseUntil: turn.replyLeaseUntil },
    data: {
      replyStatus: 'POSTING',
      replyLeaseUntil: new Date(now.getTime() + LEASE_MS),
      replyAttempts: { increment: 1 },
    },
  })
  if (claimed.count === 0) return 'skipped'
  const attempts = turn.replyAttempts + 1

  const release = async (): Promise<DeliverResult> => {
    await prisma.agentTurn.updateMany({
      where: { id: turnId, replyStatus: 'POSTING' },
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
      where: { id: turnId, replyStatus: from },
      data: { replyLeaseUntil: null, ...data },
    })

  const install = await prisma.slackInstallation.findUnique({
    where: { spaceId: turn.spaceId },
    select: { botToken: true, botTokenIv: true, scope: true },
  })
  let token: string
  try {
    if (!install) throw new Error('not_installed')
    token = decryptBotToken(install.botToken, install.botTokenIv)
  } catch {
    await finish('POSTING', { replyStatus: 'FAILED' })
    return 'failed'
  }

  let from = 'POSTING'
  if (prev === 'UNKNOWN' || prev === 'POSTING') {
    const found = await findPostedReply(token, turn.channelId, turn.threadTs, turn.id)
    if (found.kind === 'found') {
      await finish('POSTING', { replyStatus: 'POSTED', replyTs: found.ts })
      return 'posted'
    }
    if (found.kind === 'unsearchable') {
      // 먼저 커밋한 점유자만 1회 더 게시한다. NEEDS_REVIEW 는 점유·크론 대상이 아니라 중단돼도 재게시는 없다.
      const moved = await finish('POSTING', { replyStatus: 'NEEDS_REVIEW' })
      if (moved.count === 0) return 'skipped'
      from = 'NEEDS_REVIEW'
    }
  }

  if (remainingMs(deadline) < CALL_NEEDS_MS) return from === 'POSTING' ? release() : 'needs_review'

  const customize = hasCustomizeScope(install!.scope)
  let out = await post(token, buildPostBody(turn, turn.agent, customize))
  if (
    out.kind === 'definite' &&
    out.error === 'missing_scope' &&
    customize &&
    remainingMs(deadline) >= CALL_NEEDS_MS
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
