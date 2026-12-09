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
  prisma: { companyProfile: { findUnique: jest.fn(), updateMany: jest.fn() } },
}))

const put = async (body: unknown) =>
  (await PUT(
    new NextRequest('http://x/api', { method: 'PUT', body: JSON.stringify(body) })
  )) as Response
const body = { showIntro: false }

beforeEach(() => {
  jest.resetAllMocks()
  ;(resolveDeckContext as jest.Mock).mockResolvedValue({ space: { id: 's1', name: '내 공간' } })
  ;(prisma.companyProfile.updateMany as jest.Mock).mockResolvedValue({ count: 1 })
})

it('인증·deck 가드 실패 응답을 그대로 돌려준다(GET)', async () => {
  ;(resolveDeckContext as jest.Mock).mockResolvedValue({
    error: Response.json({ message: 'x' }, { status: 403 }),
  })
  expect(((await GET()) as Response).status).toBe(403)
  expect(prisma.companyProfile.findUnique).not.toHaveBeenCalled()
})

it('저장 전에는 profile=null + 공간 이름 기본값', async () => {
  ;(prisma.companyProfile.findUnique as jest.Mock).mockResolvedValue(null)
  const res = (await GET()) as Response
  expect(await res.json()).toEqual({ profile: null, defaultCompanyName: '내 공간' })
  expect(prisma.companyProfile.findUnique).toHaveBeenCalledWith(
    expect.objectContaining({ where: { spaceId: 's1' } })
  )
})

it('만료 공간 쓰기는 402, 비활성 deck 은 403 — 저장하지 않는다', async () => {
  for (const status of [402, 403]) {
    ;(resolveDeckContext as jest.Mock).mockResolvedValue({
      error: Response.json({ message: 'x' }, { status }),
    })
    expect((await put(body)).status).toBe(status)
  }
  expect(resolveDeckContext).toHaveBeenCalledWith('recruiting', { write: true })
  expect(prisma.companyProfile.updateMany).not.toHaveBeenCalled()
})

it('showIntro 만 저장한다 — 본문 spaceId 는 쓰지 않고 resolved 공간으로만 update', async () => {
  ;(prisma.companyProfile.findUnique as jest.Mock).mockResolvedValue({ companyName: '미닝카페' })
  const res = await put(body)
  expect(res.status).toBe(200)
  expect(prisma.companyProfile.updateMany).toHaveBeenCalledWith({
    where: { spaceId: 's1' },
    data: { showIntro: false },
  })
})

it('회사 정보 행이 없으면 만들지 않고 409 안내', async () => {
  ;(prisma.companyProfile.updateMany as jest.Mock).mockResolvedValue({ count: 0 })
  const res = await put(body)
  expect(res.status).toBe(409)
  expect((await res.json()).message).toBe('먼저 설정 → 회사·브랜드에서 회사 정보를 저장해 주세요')
})

it('공용 칸(회사명·소개·URL 등)이 섞이면 무시하지 않고 400', async () => {
  for (const extra of [
    { companyName: 'x' },
    { intro: 'x' },
    { homepageUrl: 'https://a.com' },
    { spaceId: 'attacker' },
  ]) {
    expect((await put({ ...body, ...extra })).status).toBe(400)
  }
  expect((await put({})).status).toBe(400)
  expect(prisma.companyProfile.updateMany).not.toHaveBeenCalled()
})
