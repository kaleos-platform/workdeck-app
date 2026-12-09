import { NextRequest, NextResponse } from 'next/server'
import { resolveDeckContext, errorResponse } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'

export async function GET(_req: NextRequest, { params }: { params: Promise<{ brandId: string }> }) {
  const resolved = await resolveDeckContext('seller-hub')
  if ('error' in resolved) return resolved.error

  const { brandId } = await params

  const brand = await prisma.brand.findFirst({
    where: { id: brandId, spaceId: resolved.space.id },
  })
  if (!brand) return errorResponse('브랜드를 찾을 수 없습니다', 404)

  return NextResponse.json({ brand })
}
