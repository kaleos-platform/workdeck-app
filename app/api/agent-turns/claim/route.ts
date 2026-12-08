import { NextResponse, type NextRequest } from 'next/server'
import { claimHermesTurn } from '@/lib/agent/turns/queue'
import { formatTurnPrompt } from '@/lib/agent/turns/context'
import { requireAgentWorker } from '@/lib/agent/turns/worker'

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
  const t = await claimHermesTurn(worker.agentId, workerId)
  if (!t) return NextResponse.json({ turn: null }, { headers: NO_STORE })
  // requesterUserId·url_private 등 커넥터가 몰라도 되는 값은 내보내지 않는다.
  return NextResponse.json(
    {
      turn: {
        id: t.id,
        workId: t.workId,
        sessionKey: `wd:${t.agentId}:${t.channelId}:${t.threadTs}`,
        prompt: formatTurnPrompt(t.input),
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
}
