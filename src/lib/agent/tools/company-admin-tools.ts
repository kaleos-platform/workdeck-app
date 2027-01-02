import { z } from 'zod'
import { documentKindSchema, latestVersions } from '@/lib/company-admin/documents'
import { prisma } from '@/lib/prisma'
import type { ToolDefinition } from './types'

const inputSchema = {
  q: z.string().trim().max(100).optional().describe('서류 이름 부분 일치(메모는 검색하지 않음)'),
  kind: documentKindSchema.optional().describe('문서 유형'),
}

const listDocuments: ToolDefinition = {
  name: 'company_list_documents',
  description:
    '회사 관리 서류함의 민감하지 않은 서류 목록(문서 유형·이름·발급일·만료일). 파일·메모·민감 서류는 주지 않는다.',
  inputSchema,
  mode: 'read',
  scope: 'company:read',
  execute: async (ctx, params) => {
    const { q, kind } = z.object(inputSchema).parse(params)
    // 민감 여부는 최신 버전을 고른 뒤에 거른다 — 먼저 거르면 옛 버전이 최신처럼 보인다.
    const active = await prisma.companyDocument.findMany({
      where: { spaceId: ctx.spaceId, status: 'ACTIVE' },
      select: {
        id: true,
        supersedesId: true,
        kind: true,
        title: true,
        issuedAt: true,
        expiresAt: true,
        sensitive: true,
      },
      orderBy: { createdAt: 'desc' },
    })
    const needle = q?.toLocaleLowerCase()
    const ymd = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null
    return {
      documents: latestVersions(active)
        .filter(
          (d) =>
            !d.sensitive &&
            (!kind || d.kind === kind) &&
            (!needle || d.title.toLocaleLowerCase().includes(needle))
        )
        .map((d) => ({
          kind: d.kind,
          title: d.title,
          issuedAt: ymd(d.issuedAt),
          expiresAt: ymd(d.expiresAt),
        })),
    }
  },
}

export const companyAdminTools: ToolDefinition[] = [listDocuments]
