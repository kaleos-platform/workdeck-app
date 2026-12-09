/**
 * 로고 업로드 — ADMIN 이상 + Origin 확인. PNG·JPG(매직 바이트 확인), 1MB 이하.
 * SVG 는 받지 않는다(메일 호환·스크립트 위험). 공개 URL 을 돌려주면 폼이 logoUrl 로 저장한다.
 * 업로드만 하고 저장하지 않은 객체는 남는다 — ponytail: 1MB × 취소 횟수라 감수, 쌓이면 참조 없는 객체 정리 cron.
 */
import { NextRequest, NextResponse } from 'next/server'
import { randomUUID } from 'node:crypto'
import { errorResponse } from '@/lib/api-helpers'
import { requireCompanyWrite } from '@/lib/company/guard'
import { SALES_CONTENT_BUCKET, uploadStorageBytes } from '@/lib/supabase/storage'

type Ctx = { params: Promise<{ spaceId: string }> }

const MAX_LOGO_BYTES = 1024 * 1024

function sniff(bytes: Buffer): { ext: 'png' | 'jpg'; mime: string } | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
    return { ext: 'png', mime: 'image/png' }
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: 'jpg', mime: 'image/jpeg' }
  }
  return null
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const { spaceId } = await params
  const auth = await requireCompanyWrite(req, spaceId)
  if ('error' in auth) return auth.error

  // 본문을 읽기 전에 크기부터 거른다(멀티파트 오버헤드 여유 64KB)
  const length = Number(req.headers.get('content-length') ?? '')
  if (!Number.isFinite(length) || length <= 0 || length > MAX_LOGO_BYTES + 64 * 1024) {
    return errorResponse('로고는 1MB 이하 PNG·JPG만 올릴 수 있습니다', 413)
  }
  const form = await req.formData().catch(() => null)
  const file = form?.get('file')
  if (!(file instanceof File)) return errorResponse('파일이 필요합니다', 400)
  if (file.size > MAX_LOGO_BYTES) return errorResponse('로고는 1MB 이하만 올릴 수 있습니다', 413)

  const bytes = Buffer.from(await file.arrayBuffer())
  const kind = sniff(bytes)
  if (!kind) return errorResponse('PNG 또는 JPG 파일만 올릴 수 있습니다', 415)

  const url = await uploadStorageBytes(
    SALES_CONTENT_BUCKET,
    `${spaceId}/brand-assets/${randomUUID()}.${kind.ext}`,
    bytes,
    kind.mime
  )
  return NextResponse.json({ url }, { status: 201 })
}
