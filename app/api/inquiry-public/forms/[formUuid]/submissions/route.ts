// 공개 문의 제출 API — 무인증·쿠키/세션 없음. 남용 방어(IP 제한·스팸 판정·길이 제한)는 submitInquiry 가 한다.
import { NextRequest, NextResponse } from 'next/server'
import { errorResponse } from '@/lib/api-helpers'
import { submitInquiry } from '@/lib/inquiry/submit'
import { publicInquirySubmissionSchema } from '@/lib/validations/inquiry'

export const runtime = 'nodejs'

// zod 한도(본문 5,000자 + 답변 등)보다 넉넉한 원문 상한 — 파싱 전에 거른다
const MAX_REQUEST_CHARS = 20_000

type Params = { params: Promise<{ formUuid: string }> }

export async function POST(req: NextRequest, { params }: Params) {
  const { formUuid } = await params

  const raw = await req.text()
  if (raw.length > MAX_REQUEST_CHARS) return errorResponse('요청이 너무 큽니다', 413)
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return errorResponse('잘못된 요청 형식입니다', 400)
  }
  const parsed = publicInquirySubmissionSchema.safeParse(json)
  if (!parsed.success) {
    return errorResponse('입력값이 올바르지 않습니다', 400, {
      issues: parsed.error.flatten().fieldErrors,
    })
  }

  const result = await submitInquiry({ formUuid, input: parsed.data, headers: req.headers })
  if (result.ok) {
    // 스팸 의심도 같은 응답 — 판정 결과를 알려주지 않는다
    return NextResponse.json({ ok: true }, { status: 201 })
  }
  if (result.reason === 'INVALID') return errorResponse(result.message, 400)
  if (result.reason === 'NOT_FOUND') return errorResponse('문의 폼을 찾을 수 없습니다', 404)
  // 제한·구독 차단 사유는 노출하지 않는다
  return errorResponse('지금은 접수할 수 없습니다. 잠시 후 다시 시도해 주세요', 429)
}
