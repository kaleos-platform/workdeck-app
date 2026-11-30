// 공개 보충 질문 API — 무인증. 남용·비용 방어(스팸 판정·IP 제한·예산 예약)는 followupInquiry 가 한다.
import { NextRequest, NextResponse } from 'next/server'
import { errorResponse } from '@/lib/api-helpers'
import { followupInquiry } from '@/lib/inquiry/followup'
import { publicFollowupSchema } from '@/lib/validations/inquiry'

export const runtime = 'nodejs'
export const maxDuration = 30

const MAX_REQUEST_BYTES = 32 * 1024
const MAX_REQUEST_CHARS = 12_000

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
  const parsed = publicFollowupSchema.safeParse(json)
  if (!parsed.success) return errorResponse('입력값이 올바르지 않습니다', 400)

  let result
  try {
    result = await followupInquiry({ formUuid, input: parsed.data, headers: req.headers })
  } catch (err) {
    // 본문이 섞일 수 있어 이름만 남긴다
    console.error('[inquiry-public] followup failed', {
      name: err instanceof Error ? err.name : typeof err,
    })
    // 보충 질문은 선택 단계 — 실패해도 질문 없이 진행하게 한다
    return NextResponse.json({ questions: [] })
  }
  if (result.ok) return NextResponse.json({ questions: result.questions })
  if (result.reason === 'NOT_FOUND') return errorResponse('문의 폼을 찾을 수 없습니다', 404)
  // 제한 사유는 노출하지 않는다
  return errorResponse('지금은 요청할 수 없습니다. 잠시 후 다시 시도해 주세요', 429)
}
