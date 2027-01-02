/** @jest-environment node */
import { NextRequest } from 'next/server'
import { GET, PUT } from '../route'
import { prisma } from '@/lib/prisma'
import { resolveDeckContext } from '@/lib/api-helpers'

jest.mock('@/lib/api-helpers', () => ({
  resolveDeckContext: jest.fn(),
  errorResponse: (message: string, status: number) => Response.json({ message }, { status }),
}))
jest.mock('@/lib/prisma', () => ({
  prisma: {
    companyLegalProfile: { findUnique: jest.fn(), upsert: jest.fn() },
    companyProfile: { findUnique: jest.fn() },
  },
}))

const body = {
  entityType: 'SOLE',
  taxType: 'SIMPLIFIED',
  hasEmployees: 'NO',
  hasWithholdingPayments: 'YES',
  withholdingSemiAnnual: 'NO',
  sincereFilingTarget: 'UNKNOWN',
}
const put = async (payload: unknown) =>
  (await PUT(
    new NextRequest('http://x/api', {
      method: 'PUT',
      body: typeof payload === 'string' ? payload : JSON.stringify(payload),
    })
  )) as Response
const asRole = (role: string) =>
  (resolveDeckContext as jest.Mock).mockResolvedValue({
    user: { id: 'u1' },
    space: { id: 's1' },
    role,
  })

beforeEach(() => {
  jest.resetAllMocks()
  delete process.env.COMPANY_ADMIN_WRITES_DISABLED
  asRole('ADMIN')
})

it('MEMBER 는 GET 가능 — 회사 이름·사업자번호를 함께 준다', async () => {
  asRole('MEMBER')
  ;(prisma.companyLegalProfile.findUnique as jest.Mock).mockResolvedValue(null)
  ;(prisma.companyProfile.findUnique as jest.Mock).mockResolvedValue({
    companyName: '소담카페',
    businessNumber: '222-33-44444',
  })
  const res = (await GET()) as Response
  expect(await res.json()).toEqual({
    profile: null,
    company: { name: '소담카페', businessNumber: '222-33-44444' },
    role: 'MEMBER',
  })
})

it('MEMBER PUT 은 403', async () => {
  asRole('MEMBER')
  expect((await put(body)).status).toBe(403)
  expect(prisma.companyLegalProfile.upsert).not.toHaveBeenCalled()
})

it('쓰기 중단 스위치면 503 — deck 해석 전에 막는다', async () => {
  process.env.COMPANY_ADMIN_WRITES_DISABLED = '1'
  expect((await put(body)).status).toBe(503)
  expect(resolveDeckContext).not.toHaveBeenCalled()
})

it('만료 등 deck 가드 응답을 그대로 돌려준다', async () => {
  ;(resolveDeckContext as jest.Mock).mockResolvedValue({
    error: Response.json({ message: 'x' }, { status: 402 }),
  })
  expect((await put(body)).status).toBe(402)
  expect(resolveDeckContext).toHaveBeenCalledWith('company-admin', { write: true })
})

it('잘못된 본문은 400', async () => {
  for (const bad of ['{', {}, { ...body, entityType: 'STOCK' }, { ...body, hasEmployees: 'x' }]) {
    expect((await put(bad)).status).toBe(400)
  }
  expect(prisma.companyLegalProfile.upsert).not.toHaveBeenCalled()
})

it('개인이 보낸 법인 필드는 null 로 저장하고 본문 spaceId 는 쓰지 않는다', async () => {
  const res = await put({
    ...body,
    spaceId: 'attacker',
    fiscalYearEndMonth: 3,
    prevPeriodSupplyOver150M: 'YES',
  })
  expect(res.status).toBe(200)
  const data = {
    ...body,
    fiscalYearEndMonth: null,
    prevPeriodSupplyOver150M: null,
    eTaxInvoiceRequired: null,
    updatedById: 'u1',
  }
  expect(prisma.companyLegalProfile.upsert).toHaveBeenCalledWith({
    where: { spaceId: 's1' },
    create: { spaceId: 's1', ...data },
    update: data,
  })
})
