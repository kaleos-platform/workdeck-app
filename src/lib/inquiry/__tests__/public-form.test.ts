/** @jest-environment node */
import { loadPublicInquiryForm } from '../public-form'

type Row = Record<string, unknown>
const state: {
  form: Row | null
  settings: Row | null
  brandSetting: Row | null
  faqCount: number
} = {
  faqCount: 0,
  form: null,
  settings: null,
  brandSetting: null,
}

jest.mock('react', () => ({ ...jest.requireActual('react'), cache: <T>(fn: T) => fn }))
jest.mock('@/lib/prisma', () => ({
  prisma: {
    inquiryForm: { findUnique: async () => state.form },
    deckInstance: { findUnique: async () => ({ isActive: true }) },
    inquirySettings: { findUnique: async () => state.settings },
    inquiryKnowledgeItem: { count: async () => state.faqCount },
    inquiryBrandSetting: { findMany: async () => (state.brandSetting ? [state.brandSetting] : []) },
  },
}))

const mockAttach = jest.fn()
jest.mock('@/lib/inquiry/attachments/policy', () => ({
  attachmentsClientConfig: (id: string) => mockAttach(id),
}))

const base = {
  phone: { enabled: false, required: false },
  company: { enabled: false, required: false },
  questions: [],
}
const makeForm = (fields: unknown, brand: Row | null = { name: '미닝랩', logoUrl: null }) => ({
  uuid: 'u1',
  name: '문의폼',
  spaceId: 's1',
  brandId: null,
  isActive: true,
  fields,
  brand,
})

beforeEach(() => {
  state.settings = {
    rawRetentionMonths: 12,
    categories: [
      { key: 'quote', label: '견적', active: true },
      { key: 'delivery', label: '배송', active: false },
      { key: 'other', label: '기타', active: true },
    ],
  }
  state.brandSetting = {
    brandId: null,
    requiredInfo: [
      { id: 'r1', kind: '수량', label: '수량', publicQuestion: '수량이 어떻게 되나요?' },
    ],
  }
  state.form = makeForm(base)
  state.faqCount = 0
  mockAttach.mockReset()
  mockAttach.mockReturnValue(null)
})

it('chat 없는 폼 → enabled false', async () => {
  const f = await loadPublicInquiryForm('u1')
  expect(f?.chat.enabled).toBe(false)
  expect(f?.chat.chips).toEqual([])
})

it('greeting 기본값에 브랜드명, 브랜드 없으면 폼 이름', async () => {
  state.form = makeForm({ ...base, chat: { enabled: true, chips: [] } })
  expect((await loadPublicInquiryForm('u1'))?.chat.greeting).toBe(
    '안녕하세요, 미닝랩입니다. 궁금한 점을 편하게 물어보세요.'
  )
  state.form = makeForm({ ...base, chat: { enabled: true, chips: [] } }, null)
  expect((await loadPublicInquiryForm('u1'))?.chat.greeting).toContain('문의폼입니다')
})

it('비활성 분류 칩 → categoryKey null, 대체 연락처 빈 값 → null', async () => {
  state.form = makeForm({
    ...base,
    chat: {
      enabled: true,
      fallbackContact: '',
      chips: [
        { label: '견적', categoryKey: 'quote' },
        { label: '배송', categoryKey: 'delivery' },
        { label: '없음', categoryKey: 'ghost' },
      ],
    },
  })
  const f = await loadPublicInquiryForm('u1')
  expect(f?.chat.chips.map((c) => c.categoryKey)).toEqual(['quote', null, null])
  expect(f?.chat.fallbackContact).toBeNull()
})

it('consentItems가 켜진 필드 + 문의 내용(대화 포함)', async () => {
  let f = await loadPublicInquiryForm('u1')
  expect(f?.consentItems).toEqual(['이름', '이메일', '문의 내용(대화 포함)'])
  state.form = makeForm({
    ...base,
    phone: { enabled: true, required: false },
    company: { enabled: true, required: false },
    questions: [{ id: 'q1', type: 'short', label: 'x', required: false }],
  })
  f = await loadPublicInquiryForm('u1')
  expect(f?.consentItems).toEqual([
    '이름',
    '이메일',
    '연락처',
    '소속(학교·기관·회사)',
    '문의 내용(대화 포함)',
    '추가 질문 답',
  ])
  expect(f?.requiredInfo).toEqual([{ id: 'r1', publicQuestion: '수량이 어떻게 되나요?' }])
})

it('retentionMonths 3 설정이면 3', async () => {
  state.settings = { ...state.settings, rawRetentionMonths: 3 }
  expect((await loadPublicInquiryForm('u1'))?.retentionMonths).toBe(3)
})

it('hasPublicFaq: 공개 응대 지식 개수로 정해진다', async () => {
  expect((await loadPublicInquiryForm('u1'))?.hasPublicFaq).toBe(false)
  state.faqCount = 2
  expect((await loadPublicInquiryForm('u1'))?.hasPublicFaq).toBe(true)
})

it('첨부 허용 Space 면 consentItems 에 사진 항목, 아니면 없음', async () => {
  mockAttach.mockReturnValue({ maxFiles: 3, maxBytes: 1048576 })
  const on = await loadPublicInquiryForm('u1')
  expect(on?.consentItems).toContain('첨부한 사진(선택)')
  expect(on?.attachments).not.toBeNull()
  mockAttach.mockReturnValue(null)
  expect((await loadPublicInquiryForm('u1'))?.consentItems).not.toContain('첨부한 사진(선택)')
})

it('memberIntake 는 env 로 지정한 서비스 안 폼에서만 true', async () => {
  const ENV = 'NEXT_PUBLIC_APP_INQUIRY_FORM_ID'
  expect((await loadPublicInquiryForm('u1'))?.memberIntake).toBe(false)
  process.env[ENV] = 'other'
  expect((await loadPublicInquiryForm('u1'))?.memberIntake).toBe(false)
  process.env[ENV] = 'u1'
  expect((await loadPublicInquiryForm('u1'))?.memberIntake).toBe(true)
  delete process.env[ENV]
})
