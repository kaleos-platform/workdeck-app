import { randomUUID } from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { buildAppUrl } from '@/lib/domain'
import { slackApi } from '@/lib/slack/client'
import { escapeMrkdwn, stripMassMentions } from '@/lib/slack/mrkdwn'
import { decryptBotToken } from '@/lib/slack/token-crypto'
import {
  CALL_NEEDS_MS,
  LEASE_MS,
  MAX_ATTEMPTS,
  classifyPostError,
  findPostedMessage,
} from '@/lib/agent/turns/reply'
import { remainingMs, type Deadline } from '@/lib/agent/turns/types'
import { TERMINAL_JOB_STATUSES, type JobStatus } from './state'
import { enforceOn } from '@/lib/agent/billing/credit-ledger'
import { approvalStatusLabel, readPendingApproval } from '@/lib/agent/turns/approval'

export const CARD_EVENT_TYPE = 'workdeck_job_card'
export const CANCEL_ACTION_ID = 'job_cancel'
export const APPROVAL_ONCE_ACTION_ID = 'job_approval_once'
export const APPROVAL_DENY_ACTION_ID = 'job_approval_deny'

/** 카드에 그릴 Hermes 명령 승인. pending = 버튼 표시, status = 결정·결과 문구만. */
export type CardApproval =
  | { kind: 'pending'; turnId: string; key: string; description: string; command: string }
  | { kind: 'status'; label: string }

export type CardResult = 'posted' | 'updated' | 'skipped' | 'retry' | 'failed'

const STATUS_LABEL: Record<JobStatus, string> = {
  QUEUED: '⏳ 대기 중',
  RUNNING: '🔄 진행 중',
  DONE: '✅ 완료',
  FAILED: '⚠️ 실패',
  CANCELED: '🚫 취소됨',
}

/** 카드 본문(순수 함수). credit 이 null 이면 크레딧 줄을 그리지 않는다. */
export function renderJobCard(
  job: { id: string; spaceId: string; status: string },
  agentName: string,
  approvalCount: number,
  credit: { shadow: boolean } | null,
  approval: CardApproval | null = null
): { text: string; blocks: unknown[] } {
  const status = job.status as JobStatus
  const label = STATUS_LABEL[status] ?? job.status
  const name = escapeMrkdwn(stripMassMentions(agentName))
  const lines = [`*작업 ${label}* · 담당 ${name}`]
  if (approvalCount > 0) {
    const url = buildAppUrl(`/approvals?spaceId=${job.spaceId}`)
    lines.push(`승인 대기 ${approvalCount}건 · <${url}|웹에서 승인>`)
  }
  if (credit) lines.push(credit.shadow ? '크레딧: 기록만' : '크레딧: 사용 중')
  const terminal = TERMINAL_JOB_STATUSES.includes(status)
  // 종료된 작업에는 승인 버튼·문구를 그리지 않는다.
  const shown = terminal ? null : approval
  const approvalLine =
    shown?.kind === 'pending'
      ? `🔐 *승인 필요*: ${escapeMrkdwn(stripMassMentions(shown.description))}`
      : shown
        ? `🔐 ${escapeMrkdwn(shown.label)}`
        : null
  if (approvalLine) lines.push(approvalLine)
  const blocks: unknown[] = [{ type: 'section', text: { type: 'mrkdwn', text: lines.join('\n') } }]
  // 명령은 rich_text 로 원문 그대로 — mrkdwn 파싱을 하지 않아 escape·자르기 없이 같은 글자가 보인다.
  if (shown?.kind === 'pending')
    blocks.push({
      type: 'rich_text',
      elements: [
        {
          type: 'rich_text_preformatted',
          elements: [{ type: 'text', text: shown.command }],
        },
      ],
    })
  if (!terminal) {
    const approvalButtons =
      shown?.kind === 'pending'
        ? [
            {
              type: 'button',
              text: { type: 'plain_text', text: '이번만 승인', emoji: true },
              action_id: APPROVAL_ONCE_ACTION_ID,
              value: `${shown.turnId}:${shown.key}`,
            },
            {
              type: 'button',
              text: { type: 'plain_text', text: '거부', emoji: true },
              style: 'danger',
              action_id: APPROVAL_DENY_ACTION_ID,
              value: `${shown.turnId}:${shown.key}`,
            },
          ]
        : []
    blocks.push({
      type: 'actions',
      elements: [
        ...approvalButtons,
        {
          type: 'button',
          text: { type: 'plain_text', text: '취소', emoji: true },
          action_id: CANCEL_ACTION_ID,
          value: job.id,
        },
      ],
    })
  }
  return { text: lines.join('\n').replace(/\*/g, ''), blocks }
}

/** 이 Job 의 RUNNING 턴에 걸린 Hermes 명령 승인(턴 하나에 한 건). 없으면 null. */
async function currentApproval(jobId: string): Promise<CardApproval | null> {
  const turns = await prisma.agentTurn.findMany({
    where: { jobId, status: 'RUNNING' },
    select: { id: true, pendingApproval: true },
  })
  for (const t of turns) {
    const a = readPendingApproval(t.pendingApproval)
    if (!a) continue
    const label = approvalStatusLabel(a)
    if (label) return { kind: 'status', label }
    return {
      kind: 'pending',
      turnId: t.id,
      key: a.key,
      description: a.description,
      command: a.command,
    }
  }
  return null
}

/** 이 Job 의 현재 승인 대기 건수(만료 제외). */
export async function countPendingApprovals(jobId: string): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ n: number }>>`
    SELECT COUNT(a.id)::int AS n FROM "AgentPendingAction" a
    JOIN "AgentTurn" t ON t."workId" = a."workId"
    WHERE t."jobId" = ${jobId} AND a.status::text = 'PENDING' AND a."expiresAt" > ${new Date()}`
  return rows[0]?.n ?? 0
}

/**
 * 카드 발신함(멱등). 점유 → 점유 뒤 최신 DB 로 렌더 → 게시/갱신 → 자기 점유일 때만 완료 기록.
 * 점유를 잃은 늦은 완료와 애매한 실패는 cardRenderedVersion=0 으로 더럽혀 다음 tick 이 최신으로 다시 덮는다.
 * 카드 실패는 작업·답장에 영향을 주지 않으므로 예외를 밖으로 내지 않는다.
 */
export async function deliverJobCard(jobId: string, deadline: Deadline): Promise<CardResult> {
  try {
    return await deliver(jobId, deadline)
  } catch (e) {
    console.error('[job-card] 전달 실패', jobId, e)
    return 'retry'
  }
}

async function deliver(jobId: string, deadline: Deadline): Promise<CardResult> {
  if (remainingMs(deadline) < CALL_NEEDS_MS) return 'retry'
  const now = new Date(Date.now()) // 마감(remainingMs)과 같은 시계를 쓴다
  const leaseId = randomUUID()
  const leaseUntil = new Date(now.getTime() + LEASE_MS)
  // 첫 게시(cardTs 없음)는 점유와 함께 POSTING 으로 표시한다 — 게시 뒤 완료 기록 전에 죽으면 다음 점유자가 먼저 찾아본다.
  const claimed = await prisma.$queryRaw<Array<{ prev: string }>>`
    UPDATE "AgentJob" j SET
      "cardLeaseId" = ${leaseId}, "cardLeaseUntil" = ${leaseUntil},
      "cardStatus" = CASE WHEN j."cardTs" IS NULL AND j."cardStatus" <> 'UNKNOWN' THEN 'POSTING' ELSE j."cardStatus" END
    FROM (SELECT id, "cardStatus" AS prev FROM "AgentJob" WHERE id = ${jobId}) o
    WHERE j.id = o.id AND j."cardStatus" <> 'FAILED' AND j."cardDirtyAt" IS NOT NULL
      AND (j."cardLeaseUntil" IS NULL OR j."cardLeaseUntil" < ${now})
    RETURNING o.prev`
  if (claimed.length === 0) return 'skipped'
  const prevStatus = claimed[0].prev
  const budget: Deadline = { endsAt: Math.min(deadline.endsAt, leaseUntil.getTime()) }

  // 점유 뒤 최신 상태를 읽는다(stateVersion 을 먼저 읽어, 이후 변경은 완료 때 더러운 채로 남는다).
  const job = await prisma.agentJob.findUnique({
    where: { id: jobId },
    include: { agent: { select: { name: true } } },
  })
  if (!job) return 'skipped'
  const approvals = await countPendingApprovals(jobId)
  const hermesApproval = await currentApproval(jobId)
  const v = job.stateVersion

  const release = async (): Promise<CardResult> => {
    await prisma.$executeRaw`
      UPDATE "AgentJob" SET "cardLeaseId" = NULL, "cardLeaseUntil" = NULL
      WHERE "id" = ${jobId} AND "cardLeaseId" = ${leaseId}`
    return 'retry'
  }
  // 실패·애매: 시도 +1(5회면 FAILED), 뒤로 보내 다시 더럽힌다. ambiguousPost 면 UNKNOWN 으로 두어 다음에 찾아본다.
  const fail = async (ambiguousPost: boolean, keepSearch = false): Promise<CardResult> => {
    const n = await prisma.$executeRaw`
      UPDATE "AgentJob" SET
        "cardAttempts" = "cardAttempts" + 1,
        "cardStatus" = CASE WHEN "cardAttempts" + 1 >= ${MAX_ATTEMPTS} THEN 'FAILED'
                            WHEN ${ambiguousPost} AND "cardTs" IS NULL THEN 'UNKNOWN'
                            WHEN NOT ${keepSearch} AND "cardTs" IS NULL AND "cardStatus" = 'POSTING' THEN 'PENDING'
                            ELSE "cardStatus" END,
        "cardRenderedVersion" = 0, "cardDirtyAt" = ${new Date()},
        "cardLeaseId" = NULL, "cardLeaseUntil" = NULL
      WHERE "id" = ${jobId} AND "cardLeaseId" = ${leaseId}`
    return n === 1 ? 'retry' : 'skipped'
  }
  const complete = async (ts: string, result: CardResult): Promise<CardResult> => {
    const n = await prisma.$executeRaw`
      UPDATE "AgentJob" SET
        "cardStatus" = 'POSTED', "cardTs" = ${ts}, "cardRenderedVersion" = ${v},
        "cardApprovalCount" = ${approvals}, "cardAttempts" = 0,
        "cardLeaseId" = NULL, "cardLeaseUntil" = NULL,
        "cardDirtyAt" = CASE WHEN "stateVersion" > ${v} THEN COALESCE("cardDirtyAt", ${new Date()}) ELSE NULL END
      WHERE "id" = ${jobId} AND "cardLeaseId" = ${leaseId}`
    if (n === 1) return result
    // 점유를 잃었다 — 내 오래된 내용이 최신 갱신을 덮었을 수 있으니 조건 없이 더럽혀 다시 보내게 한다.
    await prisma.$executeRaw`
      UPDATE "AgentJob" SET
        "cardRenderedVersion" = 0, "cardDirtyAt" = ${new Date()},
        "cardTs" = COALESCE("cardTs", ${ts}),
        "cardStatus" = CASE WHEN "cardTs" IS NULL AND "cardStatus" <> 'FAILED' THEN 'POSTED' ELSE "cardStatus" END
      WHERE "id" = ${jobId}`
    return 'retry'
  }

  const install = await prisma.slackInstallation.findUnique({
    where: { spaceId: job.spaceId },
    select: { botToken: true, botTokenIv: true, botUserId: true },
  })
  let token: string
  let botUserId: string
  try {
    if (!install) throw new Error('not_installed')
    token = decryptBotToken(install.botToken, install.botTokenIv)
    botUserId = install.botUserId
  } catch {
    await prisma.$executeRaw`
      UPDATE "AgentJob" SET "cardStatus" = 'FAILED', "cardLeaseId" = NULL, "cardLeaseUntil" = NULL
      WHERE "id" = ${jobId} AND "cardLeaseId" = ${leaseId}`
    return 'failed'
  }

  let ts = job.cardTs
  if (!ts && (prevStatus === 'UNKNOWN' || prevStatus === 'POSTING')) {
    // 게시됐을 수 있다(응답 유실·완료 기록 전 크래시) — 다시 보내기 전에 메타데이터로 찾는다.
    const found = await findPostedMessage(
      token,
      job.channelId,
      job.threadTs,
      { eventType: CARD_EVENT_TYPE, key: 'job_id', value: jobId, botUserId },
      budget
    )
    if (found.kind === 'deadline') return release()
    // 검색이 두 번째로 막히면 그대로 게시한다: 중복 카드가 생겨도 취소 버튼은 동작하지만, 카드가 영영 없는 쪽이 더 나쁘다.
    if (found.kind === 'unsearchable' && job.cardAttempts < 1) return fail(false, true)
    if (found.kind === 'found') ts = found.ts
  }

  // 이미 같은 내용이 그려져 있으면 Slack 을 부르지 않는다.
  if (ts && job.cardRenderedVersion === v && job.cardApprovalCount === approvals) {
    return complete(ts, 'skipped')
  }
  if (remainingMs(budget) < CALL_NEEDS_MS) return release()

  const { text, blocks } = renderJobCard(
    job,
    job.agent.name,
    approvals,
    // 크레딧 줄은 강제 모드에서 원장을 쓰는 Job 에만 보인다. 그림자 모드(기본)는 사용자에게 아무것도 바꾸지 않는다.
    enforceOn() && job.creditYearMonth ? { shadow: false } : null,
    hermesApproval
  )
  const metadata = { event_type: CARD_EVENT_TYPE, event_payload: { job_id: jobId } }
  try {
    if (ts) {
      const res = await slackApi(token, 'chat.update', {
        channel: job.channelId,
        ts,
        text,
        blocks,
        metadata,
      })
      if (res.ok) return complete(ts, 'updated')
      return fail(classifyPostError({ res }) === 'ambiguous')
    }
    const res = await slackApi(token, 'chat.postMessage', {
      channel: job.channelId,
      thread_ts: job.threadTs,
      text,
      blocks,
      metadata,
    })
    if (res.ok && typeof res.ts === 'string') return complete(res.ts, 'posted')
    return fail(classifyPostError({ res }) === 'ambiguous')
  } catch (err) {
    return fail(classifyPostError({ err }) === 'ambiguous')
  }
}
