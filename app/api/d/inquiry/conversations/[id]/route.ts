import { NextRequest, NextResponse } from 'next/server'
import { resolveDeckContext, errorResponse } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { decryptInquiryContact } from '@/lib/inquiry/pii'

type Params = { params: Promise<{ id: string }> }

// 응답에 싣지 않는 컬럼 — 암호문·IV·해시(복호화한 값만 contact 로 내려보낸다)
const HIDDEN_COLUMNS = new Set([
  'contactNameEnc',
  'contactNameIv',
  'contactEmailEnc',
  'contactEmailIv',
  'contactPhoneEnc',
  'contactPhoneIv',
  'contactEmailHash',
  'ipHash',
])

// 문의 상세(읽기 전용) — MEMBER 이상. 연락처는 서버에서만 복호화하고 해시·암호문은 응답에서 뺀다.
export async function GET(_req: NextRequest, { params }: Params) {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID)
  if ('error' in resolved) return resolved.error
  const { id } = await params

  const row = await prisma.inquiryConversation.findFirst({
    where: { id, spaceId: resolved.space.id },
    include: {
      form: { select: { id: true, name: true } },
      brand: { select: { id: true, name: true } },
      messages: { orderBy: { createdAt: 'asc' } },
    },
  })
  if (!row) return errorResponse('문의를 찾을 수 없습니다', 404)

  const contact = decryptInquiryContact(row)

  // 재문의 — 같은 브랜드(null 은 null 끼리)·같은 이메일 해시의 이전 문의
  const previous = row.contactEmailHash
    ? await prisma.inquiryConversation.findMany({
        where: {
          spaceId: resolved.space.id,
          brandId: row.brandId,
          contactEmailHash: row.contactEmailHash,
          id: { not: row.id },
        },
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: { id: true, status: true, category: true, createdAt: true },
      })
    : []

  const conversation = Object.fromEntries(
    Object.entries(row).filter(([key]) => !HIDDEN_COLUMNS.has(key))
  )
  return NextResponse.json({ conversation, contact, previous })
}
