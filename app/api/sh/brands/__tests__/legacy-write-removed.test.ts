/** @jest-environment node */
import * as brandRoute from '../[brandId]/route'
import * as listRoute from '../route'

jest.mock('@/lib/api-helpers', () => ({ resolveDeckContext: jest.fn(), errorResponse: jest.fn() }))
jest.mock('@/lib/prisma', () => ({ prisma: {} }))

// 수정·삭제는 설정 → 회사·브랜드(ADMIN 이상, 삭제 확인 포함)로만 — 확인을 건너뛰는 우회로를 없앤다
it('/api/sh/brands/[brandId] 는 GET 만 남고 PATCH·DELETE 는 없다(405)', () => {
  expect(brandRoute).toHaveProperty('GET')
  expect(brandRoute).not.toHaveProperty('PATCH')
  expect(brandRoute).not.toHaveProperty('DELETE')
})

it('새 상품 화면의 이름만 만들기(POST)는 유지한다', () => {
  expect(listRoute).toHaveProperty('POST')
})

it('POST 는 이름만 저장한다(logoUrl·memo 는 무시)', async () => {
  const { resolveDeckContext } = jest.requireMock('@/lib/api-helpers')
  const { prisma } = jest.requireMock('@/lib/prisma')
  resolveDeckContext.mockResolvedValue({ space: { id: 's1' } })
  prisma.brand = { create: jest.fn().mockResolvedValue({ id: 'b1' }) }
  const req = new Request('http://x', {
    method: 'POST',
    body: JSON.stringify({ name: ' 새 브랜드 ', logoUrl: 'https://a.com/x.png', memo: 'm' }),
  })
  await listRoute.POST(req as never)
  expect(prisma.brand.create).toHaveBeenCalledWith({ data: { spaceId: 's1', name: '새 브랜드' } })
})
