import { z } from 'zod'

// ─── 폼 항목 설정 (InquiryForm.fields) ─────────────────────────────────────────
// 고정 항목(이름·이메일·문의 내용·동의)은 설정 대상이 아니다. 켜기/끄기·필수 여부만 연락처·회사에 있다.

export const MAX_INQUIRY_QUESTIONS = 8
/** 진행 중 = 아직 끝나지 않은 문의(목록 API·집계·화면 공용) */
export const INQUIRY_OPEN_STATUSES = ['NEEDS_REPLY', 'DRAFT_READY', 'ON_HOLD'] as const
export const INQUIRY_BODY_MAX = 5000
export const INQUIRY_NAME_MAX = 100
export const INQUIRY_FOLLOWUP_ANSWER_MAX = 1000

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

export const inquiryChatSchema = z.object({
  enabled: z.boolean(),
  greeting: z.string().trim().max(300).optional(),
  chips: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(20),
        categoryKey: z.string().max(40).nullable(),
      })
    )
    .max(6),
  fallbackContact: z.string().trim().max(500).optional(),
})
export type InquiryChatConfig = z.infer<typeof inquiryChatSchema>

export const inquiryFormFieldsSchema = z
  .object({
    phone: toggle,
    company: toggle,
    intro: z.string().max(1000).optional(), // 제출 전 머리말
    completion: z.string().max(2000).optional(), // 완료 문구(짧은 마크다운)
    questions: z.array(inquiryQuestionSchema).max(MAX_INQUIRY_QUESTIONS),
    chat: inquiryChatSchema.optional(), // 없으면 대화 위젯 꺼짐(기존 폼)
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
  chat: { enabled: true, chips: [] },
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
  // 생략은 서비스 안 전용 폼 + 검증된 회원만 — submitInquiry 가 판정한다
  consent: z.literal(true).optional(),
  identity: z.string().max(2048).optional(),
  // 추가 질문 답: 질문 id → 값(검증은 폼 설정과 대조해 submit 에서)
  answers: z
    .record(z.string().max(32), z.union([z.string().max(500), z.number(), z.boolean()]))
    .refine((v) => Object.keys(v).length <= MAX_INQUIRY_QUESTIONS)
    .optional(),
  source: inquirySourceSchema.optional(),
  // 고객이 고른 문의 유형 — Space 활성 분류인지는 submit 에서 대조(아니면 무시)
  categoryKey: z.string().max(40).optional(),
  // 대화형 위젯 FAQ 메타 — 접수 검증과 분리: 깨져도 접수는 계속되도록 submit 의 parseChatMeta 가 따로 파싱
  chat: z.unknown().optional(),
  // 보충 질문 답(최대 3개) — id 는 브랜드 응대 설정 requiredInfo 와 submit 에서 대조
  followup: z
    .array(
      z.object({
        id: z.string().max(40),
        answer: z.string().trim().max(INQUIRY_FOLLOWUP_ANSWER_MAX),
      })
    )
    .max(3)
    .optional(),
  // 스팸 신호 — 화면이 채워 보낸다
  website: z.string().max(500).optional(), // 숨은 함정 입력칸(사람은 비워 둔다)
  token: z.string().max(200).optional(), // 폼 렌더 시각 서명 토큰
})

export type PublicInquirySubmission = z.infer<typeof publicInquirySubmissionSchema>

// 보충 질문 요청 — 본문은 5,000자까지 받고 서버가 2,000자로 자른다(거부하지 않음)
export const publicFollowupSchema = z.object({
  body: z.string().trim().max(INQUIRY_BODY_MAX),
  website: z.string().max(500).optional(),
  token: z.string().max(200).optional(),
})
export type PublicFollowupRequest = z.infer<typeof publicFollowupSchema>

// 대화형 위젯 FAQ 질문 — 공개 무인증. 질문 1,000자·history 3개
export const publicChatAnswerSchema = z.object({
  chatId: z.uuid(),
  token: z.string().max(200),
  question: z.string().trim().min(1).max(1000),
  history: z
    .array(z.object({ q: z.string().max(1000), a: z.string().max(2000) }))
    .max(3)
    .optional(),
})
export type PublicChatAnswer = z.infer<typeof publicChatAnswerSchema>

// ─── 응대 설정 (관리 API) ─────────────────────────────────────────────────────

export const MAX_INQUIRY_CATEGORIES = 30

export const updateInquirySettingsSchema = z
  .object({
    aiEnabled: z.boolean(),
    rawRetentionMonths: z.union([z.literal(3), z.literal(6), z.literal(12)]),
    // key 는 기존 분류만 보낼 수 있고, 없으면 서버가 만든다. 목록에서 빠진 기존 분류는 비활성으로 남는다
    categories: z
      .array(
        z.object({
          key: z.string().min(1).max(40).optional(),
          label: z.string().trim().min(1).max(30),
          active: z.boolean(),
        })
      )
      .max(MAX_INQUIRY_CATEGORIES),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: '변경할 값이 없습니다' })

export const updateBrandSettingSchema = z.object({
  brandId: z.string().min(1).max(64).nullable(),
  replyTemplateMd: z.string().max(5_000).optional(),
  signatureMd: z.string().max(1_000).optional(),
  // 답장 메일 하단 안내 문구·표시 선택 — show 는 null 이면 공통 값을 쓴다
  mailFooterNote: z.string().max(500).optional(),
  mailFooterShow: z
    .object({ logo: z.boolean(), contact: z.boolean(), links: z.boolean() })
    .strict()
    .nullable()
    .optional(),
  // 발신 메일함 — null 은 해제(공통 설정으로 대체), 생략은 변경 없음. 같은 Space 메일함인지는 라우트가 검증
  mailboxId: z.string().min(1).max(64).nullable().optional(),
  // 'workdeck' = 워크덱 기본 발송(mailboxId 는 null 이어야 한다). null·생략: 기본 발송 아님/변경 없음
  replyVia: z.literal('workdeck').nullable().optional(),
  // id 는 기존 항목만 보낼 수 있고, 없으면 서버가 만든다
  requiredInfo: z
    .array(
      z.object({
        id: z.string().min(1).max(40).optional(),
        kind: z.string().trim().min(1).max(30),
        label: z.string().trim().min(1).max(100),
        publicQuestion: z.string().trim().min(1).max(200),
      })
    )
    .max(15)
    .optional(),
})

// ─── 응대 지식 항목 ──────────────────────────────────────────────────────────

export const knowledgeItemInputSchema = z.object({
  visibility: z.enum(['PUBLIC', 'INTERNAL']),
  brandId: z.string().min(1).max(64).nullable(),
  question: z.string().trim().min(1).max(200),
  answer: z.string().trim().min(1).max(2000),
  sourceConversationId: z.string().min(1).max(64).optional(),
  confirmContacts: z.boolean().optional(),
  // 보강 흐름 저장 — 출처만 남기고 답 못한 질문은 재테스트 뒤 PATCH 로만 처리한다
  deferGapResolve: z.boolean().optional(),
  // 바로 해결하는 저장 — 화면이 본 gap 시각. 그 뒤 새 질문이 들어왔으면 409
  gapAt: z.string().datetime().optional(),
})
export const knowledgeItemUpdateSchema = knowledgeItemInputSchema.omit({
  sourceConversationId: true,
  deferGapResolve: true,
  gapAt: true,
})
// 주제 추천 — 작성 중인 안내 내용(선택). 요약은 서버가 읽는다
export const knowledgeGapTopicSchema = z.object({ answer: z.string().max(2000).optional() })
// 저장 전 답변 테스트 — 초안 필드는 저장과 같은 규칙(trim·길이). question·conversationId 는 하나만.
export const knowledgeTestSchema = z
  .object({
    question: publicChatAnswerSchema.shape.question.optional(),
    conversationId: z.string().min(1).max(64).optional(),
    draft: knowledgeItemInputSchema
      .pick({ visibility: true, brandId: true, question: true, answer: true })
      .extend({ editingId: z.string().min(1).max(64).nullable().optional() }),
    scopeBrandId: z.string().min(1).max(64).nullable().optional(),
  })
  .refine((v) => (v.question === undefined) !== (v.conversationId === undefined))
// itemId 가 있으면 「기존 항목으로 해결됨」 — 테스트 결과의 gapAt·snapshotHash 가 함께 있어야 한다
export const knowledgeGapHandledSchema = z
  .object({
    handled: z.boolean(),
    itemId: z.string().min(1).max(64).optional(),
    gapAt: z.string().datetime().optional(),
    snapshotHash: z.string().min(1).max(64).optional(),
  })
  .refine((v) => !v.itemId || (v.gapAt !== undefined && v.snapshotHash !== undefined))

// ─── 대화 조작 ────────────────────────────────────────────────────────────────

export const updateConversationSchema = z
  .object({
    category: z.string().min(1).max(40).optional(),
    internalMemo: z.string().max(2000).optional(),
  })
  .refine((v) => v.category !== undefined || v.internalMemo !== undefined)
export const resolveConversationSchema = z.object({ note: z.string().trim().min(1).max(200) })
export const holdConversationSchema = z.object({ reason: z.string().trim().min(1).max(200) })
export const webReplySchema = z.object({ body: z.string().trim().min(1).max(10_000) })

// 결과 불명 복구 — actionId 는 화면이 본 잠금 action(서버가 일치를 조건부로 확인)
export const sendRecoverySchema = z.object({
  resolution: z.enum(['MARK_SENT', 'RELEASE']),
  actionId: z.string().min(1).max(64),
})
