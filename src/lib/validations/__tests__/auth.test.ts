import { leadSignupSchema, signupSchema } from '../auth'

const base = { password: 'Password1!', confirmPassword: 'Password1!' }
const signup = (o: object = {}) => signupSchema.safeParse({ email: 'a@b.com', ...base, ...o })
const lead = (o: object = {}) => leadSignupSchema.safeParse({ token: 't', ...base, ...o })
const message = (r: { success: boolean; error?: { issues: { message: string }[] } }) =>
  r.error?.issues.map((i) => i.message).join('|')

describe.each([
  ['signupSchema', signup],
  ['leadSignupSchema', lead],
])('%s 같은 비밀번호·이름 규칙', (_n, parse) => {
  it('8자 미만은 거부, 8자는 통과', () => {
    const short = { password: 'Abcdef1', confirmPassword: 'Abcdef1' }
    expect(parse(short).success).toBe(false)
    expect(message(parse(short))).toContain('최소 8자')
    expect(parse({ password: 'Abcdefg1', confirmPassword: 'Abcdefg1' }).success).toBe(true)
  })
  it('72바이트 초과는 거부(영문 73자·한글 25자), 72바이트는 통과', () => {
    for (const pw of ['a'.repeat(73), '가'.repeat(25)]) {
      const r = parse({ password: pw, confirmPassword: pw })
      expect(r.success).toBe(false)
      expect(message(r)).toContain('72바이트(영문 72자) 이하여야 합니다')
    }
    for (const pw of ['a'.repeat(72), '가'.repeat(24)])
      expect(parse({ password: pw, confirmPassword: pw }).success).toBe(true)
  })
  it('이름은 비우면 통과, trim 후 2자 미만이면 거부, 통과 시 trim 된 값', () => {
    expect(parse({}).success).toBe(true)
    expect(parse({ name: '' }).success).toBe(true)
    expect(parse({ name: ' 가 ' }).success).toBe(false)
    const ok = parse({ name: ' 홍길 ' })
    expect(ok.success && ok.data.name).toBe('홍길')
  })
  it('비밀번호 확인이 다르면 거부', () => {
    expect(parse({ confirmPassword: 'Different1!' }).success).toBe(false)
  })
})

it('이메일 형식 검사는 기존 가입 폼 그대로', () => {
  expect(signup({ email: 'nope' }).success).toBe(false)
})
