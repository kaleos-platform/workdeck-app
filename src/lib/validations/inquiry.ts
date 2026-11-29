import { z } from 'zod'

// ─── 폼 항목 설정 (InquiryForm.fields) ─────────────────────────────────────────
// 고정 항목(이름·이메일·문의 내용·동의)은 설정 대상이 아니다. 켜기/끄기·필수 여부만 연락처·회사에 있다.

export const MAX_INQUIRY_QUESTIONS = 8
export const INQUIRY_BODY_MAX = 5000
export const INQUIRY_NAME_MAX = 100

const toggle = z.object({ enabled: z.boolean(), required: z.boolean() })

const questionBase = {
  id: z.string().regex(/^[A-Za-z0-9_]{1,32}$/, '질문 id 는 영문·숫자·_ 32자 이하입니다'),
  label: z.string().trim().min(1).max(100),
  required: z.boolean(),
}

export const inquiryQuestionSchema = z.discriminatedUnion('type', [
  z.object({ ...questionBase, type: z.literal('short') }),
  z.object({ ...questionBase, type: z.literal('number') }),
  z.object({
    ...questionBase,
    type: z.literal('select'),
    options: z
      .array(z.string().trim().min(1).max(100))
      .min(2)
      .max(20)
      .refine((o) => new Set(o).size === o.length, { message: '선택지가 중복되었습니다' }),
  }),
  z.object({ ...questionBase, type: z.literal('checkbox') }),
])

export const inquiryFormFieldsSchema = z
  .object({
    phone: toggle,
    company: toggle,
    intro: z.string().max(1000).optional(), // 제출 전 머리말
    completion: z.string().max(2000).optional(), // 완료 문구(짧은 마크다운)
    questions: z.array(inquiryQuestionSchema).max(MAX_INQUIRY_QUESTIONS),
  })
  .refine((v) => new Set(v.questions.map((q) => q.id)).size === v.questions.length, {
    message: '질문 id 가 중복되었습니다',
    path: ['questions'],
  })

export type InquiryFormFields = z.infer<typeof inquiryFormFieldsSchema>
export type InquiryQuestion = z.infer<typeof inquiryQuestionSchema>

export const DEFAULT_INQUIRY_FIELDS: InquiryFormFields = {
  phone: { enabled: false, required: false },
  company: { enabled: false, required: false },
  questions: [],
}

export const createInquiryFormSchema = z.object({
  name: z.string().trim().min(1).max(100),
  brandId: z.string().min(1).max(64).nullable().optional(),
  fields: inquiryFormFieldsSchema.optional(),
})

export const updateInquiryFormSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    brandId: z.string().min(1).max(64).nullable(),
    fields: inquiryFormFieldsSchema,
    isActive: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: '변경할 값이 없습니다' })

// ─── 공개 제출 ─────────────────────────────────────────────────────────────────

export const inquirySourceSchema = z.string().regex(/^[A-Za-z0-9_]{1,32}$/)

export const publicInquirySubmissionSchema = z.object({
  name: z.string().trim().min(1).max(INQUIRY_NAME_MAX),
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  body: z.string().trim().min(1).max(INQUIRY_BODY_MAX),
  phone: z.string().trim().max(50).optional(),
  company: z.string().trim().max(100).optional(),
  consent: z.literal(true),
  // 추가 질문 답: 질문 id → 값(검증은 폼 설정과 대조해 submit 에서)
  answers: z
    .record(z.string().max(32), z.union([z.string().max(500), z.number(), z.boolean()]))
    .refine((v) => Object.keys(v).length <= MAX_INQUIRY_QUESTIONS)
    .optional(),
  source: inquirySourceSchema.optional(),
  // 스팸 신호 — 화면이 채워 보낸다
  website: z.string().max(500).optional(), // 숨은 함정 입력칸(사람은 비워 둔다)
  token: z.string().max(200).optional(), // 폼 렌더 시각 서명 토큰
})

export type PublicInquirySubmission = z.infer<typeof publicInquirySubmissionSchema>
