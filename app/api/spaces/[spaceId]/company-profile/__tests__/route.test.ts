/** @jest-environment node */
import { NextRequest } from 'next/server'
import { GET, PUT } from '../route'
import { prisma } from '@/lib/prisma'
import { requireSpaceAdmin, requireSpaceMember } from '@/lib/agent/identity/space-admin'
import { deleteAsset } from '@/lib/supabase/storage'

jest.mock('@/lib/api-helpers', () => ({
  errorResponse: (message: string, status: number) => Response.json({ message }, { status }),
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
jest.mock('@/lib/prisma', () => ({
  prisma: {
    companyProfile: { findUnique: jest.fn(), upsert: jest.fn() },
    space: { findUnique: jest.fn() },
  },
}))

const ctx = (spaceId = 's1') => ({ params: Promise.resolve({ spaceId }) })
const put = (body: unknown, origin: string | null = 'https://app.test') =>
  PUT(
    new NextRequest('http://x/api', {
      method: 'PUT',
      body: JSON.stringify(body),
      headers: origin ? { origin } : {},
    }),
    ctx()
  ) as Promise<Response>
const body = { companyName: '칼레오스', contactEmail: 'hello@c.kr', accentColor: '#0f766e' }
const denied = (status: number) => ({ error: Response.json({ message: 'x' }, { status }) })

beforeEach(() => {
  jest.resetAllMocks()
  ;(requireSpaceAdmin as jest.Mock).mockResolvedValue({ userId: 'u1', role: 'ADMIN' })
  ;(requireSpaceMember as jest.Mock).mockResolvedValue({ userId: 'u1', role: 'MEMBER' })
  ;(prisma.companyProfile.findUnique as jest.Mock).mockResolvedValue(null)
  ;(prisma.companyProfile.upsert as jest.Mock).mockResolvedValue({ logoUrl: null })
  ;(prisma.space.findUnique as jest.Mock).mockResolvedValue({ name: '내 공간' })
  ;(deleteAsset as jest.Mock).mockResolvedValue(undefined)
})

describe('GET', () => {
  it('구성원이면 읽고, 저장 전이면 공간 이름 기본값', async () => {
    const res = (await GET(new NextRequest('http://x/api'), ctx())) as Response
    expect(await res.json()).toEqual({ profile: null, defaultCompanyName: '내 공간' })
    expect(requireSpaceMember).toHaveBeenCalledWith('s1')
  })
  it('다른 Space(비구성원)는 403 — 조회하지 않는다', async () => {
    ;(requireSpaceMember as jest.Mock).mockResolvedValue(denied(403))
    expect(((await GET(new NextRequest('http://x/api'), ctx())) as Response).status).toBe(403)
    expect(prisma.companyProfile.findUnique).not.toHaveBeenCalled()
  })
})

describe('PUT', () => {
  it('ADMIN 이상이 저장하고 경로 spaceId 로만 upsert 한다', async () => {
    const res = await put({ ...body, spaceId: 'attacker' })
    expect(res.status).toBe(200)
    expect(requireSpaceAdmin).toHaveBeenCalledWith('s1')
    const arg = (prisma.companyProfile.upsert as jest.Mock).mock.calls[0][0]
    expect(arg.where).toEqual({ spaceId: 's1' })
    expect(arg.create.spaceId).toBe('s1')
    expect(arg.update).not.toHaveProperty('spaceId')
    expect(arg.update.accentColor).toBe('#0F766E')
  })
  it('MEMBER·다른 Space 는 403 — 저장하지 않는다', async () => {
    ;(requireSpaceAdmin as jest.Mock).mockResolvedValue(denied(403))
    expect((await put(body)).status).toBe(403)
    expect(prisma.companyProfile.upsert).not.toHaveBeenCalled()
  })
  it('Origin 이 없거나 다르면 403 — 권한 확인보다 먼저 막는다', async () => {
    expect((await put(body, null)).status).toBe(403)
    expect((await put(body, 'https://evil.test')).status).toBe(403)
    expect(requireSpaceAdmin).not.toHaveBeenCalled()
  })
  it('검증 실패는 400', async () => {
    expect((await put({ ...body, contactEmail: 'nope' })).status).toBe(400)
    expect((await put({ ...body, homepageUrl: 'http://a.com' })).status).toBe(400)
    expect((await put({ ...body, companyName: '' })).status).toBe(400)
    expect(prisma.companyProfile.upsert).not.toHaveBeenCalled()
  })
  it('로고가 바뀌면 우리 경로의 이전 객체만 지운다', async () => {
    const owned =
      'https://p.supabase.co/storage/v1/object/public/sales-content-assets/s1/brand-assets/a.png'
    ;(prisma.companyProfile.findUnique as jest.Mock).mockResolvedValue({ logoUrl: owned })
    await put({ ...body, logoUrl: 'https://x.com/new.png' })
    expect(deleteAsset).toHaveBeenCalledWith('s1/brand-assets/a.png')

    jest.mocked(deleteAsset).mockClear()
    ;(prisma.companyProfile.findUnique as jest.Mock).mockResolvedValue({
      logoUrl:
        'https://p.supabase.co/storage/v1/object/public/sales-content-assets/s2/brand-assets/a.png',
    })
    await put({ ...body, logoUrl: null })
    expect(deleteAsset).not.toHaveBeenCalled() // 다른 Space 경로
  })
})
