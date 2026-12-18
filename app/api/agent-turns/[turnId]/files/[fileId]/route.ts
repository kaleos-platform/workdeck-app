import { NextResponse, type NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { decryptBotToken } from '@/lib/slack/token-crypto'
import { downloadSlackImage } from '@/lib/agent/turns/context'
import { requireAgentWorker } from '@/lib/agent/turns/worker'
import type { TurnInput } from '@/lib/agent/turns/types'

export const runtime = 'nodejs'

const notFound = () => NextResponse.json({ message: '파일을 찾을 수 없습니다' }, { status: 404 })

/** GET /api/agent-turns/:turnId/files/:fileId — 이 에이전트의 RUNNING 작업 입력에 있는 이미지 원본 바이트. */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ turnId: string; fileId: string }> }
) {
  const worker = await requireAgentWorker(request.headers)
  if ('error' in worker) return worker.error
  const { turnId, fileId } = await params
  const turn = await prisma.agentTurn.findFirst({
    where: {
      id: turnId,
      agentId: worker.agentId,
      spaceId: worker.spaceId,
      executor: 'hermes',
      status: 'RUNNING',
      ...(worker.lane === 'all' ? {} : { untrustedContext: worker.lane === 'untrusted' }),
    },
    select: { input: true },
  })
  const file = (turn?.input as unknown as TurnInput | undefined)?.files?.find(
    (f) => f.id === fileId
  )
  if (!turn || !file) return notFound()
  let img: Awaited<ReturnType<typeof downloadSlackImage>>
  try {
    const inst = await prisma.slackInstallation.findUnique({
      where: { spaceId: worker.spaceId },
      select: { botToken: true, botTokenIv: true },
    })
    if (!inst) return notFound()
    img = await downloadSlackImage(decryptBotToken(inst.botToken, inst.botTokenIv), file)
  } catch (e) {
    // 토큰·요청 URL 이 메시지에 섞이지 않게 오류 종류만 남긴다.
    console.error('[agent-turns] 파일 내려받기 실패:', e instanceof Error ? e.name : 'unknown')
    return notFound()
  }
  if (!img) return notFound()
  return new NextResponse(new Uint8Array(img.bytes), {
    headers: { 'Content-Type': img.mediaType, 'Cache-Control': 'no-store' },
  })
}
