import { z } from 'zod'
import type { CompanyEntityType, CompanyTaxType, Tri } from '@/generated/prisma/enums'

// 회사 유형 질문의 단일 출처 — 온보딩·설정 화면과 API 검증이 같이 쓴다. 질문 id = DB 필드명.

export type CompanyProfileData = {
  entityType: CompanyEntityType
  taxType: CompanyTaxType
  fiscalYearEndMonth: number | null
  hasEmployees: Tri
  hasWithholdingPayments: Tri
  withholdingSemiAnnual: Tri
  sincereFilingTarget: Tri
  prevPeriodSupplyOver150M: Tri | null
  eTaxInvoiceRequired: Tri | null
}

export type QuestionId = keyof CompanyProfileData

export type ProfileDraft = { [K in QuestionId]?: CompanyProfileData[K] | null }

export const QUESTION_LABELS: Record<QuestionId, string> = {
  entityType: '사업자 형태',
  taxType: '과세 유형',
  fiscalYearEndMonth: '결산월',
  hasEmployees: '직원이 있나요?',
  hasWithholdingPayments: '직원 외에 원천징수하는 지급이 있나요?',
  withholdingSemiAnnual: '원천세 반기별 납부 승인을 받았나요?',
  sincereFilingTarget: '성실신고 확인 대상인가요?',
  prevPeriodSupplyOver150M: '직전 과세기간(6개월) 공급가액이 1.5억 원 이상인가요?',
  eTaxInvoiceRequired: '전자세금계산서 발급 의무가 있나요?',
}

export const QUESTION_STEPS: ReadonlyArray<{ title: string; ids: readonly QuestionId[] }> = [
  { title: '사업자', ids: ['entityType', 'taxType', 'fiscalYearEndMonth'] },
  {
    title: '사람과 지급',
    ids: ['hasEmployees', 'hasWithholdingPayments', 'withholdingSemiAnnual'],
  },
  {
    title: '규모·확인',
    ids: ['sincereFilingTarget', 'prevPeriodSupplyOver150M', 'eTaxInvoiceRequired'],
  },
]

export const isCorporation = (entityType: CompanyEntityType | null | undefined) =>
  entityType === 'STOCK' || entityType === 'LLC'

export function visibleQuestions(draft: ProfileDraft): QuestionId[] {
  const corp = isCorporation(draft.entityType)
  return QUESTION_STEPS.flatMap((s) => s.ids).filter((id) => {
    if (id === 'fiscalYearEndMonth' || id === 'prevPeriodSupplyOver150M') return corp
    if (id === 'eTaxInvoiceRequired')
      return draft.entityType === 'SOLE' && draft.taxType === 'GENERAL'
    return true
  })
}

/** ids 중 보이는 질문에 모두 답했는지. */
export function isAnswered(draft: ProfileDraft, ids?: readonly QuestionId[]): boolean {
  return visibleQuestions(draft).every((id) => (ids && !ids.includes(id)) || draft[id] != null)
}

const TRI_OPTIONS = [
  { value: 'YES', label: '예' },
  { value: 'NO', label: '아니오' },
  { value: 'UNKNOWN', label: '모름' },
]

export function questionOptions(id: QuestionId, draft: ProfileDraft) {
  if (id === 'entityType') {
    return [
      { value: 'SOLE', label: '개인사업자' },
      { value: 'STOCK', label: '주식회사' },
      { value: 'LLC', label: '유한회사' },
    ]
  }
  if (id === 'taxType') {
    return [
      { value: 'GENERAL', label: '일반과세' },
      ...(isCorporation(draft.entityType) ? [] : [{ value: 'SIMPLIFIED', label: '간이과세' }]),
      { value: 'EXEMPT', label: '면세' },
    ]
  }
  if (id === 'fiscalYearEndMonth') {
    return Array.from({ length: 12 }, (_, i) => ({ value: String(i + 1), label: `${i + 1}월` }))
  }
  return TRI_OPTIONS
}

export function answerLabel(id: QuestionId, draft: ProfileDraft): string {
  const value = String(draft[id] ?? '')
  return questionOptions(id, draft).find((o) => o.value === value)?.label ?? '—'
}

/** 화면에서 답을 바꿀 때: 법인이 되면 결산월 12 를 채우고 간이과세를 일반과세로 돌린다. */
export function applyAnswer(draft: ProfileDraft, id: QuestionId, value: string): ProfileDraft {
  const next = {
    ...draft,
    [id]: id === 'fiscalYearEndMonth' ? Number(value) : value,
  } as ProfileDraft
  if (isCorporation(next.entityType)) {
    next.fiscalYearEndMonth ??= 12
    if (next.taxType === 'SIMPLIFIED') next.taxType = 'GENERAL'
  }
  return next
}

const tri = z.enum(['YES', 'NO', 'UNKNOWN']).nullish()

export const profileInputSchema = z.object({
  entityType: z.enum(['SOLE', 'STOCK', 'LLC']),
  taxType: z.enum(['GENERAL', 'SIMPLIFIED', 'EXEMPT']),
  fiscalYearEndMonth: z.number().int().min(1).max(12).nullish(),
  hasEmployees: tri,
  hasWithholdingPayments: tri,
  withholdingSemiAnnual: tri,
  sincereFilingTarget: tri,
  prevPeriodSupplyOver150M: tri,
  eTaxInvoiceRequired: tri,
})

/** 해당 없는 필드를 버리고, 보이는 질문이 모두 답해졌는지 확인해 저장 형태로 만든다. */
export function normalizeProfile(input: unknown): { data: CompanyProfileData } | { error: string } {
  const parsed = profileInputSchema.safeParse(input)
  if (!parsed.success) return { error: '입력값이 올바르지 않습니다' }
  const draft: ProfileDraft = { ...parsed.data }
  if (isCorporation(draft.entityType)) {
    if (draft.taxType === 'SIMPLIFIED') return { error: '법인은 간이과세를 고를 수 없습니다' }
    draft.fiscalYearEndMonth ??= 12
  }
  const visible = visibleQuestions(draft)
  for (const id of QUESTION_STEPS.flatMap((s) => s.ids)) {
    if (!visible.includes(id)) draft[id] = null
  }
  if (!isAnswered(draft)) return { error: '답하지 않은 질문이 있습니다' }
  return { data: draft as CompanyProfileData }
}
