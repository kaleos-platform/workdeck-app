/** @jest-environment node */
import { NextRequest } from 'next/server'
import { GET, POST } from '../route'
import { DELETE, GET as GET_ONE, PATCH } from '../[brandId]/route'
import { prisma } from '@/lib/prisma'
import { requireSpaceAdmin, requireSpaceMember } from '@/lib/agent/identity/space-admin'

jest.mock('@/lib/api-helpers', () => ({
  errorResponse: (message: string, status: number, extra?: object) =>
    Response.json({ message, ...extra }, { status }),
}))
jest.mock('@/lib/domain', () => ({ getAppOrigin: () => 'https://app.test' }))
jest.mock('@/lib/agent/identity/space-admin', () => ({
  requireSpaceAdmin: jest.fn(),
  requireSpaceMember: jest.fn(),
}))
jest.mock('@/lib/supabase/storage', () => ({
  SALES_CONTENT_BUCKET: 'sales-content-assets',
  deleteAsset: jest.fn().mockResolvedValue(undefined),
}))
jest.mock('@/lib/prisma', () => {
  const p: Record<string, unknown> = {
    brand: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    inquiryKnowledgeItem: { count: jest.fn() },
    inquiryBrandSetting: { count: jest.fn() },
    brandProfile: { count: jest.fn() },
  }
  p.$transaction = jest.fn((fn: (tx: unknown) => unknown) => fn(p))
  return { prisma: p }
})

const ctx = (brandId?: string) => ({
  params: Promise.resolve({ spaceId: 's1', brandId: brandId ?? 'b1' }),
})
const req = (method: string, body?: unknown, origin: string | null = 'https://app.test') =>
  new NextRequest('http://x/api', {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: origin ? { origin } : {},
  })
const denied = (status: number) => ({ error: Response.json({ message: 'x' }, { status }) })
const counts = { knowledge: 3, brandSettings: 1, scProfiles: 0 }

beforeEach(() => {
  jest.clearAllMocks()
  ;(requireSpaceAdmin as jest.Mock).mockResolvedValue({ userId: 'u1', role: 'ADMIN' })
  ;(requireSpaceMember as jest.Mock).mockResolvedValue({ userId: 'u1', role: 'MEMBER' })
  ;(prisma.brand.findFirst as jest.Mock).mockResolvedValue({ logoUrl: null })
  ;(prisma.inquiryKnowledgeItem.count as jest.Mock).mockResolvedValue(3)
  ;(prisma.inquiryBrandSetting.count as jest.Mock).mockResolvedValue(1)
  ;(prisma.brandProfile.count as jest.Mock).mockResolvedValue(0)
})

describe('목록·생성', () => {
  it('구성원은 목록을 읽는다', async () => {
    ;(prisma.brand.findMany as jest.Mock).mockResolvedValue([])
    const res = (await GET(req('GET'), { params: Promise.resolve({ spaceId: 's1' }) })) as Response
    expect(res.status).toBe(200)
    expect(prisma.brand.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { spaceId: 's1' } })
    )
  })
  it('MEMBER 생성은 403, ADMIN 은 201', async () => {
    const c = { params: Promise.resolve({ spaceId: 's1' }) }
    ;(requireSpaceAdmin as jest.Mock).mockResolvedValueOnce(denied(403))
    expect(((await POST(req('POST', { name: 'a' }), c)) as Response).status).toBe(403)
    ;(prisma.brand.create as jest.Mock).mockResolvedValue({ id: 'b1' })
    expect(((await POST(req('POST', { name: 'a' }), c)) as Response).status).toBe(201)
    expect((prisma.brand.create as jest.Mock).mock.calls[0][0].data.spaceId).toBe('s1')
  })
  it('이름 중복(P2002)은 409, 검증 실패는 400', async () => {
    const c = { params: Promise.resolve({ spaceId: 's1' }) }
    ;(prisma.brand.create as jest.Mock).mockRejectedValue({ code: 'P2002' })
    expect(((await POST(req('POST', { name: 'a' }), c)) as Response).status).toBe(409)
    expect(((await POST(req('POST', { name: '' }), c)) as Response).status).toBe(400)
  })
})

describe('수정', () => {
  it('다른 Space 브랜드는 404, Origin 불일치는 403, 중복은 409', async () => {
    ;(prisma.brand.findFirst as jest.Mock).mockResolvedValueOnce(null)
    expect(((await PATCH(req('PATCH', { name: 'a' }), ctx())) as Response).status).toBe(404)
    expect(((await PATCH(req('PATCH', { name: 'a' }, null), ctx())) as Response).status).toBe(403)
    ;(prisma.brand.update as jest.Mock).mockRejectedValue({ code: 'P2002' })
    expect(((await PATCH(req('PATCH', { name: 'a' }), ctx())) as Response).status).toBe(409)
  })
})

describe('삭제 영향 건수와 확인', () => {
  it('GET 상세가 함께 지워질 건수를 돌려준다', async () => {
    ;(prisma.brand.findFirst as jest.Mock).mockResolvedValue({ id: 'b1', name: 'a' })
    const res = (await GET_ONE(req('GET'), ctx())) as Response
    expect((await res.json()).impact).toEqual(counts)
  })
  it('확인한 건수와 같으면 삭제(204)', async () => {
    const res = (await DELETE(req('DELETE', { expected: counts }), ctx())) as Response
    expect(res.status).toBe(204)
    expect(prisma.brand.delete).toHaveBeenCalledWith({ where: { id: 'b1' } })
  })
  it('건수가 달라졌으면 409 + 새 건수, 삭제하지 않는다', async () => {
    ;(prisma.inquiryKnowledgeItem.count as jest.Mock).mockResolvedValue(4)
    const res = (await DELETE(req('DELETE', { expected: counts }), ctx())) as Response
    expect(res.status).toBe(409)
    expect((await res.json()).impact).toEqual({ ...counts, knowledge: 4 })
    expect(prisma.brand.delete).not.toHaveBeenCalled()
  })
  it('확인 본문이 없으면 400, MEMBER 는 403, 다른 Space 브랜드는 404', async () => {
    expect(((await DELETE(req('DELETE', {}), ctx())) as Response).status).toBe(400)
    ;(requireSpaceAdmin as jest.Mock).mockResolvedValueOnce(denied(403))
    expect(((await DELETE(req('DELETE', { expected: counts }), ctx())) as Response).status).toBe(
      403
    )
    ;(prisma.brand.findFirst as jest.Mock).mockResolvedValueOnce(null)
    expect(((await DELETE(req('DELETE', { expected: counts }), ctx())) as Response).status).toBe(
      404
    )
    expect(prisma.brand.delete).not.toHaveBeenCalled()
  })
})
