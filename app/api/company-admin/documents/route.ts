import { NextRequest, NextResponse } from 'next/server'
import { errorResponse, resolveDeckContext } from '@/lib/api-helpers'
import { hasRole } from '@/lib/auth/roles'
import {
  documentKindSchema,
  latestVersions,
  matchesQuery,
  toDocumentDto,
} from '@/lib/company-admin/documents'
import { allowedKinds, recommendedKinds } from '@/lib/company-admin/recommendations'
import { COMPANY_ADMIN_DECK_ID } from '@/lib/deck-routes'
import { prisma } from '@/lib/prisma'

export async function GET(req: NextRequest) {
  const resolved = await resolveDeckContext(COMPANY_ADMIN_DECK_ID)
  if ('error' in resolved) return resolved.error

  const q = (req.nextUrl.searchParams.get('q') ?? '').trim()
  if (q.length > 100) return errorResponse('검색어는 100자까지입니다', 400)
  const kindParam = req.nextUrl.searchParams.get('kind')
  const kind = kindParam ? documentKindSchema.safeParse(kindParam) : null
  if (kind && !kind.success) return errorResponse('알 수 없는 문서 유형입니다', 400)

  const spaceId = resolved.space.id
  const admin = hasRole(resolved.role, 'ADMIN')
  // ponytail: Space 안 수백 건 규모라 메모리에서 거른다. 느려지면 DB 검색·페이지로 옮긴다.
  const [rows, profile] = await Promise.all([
    prisma.companyDocument.findMany({
      where: { spaceId, status: 'ACTIVE' },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.companyLegalProfile.findUnique({ where: { spaceId } }),
  ])
  const latest = latestVersions(rows)
  const searched = latest.filter((d) => matchesQuery(d, q, admin))
  const counts: Record<string, number> = {}
  for (const d of searched) counts[d.kind] = (counts[d.kind] ?? 0) + 1
  const owned = new Set(latest.map((d) => d.kind))

  return NextResponse.json({
    documents: searched
      .filter((d) => !kind || d.kind === kind.data)
      .map((d) => toDocumentDto(d, d.version, admin)),
    total: latest.length,
    matched: searched.length,
    counts,
    allowedKinds: allowedKinds(profile),
    recommended: profile
      ? recommendedKinds(profile).map((r) => ({ ...r, has: owned.has(r.kind) }))
      : [],
    hasProfile: !!profile,
    role: resolved.role,
  })
}
