import { NextRequest, NextResponse } from 'next/server'
import { resolveDeckContext, errorResponse } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { signInquiryFile } from '@/lib/inquiry/attachments/storage'

type Params = { params: Promise<{ id: string }> }

// 문의 첨부 열람 — MEMBER 이상 읽기. 저장 경로는 응답에 싣지 않고 10분짜리 서명 URL만 준다.
export async function GET(_req: NextRequest, { params }: Params) {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID)
  if ('error' in resolved) return resolved.error
  const { id } = await params
  const spaceId = resolved.space.id

  const conv = await prisma.inquiryConversation.findFirst({
    where: { id, spaceId },
    select: { id: true },
  })
  if (!conv) return errorResponse('문의를 찾을 수 없습니다', 404)

  const rows = await prisma.inquiryAttachment.findMany({
    where: { conversationId: id, spaceId, deletedAt: null },
    orderBy: { createdAt: 'asc' },
    select: { id: true, path: true, mimeType: true, sizeBytes: true },
  })
  const attachments = await Promise.all(
    rows.map(async (r) => ({
      id: r.id,
      url: await signInquiryFile(r.path, 600),
      mimeType: r.mimeType,
      sizeBytes: r.sizeBytes,
    }))
  )
  return NextResponse.json({ attachments })
}
