/** 브랜드 응대 설정 조회·필요 정보 항목 — 보충 질문(공개)·제출 검증·관리 API 가 같이 쓴다. */
import { z } from 'zod'
import { prisma } from '@/lib/prisma'

export const REQUIRED_INFO_MAX = 15

export const requiredInfoItemSchema = z.object({
  id: z.string().min(1).max(40),
  kind: z.string().trim().min(1).max(30),
  label: z.string().trim().min(1).max(100),
  publicQuestion: z.string().trim().min(1).max(200),
})
export type RequiredInfoItem = z.infer<typeof requiredInfoItemSchema>

const requiredInfoSchema = z.array(requiredInfoItemSchema)

/** DB Json → 항목 배열. 형식이 깨졌으면 빈 배열(공개 경로는 실패 대신 질문 없음으로 낮춘다) */
export function parseRequiredInfo(value: unknown): RequiredInfoItem[] {
  const parsed = requiredInfoSchema.safeParse(value)
  return parsed.success ? parsed.data : []
}

/** 폼 brandId 정확 일치 설정, 없으면 Space 공통(null) 설정 */
export async function loadBrandSetting(spaceId: string, brandId: string | null) {
  const rows = await prisma.inquiryBrandSetting.findMany({
    where: { spaceId, OR: brandId ? [{ brandId }, { brandId: null }] : [{ brandId: null }] },
    select: {
      brandId: true,
      requiredInfo: true,
      knowledgeMd: true,
      replyTemplateMd: true,
      signatureMd: true,
      publicFaqMd: true,
    },
  })
  return rows.find((r) => r.brandId === brandId) ?? rows.find((r) => r.brandId === null) ?? null
}

export async function loadRequiredInfo(
  spaceId: string,
  brandId: string | null
): Promise<RequiredInfoItem[]> {
  const row = await loadBrandSetting(spaceId, brandId)
  return row ? parseRequiredInfo(row.requiredInfo) : []
}

/** 발신 메일함 결정 — 브랜드 응대 설정 → 없으면 공통 설정 순. 승인 요청 생성 시 params 에 묶는다. */
export async function resolveReplyMailboxId(
  spaceId: string,
  brandId: string | null
): Promise<string | null> {
  const rows = await prisma.inquiryBrandSetting.findMany({
    where: { spaceId, OR: brandId ? [{ brandId }, { brandId: null }] : [{ brandId: null }] },
    select: { brandId: true, mailboxId: true },
  })
  const own = brandId ? rows.find((r) => r.brandId === brandId) : undefined
  const common = rows.find((r) => r.brandId === null)
  return own?.mailboxId ?? common?.mailboxId ?? null
}
