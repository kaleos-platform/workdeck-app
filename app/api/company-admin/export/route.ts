import { randomUUID } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { errorResponse } from '@/lib/api-helpers'
import { type ExportItem, splitBundles } from '@/lib/company-admin/export'
import { resolveExportContext } from '@/lib/company-admin/export-context'
import { readJson } from '@/lib/company-admin/route-helpers'
import { prisma } from '@/lib/prisma'

const bodySchema = z.object({ spaceId: z.string().min(1) })

/** 내보낼 목록(manifest). URL 은 주지 않는다 — 파일마다 /export/file 에서 받는다. */
export async function POST(req: NextRequest) {
  const parsed = bodySchema.safeParse(await readJson(req))
  if (!parsed.success) return errorResponse('입력값을 확인하세요', 400)
  const resolved = await resolveExportContext(parsed.data.spaceId)
  if ('error' in resolved) return resolved.error

  // 파기는 이전 버전까지 지우므로 ACTIVE 전체를 준다.
  const rows = await prisma.companyDocument.findMany({
    where: { spaceId: parsed.data.spaceId, status: 'ACTIVE' },
    orderBy: [{ kind: 'asc' }, { title: 'asc' }, { createdAt: 'desc' }],
  })
  const byId = new Map(rows.map((d) => [d.id, d]))
  const superseded = new Set(rows.map((d) => d.supersedesId))
  const documents: ExportItem[] = rows.map((d) => {
    let version = 1
    for (let p = d.supersedesId; p && byId.has(p); p = byId.get(p)!.supersedesId) version++
    return {
      id: d.id,
      kind: d.kind,
      title: d.title,
      fileName: d.fileName,
      sizeBytes: d.sizeBytes,
      issuedAt: d.issuedAt?.toISOString().slice(0, 10) ?? null,
      expiresAt: d.expiresAt?.toISOString().slice(0, 10) ?? null,
      sensitive: d.sensitive,
      version,
      latest: !superseded.has(d.id),
    }
  })
  return NextResponse.json(
    { exportId: randomUUID(), documents, bundles: splitBundles(documents) },
    { headers: { 'Cache-Control': 'no-store' } }
  )
}
