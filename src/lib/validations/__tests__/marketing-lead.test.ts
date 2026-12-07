import { marketingLeadSchema, normalizeLeadPhone } from '../marketing-lead'

const valid = {
  name: '홍길동',
  phone: '01012345678',
  email: 'a@b.co',
  companyName: '회사',
  position: '대표',
  employeeCount: '10-29',
  consent: true,
}

it('유효한 입력 통과', () => {
  expect(marketingLeadSchema.safeParse(valid).success).toBe(true)
})
it.each(['010-1234-5678', '0111234567', '0101234567'])('휴대폰 %s 거부', (phone) => {
  expect(marketingLeadSchema.safeParse({ ...valid, phone }).success).toBe(false)
})
it('동의 누락 거부', () => {
  expect(marketingLeadSchema.safeParse({ ...valid, consent: false }).success).toBe(false)
  expect(marketingLeadSchema.safeParse({ ...valid, consent: undefined }).success).toBe(false)
})

it.each(['010-1234-5678', '010 1234 5678', '+82 10-1234-5678', '+821012345678', '01012345678'])(
  '휴대폰 %s 정규화',
  (raw) => {
    expect(normalizeLeadPhone(raw)).toBe('01012345678')
  }
)

it('휴대폰이 아닌 번호는 숫자만 남고 규칙에서 거부된다', () => {
  const digits = normalizeLeadPhone('02-123-4567')
  expect(digits).toBe('021234567')
  expect(marketingLeadSchema.shape.phone.safeParse(digits).success).toBe(false)
})
