/** @jest-environment node */
import { NextRequest } from 'next/server'
import { PUT } from '../route'
import { PUT as BRAND_PUT } from '../../brand-settings/route'

const role = { value: 'MEMBER' as 'MEMBER' | 'ADMIN' }
jest.mock('@/lib/api-helpers', () => ({
  ...jest.requireActual('@/lib/api-helpers'),
  resolveDeckContext: async () => ({ user: { id: 'u1' }, space: { id: 's1' }, role: role.value }),
}))
const p = {
  inquirySettings: { findUnique: jest.fn(), upsert: jest.fn() },
}
jest.mock('@/lib/prisma', () => ({
  get prisma() {
    return p
  },
}))

const put = (body: unknown) =>
  new NextRequest('http://localhost/api/d/inquiry/settings', {
    method: 'PUT',
    body: JSON.stringify(body),
  })

beforeEach(() => {
  jest.clearAllMocks()
  p.inquirySettings.findUnique.mockResolvedValue(null)
  p.inquirySettings.upsert.mockResolvedValue({})
})

describe('역할', () => {
  test('MEMBER 가 settings PUT 하면 403, 저장 없음', async () => {
    role.value = 'MEMBER'
    const res = await PUT(put({ aiEnabled: false }))
    expect(res!.status).toBe(403)
    expect(p.inquirySettings.upsert).not.toHaveBeenCalled()
  })

  test('MEMBER 가 brand-settings PUT 하면 403', async () => {
    role.value = 'MEMBER'
    const res = await BRAND_PUT(put({ brandId: null, knowledgeMd: 'x' }))
    expect(res!.status).toBe(403)
  })

  test('ADMIN — 분류 key 서버 생성, 기존 key 유지, 빠진 기존 분류는 비활성', async () => {
    role.value = 'ADMIN'
    const res = await PUT(
      put({
        categories: [
          { key: 'quote', label: '견적', active: true },
          { label: '신규', active: true },
        ],
      })
    )
    expect(res!.status).toBe(200)
    const saved = p.inquirySettings.upsert.mock.calls[0]![0].update.categories as {
      key: string
      label: string
      active: boolean
    }[]
    expect(saved[0]).toEqual({ key: 'quote', label: '견적', active: true })
    expect(saved[1]!.key).toMatch(/^c_[0-9a-f]{10}$/)
    expect(saved.find((c) => c.key === 'sample')).toEqual(
      expect.objectContaining({ active: false })
    )
  })

  test("ADMIN — '기타'(other)는 끄거나 빼도 항상 활성", async () => {
    role.value = 'ADMIN'
    await PUT(put({ categories: [{ key: 'other', label: '기타', active: false }] }))
    let saved = p.inquirySettings.upsert.mock.calls[0]![0].update.categories as {
      key: string
      active: boolean
    }[]
    expect(saved.find((c) => c.key === 'other')!.active).toBe(true)
    p.inquirySettings.upsert.mockClear()
    await PUT(put({ categories: [{ key: 'quote', label: '견적', active: true }] }))
    saved = p.inquirySettings.upsert.mock.calls[0]![0].update.categories
    expect(saved.find((c) => c.key === 'other')!.active).toBe(true)
  })

  test('ADMIN — 모르는 key 는 400', async () => {
    role.value = 'ADMIN'
    const res = await PUT(put({ categories: [{ key: 'hacked', label: 'x', active: true }] }))
    expect(res!.status).toBe(400)
  })
})
