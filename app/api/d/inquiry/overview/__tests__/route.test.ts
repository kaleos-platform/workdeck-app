/** @jest-environment node */
import { NextRequest } from 'next/server'
import { GET } from '../route'

let ctx: unknown = { space: { id: 's1' }, role: 'MEMBER' }
jest.mock('@/lib/api-helpers', () => ({
  resolveDeckContext: async () => ctx,
  errorResponse: (m: string, s: number) => Response.json({ error: m }, { status: s }),
}))
const overview = jest.fn<Promise<unknown>, unknown[]>(async () => ({
  hasAny: true,
  knowledgeGaps: null,
}))
jest.mock('@/lib/inquiry/overview', () => ({
  getInquiryOverview: (...a: unknown[]) => overview(...a),
}))

const get = (qs = '') => GET(new NextRequest(`http://localhost/api/d/inquiry/overview${qs}`))
beforeEach(() => {
  overview.mockClear()
  ctx = { space: { id: 's1' }, role: 'MEMBER' }
})

test('컨텍스트 오류 그대로', async () => {
  ctx = { error: Response.json({}, { status: 403 }) }
  expect((await get())!.status).toBe(403)
})
test('brandId 65자 → 400', async () => {
  expect((await get(`?brandId=${'a'.repeat(65)}`))!.status).toBe(400)
})
test('MEMBER → includeKnowledgeGaps false', async () => {
  const res = await get('?brandId=other-space-brand')
  expect(res!.status).toBe(200)
  expect(overview).toHaveBeenCalledWith('s1', 'other-space-brand', expect.any(Date), {
    includeKnowledgeGaps: false,
  })
})
test('ADMIN → true', async () => {
  ctx = { space: { id: 's1' }, role: 'ADMIN' }
  await get()
  expect(overview).toHaveBeenCalledWith('s1', null, expect.any(Date), {
    includeKnowledgeGaps: true,
  })
})
