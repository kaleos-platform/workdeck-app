import { NextResponse, type NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { LaneForbiddenError, releaseLane, resolveLane } from '@/lib/agent/turns/lane'
import { requireAgentWorker } from '@/lib/agent/turns/worker'

export const runtime = 'nodejs'

/**
 * POST /api/agent-turns/:turnId/run-ended — 커넥터가 "Hermes run 이 끝났음(또는 runId 를 잃어 알 수 없음)"을 알린다.
 * body { uncertain?: boolean }. 칸은 이 호출로만 비워진다(턴이 취소·만료로 FAILED 가 돼도 칸은 busy).
 * 멱등이고, 이 턴이 호출자 칸을 쥐고 있지 않거나 이미 uncertain 인 칸이면 아무것도 하지 않는다(200).
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ turnId: string }> }
) {
  const worker = await requireAgentWorker(request.headers)
  if ('error' in worker) return worker.error
  const { turnId } = await params
  let uncertain = false
  try {
    const body = (await request.json()) as { uncertain?: unknown } | null
    if (body && typeof body === 'object' && body.uncertain !== undefined) {
      if (typeof body.uncertain !== 'boolean')
        return NextResponse.json({ message: '본문 형식이 올바르지 않습니다' }, { status: 400 })
      uncertain = body.uncertain
    }
  } catch {
    // 본문 없음 = 일반 종료 확인
  }
  let lane
  try {
    lane = await resolveLane(prisma, worker.agentId, worker.tokenId)
  } catch (e) {
    if (e instanceof LaneForbiddenError)
      return NextResponse.json({ message: e.message }, { status: 403 })
    throw e
  }
  const turn = await prisma.agentTurn.findFirst({
    where: {
      id: turnId,
      agentId: worker.agentId,
      spaceId: worker.spaceId,
      executor: 'hermes',
      ...(lane === 'all' ? {} : { untrustedContext: lane === 'untrusted' }),
    },
    select: { id: true },
  })
  if (!turn) return NextResponse.json({ message: '작업을 찾을 수 없습니다' }, { status: 404 })
  // 호출자 칸만 처리한다 — 다른 신뢰 등급 토큰이 남의 칸을 풀거나 uncertain 표시하지 못한다.
  await releaseLane(worker.agentId, turn.id, uncertain, lane)
  return NextResponse.json({ ok: true })
}
