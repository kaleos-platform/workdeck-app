/** @jest-environment node */
import { companyAdminTools } from '@/lib/agent/tools/company-admin-tools'
import type { McpToolContext } from '@/lib/agent/tools/types'
import { deckForScope } from '@/lib/billing/entitlement'
import { prisma } from '@/lib/prisma'
import { assertCompanyBucket } from '../storage'

const getBucket = jest.fn()
jest.mock('@/lib/supabase/admin', () => ({
  getSupabaseAdminClient: () => ({ storage: { getBucket: () => getBucket() } }),
}))
jest.mock('@/lib/prisma', () => ({ prisma: { companyDocument: { findMany: jest.fn() } } }))

const row = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  supersedesId: null,
  kind: 'CONTRACT',
  title: id,
  memo: '비밀 메모',
  storagePath: 'p',
  issuedAt: new Date('2027-01-01T00:00:00Z'),
  expiresAt: null,
  sensitive: false,
  ...over,
})

it('MCP 목록은 민감하지 않은 최신 버전의 분류·이름·날짜만 준다', async () => {
  ;(prisma.companyDocument.findMany as jest.Mock).mockResolvedValue([
    row('공개'),
    row('옛버전'),
    row('잠근새버전', { supersedesId: '옛버전', sensitive: true }),
  ])
  const result = await companyAdminTools[0].execute({ spaceId: 's1' } as McpToolContext, {})
  expect(result).toEqual({
    documents: [{ kind: 'CONTRACT', title: '공개', issuedAt: '2027-01-01', expiresAt: null }],
  })
  expect(prisma.companyDocument.findMany).toHaveBeenCalledWith(
    expect.objectContaining({ where: { spaceId: 's1', status: 'ACTIVE' } })
  )
  expect(deckForScope(companyAdminTools[0].scope)).toBe('company-admin')
})

it('버킷이 공개이거나 용량 제한이 다르면 거부한다', async () => {
  const ok = { public: false, file_size_limit: 20 * 1024 * 1024 }
  getBucket.mockResolvedValue({ data: ok, error: null })
  await expect(assertCompanyBucket()).resolves.toBeUndefined()
  for (const data of [{ ...ok, public: true }, { ...ok, file_size_limit: null }, null]) {
    getBucket.mockResolvedValue({ data, error: null })
    await expect(assertCompanyBucket()).rejects.toThrow()
  }
})
