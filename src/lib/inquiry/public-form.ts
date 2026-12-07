import { cache } from 'react'
import { prisma } from '@/lib/prisma'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { loadRequiredInfo } from '@/lib/inquiry/brand-setting'
import { getInquirySettings } from '@/lib/inquiry/categories'
import { inquiryFormFieldsSchema, type InquiryFormFields } from '@/lib/validations/inquiry'

export type PublicInquiryForm = {
  uuid: string
  name: string
  brand: { name: string; logoUrl: string | null } | null
  fields: InquiryFormFields
  retentionMonths: number
  chat: {
    enabled: boolean
    greeting: string
    chips: { label: string; categoryKey: string | null }[]
    fallbackContact: string | null
  }
  requiredInfo: { id: string; publicQuestion: string }[]
  /** 동의 문구에 나열할 수집 항목 */
  consentItems: string[]
}

/** 공개 폼 조회 — 폼이 꺼졌거나 덱이 꺼진 Space 면 null(404). submit.ts 의 접수 조건과 같다. */
export const loadPublicInquiryForm = cache(
  async (uuid: string): Promise<PublicInquiryForm | null> => {
    const form = await prisma.inquiryForm.findUnique({
      where: { uuid },
      select: {
        uuid: true,
        name: true,
        spaceId: true,
        brandId: true,
        isActive: true,
        fields: true,
        brand: { select: { name: true, logoUrl: true } },
      },
    })
    if (!form || !form.isActive) return null
    const [instance, settings, requiredInfo] = await Promise.all([
      prisma.deckInstance.findUnique({
        where: { spaceId_deckAppId: { spaceId: form.spaceId, deckAppId: INQUIRY_DECK_ID } },
        select: { isActive: true },
      }),
      getInquirySettings(form.spaceId),
      loadRequiredInfo(form.spaceId, form.brandId),
    ])
    if (!instance?.isActive) return null
    const fields = inquiryFormFieldsSchema.safeParse(form.fields)
    if (!fields.success) return null
    const f = fields.data
    const chat = f.chat
    const activeKeys = new Set(settings.categories.filter((c) => c.active).map((c) => c.key))
    const consentItems = [
      '이름',
      '이메일',
      ...(f.phone.enabled ? ['연락처'] : []),
      ...(f.company.enabled ? ['소속(학교·기관·회사)'] : []),
      '문의 내용(대화 포함)',
      ...(f.questions.length > 0 ? ['추가 질문 답'] : []),
    ]
    return {
      uuid: form.uuid,
      name: form.name,
      brand: form.brand,
      fields: fields.data,
      retentionMonths: settings.rawRetentionMonths,
      chat: {
        enabled: chat?.enabled ?? false,
        greeting:
          chat?.greeting ||
          `안녕하세요, ${form.brand?.name ?? form.name}입니다. 궁금한 점을 편하게 물어보세요.`,
        chips: (chat?.chips ?? []).map((c) => ({
          label: c.label,
          categoryKey: c.categoryKey && activeKeys.has(c.categoryKey) ? c.categoryKey : null,
        })),
        fallbackContact: chat?.fallbackContact || null,
      },
      requiredInfo: requiredInfo.map((r) => ({ id: r.id, publicQuestion: r.publicQuestion })),
      consentItems,
    }
  }
)
