/**
 * 작업 공간 브랜드 목록·생성 — 업무 구독과 무관한 Space 단위 설정.
 * GET: 구성원 누구나. POST: ADMIN 이상 + Origin 확인.
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { errorResponse } from '@/lib/api-helpers'
import { requireSpaceMember } from '@/lib/agent/identity/space-admin'
import { requireCompanyWrite } from '@/lib/company/guard'
import { BRAND_SELECT } from '@/lib/company/profile'
import { brandInfoSchema } from '@/lib/validations/company'

type Ctx = { params: Promise<{ spaceId: string }> }

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { spaceId } = await params
  const auth = await requireSpaceMember(spaceId)
  if ('error' in auth) return auth.error

  const brands = await prisma.brand.findMany({
    where: { spaceId },
    orderBy: { name: 'asc' },
    select: { ...BRAND_SELECT, _count: { select: { products: true, inquiryForms: true } } },
  })
  return NextResponse.json({ brands })
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const { spaceId } = await params
  const auth = await requireCompanyWrite(req, spaceId)
  if ('error' in auth) return auth.error

  const parsed = brandInfoSchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) {
    return errorResponse('입력값을 확인해 주세요', 400, { errors: parsed.error.flatten() })
  }
  try {
    const brand = await prisma.brand.create({
      data: { spaceId, ...parsed.data },
      select: BRAND_SELECT,
    })
    return NextResponse.json({ brand }, { status: 201 })
  } catch (err) {
    if ((err as { code?: string } | null)?.code === 'P2002') {
      return errorResponse('이미 동일한 브랜드명이 존재합니다', 409)
    }
    throw err
  }
}
