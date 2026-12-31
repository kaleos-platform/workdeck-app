import { cache } from 'react'
import { prisma } from '@/lib/prisma'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { memberInquiryFormId } from '@/lib/inquiry/app-form'
import { loadRequiredInfo } from '@/lib/inquiry/brand-setting'
import { attachmentsClientConfig } from '@/lib/inquiry/attachments/policy'
import { getInquirySettings } from '@/lib/inquiry/categories'
import { inquiryFormFieldsSchema, type InquiryFormFields } from '@/lib/validations/inquiry'

export type PublicInquiryForm = {
  uuid: string
  name: string
  brand: { name: string; logoUrl: string | null } | null
  fields: InquiryFormFields
  /** 공개 응대 지식(FAQ)이 1개 이상 — 없으면 폼은 FAQ 확인 단계를 건너뛴다 */
  hasPublicFaq: boolean
  retentionMonths: number
  chat: {
    enabled: boolean
    greeting: string
    chips: { label: string; categoryKey: string | null }[]
    fallbackContact: string | null
  }
  requiredInfo: { id: string; publicQuestion: string }[]
  /** 사진 첨부 가능 Space 설정 — 서명된 고객일 때만 위젯이 선택기를 보인다. null 이면 기능 꺼짐 */
  attachments: { maxFiles: number; maxBytes: number } | null
  /** 동의 문구에 나열할 수집 항목 */
  consentItems: string[]
  /** 서비스 안 전용 폼 — 로그인 회원은 묻지 않고 바로 접수한다 */
  memberIntake?: boolean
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
    const [instance, settings, requiredInfo, publicFaqCount] = await Promise.all([
      prisma.deckInstance.findUnique({
        where: { spaceId_deckAppId: { spaceId: form.spaceId, deckAppId: INQUIRY_DECK_ID } },
        select: { isActive: true },
      }),
      getInquirySettings(form.spaceId),
      loadRequiredInfo(form.spaceId, form.brandId),
      // chat-answer 의 loadPublicKnowledgeItems 와 같은 범위
      prisma.inquiryKnowledgeItem.count({
        where: {
          spaceId: form.spaceId,
          visibility: 'PUBLIC',
          ...(form.brandId
            ? { OR: [{ brandId: form.brandId }, { brandId: null }] }
            : { brandId: null }),
        },
      }),
    ])
    if (!instance?.isActive) return null
    const fields = inquiryFormFieldsSchema.safeParse(form.fields)
    if (!fields.success) return null
    const f = fields.data
    const chat = f.chat
    const activeKeys = new Set(settings.categories.filter((c) => c.active).map((c) => c.key))
    const attachments = attachmentsClientConfig(form.spaceId)
    const consentItems = [
      '이름',
      '이메일',
      ...(f.phone.enabled ? ['연락처'] : []),
      ...(f.company.enabled ? ['소속(학교·기관·회사)'] : []),
      '문의 내용(대화 포함)',
      ...(f.questions.length > 0 ? ['추가 질문 답'] : []),
      ...(attachments ? ['첨부한 사진(선택)'] : []),
    ]
    return {
      uuid: form.uuid,
      name: form.name,
      brand: form.brand,
      fields: fields.data,
      hasPublicFaq: publicFaqCount > 0 && settings.aiEnabled,
      retentionMonths: settings.rawRetentionMonths,
      chat: {
        enabled: chat?.enabled ?? false,
        greeting:
          chat?.greeting ||
          // 편집기 「첫 안내 문구」 한 칸이 intro 를 보여 주는 경우와 맞춘다(표시용 대체, 저장 안 함)
          (f.intro?.trim() && f.intro.trim().length <= 300 ? f.intro.trim() : '') ||
          `안녕하세요, ${form.brand?.name ?? form.name}입니다. 궁금한 점을 편하게 물어보세요.`,
        chips: (chat?.chips ?? []).map((c) => ({
          label: c.label,
          categoryKey: c.categoryKey && activeKeys.has(c.categoryKey) ? c.categoryKey : null,
        })),
        fallbackContact: chat?.fallbackContact || null,
      },
      requiredInfo: requiredInfo.map((r) => ({ id: r.id, publicQuestion: r.publicQuestion })),
      attachments,
      consentItems,
      memberIntake: form.uuid === memberInquiryFormId(),
    }
  }
)
