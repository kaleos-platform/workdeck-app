import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { errorResponse } from '@/lib/api-helpers'
import { logAccess } from '@/lib/company-admin/access-log'
import { resolveExportContext } from '@/lib/company-admin/export-context'
import { notFound, readJson } from '@/lib/company-admin/route-helpers'
import { SIGNED_URL_TTL_SEC, signedFileUrl } from '@/lib/company-admin/storage'
import { prisma } from '@/lib/prisma'

const bodySchema = z.object({
  spaceId: z.string().min(1),
  exportId: z.uuid(),
  documentId: z.string().min(1),
})

/** 내보내기 파일 1건의 60초 URL. 받을 때마다 권한을 다시 확인하고 EXPORT 를 남긴다. */
export async function POST(req: NextRequest) {
  const parsed = bodySchema.safeParse(await readJson(req))
  if (!parsed.success) return errorResponse('입력값을 확인하세요', 400)
  const { spaceId, exportId, documentId } = parsed.data
  const resolved = await resolveExportContext(spaceId)
  if ('error' in resolved) return resolved.error

  const doc = await prisma.companyDocument.findFirst({
    where: { id: documentId, spaceId, status: 'ACTIVE' },
    select: { storagePath: true, fileName: true },
  })
  if (!doc) return notFound()

  const url = await signedFileUrl(doc.storagePath, { download: doc.fileName })
  // 기록에 실패하면 URL 을 내주지 않는다(throw → 500).
  await logAccess(prisma, {
    spaceId,
    userId: resolved.user.id,
    documentId,
    exportId,
    action: 'EXPORT',
  })
  return NextResponse.json(
    { url, expiresIn: SIGNED_URL_TTL_SEC },
    { headers: { 'Cache-Control': 'no-store' } }
  )
}
