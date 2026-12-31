/** @jest-environment node */
import { NextResponse } from 'next/server'
import { resolveSpaceContext } from '@/lib/api-helpers'
import { loadFormIdentitySecret, signInquiryIdentity } from '@/lib/inquiry/identity'
import { prisma } from '@/lib/prisma'
import { POST } from '../route'

jest.mock('@/lib/prisma', () => ({
  prisma: { user: { findUnique: jest.fn() }, inquiryForm: { findUnique: jest.fn() } },
}))
jest.mock('@/lib/api-helpers', () => ({ resolveSpaceContext: jest.fn() }))
jest.mock('@/lib/inquiry/identity', () => ({
  signInquiryIdentity: jest.fn(() => 'signed'),
  loadFormIdentitySecret: jest.fn(),
}))
const request = (page: unknown = '/my-deck', formUuid?: unknown) =>
  new Request('http://localhost/api/inquiry-identity', {
    method: 'POST',
    body: JSON.stringify({ page, formUuid }),
  })
async function postIdentity(req: Request) {
  const response = await POST(req)
  if (!response) throw new Error('로그인 확인 응답이 없습니다')
  return response
}
beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(prisma.user.findUnique).mockResolvedValue({ name: null } as never)
  process.env.NEXT_PUBLIC_INQUIRY_FORM_ID = 'legacy-form'
  process.env.NEXT_PUBLIC_APP_INQUIRY_FORM_ID = 'app-form'
  jest
    .mocked(prisma.inquiryForm.findUnique)
    .mockImplementation((({ where }: { where: { uuid: string } }) =>
      Promise.resolve({ id: `id:${where.uuid}` })) as never)
  jest.mocked(loadFormIdentitySecret).mockImplementation(async (id) => `key:${id}`)
  jest.mocked(resolveSpaceContext).mockResolvedValue({
    user: { id: 'u1', email: 'user@example.com' },
    space: { id: 's1', name: 'Space' },
    role: 'MEMBER',
  } as never)
})
afterEach(() => {
  delete process.env.NEXT_PUBLIC_INQUIRY_FORM_ID
  delete process.env.NEXT_PUBLIC_APP_INQUIRY_FORM_ID
})
it('현재 로그인 사용자와 Space로 10분 서명하고 응답 캐시를 막는다', async () => {
  const response = await postIdentity(request())
  expect(await response.json()).toEqual({ token: 'signed' })
  expect(response.headers.get('Cache-Control')).toBe('no-store')
  const [claims, secret] = jest.mocked(signInquiryIdentity).mock.calls[0]
  expect(claims).toMatchObject({
    v: 1,
    uid: 'u1',
    email: 'user@example.com',
    name: 'user',
    account: 'Space',
    accountId: 's1',
    page: '/my-deck',
  })
  expect(claims.exp - claims.iat).toBe(600)
  expect(secret).toBe('key:id:legacy-form')
})
it.each(['/d/inquiry?secret=x#hash', '/d/inquiry#hash?secret=x'])(
  '쿼리와 해시를 제거한다: %s',
  async (page) => {
    await postIdentity(request(page))
    expect(jest.mocked(signInquiryIdentity).mock.calls[0][0].page).toBe('/d/inquiry')
  }
)
it('page 300자, 표시 이름 100자로 제한한다', async () => {
  jest.mocked(resolveSpaceContext).mockResolvedValue({
    user: { id: 'u', email: 'u@example.com' },
    space: { id: 's', name: ' ' + '가'.repeat(110) + ' ' },
  } as never)
  jest
    .mocked(prisma.user.findUnique)
    .mockResolvedValue({ name: ' ' + '한'.repeat(110) + ' ' } as never)
  await postIdentity(request('/' + 'a'.repeat(400)))
  expect(jest.mocked(signInquiryIdentity).mock.calls[0][0]).toMatchObject({
    page: '/' + 'a'.repeat(299),
    name: '한'.repeat(100),
    account: '가'.repeat(100),
  })
})
it.each([null, 3, 'https://other.test/path', '//other.test/path', 'relative'])(
  '잘못된 page 거부: %s',
  async (page) => {
    expect((await postIdentity(request(page))).status).toBe(400)
    expect(signInquiryIdentity).not.toHaveBeenCalled()
  }
)
it.each(['app-form', 'legacy-form'])(
  '허용 폼 %s 의 DB 키로 서명해 그 키로 검증된다',
  async (uuid) => {
    const actual =
      jest.requireActual<typeof import('@/lib/inquiry/identity')>('@/lib/inquiry/identity')
    jest.mocked(signInquiryIdentity).mockImplementationOnce(actual.signInquiryIdentity)
    const { token } = await (await postIdentity(request('/my-deck', uuid))).json()
    expect(actual.verifyInquiryIdentity(token, `key:id:${uuid}`, Date.now()).ok).toBe(true)
  }
)
it.each(['other-form', 3, ''])('허용 밖 formUuid %j 는 400', async (uuid) => {
  expect((await postIdentity(request('/my-deck', uuid))).status).toBe(400)
  expect(signInquiryIdentity).not.toHaveBeenCalled()
})
it('secret 없으면(키 없음·복호화 실패) 인증 뒤 token null', async () => {
  jest.mocked(loadFormIdentitySecret).mockResolvedValue(null)
  expect(await (await postIdentity(request())).json()).toEqual({ token: null })
  expect(resolveSpaceContext).toHaveBeenCalled()
  expect(signInquiryIdentity).not.toHaveBeenCalled()
})
it.each([401, 404, 409])('인증과 멤버십 오류 %s를 그대로 반환한다', async (status) => {
  jest.mocked(resolveSpaceContext).mockResolvedValue({ error: NextResponse.json({}, { status }) })
  expect((await postIdentity(request())).status).toBe(status)
})
it('email과 DB 이름이 없으면 uid로 서명하고 optional claims를 생략한다', async () => {
  jest
    .mocked(resolveSpaceContext)
    .mockResolvedValue({ user: { id: 'u' }, space: { id: 's', name: 'Space' } } as never)
  expect((await postIdentity(request())).status).toBe(200)
  const claims = jest.mocked(signInquiryIdentity).mock.calls[0][0]
  expect(claims.uid).toBe('u')
  expect(claims.email).toBeUndefined()
  expect(claims.name).toBeUndefined()
})
it('DB User 표시 이름을 인증된 id로 조회해 우선한다', async () => {
  jest.mocked(prisma.user.findUnique).mockResolvedValue({ name: '사용자' } as never)
  await postIdentity(request())
  expect(prisma.user.findUnique).toHaveBeenCalledWith({
    where: { id: 'u1' },
    select: { name: true },
  })
  expect(jest.mocked(signInquiryIdentity).mock.calls[0][0].name).toBe('사용자')
})
it.each(['', '   '])('DB 표시 이름이 비어 있으면 email prefix를 쓴다: %j', async (name) => {
  jest.mocked(prisma.user.findUnique).mockResolvedValue({ name } as never)
  await postIdentity(request())
  expect(jest.mocked(signInquiryIdentity).mock.calls[0][0].name).toBe('user')
})
it('DB 표시 이름이 공백이고 email도 없으면 name을 생략한다', async () => {
  jest.mocked(prisma.user.findUnique).mockResolvedValue({ name: '   ' } as never)
  jest
    .mocked(resolveSpaceContext)
    .mockResolvedValue({ user: { id: 'u' }, space: { id: 's', name: 'Space' } } as never)
  await postIdentity(request())
  expect(jest.mocked(signInquiryIdentity).mock.calls[0][0]).not.toHaveProperty('name')
})
