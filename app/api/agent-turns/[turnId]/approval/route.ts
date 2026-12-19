import { after, NextResponse, type NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { withTxRetry } from '@/lib/concurrency'
import { lockJob } from '@/lib/agent/jobs/state'
import { deliverJobCard } from '@/lib/agent/jobs/card'
import { requireAgentWorker } from '@/lib/agent/turns/worker'
import { finishToolAudit, startToolAudit } from '@/lib/agent/audit'
import {
  APPROVAL_KEY_RE,
  APPROVAL_MAX_COMMAND,
  APPROVAL_MAX_DESCRIPTION,
  APPROVAL_OUTCOMES,
  readPendingApproval,
  type ApprovalOutcome,
} from '@/lib/agent/turns/approval'

export const runtime = 'nodejs'

const bad = (message: string) => NextResponse.json({ message }, { status: 400 })
const CARD_BUDGET_MS = 30_000

/**
 * POST /api/agent-turns/:turnId/approval — 커넥터가 Hermes 명령 승인 요청(requested)과 적용 결과(resolved)를 알린다.
 * requested 는 trusted 칸 토큰 + 이 칸의 RUNNING 턴만. resolved 는 턴이 끝난 뒤에도 같은 칸·같은 key 면 받는다.
 * 저장은 항상 같은 트랜잭션에서 Job stateVersion + 1(진행 중 카드 발신이 옛 내용을 읽었어도 더러움이 남는다).
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ turnId: string }> }
) {
  const worker = await requireAgentWorker(request.headers)
  if ('error' in worker) return worker.error
  if (worker.lane !== 'trusted')
    return NextResponse.json({ message: 'trusted 칸 토큰이 필요합니다' }, { status: 403 })
  const { turnId } = await params
  let raw: unknown
  try {
    raw = await request.json()
  } catch {
    return bad('JSON 본문이 필요합니다')
  }
  if (typeof raw !== 'object' || raw === null) return bad('본문 형식이 올바르지 않습니다')
  const b = raw as Record<string, unknown>
  if (typeof b.key !== 'string' || !APPROVAL_KEY_RE.test(b.key))
    return bad('key 형식이 올바르지 않습니다')
  const key = b.key

  const turn = await prisma.agentTurn.findFirst({
    where: {
      id: turnId,
      agentId: worker.agentId,
      spaceId: worker.spaceId,
      executor: 'hermes',
      untrustedContext: false,
    },
    select: {
      id: true,
      spaceId: true,
      workId: true,
      status: true,
      jobId: true,
      pendingApproval: true,
    },
  })
  if (!turn) return NextResponse.json({ message: '작업을 찾을 수 없습니다' }, { status: 404 })
  const cur = readPendingApproval(turn.pendingApproval)
  const deliver = (jobId: string) =>
    after(async () => {
      // 카드 전달은 예외를 밖으로 내지 않고, 실패해도 tick 이 이어받는다.
      await deliverJobCard(jobId, { endsAt: Date.now() + CARD_BUDGET_MS })
    })

  if (b.event === 'requested') {
    if (
      typeof b.command !== 'string' ||
      b.command === '' ||
      b.command.length > APPROVAL_MAX_COMMAND
    )
      return bad('command 형식이 올바르지 않습니다')
    if (typeof b.description !== 'string') return bad('description 형식이 올바르지 않습니다')
    if (turn.status !== 'RUNNING')
      return NextResponse.json({ message: '진행 중인 작업이 아닙니다' }, { status: 409 })
    if (!turn.jobId) return NextResponse.json({ relay: false })
    // 같은 key 는 멱등 — 이미 저장됐으니 결정만 돌려준다.
    if (cur?.key === key) return NextResponse.json({ relay: true, decision: cur.decision ?? null })
    const next = {
      key,
      description: b.description.slice(0, APPROVAL_MAX_DESCRIPTION),
      command: b.command, // 자르거나 바꾸지 않는다 — 사람이 보는 명령과 승인되는 명령이 같아야 한다.
      requestedAt: new Date().toISOString(),
    }
    const jobId = turn.jobId
    const stored = await prisma
      .$transaction(async (tx) => {
        const touched = await tx.$executeRaw`
        UPDATE "AgentJob" SET "stateVersion" = "stateVersion" + 1,
          "cardDirtyAt" = COALESCE("cardDirtyAt", ${new Date()})
        WHERE "id" = ${jobId} AND "cardStatus" <> 'FAILED'`
        if (touched === 0) return 'no-card' as const
        const n = await tx.agentTurn.updateMany({
          where: { id: turn.id, status: 'RUNNING' },
          data: { pendingApproval: next },
        })
        if (n.count === 0) throw new TurnNotRunning()
        return 'ok' as const
      })
      .catch((e) => {
        if (e instanceof TurnNotRunning) return 'not-running' as const
        throw e
      })
    if (stored === 'no-card') return NextResponse.json({ relay: false })
    if (stored === 'not-running')
      return NextResponse.json({ message: '진행 중인 작업이 아닙니다' }, { status: 409 })
    deliver(jobId)
    return NextResponse.json({ relay: true, decision: null })
  }

  if (b.event === 'resolved') {
    if (!(APPROVAL_OUTCOMES as readonly unknown[]).includes(b.outcome))
      return bad('outcome 값이 올바르지 않습니다')
    const outcome = b.outcome as ApprovalOutcome
    // key 가 현재 것이 아니거나 이미 결과가 있으면 무시(멱등). 연결기가 재시도하지 않도록 200.
    if (!cur || cur.key !== key || cur.outcome)
      return NextResponse.json({ ok: true, ignored: true })
    const jobId = turn.jobId
    // 잠금 순서(Job → 턴)를 지키고 교착 시 다시 실행한다(조건부 UPDATE 라 멱등).
    const done = await withTxRetry(() =>
      prisma.$transaction(async (tx) => {
        if (jobId) await lockJob(tx, jobId)
        const n = await tx.$executeRaw`
        UPDATE "AgentTurn" SET "pendingApproval" = "pendingApproval" || jsonb_build_object('outcome', ${outcome}::text)
        WHERE "id" = ${turn.id} AND "pendingApproval"->>'key' = ${key} AND "pendingApproval"->'outcome' IS NULL`
        if (n === 0) return false
        // 종료된 Job 의 카드는 다시 그리지 않는다.
        if (jobId)
          await tx.$executeRaw`
          UPDATE "AgentJob" SET "stateVersion" = "stateVersion" + 1,
            "cardDirtyAt" = COALESCE("cardDirtyAt", ${new Date()})
          WHERE "id" = ${jobId} AND "cardStatus" <> 'FAILED' AND "status" IN ('QUEUED', 'RUNNING')`
        return true
      })
    )
    if (!done) return NextResponse.json({ ok: true, ignored: true })
    // 적용 결과 감사 기록(결과는 이미 반영됐으니 실패해도 응답은 막지 않는다).
    try {
      const id = await startToolAudit({
        spaceId: turn.spaceId,
        workId: turn.workId,
        actor: { type: 'system', id: worker.agentId },
        requesterUserId: null,
        tool: 'agent-turn.approval.result',
        args: { key, outcome, choice: cur.decision ?? null },
      })
      await finishToolAudit(id, { outcome: 'ok', durationMs: 0, decryptedCredentialIds: [] })
    } catch (e) {
      console.error('[agent-turns] 승인 결과 감사 기록 실패:', e)
    }
    if (jobId) deliver(jobId)
    return NextResponse.json({ ok: true })
  }
  return bad('event 값이 올바르지 않습니다')
}

class TurnNotRunning extends Error {}
