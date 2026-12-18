import { after, NextResponse, type NextRequest } from 'next/server'
import { deliverJobCard } from '@/lib/agent/jobs/card'
import { claimHermesTurn, finishTurn } from '@/lib/agent/turns/queue'
import { LaneForbiddenError, releaseLane } from '@/lib/agent/turns/lane'
import { loadMessengerAgents, requesterStillAllowed } from '@/lib/agent/turns/gate'
import { NOT_ALLOWED, replyTextFor, type ExecutorResult } from '@/lib/agent/turns/types'
import { formatTurnPrompt } from '@/lib/agent/turns/context'
import { requireAgentWorker } from '@/lib/agent/turns/worker'
import { prisma } from '@/lib/prisma'

export const runtime = 'nodejs'

const NO_STORE = { 'Cache-Control': 'no-store' }

/** GET /api/agent-turns/claim?workerId= — Hermes 커넥터가 이 에이전트의 다음 작업 하나를 받는다. */
export async function GET(request: NextRequest) {
  const worker = await requireAgentWorker(request.headers)
  if ('error' in worker) return worker.error
  const workerId = request.nextUrl.searchParams.get('workerId')
  if (!workerId || workerId.length > 100) {
    return NextResponse.json({ message: 'workerId 가 필요합니다' }, { status: 400 })
  }
  let t: Awaited<ReturnType<typeof claimHermesTurn>>
  try {
    t = await claimHermesTurn(worker.agentId, workerId, worker.tokenId)
  } catch (e) {
    if (e instanceof LaneForbiddenError)
      return NextResponse.json({ message: e.message }, { status: 403 })
    throw e
  }
  if (!t) return NextResponse.json({ turn: null }, { headers: NO_STORE })
  // 대기 중 허용 목록·구성원이 바뀌었을 수 있어 claim 직후 다시 확인한다(답글은 tick 이 게시한다).
  // 확인이 실패하면 자격이 발급된 채 RUNNING 으로 남지 않게 FAILED 로 닫는다.
  // 연결기는 이 턴을 받은 적이 없어 run 이 없음이 보장되므로, 닫은 뒤 서버가 직접 칸을 해제한다(uncertain 칸은 releaseLane 이 건드리지 않는다).
  // 해제까지 실패하면 칸은 막힌 채 남고 크론 알림이 잡는다.
  const fail = async (error: string, replyText?: string) => {
    const r: ExecutorResult = { ok: false, error }
    try {
      return await finishTurn(t.id, r, replyText ?? replyTextFor(r))
    } finally {
      await releaseLane(t.agentId, t.id, false)
    }
  }
  const none = () => NextResponse.json({ turn: null }, { headers: NO_STORE })
  try {
    const agent = (await loadMessengerAgents(t.spaceId)).find((a) => a.id === t.agentId)
    if (!agent || agent.executor !== t.executor) {
      await fail('agent unavailable')
      return none()
    }
    if (!(await requesterStillAllowed(agent, t.spaceId, t.requesterUserId))) {
      await fail('requester no longer allowed', NOT_ALLOWED)
      return none()
    }
    const requester = await prisma.user.findUnique({
      where: { id: t.requesterUserId },
      select: { name: true },
    })
    // RUNNING 이 된 Job 카드를 바로 갱신한다(실패해도 tick 이 이어받는다).
    const { jobId } = t
    if (jobId) {
      after(() =>
        deliverJobCard(jobId, { endsAt: Date.now() + 30_000 }).catch((err) =>
          console.error('[agent-turns] Job 카드 갱신 에러:', err)
        )
      )
    }
    // requesterUserId·url_private 등 커넥터가 몰라도 되는 값은 내보내지 않는다.
    return NextResponse.json(
      {
        turn: {
          id: t.id,
          workId: t.workId,
          jobId: t.jobId,
          // 신뢰 여부를 세션 키에 넣어 trusted 작업이 untrusted Hermes 세션을 이어받지 않게 한다.
          sessionKey: `wd:${t.agentId}:${t.channelId}:${t.threadTs}:${t.untrustedContext ? 'u' : 't'}`,
          untrustedContext: t.untrustedContext,
          prompt: formatTurnPrompt(t.input, { name: requester?.name ?? null }),
          files: t.input.files.map((f) => ({
            id: f.id,
            name: f.name,
            mimetype: f.mimetype,
            size: f.size,
          })),
          credential: t.credential,
          deadlineAt: t.deadlineAt.toISOString(),
        },
      },
      { headers: NO_STORE }
    )
  } catch (e) {
    console.error('[agent-turns] claim 재확인 실패:', e instanceof Error ? e.name : 'unknown')
    // 닫기까지 실패해도 500 을 주지 않는다(남은 RUNNING 은 기한 정리가 닫는다).
    try {
      await fail('claim recheck failed')
    } catch (e2) {
      console.error('[agent-turns] 실패 처리 오류:', e2 instanceof Error ? e2.name : 'unknown')
    }
    return none()
  }
}
