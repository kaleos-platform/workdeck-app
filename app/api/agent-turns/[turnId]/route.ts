import { NextResponse, type NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { LaneForbiddenError, resolveLane } from '@/lib/agent/turns/lane'
import { requireAgentWorker } from '@/lib/agent/turns/worker'
import { readPendingApproval } from '@/lib/agent/turns/approval'

export const runtime = 'nodejs'

/**
 * GET /api/agent-turns/:turnId — 커넥터가 자기 칸(lane)의 턴 상태만 확인한다(취소·기한 만료 감지용).
 * 다른 에이전트·다른 신뢰 등급 칸의 턴은 404.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ turnId: string }> }
) {
  const worker = await requireAgentWorker(request.headers)
  if ('error' in worker) return worker.error
  const { turnId } = await params
  const headers = { 'Cache-Control': 'no-store' }
  let lane
  try {
    lane = await resolveLane(prisma, worker.agentId, worker.tokenId)
  } catch (e) {
    if (e instanceof LaneForbiddenError)
      return NextResponse.json({ message: e.message }, { status: 403, headers })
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
    select: { status: true, pendingApproval: true },
  })
  if (!turn)
    return NextResponse.json({ message: '작업을 찾을 수 없습니다' }, { status: 404, headers })
  // 승인 요청이 있으면 key·결정만 알린다(결정 전에는 decision null). 하위 호환: 기존 status 유지.
  const a = readPendingApproval(turn.pendingApproval)
  const approval = a ? { key: a.key, decision: a.decision ?? null } : null
  return NextResponse.json({ status: turn.status, approval }, { headers })
}
