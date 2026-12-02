/** @jest-environment node */
import AdminLeadsPage from '../page'
import { prisma } from '@/lib/prisma'
import { requireAdminPermission } from '@/lib/admin/auth'
import { listReleasedDeckIdsStrict } from '@/lib/billing/deck-release'

jest.mock('next/navigation', () => ({ notFound: () => ({}) }))
jest.mock('@/lib/admin/auth', () => ({ requireAdminPermission: jest.fn() }))
jest.mock('@/lib/billing/deck-release', () => ({ listReleasedDeckIdsStrict: jest.fn() }))
jest.mock('@/lib/del/encryption', () => ({ decryptPii: () => '010' }))
jest.mock('@/components/admin/leads-table', () => ({ LeadsTable: () => null }))
jest.mock('@/lib/prisma', () => ({
  prisma: { marketingLead: { findMany: jest.fn() }, user: { findMany: jest.fn() } },
}))

const row = {
  id: 'lead-1',
  deck: 'recruiting',
  name: 'n',
  phoneEnc: 'e',
  phoneIv: 'i',
  email: 'a@example.com',
  companyName: 'c',
  position: 'p',
  employeeCount: '1',
  status: 'NEW',
  memo: null,
  createdAt: new Date('2026-12-01'),
  invitedAt: null,
  utm: null,
  referrer: null,
}
beforeEach(() => {
  process.env.ENCRYPTION_KEY_V1 = 'ab'.repeat(32)
  jest.mocked(requireAdminPermission).mockResolvedValue({ ok: true } as never)
  jest.mocked(prisma.marketingLead.findMany).mockResolvedValue([row] as never)
  jest.mocked(prisma.user.findMany).mockResolvedValue([])
  jest.mocked(listReleasedDeckIdsStrict).mockResolvedValue(['recruiting'])
})
afterEach(() => delete process.env.ENCRYPTION_KEY_V1)

const leadsOf = async () =>
  (await AdminLeadsPage({ searchParams: Promise.resolve({}) })).props.children[1].props
    .leads as Record<string, unknown>[]

it('서명된 가입 링크(signupUrl·토큰)를 브라우저로 내려보내지 않고 canSend 만 준다', async () => {
  const leads = await leadsOf()
  expect(leads[0]).toMatchObject({ canSend: true })
  expect(leads[0]).not.toHaveProperty('signupUrl')
  expect(JSON.stringify(leads)).not.toMatch(/lead=|signup\?/)
})
it('가입자 행·키 오류 행은 canSend false', async () => {
  jest
    .mocked(prisma.user.findMany)
    .mockResolvedValue([{ email: 'a@example.com', createdAt: new Date('2026-12-01') }] as never)
  expect((await leadsOf())[0]).toMatchObject({ canSend: false })
  jest.mocked(prisma.user.findMany).mockResolvedValue([])
  delete process.env.ENCRYPTION_KEY_V1
  const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
  expect((await leadsOf())[0]).toMatchObject({ canSend: false })
  spy.mockRestore()
})
