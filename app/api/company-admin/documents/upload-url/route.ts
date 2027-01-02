import { randomUUID } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { errorResponse } from '@/lib/api-helpers'
import { hasRole } from '@/lib/auth/roles'
import {
  dateSchema,
  documentKindSchema,
  latestVersions,
  memoSchema,
  titleSchema,
  toDate,
} from '@/lib/company-admin/documents'
import { SENSITIVE_DEFAULT_KINDS } from '@/lib/company-admin/kinds'
import { isPurging } from '@/lib/company-admin/purge-state'
import { allowedKinds } from '@/lib/company-admin/recommendations'
import {
  forbidden,
  notFound,
  readJson,
  resolveCompanyWrite,
} from '@/lib/company-admin/route-helpers'
import {
  assertCompanyBucket,
  COMPANY_ALLOWED_MIME,
  COMPANY_FILE_MAX_BYTES,
  COMPANY_MIME_EXT,
  createDocumentUploadUrl,
} from '@/lib/company-admin/storage'
import { prisma } from '@/lib/prisma'

const schema = z.object({
  kind: documentKindSchema,
  title: titleSchema,
  memo: memoSchema.nullish(),
  fileName: z.string().trim().min(1).max(200),
  mimeType: z.enum(COMPANY_ALLOWED_MIME),
  sizeBytes: z.number().int().positive().max(COMPANY_FILE_MAX_BYTES),
  issuedAt: dateSchema.nullish(),
  expiresAt: dateSchema.nullish(),
  sensitive: z.boolean().optional(),
  supersedesId: z.string().min(1).nullish(),
})

export async function POST(req: NextRequest) {
  const resolved = await resolveCompanyWrite()
  if ('error' in resolved) return resolved.error
  const spaceId = resolved.space.id
  if (await isPurging(spaceId)) return errorResponse('파기 진행 중이라 올릴 수 없습니다', 409)

  const parsed = schema.safeParse(await readJson(req))
  if (!parsed.success) {
    return errorResponse('입력값을 확인하세요. 파일은 PDF·이미지 20MB 이하만 올립니다', 400)
  }
  const input = parsed.data

  let previous: { sensitive: boolean; memo: string | null; kind: string } | undefined
  if (input.supersedesId) {
    const active = await prisma.companyDocument.findMany({
      where: { spaceId, status: 'ACTIVE' },
      select: { id: true, supersedesId: true, sensitive: true, memo: true, kind: true },
    })
    previous = latestVersions(active).find((d) => d.id === input.supersedesId)
    if (!previous) return notFound()
  }
  if (previous?.kind !== input.kind) {
    const profile = await prisma.companyLegalProfile.findUnique({ where: { spaceId } })
    if (!allowedKinds(profile).includes(input.kind)) {
      return errorResponse('이 회사 유형에서는 고를 수 없는 분류입니다', 400)
    }
  }

  // 같은 분류의 새 버전은 이전 서류의 표시를 잇는다(관리자가 끈 표시를 분류 기본값이 되돌리지 않게).
  const defaultSensitive =
    previous && previous.kind === input.kind
      ? previous.sensitive
      : SENSITIVE_DEFAULT_KINDS.includes(input.kind)
  const sensitive = previous?.sensitive || (input.sensitive ?? defaultSensitive)
  // 민감 서류 올리기, 민감 분류의 표시 끄기는 ADMIN 이상.
  if ((sensitive || defaultSensitive) && !hasRole(resolved.role, 'ADMIN')) return forbidden()

  await assertCompanyBucket()
  const path = `${spaceId}/documents/${randomUUID()}.${COMPANY_MIME_EXT[input.mimeType]}`
  const { token } = await createDocumentUploadUrl(path)
  const document = await prisma.companyDocument.create({
    data: {
      spaceId,
      kind: input.kind,
      title: input.title,
      memo: (input.memo === undefined ? previous?.memo : input.memo) || null,
      storagePath: path,
      fileName: input.fileName,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      issuedAt: toDate(input.issuedAt),
      expiresAt: toDate(input.expiresAt),
      sensitive,
      supersedesId: input.supersedesId ?? null,
      uploadedById: resolved.user.id,
    },
    select: { id: true },
  })
  return NextResponse.json({ id: document.id, path, token })
}
