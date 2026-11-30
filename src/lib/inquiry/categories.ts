/** 문의 분류 — Space 설정(InquirySettings.categories)이 비면 기본 분류를 쓴다. */
import { z } from 'zod'
import { prisma } from '@/lib/prisma'

export const FALLBACK_CATEGORY_KEY = 'other'

export const DEFAULT_CATEGORIES = [
  { key: 'quote', label: '견적·제작', active: true },
  { key: 'sample', label: '샘플', active: true },
  { key: 'order', label: '주문·결제', active: true },
  { key: 'delivery', label: '배송', active: true },
  { key: 'refund', label: '교환·환불', active: true },
  { key: FALLBACK_CATEGORY_KEY, label: '기타', active: true },
]

const categoriesSchema = z.array(
  z.object({ key: z.string().min(1), label: z.string().min(1), active: z.boolean() })
)
export type InquiryCategory = z.infer<typeof categoriesSchema>[number]

export async function getInquirySettings(spaceId: string): Promise<{
  categories: InquiryCategory[]
  aiEnabled: boolean
  rawRetentionMonths: number
}> {
  const row = await prisma.inquirySettings.findUnique({
    where: { spaceId },
    select: { categories: true, aiEnabled: true, rawRetentionMonths: true },
  })
  const parsed = categoriesSchema.safeParse(row?.categories)
  return {
    categories: parsed.success && parsed.data.length > 0 ? parsed.data : DEFAULT_CATEGORIES,
    aiEnabled: row?.aiEnabled ?? true,
    rawRetentionMonths: row?.rawRetentionMonths ?? 12,
  }
}

/** 활성 분류의 key(또는 label)와 일치하면 그 key, 아니면 기타 */
export function normalizeCategory(value: unknown, categories: InquiryCategory[]): string {
  const v = typeof value === 'string' ? value.trim() : ''
  const hit = categories.find((c) => c.active && (c.key === v || c.label === v))
  return hit?.key ?? FALLBACK_CATEGORY_KEY
}
