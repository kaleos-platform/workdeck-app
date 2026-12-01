// 공개 위젯 익명 건수 이벤트 — 무인증. 한도·중복도 204 로 숨긴다(조작 시도에 단서를 주지 않음).
import { NextRequest } from 'next/server'
import { z } from 'zod'
import { errorResponse } from '@/lib/api-helpers'
import { recordChatEvent } from '@/lib/inquiry/chat-stats'

export const runtime = 'nodejs'

const MAX_REQUEST_CHARS = 1_000
const bodySchema = z.object({ type: z.enum(['resolved', 'intake_started']), chatId: z.uuid() })

type Params = { params: Promise<{ formUuid: string }> }

export async function POST(req: NextRequest, { params }: Params) {
  const { formUuid } = await params
  if (Number(req.headers.get('content-length') ?? 0) > MAX_REQUEST_CHARS) {
    return errorResponse('요청이 너무 큽니다', 413)
  }
  const raw = await req.text()
  if (raw.length > MAX_REQUEST_CHARS) return errorResponse('요청이 너무 큽니다', 413)
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return errorResponse('잘못된 요청 형식입니다', 400)
  }
  const parsed = bodySchema.safeParse(json)
  if (!parsed.success) return errorResponse('입력값이 올바르지 않습니다', 400)

  try {
    const r = await recordChatEvent({ formUuid, ...parsed.data, headers: req.headers })
    if (r === 'not_found') return errorResponse('문의 폼을 찾을 수 없습니다', 404)
  } catch (err) {
    console.error('[inquiry-public] chat-event failed', {
      name: err instanceof Error ? err.name : typeof err,
    })
  }
  return new Response(null, { status: 204 })
}
