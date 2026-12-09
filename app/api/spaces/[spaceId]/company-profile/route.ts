/**
 * 작업 공간 회사 정보 — 업무 구독과 무관한 Space 단위 설정.
 * GET: 구성원 누구나. 저장 전이면 companyName 기본값을 작업 공간 이름으로 채운다.
 * PUT: ADMIN 이상 + Origin 확인.
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { errorResponse } from '@/lib/api-helpers'
import { requireSpaceMember } from '@/lib/agent/identity/space-admin'
import { requireCompanyWrite } from '@/lib/company/guard'
import { deleteOwnedBrandAsset } from '@/lib/company/assets'
import { companyInfoSchema } from '@/lib/validations/company'

type Ctx = { params: Promise<{ spaceId: string }> }

const SELECT = {
  companyName: true,
  intro: true,
  homepageUrl: true,
  blogUrl: true,
  instagramUrl: true,
  youtubeUrl: true,
  logoUrl: true,
  accentColor: true,
  contactEmail: true,
  contactPhone: true,
  address: true,
  businessNumber: true,
  showIntro: true,
} as const

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { spaceId } = await params
  const auth = await requireSpaceMember(spaceId)
  if ('error' in auth) return auth.error

  const [profile, space] = await Promise.all([
    prisma.companyProfile.findUnique({ where: { spaceId }, select: SELECT }),
    prisma.space.findUnique({ where: { id: spaceId }, select: { name: true } }),
  ])
  return NextResponse.json({ profile, defaultCompanyName: space?.name ?? '' })
}

export async function PUT(req: NextRequest, { params }: Ctx) {
  const { spaceId } = await params
  const auth = await requireCompanyWrite(req, spaceId)
  if ('error' in auth) return auth.error

  const parsed = companyInfoSchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) {
    return errorResponse('입력값을 확인해 주세요', 400, { errors: parsed.error.flatten() })
  }

  const before = await prisma.companyProfile.findUnique({
    where: { spaceId },
    select: { logoUrl: true },
  })
  const profile = await prisma.companyProfile.upsert({
    where: { spaceId },
    create: { spaceId, ...parsed.data },
    update: parsed.data,
    select: SELECT,
  })
  if (before?.logoUrl && before.logoUrl !== profile.logoUrl) {
    await deleteOwnedBrandAsset(spaceId, before.logoUrl)
  }
  return NextResponse.json({ profile })
}
