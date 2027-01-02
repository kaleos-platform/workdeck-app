import { NextRequest, NextResponse } from 'next/server'
import { errorResponse, resolveDeckContext } from '@/lib/api-helpers'
import { hasRole } from '@/lib/auth/roles'
import { logAccess } from '@/lib/company-admin/access-log'
import { forbidden, notFound } from '@/lib/company-admin/route-helpers'
import { SIGNED_URL_TTL_SEC, signedFileUrl } from '@/lib/company-admin/storage'
import { COMPANY_ADMIN_DECK_ID } from '@/lib/deck-routes'
import { prisma } from '@/lib/prisma'

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const resolved = await resolveDeckContext(COMPANY_ADMIN_DECK_ID)
  if ('error' in resolved) return resolved.error
  const action = req.nextUrl.searchParams.get('action')
  if (action !== 'VIEW' && action !== 'DOWNLOAD') return errorResponse('잘못된 요청입니다', 400)

  const { id } = await params
  const spaceId = resolved.space.id
  const doc = await prisma.companyDocument.findFirst({ where: { id, spaceId, status: 'ACTIVE' } })
  if (!doc) return notFound()
  if (doc.sensitive && !hasRole(resolved.role, 'ADMIN')) return forbidden()

  const url = await signedFileUrl(
    doc.storagePath,
    action === 'DOWNLOAD' ? { download: doc.fileName } : {}
  )
  // 기록에 실패하면 URL 을 내주지 않는다(throw → 500).
  if (doc.sensitive) {
    await logAccess(prisma, { spaceId, userId: resolved.user.id, documentId: id, action })
  }
  return NextResponse.json(
    { url, expiresIn: SIGNED_URL_TTL_SEC },
    { headers: { 'Cache-Control': 'no-store' } }
  )
}
