import { cache } from 'react'
import { prisma } from '@/lib/prisma'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { inquiryFormFieldsSchema, type InquiryFormFields } from '@/lib/validations/inquiry'

export type PublicInquiryForm = {
  uuid: string
  name: string
  brand: { name: string; logoUrl: string | null } | null
  fields: InquiryFormFields
  retentionMonths: number
}

const DEFAULT_RETENTION_MONTHS = 12

/** 공개 폼 조회 — 폼이 꺼졌거나 덱이 꺼진 Space 면 null(404). submit.ts 의 접수 조건과 같다. */
export const loadPublicInquiryForm = cache(
  async (uuid: string): Promise<PublicInquiryForm | null> => {
    const form = await prisma.inquiryForm.findUnique({
      where: { uuid },
      select: {
        uuid: true,
        name: true,
        spaceId: true,
        isActive: true,
        fields: true,
        brand: { select: { name: true, logoUrl: true } },
      },
    })
    if (!form || !form.isActive) return null
    const [instance, settings] = await Promise.all([
      prisma.deckInstance.findUnique({
        where: { spaceId_deckAppId: { spaceId: form.spaceId, deckAppId: INQUIRY_DECK_ID } },
        select: { isActive: true },
      }),
      prisma.inquirySettings.findUnique({
        where: { spaceId: form.spaceId },
        select: { rawRetentionMonths: true },
      }),
    ])
    if (!instance?.isActive) return null
    const fields = inquiryFormFieldsSchema.safeParse(form.fields)
    if (!fields.success) return null
    return {
      uuid: form.uuid,
      name: form.name,
      brand: form.brand,
      fields: fields.data,
      retentionMonths: settings?.rawRetentionMonths ?? DEFAULT_RETENTION_MONTHS,
    }
  }
)
