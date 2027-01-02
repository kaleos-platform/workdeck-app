/** @jest-environment node */
import { NextRequest } from 'next/server'
import { GET } from '../route'
import { prisma } from '@/lib/prisma'
import { removeCompanyFiles } from '@/lib/company-admin/storage'

jest.mock('@/lib/prisma', () => ({
  prisma: {
    companyDocument: { findMany: jest.fn(), deleteMany: jest.fn() },
    companyFileDeletion: {
      create: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      updateMany: jest.fn(),
      deleteMany: jest.fn(),
      count: jest.fn(),
    },
    cronRun: { create: jest.fn() },
    $transaction: jest.fn(),
  },
}))
jest.mock('@/lib/company-admin/storage', () => ({ removeCompanyFiles: jest.fn() }))
jest.mock('@sentry/nextjs', () => ({ captureMessage: jest.fn() }))

const db = prisma as unknown as Record<string, Record<string, jest.Mock>>
const run = (secret?: string) =>
  GET(
    new NextRequest('http://x/api/cron/company-admin-file-cleanup', {
      headers: secret ? { authorization: `Bearer ${secret}` } : {},
    })
  )
const pending = (id: string, ageSec: number) => ({
  id,
  spaceId: 's1',
  storagePath: `s1/documents/${id}.pdf`,
  sizeBytes: 1,
  createdAt: new Date(Date.now() - ageSec * 1000),
})

beforeEach(() => {
  jest.resetAllMocks()
  process.env.CRON_SECRET = 'test-secret'
  ;(prisma.$transaction as unknown as jest.Mock).mockImplementation((fn) => fn(prisma))
  const rows = [pending('old', 8401), pending('fresh', 8000)]
  db.companyDocument.findMany.mockImplementation(async ({ where }) =>
    rows.filter((r) => r.createdAt < where.createdAt.lt)
  )
  db.companyDocument.deleteMany.mockResolvedValue({ count: 1 })
  db.companyFileDeletion.create.mockResolvedValue({ id: 'l2' })
  db.companyFileDeletion.findMany.mockResolvedValue([{ id: 'l1' }])
  db.companyFileDeletion.updateMany.mockResolvedValue({ count: 1 })
  db.companyFileDeletion.findUnique.mockResolvedValue({ paths: ['s1/documents/old.pdf'] })
  db.companyFileDeletion.count.mockResolvedValue(0)
  ;(removeCompanyFiles as jest.Mock).mockResolvedValue({ failed: [] })
})

it('CRON_SECRET 이 없거나 틀리면 401', async () => {
  expect((await run()).status).toBe(401)
  expect((await run('wrong')).status).toBe(401)
  expect(db.companyDocument.findMany).not.toHaveBeenCalled()
})

it('2시간 20분 지난 PENDING 만 원장으로 옮기고 원장을 비운다', async () => {
  const body = await (await run('test-secret')).json()
  expect(body).toMatchObject({ expired: 1, drained: 1, failed: 0 })
  expect(db.companyDocument.deleteMany).toHaveBeenCalledTimes(1)
  expect(db.companyDocument.deleteMany.mock.calls[0][0].where).toMatchObject({
    id: 'old',
    status: 'PENDING',
  })
  expect(db.companyFileDeletion.create.mock.calls[0][0].data.paths).toEqual([
    's1/documents/old.pdf',
  ])
  expect(removeCompanyFiles).toHaveBeenCalledWith(['s1/documents/old.pdf'])
  expect(db.companyFileDeletion.deleteMany).toHaveBeenCalledWith({ where: { id: 'l1' } })
})

it('그 사이 확정된 행은 원장에 넣지 않는다', async () => {
  db.companyDocument.deleteMany.mockResolvedValue({ count: 0 })
  await run('test-secret')
  expect(db.companyFileDeletion.create).not.toHaveBeenCalled()
})

it('접두사 sweep 행은 잡지 않고, 지우지 못한 파일은 원장에 남긴다', async () => {
  ;(removeCompanyFiles as jest.Mock).mockResolvedValue({ failed: ['s1/documents/old.pdf'] })
  await run('test-secret')
  expect(db.companyFileDeletion.findMany.mock.calls[0][0].where).toMatchObject({
    sweepPrefix: false,
  })
  expect(db.companyFileDeletion.updateMany.mock.calls[0][0].where).toMatchObject({
    sweepPrefix: false,
  })
  expect(db.companyFileDeletion.deleteMany).not.toHaveBeenCalled()
  expect(db.companyFileDeletion.updateMany).toHaveBeenLastCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({ attempts: { increment: 1 } }),
    })
  )
})
