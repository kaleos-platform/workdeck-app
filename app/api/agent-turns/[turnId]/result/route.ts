import { after, NextResponse, type NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { drainThread, finishTurn } from '@/lib/agent/turns/queue'
import { deliverJobCard } from '@/lib/agent/jobs/card'
import { deliverReply } from '@/lib/agent/turns/reply'
import { runAndFinishTurn } from '@/lib/agent/turns/workdeck-executor'
import { requireAgentWorker } from '@/lib/agent/turns/worker'
import { replyTextFor, type ExecutorResult } from '@/lib/agent/turns/types'

export const runtime = 'nodejs'

const MAX_TEXT = 40_000
const MAX_ERROR = 2_000
const PROCESS_BUDGET_MS = 280_000

const bad = (message: string) => NextResponse.json({ message }, { status: 400 })

/** body 를 엄격히 읽는다. requester·workId 같은 다른 필드는 무시한다. */
function parseResult(body: unknown): ExecutorResult | null {
  if (typeof body !== 'object' || body === null) return null
  const b = body as Record<string, unknown>
  if (b.ok === true) {
    return typeof b.text === 'string' && b.text.trim() !== '' && b.text.length <= MAX_TEXT
      ? { ok: true, text: b.text }
      : null
  }
  if (b.ok === false) {
    return typeof b.error === 'string' && b.error !== '' && b.error.length <= MAX_ERROR
      ? { ok: false, error: b.error }
      : null
  }
  return null
}

/** POST /api/agent-turns/:turnId/result — 커넥터가 작업 결과를 제출한다(멱등). */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ turnId: string }> }
) {
  const start = Date.now()
  const worker = await requireAgentWorker(request.headers)
  if ('error' in worker) return worker.error
  const { turnId } = await params
  let raw: unknown
  try {
    raw = await request.json()
  } catch {
    return bad('JSON 본문이 필요합니다')
  }
  const result = parseResult(raw)
  if (!result) return bad('본문 형식이 올바르지 않습니다')

  const turn = await prisma.agentTurn.findFirst({
    where: {
      id: turnId,
      agentId: worker.agentId,
      spaceId: worker.spaceId,
      executor: 'hermes',
      ...(worker.lane === 'all' ? {} : { untrustedContext: worker.lane === 'untrusted' }),
    },
    select: { id: true, spaceId: true, channelId: true, threadTs: true, jobId: true },
  })
  if (!turn) return NextResponse.json({ message: '작업을 찾을 수 없습니다' }, { status: 404 })

  if (!(await finishTurn(turn.id, result, replyTextFor(result)))) {
    // 정상 중복(DONE)과 늦은 제출(기한 정리로 FAILED, 미시작 QUEUED)을 구분할 수 있게 상태를 알린다.
    const cur = await prisma.agentTurn.findUnique({
      where: { id: turn.id },
      select: { status: true },
    })
    if (cur?.status === 'FAILED' || cur?.status === 'QUEUED') {
      console.warn(`[agent-turns] 늦은 결과 제출 무시: turn=${turn.id} status=${cur.status}`)
    }
    return NextResponse.json({ duplicate: true, status: cur?.status })
  }
  const deadline = { endsAt: start + PROCESS_BUDGET_MS }
  after(() =>
    deliverReply(turn.id, deadline)
      // Job 카드를 바로 갱신한다(실패해도 tick 이 이어받는다).
      .then(() => (turn.jobId ? deliverJobCard(turn.jobId, deadline) : undefined))
      .catch((err) => console.error('[agent-turns] Job 카드 갱신 에러:', err))
      .then(() => drainThread(turn, deadline, (t) => runAndFinishTurn(t, deadline)))
      .catch((err) => console.error('[agent-turns] 답글·후속 처리 에러:', err))
  )
  return NextResponse.json({ ok: true })
}
