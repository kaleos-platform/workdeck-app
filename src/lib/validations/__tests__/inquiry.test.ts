import {
  inquiryFormFieldsSchema,
  inquiryQuestionSchema,
  knowledgeItemInputSchema,
  updateBrandSettingSchema,
} from '../inquiry'

describe('inquiryQuestionSchema select', () => {
  const base = { id: 'q1', type: 'select', label: '유형', required: true }
  it('선택지가 중복되면 거부한다', () => {
    expect(inquiryQuestionSchema.safeParse({ ...base, options: ['A', 'A'] }).success).toBe(false)
  })
  it('서로 다른 선택지 2개 이상이면 통과한다', () => {
    expect(inquiryQuestionSchema.safeParse({ ...base, options: ['A', 'B'] }).success).toBe(true)
  })
})

describe('대화형 위젯 설정', () => {
  const fields = {
    phone: { enabled: false, required: false },
    company: { enabled: false, required: false },
    questions: [],
  }
  const chip = (label: string) => ({ label, categoryKey: null })
  it('chat 칩 7개 거부', () => {
    const chips = Array.from({ length: 7 }, (_, i) => chip(`c${i}`))
    expect(
      inquiryFormFieldsSchema.safeParse({ ...fields, chat: { enabled: true, chips } }).success
    ).toBe(false)
  })
  it('칩 문구 21자 거부', () => {
    const chat = { enabled: true, chips: [chip('가'.repeat(21))] }
    expect(inquiryFormFieldsSchema.safeParse({ ...fields, chat }).success).toBe(false)
  })
  it('chat 없는 기존 fields 통과', () => {
    expect(inquiryFormFieldsSchema.safeParse(fields).success).toBe(true)
  })
  it('knowledgeMd·publicFaqMd 는 zod strip — 결과에 남지 않는다', () => {
    const r = updateBrandSettingSchema.safeParse({
      brandId: null,
      knowledgeMd: 'x',
      publicFaqMd: 'y',
      signatureMd: 's',
    })
    expect(r.success && r.data).toEqual({ brandId: null, signatureMd: 's' })
  })
  it('항목 입력: 질문 201자·답변 2001자·공백만·잘못된 구분 거부', () => {
    const base = { visibility: 'PUBLIC', brandId: null, question: 'q', answer: 'a' }
    const ok = (o: object) => knowledgeItemInputSchema.safeParse({ ...base, ...o }).success
    expect(ok({})).toBe(true)
    expect(ok({ question: 'q'.repeat(201) })).toBe(false)
    expect(ok({ answer: 'a'.repeat(2001) })).toBe(false)
    expect(ok({ answer: '   ' })).toBe(false)
    expect(ok({ visibility: 'X' })).toBe(false)
  })
})
