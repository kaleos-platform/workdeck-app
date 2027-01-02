import { NextRequest, NextResponse } from 'next/server'
import { errorResponse, resolveDeckContext } from '@/lib/api-helpers'
import { hasRole } from '@/lib/auth/roles'
import { normalizeProfile } from '@/lib/company-admin/profile'
import { assertCompanyAdminWritable } from '@/lib/company-admin/writes'
import { COMPANY_ADMIN_DECK_ID } from '@/lib/deck-routes'
import { prisma } from '@/lib/prisma'

export async function GET() {
  const resolved = await resolveDeckContext(COMPANY_ADMIN_DECK_ID)
  if ('error' in resolved) return resolved.error

  const where = { spaceId: resolved.space.id }
  const [profile, company] = await Promise.all([
    prisma.companyLegalProfile.findUnique({ where }),
    // 상호·사업자번호의 단일 출처는 설정 → 회사·브랜드 — 읽기만 한다
    prisma.companyProfile.findUnique({
      where,
      select: { companyName: true, businessNumber: true },
    }),
  ])
  return NextResponse.json({
    profile,
    company: company && { name: company.companyName, businessNumber: company.businessNumber },
    role: resolved.role,
  })
}

export async function PUT(req: NextRequest) {
  const disabled = assertCompanyAdminWritable()
  if (disabled) return disabled
  const resolved = await resolveDeckContext(COMPANY_ADMIN_DECK_ID, { write: true })
  if ('error' in resolved) return resolved.error
  if (!hasRole(resolved.role, 'ADMIN')) return errorResponse('권한이 없습니다', 403)

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return errorResponse('잘못된 요청 형식입니다', 400)
  }
  const normalized = normalizeProfile(body)
  if ('error' in normalized) return errorResponse(normalized.error, 400)

  const data = { ...normalized.data, updatedById: resolved.user.id }
  const profile = await prisma.companyLegalProfile.upsert({
    where: { spaceId: resolved.space.id },
    create: { spaceId: resolved.space.id, ...data },
    update: data,
  })
  return NextResponse.json({ profile })
}
