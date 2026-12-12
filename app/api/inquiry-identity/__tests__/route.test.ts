/** @jest-environment node */
import { NextResponse } from 'next/server'
import { resolveSpaceContext } from '@/lib/api-helpers'
import { signInquiryIdentity } from '@/lib/inquiry/identity'
import { prisma } from '@/lib/prisma'
import { POST } from '../route'

jest.mock('@/lib/prisma', () => ({ prisma: { user: { findUnique: jest.fn() } } }))
jest.mock('@/lib/api-helpers', () => ({ resolveSpaceContext: jest.fn() }))
jest.mock('@/lib/inquiry/identity', () => ({ signInquiryIdentity: jest.fn(() => 'signed') }))
const request = (page: unknown = '/my-deck') =>
  new Request('http://localhost/api/inquiry-identity', {
    method: 'POST',
    body: JSON.stringify({ page }),
  })
async function postIdentity(req: Request) {
  const response = await POST(req)
  if (!response) throw new Error('로그인 확인 응답이 없습니다')
  return response
}
beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(prisma.user.findUnique).mockResolvedValue({ name: null } as never)
  process.env.WORKDECK_INQUIRY_IDENTITY_SECRET = 'test-secret'
  jest.mocked(resolveSpaceContext).mockResolvedValue({
    user: { id: 'u1', email: 'user@example.com' },
    space: { id: 's1', name: 'Space' },
    role: 'MEMBER',
  } as never)
})
afterEach(() => {
  delete process.env.WORKDECK_INQUIRY_IDENTITY_SECRET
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
  expect(secret).toBe('test-secret')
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
it('secret 없으면 인증 뒤 token null', async () => {
  delete process.env.WORKDECK_INQUIRY_IDENTITY_SECRET
  expect(await (await postIdentity(request())).json()).toEqual({ token: null })
  expect(resolveSpaceContext).toHaveBeenCalled()
  expect(signInquiryIdentity).not.toHaveBeenCalled()
})
it.each([401, 404, 409])('인증과 멤버십 오류 %s를 그대로 반환한다', async (status) => {
  delete process.env.WORKDECK_INQUIRY_IDENTITY_SECRET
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
