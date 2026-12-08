import { NextResponse } from 'next/server'
import { resolveDeckContext } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'

// 폼·문의함 필터용 브랜드 목록 — 문의 관리 덱 권한으로 조회(seller-hub 덱 활성 여부와 무관)
export async function GET() {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID)
  if ('error' in resolved) return resolved.error

  const brands = await prisma.brand.findMany({
    where: { spaceId: resolved.space.id },
    orderBy: { name: 'asc' },
    select: { id: true, name: true, logoUrl: true },
  })
  return NextResponse.json({ brands })
}
