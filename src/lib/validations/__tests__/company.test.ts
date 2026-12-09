import { brandDeleteSchema, brandInfoSchema, companyInfoSchema } from '../company'

const base = { companyName: '미닝카페' }

it('빈 문자열 소개·URL 은 null 로 바뀐다', () => {
  const r = companyInfoSchema.parse({ ...base, intro: '  ', homepageUrl: '', blogUrl: ' ' })
  expect(r).toMatchObject({ intro: null, homepageUrl: null, blogUrl: null, instagramUrl: null })
})

it('https 가 아닌 URL 은 거부한다', () => {
  for (const url of ['http://a.com', 'javascript:alert(1)', 'a.com', 'ftp://a.com'])
    expect(companyInfoSchema.safeParse({ ...base, homepageUrl: url }).success).toBe(false)
  expect(companyInfoSchema.safeParse({ ...base, homepageUrl: 'https://a.com' }).success).toBe(true)
})

it('길이 상한: 회사명 50, 소개 1000, URL 300', () => {
  expect(companyInfoSchema.safeParse({ ...base, companyName: 'a'.repeat(51) }).success).toBe(false)
  expect(companyInfoSchema.safeParse({ ...base, companyName: '  ' }).success).toBe(false)
  expect(companyInfoSchema.safeParse({ ...base, intro: 'a'.repeat(1001) }).success).toBe(false)
  expect(companyInfoSchema.safeParse({ ...base, intro: 'a'.repeat(1000) }).success).toBe(true)
  const long = `https://a.com/${'a'.repeat(300)}`
  expect(companyInfoSchema.safeParse({ ...base, blogUrl: long }).success).toBe(false)
})

it('대문자 스킴 HTTPS:// 는 https:// 로 정규화해 저장한다', () => {
  const r = companyInfoSchema.parse({ ...base, homepageUrl: 'HTTPS://Example.com/path' })
  expect(r.homepageUrl).toBe('https://example.com/path')
})

it('강조색 #RRGGBB·이메일·사업자번호 형식을 확인하고 색은 대문자로 맞춘다', () => {
  expect(companyInfoSchema.parse({ ...base, accentColor: '#0f766e' }).accentColor).toBe('#0F766E')
  for (const accentColor of ['red', '#fff', '0F766E'])
    expect(companyInfoSchema.safeParse({ ...base, accentColor }).success).toBe(false)
  expect(companyInfoSchema.safeParse({ ...base, contactEmail: 'nope' }).success).toBe(false)
  expect(companyInfoSchema.safeParse({ ...base, contactEmail: 'a@b.kr' }).success).toBe(true)
  expect(companyInfoSchema.safeParse({ ...base, businessNumber: '000-00-00000' }).success).toBe(
    true
  )
  expect(companyInfoSchema.safeParse({ ...base, businessNumber: 'abc' }).success).toBe(false)
})

it('브랜드: 빈 칸은 null, 이름 필수, 삭제 확인 건수는 0 이상 정수', () => {
  expect(brandInfoSchema.parse({ name: ' 미닝랩 ', contactEmail: '' })).toMatchObject({
    name: '미닝랩',
    contactEmail: null,
    accentColor: null,
  })
  expect(brandInfoSchema.safeParse({ name: ' ' }).success).toBe(false)
  const expected = { knowledge: 0, brandSettings: 1, scProfiles: 2 }
  expect(brandDeleteSchema.safeParse({ expected }).success).toBe(true)
  expect(brandDeleteSchema.safeParse({ expected: { ...expected, knowledge: -1 } }).success).toBe(
    false
  )
  expect(brandDeleteSchema.safeParse({}).success).toBe(false)
})
