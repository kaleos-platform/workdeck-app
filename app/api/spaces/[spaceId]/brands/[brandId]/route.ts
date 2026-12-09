/**
 * 브랜드 상세(삭제 영향 건수 포함)·수정·삭제 — ADMIN 이상 쓰기 + Origin 확인.
 * 삭제는 응대 지식·브랜드별 응대·세일즈 콘텐츠 프로필을 Cascade 로 함께 지운다.
 * 화면이 확인받은 건수(expected)를 트랜잭션 안에서 다시 세어 대조하고, 달라졌으면 409 + 새 건수.
 */
import { NextRequest, NextResponse } from 'next/server'
import type { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { errorResponse } from '@/lib/api-helpers'
import { requireSpaceMember } from '@/lib/agent/identity/space-admin'
import { requireCompanyWrite } from '@/lib/company/guard'
import { deleteOwnedBrandAsset } from '@/lib/company/assets'
import { BRAND_SELECT } from '@/lib/company/profile'
import {
  brandDeleteSchema,
  brandInfoSchema,
  type BrandDeleteCounts,
} from '@/lib/validations/company'

type Ctx = { params: Promise<{ spaceId: string; brandId: string }> }

// 브랜드는 호출 전에 spaceId 로 확인했으므로 자식은 brandId 로만 센다(Cascade 대상과 같은 조건)
async function countImpact(db: Prisma.TransactionClient, brandId: string) {
  const where = { brandId }
  const [knowledge, brandSettings, scProfiles] = await Promise.all([
    db.inquiryKnowledgeItem.count({ where }),
    db.inquiryBrandSetting.count({ where }),
    db.brandProfile.count({ where }),
  ])
  return { knowledge, brandSettings, scProfiles } satisfies BrandDeleteCounts
}

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { spaceId, brandId } = await params
  const auth = await requireSpaceMember(spaceId)
  if ('error' in auth) return auth.error

  const brand = await prisma.brand.findFirst({
    where: { id: brandId, spaceId },
    select: BRAND_SELECT,
  })
  if (!brand) return errorResponse('브랜드를 찾을 수 없습니다', 404)
  return NextResponse.json({ brand, impact: await countImpact(prisma, brandId) })
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { spaceId, brandId } = await params
  const auth = await requireCompanyWrite(req, spaceId)
  if ('error' in auth) return auth.error

  const parsed = brandInfoSchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) {
    return errorResponse('입력값을 확인해 주세요', 400, { errors: parsed.error.flatten() })
  }
  const before = await prisma.brand.findFirst({
    where: { id: brandId, spaceId },
    select: { logoUrl: true },
  })
  if (!before) return errorResponse('브랜드를 찾을 수 없습니다', 404)
  try {
    const brand = await prisma.brand.update({
      where: { id: brandId },
      data: parsed.data,
      select: BRAND_SELECT,
    })
    if (before.logoUrl && before.logoUrl !== brand.logoUrl) {
      await deleteOwnedBrandAsset(spaceId, before.logoUrl)
    }
    return NextResponse.json({ brand })
  } catch (err) {
    if ((err as { code?: string } | null)?.code === 'P2002') {
      return errorResponse('이미 동일한 브랜드명이 존재합니다', 409)
    }
    throw err
  }
}

export async function DELETE(req: NextRequest, { params }: Ctx) {
  const { spaceId, brandId } = await params
  const auth = await requireCompanyWrite(req, spaceId)
  if ('error' in auth) return auth.error

  const parsed = brandDeleteSchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return errorResponse('삭제 확인 정보가 필요합니다', 400)
  const { expected } = parsed.data

  try {
    const result = await prisma.$transaction(
      async (tx) => {
        const brand = await tx.brand.findFirst({
          where: { id: brandId, spaceId },
          select: { logoUrl: true },
        })
        if (!brand) return { kind: 'missing' as const }
        const now = await countImpact(tx, brandId)
        if (
          now.knowledge !== expected.knowledge ||
          now.brandSettings !== expected.brandSettings ||
          now.scProfiles !== expected.scProfiles
        ) {
          return { kind: 'changed' as const, impact: now }
        }
        await tx.brand.delete({ where: { id: brandId } })
        return { kind: 'deleted' as const, logoUrl: brand.logoUrl }
      },
      { isolationLevel: 'Serializable' }
    )
    if (result.kind === 'missing') return errorResponse('브랜드를 찾을 수 없습니다', 404)
    if (result.kind === 'changed') {
      return errorResponse('그사이 함께 지워질 항목이 바뀌었습니다. 다시 확인해 주세요', 409, {
        impact: result.impact,
      })
    }
    await deleteOwnedBrandAsset(spaceId, result.logoUrl)
    return new NextResponse(null, { status: 204 })
  } catch (err) {
    // Serializable 충돌 — 동시에 항목이 추가·삭제됐다는 뜻이라 다시 확인받는다
    if ((err as { code?: string } | null)?.code === 'P2034') {
      return errorResponse('그사이 항목이 바뀌었습니다. 다시 확인해 주세요', 409)
    }
    throw err
  }
}
