import { NextRequest, NextResponse } from 'next/server'
import { resolveDeckContext, errorResponse } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { hiringShowIntroSchema } from '@/lib/validations/hiring-posts'

const PROFILE_SELECT = {
  companyName: true,
  intro: true,
  homepageUrl: true,
  blogUrl: true,
  instagramUrl: true,
  youtubeUrl: true,
  showIntro: true,
} as const

// 기업 정보 조회 — 저장 전이면 profile=null, 입력란 기본값용 공간 이름을 함께 준다
export async function GET() {
  const resolved = await resolveDeckContext('recruiting')
  if ('error' in resolved) return resolved.error

  const profile = await prisma.companyProfile.findUnique({
    where: { spaceId: resolved.space.id },
    select: PROFILE_SELECT,
  })
  return NextResponse.json({ profile, defaultCompanyName: resolved.space.name })
}

// 공고 전용 표시 설정(showIntro)만 저장한다. 회사명·소개·URL 등 공용 칸은 설정 → 회사·브랜드(ADMIN 이상)에서만 바꾼다.
export async function PUT(req: NextRequest) {
  const resolved = await resolveDeckContext('recruiting', { write: true })
  if ('error' in resolved) return resolved.error

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return errorResponse('잘못된 요청 형식입니다', 400)
  }
  const parsed = hiringShowIntroSchema.safeParse(body)
  if (!parsed.success) {
    return errorResponse('공고 표시 설정만 바꿀 수 있습니다', 400, {
      errors: parsed.error.flatten(),
    })
  }

  // 회사 정보가 아직 없으면 만들지 않는다 — 공용 회사 정보는 설정 → 회사·브랜드에서 먼저 저장한다
  const { count } = await prisma.companyProfile.updateMany({
    where: { spaceId: resolved.space.id },
    data: { showIntro: parsed.data.showIntro },
  })
  if (count === 0) {
    return errorResponse('먼저 설정 → 회사·브랜드에서 회사 정보를 저장해 주세요', 409)
  }
  const profile = await prisma.companyProfile.findUnique({
    where: { spaceId: resolved.space.id },
    select: PROFILE_SELECT,
  })
  return NextResponse.json({ profile })
}
