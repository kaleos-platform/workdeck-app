// 공개 FAQ 답변 API — 무인증. 남용·비용 방어(PII 차단·IP 제한·예산 예약)는 answerChatQuestion 이 한다.
import { NextRequest, NextResponse } from 'next/server'
import { errorResponse } from '@/lib/api-helpers'
import { answerChatQuestion } from '@/lib/inquiry/chat-answer'
import { verifyFormToken } from '@/lib/inquiry/spam'
import { publicChatAnswerSchema } from '@/lib/validations/inquiry'

export const runtime = 'nodejs'
export const maxDuration = 30

const MAX_REQUEST_BYTES = 32 * 1024
const MAX_REQUEST_CHARS = 8_000

type Params = { params: Promise<{ formUuid: string }> }

export async function POST(req: NextRequest, { params }: Params) {
  const { formUuid } = await params

  if (Number(req.headers.get('content-length') ?? 0) > MAX_REQUEST_BYTES) {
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
  const parsed = publicChatAnswerSchema.safeParse(json)
  if (!parsed.success) return errorResponse('입력값이 올바르지 않습니다', 400)

  // 폼 렌더 토큰이 없거나 위조·만료면 AI 호출·예산 예약 없이 접수 대화로 넘긴다(첫 질문은 2초 안일 수 있어 too_fast 는 허용)
  const tokenState = verifyFormToken(formUuid, parsed.data.token, Date.now())
  if (tokenState !== 'ok' && tokenState !== 'too_fast') {
    return NextResponse.json({ kind: 'intake', reason: 'unavailable' })
  }

  let result
  try {
    result = await answerChatQuestion({ formUuid, input: parsed.data, headers: req.headers })
  } catch (err) {
    console.error('[inquiry-public] answer failed', {
      name: err instanceof Error ? err.name : typeof err,
    })
    return NextResponse.json({ kind: 'intake', reason: 'unavailable' })
  }
  if (result.ok) {
    return NextResponse.json(
      result.kind === 'answer'
        ? { kind: 'answer', text: result.text, sig: result.sig }
        : { kind: 'intake', reason: result.reason }
    )
  }
  if (result.reason === 'NOT_FOUND') return errorResponse('문의 폼을 찾을 수 없습니다', 404)
  return errorResponse('지금은 요청할 수 없습니다. 잠시 후 다시 시도해 주세요', 429)
}
