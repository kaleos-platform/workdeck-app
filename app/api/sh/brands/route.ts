import { NextRequest, NextResponse } from 'next/server'
import { resolveDeckContext, errorResponse } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { z } from 'zod'

// 상품 화면의 「브랜드 바로 만들기」용 — 이름만 받는다(로고·메모 등은 설정 → 회사·브랜드에서)
const createBrandSchema = z.object({
  name: z.string().trim().min(1, '브랜드명을 입력하세요').max(100),
})

export async function GET() {
  const resolved = await resolveDeckContext('seller-hub')
  if ('error' in resolved) return resolved.error

  const brands = await prisma.brand.findMany({
    where: { spaceId: resolved.space.id },
    orderBy: { name: 'asc' },
    include: { _count: { select: { products: true } } },
  })

  return NextResponse.json({ brands })
}

export async function POST(req: NextRequest) {
  const resolved = await resolveDeckContext('seller-hub', { write: true })
  if ('error' in resolved) return resolved.error

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return errorResponse('잘못된 요청 형식입니다', 400)
  }

  const parsed = createBrandSchema.safeParse(body)
  if (!parsed.success) {
    return errorResponse('invalid input', 400, { errors: parsed.error.flatten() })
  }

  try {
    const brand = await prisma.brand.create({
      data: {
        spaceId: resolved.space.id,
        name: parsed.data.name,
      },
    })
    return NextResponse.json({ brand }, { status: 201 })
  } catch (err: unknown) {
    if (
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as { code: string }).code === 'P2002'
    ) {
      return errorResponse('이미 동일한 브랜드명이 존재합니다', 409)
    }
    throw err
  }
}
