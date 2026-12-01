import {
  inquiryFormFieldsSchema,
  inquiryQuestionSchema,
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
  it('publicFaqMd 10001자 거부', () => {
    const base = { brandId: null }
    expect(
      updateBrandSettingSchema.safeParse({ ...base, publicFaqMd: 'a'.repeat(10_000) }).success
    ).toBe(true)
    expect(
      updateBrandSettingSchema.safeParse({ ...base, publicFaqMd: 'a'.repeat(10_001) }).success
    ).toBe(false)
  })
})
