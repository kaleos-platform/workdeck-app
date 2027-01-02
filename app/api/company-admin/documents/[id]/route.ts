import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { errorResponse, resolveDeckContext } from '@/lib/api-helpers'
import { hasRole } from '@/lib/auth/roles'
import {
  dateSchema,
  documentKindSchema,
  memoSchema,
  titleSchema,
  toDate,
  toDocumentDto,
  versionChain,
} from '@/lib/company-admin/documents'
import { SENSITIVE_DEFAULT_KINDS } from '@/lib/company-admin/kinds'
import { drainLedger, recordFileDeletion } from '@/lib/company-admin/ledger'
import { allowedKinds } from '@/lib/company-admin/recommendations'
import {
  forbidden,
  notFound,
  readJson,
  resolveCompanyWrite,
} from '@/lib/company-admin/route-helpers'
import { PENDING_CLEANUP_AFTER_SEC } from '@/lib/company-admin/storage'
import { COMPANY_ADMIN_DECK_ID } from '@/lib/deck-routes'
import { prisma } from '@/lib/prisma'

type Params = { params: Promise<{ id: string }> }

export async function GET(_req: NextRequest, { params }: Params) {
  const resolved = await resolveDeckContext(COMPANY_ADMIN_DECK_ID)
  if ('error' in resolved) return resolved.error
  const { id } = await params
  const spaceId = resolved.space.id
  const [rows, profile] = await Promise.all([
    prisma.companyDocument.findMany({ where: { spaceId, status: 'ACTIVE' } }),
    prisma.companyLegalProfile.findUnique({ where: { spaceId } }),
  ])
  const chain = versionChain(rows, id)
  if (chain.length === 0) return notFound()

  const admin = hasRole(resolved.role, 'ADMIN')
  // 체인은 오래된 것부터 — 화면에는 최신부터.
  const versions = chain.map((d, i) => toDocumentDto(d, i + 1, admin)).reverse()
  return NextResponse.json({
    document: versions.find((v) => v.id === id),
    versions,
    allowedKinds: allowedKinds(profile),
    role: resolved.role,
  })
}

const patchSchema = z.object({
  title: titleSchema.optional(),
  kind: documentKindSchema.optional(),
  memo: memoSchema.nullable().optional(),
  issuedAt: dateSchema.nullable().optional(),
  expiresAt: dateSchema.nullable().optional(),
  sensitive: z.boolean().optional(),
})

export async function PATCH(req: NextRequest, { params }: Params) {
  const resolved = await resolveCompanyWrite()
  if ('error' in resolved) return resolved.error
  const parsed = patchSchema.safeParse(await readJson(req))
  if (!parsed.success) return errorResponse('입력값을 확인하세요', 400)
  const { sensitive, issuedAt, expiresAt, memo, ...input } = parsed.data

  const { id } = await params
  const spaceId = resolved.space.id
  const doc = await prisma.companyDocument.findFirst({ where: { id, spaceId, status: 'ACTIVE' } })
  if (!doc) return notFound()
  const sensitiveChanged = sensitive !== undefined && sensitive !== doc.sensitive
  // MEMBER 는 일반 서류를 민감 분류로 옮길 수도 없다 — 업로드 제한을 돌아가지 않게.
  const toSensitiveKind =
    !!input.kind && input.kind !== doc.kind && SENSITIVE_DEFAULT_KINDS.includes(input.kind)
  if ((doc.sensitive || sensitiveChanged || toSensitiveKind) && !hasRole(resolved.role, 'ADMIN')) {
    return forbidden()
  }
  if (input.kind && input.kind !== doc.kind) {
    const profile = await prisma.companyLegalProfile.findUnique({ where: { spaceId } })
    if (!allowedKinds(profile).includes(input.kind)) {
      return errorResponse('이 회사 유형에서는 고를 수 없는 분류입니다', 400)
    }
  }

  await prisma.$transaction(async (tx) => {
    await tx.companyDocument.update({
      where: { id },
      data: {
        ...input,
        memo: memo === undefined ? undefined : memo || null,
        issuedAt: toDate(issuedAt),
        expiresAt: toDate(expiresAt),
      },
    })
    // 민감 표시는 이전 버전까지 같이 바꾼다 — 잠근 서류의 옛 파일이 열려 있지 않게.
    if (sensitiveChanged) {
      const rows = await tx.companyDocument.findMany({
        where: { spaceId },
        select: { id: true, supersedesId: true },
      })
      await tx.companyDocument.updateMany({
        where: { id: { in: versionChain(rows, id).map((r) => r.id) }, spaceId },
        data: { sensitive },
      })
    }
  })
  return NextResponse.json({ id })
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const resolved = await resolveCompanyWrite()
  if ('error' in resolved) return resolved.error
  if (!hasRole(resolved.role, 'ADMIN')) return errorResponse('권한이 없습니다', 403)

  const { id } = await params
  const spaceId = resolved.space.id
  const now = new Date()
  const ledgerIds = await prisma.$transaction(async (tx) => {
    const rows = await tx.companyDocument.findMany({
      where: { spaceId },
      select: {
        id: true,
        supersedesId: true,
        status: true,
        storagePath: true,
        sizeBytes: true,
        createdAt: true,
      },
    })
    const chain = versionChain(rows, id)
    if (!chain.some((d) => d.id === id && d.status === 'ACTIVE')) return null

    const active = chain.filter((d) => d.status === 'ACTIVE')
    const ledger = await recordFileDeletion(tx, spaceId, active, now)
    // 업로드 URL 이 아직 살아 있는 경로(확정 전 + 막 확정된 것)는 지운 뒤 다시 올라올 수 있다 — 만료 뒤에 한 번 더 지운다.
    const uploadOpenSince = now.getTime() - PENDING_CLEANUP_AFTER_SEC * 1000
    const pending = chain.filter(
      (d) => d.status === 'PENDING' || d.createdAt.getTime() > uploadOpenSince
    )
    if (pending.length > 0) {
      const latest = Math.max(...pending.map((d) => d.createdAt.getTime()))
      await recordFileDeletion(
        tx,
        spaceId,
        pending,
        new Date(latest + PENDING_CLEANUP_AFTER_SEC * 1000)
      )
    }
    // 버전 self-FK 가 NO ACTION 이라 체인 전체를 한 문장으로 지운다.
    await tx.companyDocument.deleteMany({ where: { id: { in: chain.map((d) => d.id) }, spaceId } })
    return ledger ? [ledger] : []
  })
  if (!ledgerIds) return notFound()
  // 실패해도 원장에 남아 cron 이 다시 지운다.
  await drainLedger(ledgerIds, now)
  return NextResponse.json({ ok: true })
}
