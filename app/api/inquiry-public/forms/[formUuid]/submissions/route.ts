// 공개 문의 제출 API — 무인증·쿠키/세션 없음. 남용 방어(IP 제한·스팸 판정·길이 제한)는 submitInquiry 가 한다.
import { after, NextRequest, NextResponse } from 'next/server'
import { errorResponse } from '@/lib/api-helpers'
import { submitInquiry } from '@/lib/inquiry/submit'
import { runTriageAfterSubmit } from '@/lib/inquiry/ai-triage'
import { publicInquirySubmissionSchema } from '@/lib/validations/inquiry'

export const runtime = 'nodejs'
// after() 의 AI·Slack 시간이 이 함수 시간에 포함된다
export const maxDuration = 60

// zod 한도(본문 5,000자 + 답변 등)보다 넉넉한 원문 상한 — 읽기 전에 content-length 로, 읽은 뒤 길이로 거른다
const MAX_REQUEST_BYTES = 64 * 1024
const MAX_REQUEST_CHARS = 20_000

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
  const parsed = publicInquirySubmissionSchema.safeParse(json)
  if (!parsed.success) {
    return errorResponse('입력값이 올바르지 않습니다', 400, {
      issues: parsed.error.flatten().fieldErrors,
    })
  }

  let result
  try {
    result = await submitInquiry({ formUuid, input: parsed.data, headers: req.headers })
  } catch (err) {
    // Prisma 오류 메시지·인자에는 문의 원문·연락처가 섞일 수 있어 이름·코드만 남긴다
    const code = (err as { code?: unknown } | null)?.code
    console.error('[inquiry-public] submit failed', {
      name: err instanceof Error ? err.name : typeof err,
      code: typeof code === 'string' ? code : undefined,
    })
    return errorResponse('문의를 접수하지 못했습니다. 잠시 후 다시 시도해 주세요', 500)
  }
  if (result.ok) {
    // 응답 후 AI 분석·알림 — NEEDS_REPLY 만(스팸·상한 초과분은 triageState DONE 이라 어차피 건너뜀)
    if (result.status === 'NEEDS_REPLY') after(() => runTriageAfterSubmit(result.conversationId))
    // 스팸 의심도 같은 응답 — 판정 결과를 알려주지 않는다
    // conversationId 는 응답에 넣지 않는다 — 업로드는 허가 토큰 해시로 대화를 찾는다
    return NextResponse.json(
      { ok: true, ...(result.attachUpload ? { attachUpload: result.attachUpload } : {}) },
      { status: 201 }
    )
  }
  if (result.reason === 'INVALID') return errorResponse(result.message, 400)
  if (result.reason === 'NOT_FOUND') return errorResponse('문의 폼을 찾을 수 없습니다', 404)
  if (result.reason === 'IDENTITY_REQUIRED') {
    return errorResponse('로그인 후 문의해 주세요', 401, { reason: result.reason })
  }
  if (result.reason === 'IDENTITY_INVALID') {
    return errorResponse('계정 확인이 만료됐습니다', 409, { reason: result.reason })
  }
  // 제한·구독 차단 사유는 노출하지 않는다
  return errorResponse('지금은 접수할 수 없습니다. 잠시 후 다시 시도해 주세요', 429)
}
