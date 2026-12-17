import { NextResponse, type NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAgentWorker } from '@/lib/agent/turns/worker'

export const runtime = 'nodejs'

/** GET /api/agent-turns/:turnId — 커넥터가 자기 에이전트 턴의 상태만 확인한다(취소·기한 만료 감지용). */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ turnId: string }> }
) {
  const worker = await requireAgentWorker(request.headers)
  if ('error' in worker) return worker.error
  const { turnId } = await params
  const turn = await prisma.agentTurn.findFirst({
    where: { id: turnId, agentId: worker.agentId, spaceId: worker.spaceId, executor: 'hermes' },
    select: { status: true },
  })
  const headers = { 'Cache-Control': 'no-store' }
  if (!turn)
    return NextResponse.json({ message: '작업을 찾을 수 없습니다' }, { status: 404, headers })
  return NextResponse.json({ status: turn.status }, { headers })
}
