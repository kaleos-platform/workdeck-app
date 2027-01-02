import { NextRequest, NextResponse } from 'next/server'
import { errorResponse } from '@/lib/api-helpers'
import { hasRole } from '@/lib/auth/roles'
import { versionChain } from '@/lib/company-admin/documents'
import { isPurging } from '@/lib/company-admin/purge-state'
import { forbidden, notFound, resolveCompanyWrite } from '@/lib/company-admin/route-helpers'
import { statObject } from '@/lib/company-admin/storage'
import { prisma } from '@/lib/prisma'

export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const resolved = await resolveCompanyWrite()
  if ('error' in resolved) return resolved.error
  const spaceId = resolved.space.id
  if (await isPurging(spaceId)) return errorResponse('파기 진행 중이라 올릴 수 없습니다', 409)

  const { id } = await params
  const doc = await prisma.companyDocument.findFirst({
    where: { id, spaceId, status: 'PENDING' },
  })
  if (!doc) return notFound()
  const admin = hasRole(resolved.role, 'ADMIN')
  if (doc.sensitive && !admin) return forbidden()

  const stored = await statObject(doc.storagePath)
  if (!stored || stored.size !== doc.sizeBytes) {
    return errorResponse('올린 파일을 확인할 수 없습니다. 다시 올려 주세요', 400)
  }

  const error = await prisma.$transaction(async (tx) => {
    let sensitive = doc.sensitive
    let chainIds: string[] = []
    if (doc.supersedesId) {
      // 같은 서류에 새 버전 두 개가 동시에 확정되지 않게 이전 버전 행을 잠근다.
      await tx.$queryRaw`SELECT 1 FROM "CompanyDocument" WHERE "id" = ${doc.supersedesId} FOR UPDATE`
      const rows = await tx.companyDocument.findMany({
        where: { spaceId },
        select: { id: true, supersedesId: true, status: true, sensitive: true },
      })
      const previous = rows.find((r) => r.id === doc.supersedesId && r.status === 'ACTIVE')
      if (!previous) return notFound()
      if (rows.some((r) => r.supersedesId === previous.id && r.status === 'ACTIVE')) {
        return errorResponse('다른 새 버전이 먼저 올라왔습니다. 새로 고친 뒤 다시 올려 주세요', 409)
      }
      sensitive ||= previous.sensitive
      if (sensitive && !admin) return forbidden()
      chainIds = versionChain(rows, previous.id).map((r) => r.id)
    }
    const { count } = await tx.companyDocument.updateMany({
      where: { id, status: 'PENDING' },
      data: { status: 'ACTIVE', sensitive },
    })
    if (count !== 1) return notFound()
    // 새 버전이 민감하면 이전 버전도 같이 잠근다.
    if (sensitive && chainIds.length > 0) {
      await tx.companyDocument.updateMany({
        where: { id: { in: chainIds }, spaceId },
        data: { sensitive: true },
      })
    }
    return null
  })
  return error ?? NextResponse.json({ id })
}
