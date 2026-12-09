import { prisma } from '@/lib/prisma'

// 설정 화면·API 가 브랜드에서 읽는 칸
export const BRAND_SELECT = {
  id: true,
  name: true,
  memo: true,
  logoUrl: true,
  accentColor: true,
  homepageUrl: true,
  contactEmail: true,
  contactPhone: true,
} as const

export type SenderIdentity = {
  name: string
  logoUrl: string | null
  accentColor: string | null
  contactEmail: string | null
  contactPhone: string | null
  homepageUrl: string | null
  address: string | null
  businessNumber: string | null
}

/**
 * 메일·문의 창에 나갈 발신자 정보 — 브랜드 값을 먼저 쓰고 비면 회사 값을 쓴다.
 * `name` 만 마지막에 작업 공간 이름으로 채우고, 나머지는 둘 다 없으면 null(회신 주소 유무 판정에 그대로 쓴다).
 * 다른 Space 의 brandId 는 spaceId 조건으로 조회해 무시한다.
 */
export async function getSenderIdentity(
  spaceId: string,
  brandId: string | null
): Promise<SenderIdentity> {
  const [space, company, brand] = await Promise.all([
    prisma.space.findUnique({ where: { id: spaceId }, select: { name: true } }),
    prisma.companyProfile.findUnique({ where: { spaceId } }),
    brandId ? prisma.brand.findFirst({ where: { id: brandId, spaceId } }) : null,
  ])
  return {
    name: brand?.name || company?.companyName || space?.name || '',
    logoUrl: brand?.logoUrl || company?.logoUrl || null,
    accentColor: brand?.accentColor || company?.accentColor || null,
    contactEmail: brand?.contactEmail || company?.contactEmail || null,
    contactPhone: brand?.contactPhone || company?.contactPhone || null,
    homepageUrl: brand?.homepageUrl || company?.homepageUrl || null,
    address: company?.address ?? null,
    businessNumber: company?.businessNumber ?? null,
  }
}
