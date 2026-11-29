import { inquiryQuestionSchema } from '../inquiry'

describe('inquiryQuestionSchema select', () => {
  const base = { id: 'q1', type: 'select', label: '유형', required: true }
  it('선택지가 중복되면 거부한다', () => {
    expect(inquiryQuestionSchema.safeParse({ ...base, options: ['A', 'A'] }).success).toBe(false)
  })
  it('서로 다른 선택지 2개 이상이면 통과한다', () => {
    expect(inquiryQuestionSchema.safeParse({ ...base, options: ['A', 'B'] }).success).toBe(true)
  })
})
