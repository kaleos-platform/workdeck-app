// 문의 사진 업로드 — 무인증 공개 경로. 실제 관문은 접수 직후 발급한 일회용 허가 토큰이다.
import { NextRequest, NextResponse } from 'next/server'
import { checkRateLimit } from '@/lib/hiring/applications'
import { isAttachTokenFormat, peekAttachGrant } from '@/lib/inquiry/attachments/grant'
import { INQUIRY_ATTACH_MAX_REQUEST_BYTES } from '@/lib/inquiry/attachments/policy'
import { uploadInquiryAttachments } from '@/lib/inquiry/attachments/upload'
import { inquiryIpHash } from '@/lib/inquiry/submit'
import { prisma } from '@/lib/prisma'

export const runtime = 'nodejs'
export const maxDuration = 60

type Params = { params: Promise<{ formUuid: string }> }

const fail = (status: number) => NextResponse.json({ ok: false }, { status })

export async function POST(req: NextRequest, { params }: Params) {
  const { formUuid } = await params

  const lenHeader = req.headers.get('content-length')
  if (lenHeader === null || !/^\d+$/.test(lenHeader)) return fail(411)
  if (Number(lenHeader) > INQUIRY_ATTACH_MAX_REQUEST_BYTES) return fail(413)

  // ponytail: checkRateLimit 은 인스턴스별 메모리라 보조 수단(인스턴스 수만큼 상한이 늘어남). 실제 관문은 일회용 허가.
  if (!checkRateLimit('inquiry-attach:' + inquiryIpHash(req.headers))) return fail(429)

  // 본문을 읽기 전에 토큰부터 — 잘못된 토큰은 파싱 없이 거절
  const token = req.headers.get('x-inquiry-attach-token') ?? ''
  if (!isAttachTokenFormat(token) || !(await peekAttachGrant(prisma, formUuid, token, new Date())))
    return fail(403)

  // Content-Length 는 거짓일 수 있어 누적 바이트로 다시 끊는다
  const chunks: Uint8Array[] = []
  let received = 0
  if (req.body) {
    const reader = req.body.getReader()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        received += value.byteLength
        if (received > INQUIRY_ATTACH_MAX_REQUEST_BYTES) {
          await reader.cancel().catch(() => {})
          return fail(413)
        }
        chunks.push(value)
      }
    } catch {
      return fail(400)
    }
  }

  let form: FormData
  try {
    const ct = req.headers.get('content-type') ?? ''
    form = await new Response(Buffer.concat(chunks), { headers: { 'content-type': ct } }).formData()
  } catch {
    return fail(400)
  }
  const files = form.getAll('files').filter((v): v is File => v instanceof File)

  let result
  try {
    result = await uploadInquiryAttachments({ formUuid, token, files, now: new Date() })
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code
    console.error('[inquiry-attach] upload failed', {
      name: err instanceof Error ? err.name : typeof err,
      code: typeof code === 'string' ? code : undefined,
    })
    return fail(503)
  }
  if (!result.ok) return fail(result.status)
  return NextResponse.json({ ok: true, count: result.count }, { status: 201 })
}
