/** @jest-environment node */
import { NextRequest } from 'next/server'
import { GET } from '../route'
import { prisma } from '@/lib/prisma'
import { runCompanyFileCleanup } from '@/lib/company-admin/cleanup'
import { listCompanyFiles, removeCompanyFiles } from '@/lib/company-admin/storage'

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
    companyDocumentAccessLog: { findMany: jest.fn(), deleteMany: jest.fn() },
    cronRun: { create: jest.fn() },
    $transaction: jest.fn(),
  },
}))
jest.mock('@/lib/company-admin/storage', () => ({
  listCompanyFiles: jest.fn(),
  removeCompanyFiles: jest.fn(),
}))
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
  db.companyFileDeletion.findMany.mockImplementation(async ({ where }) =>
    where.sweepPrefix ? [] : [{ id: 'l1' }]
  )
  db.companyDocumentAccessLog.findMany.mockResolvedValue([])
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

describe('2차 sweep', () => {
  const cutoff = new Date('2027-01-02T02:00:00Z')
  const now = new Date('2027-01-02T03:00:00Z')
  const object = (id: string, createdAt: string | null) => ({
    path: `s1/documents/${id}.pdf`,
    createdAt: createdAt ? new Date(createdAt) : null,
  })

  beforeEach(() => {
    db.companyDocument.findMany.mockImplementation(async ({ where }) =>
      where.storagePath ? [{ storagePath: 's1/documents/kept.pdf' }] : []
    )
    db.companyFileDeletion.findMany.mockImplementation(async ({ where }) =>
      where.sweepPrefix ? [{ id: 'w1', spaceId: 's1', sweepCutoffAt: cutoff }] : []
    )
  })

  it('행이 없고 기준 시각 전에 만든 객체만 지우고, 예약 행은 남긴다', async () => {
    ;(listCompanyFiles as jest.Mock).mockResolvedValue([
      object('orphan', '2027-01-02T01:00:00Z'),
      object('kept', '2027-01-02T01:00:00Z'),
      object('newer', '2027-01-02T02:30:00Z'),
      object('unknown', null),
    ])
    expect(await runCompanyFileCleanup(now)).toMatchObject({ swept: 0, failed: 0 })
    expect(removeCompanyFiles).toHaveBeenCalledWith(['s1/documents/orphan.pdf'])
    expect(db.companyFileDeletion.deleteMany).not.toHaveBeenCalled()
    expect(db.companyFileDeletion.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ attempts: { increment: 1 } }),
      })
    )
    // 행 조회는 Space·상태 조건 없이 경로로, 객체 나열 뒤에 한다.
    const query = db.companyDocument.findMany.mock.calls.findIndex((c) => c[0].where.storagePath)
    expect(Object.keys(db.companyDocument.findMany.mock.calls[query][0].where)).toEqual([
      'storagePath',
    ])
    expect((listCompanyFiles as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(
      db.companyDocument.findMany.mock.invocationCallOrder[query]
    )
  })

  it('남은 대상이 0개면 예약 행을 지운다', async () => {
    ;(listCompanyFiles as jest.Mock).mockResolvedValue([object('kept', '2027-01-02T01:00:00Z')])
    expect(await runCompanyFileCleanup(now)).toMatchObject({ swept: 1 })
    expect(removeCompanyFiles).not.toHaveBeenCalled()
    expect(db.companyFileDeletion.deleteMany).toHaveBeenCalledWith({ where: { id: 'w1' } })
  })

  it('목록을 읽지 못하면 행을 남기고 시도 횟수를 올린다', async () => {
    ;(listCompanyFiles as jest.Mock).mockRejectedValue(new Error('storage'))
    expect(await runCompanyFileCleanup(now)).toMatchObject({ swept: 0, failed: 1 })
    expect(db.companyFileDeletion.deleteMany).not.toHaveBeenCalled()
  })
})

describe('열람 기록 2년 보관', () => {
  beforeEach(() => {
    db.companyDocumentAccessLog.findMany
      .mockResolvedValueOnce(Array.from({ length: 1000 }, (_, i) => ({ id: String(i) })))
      .mockResolvedValueOnce([{ id: 'last' }])
    db.companyDocumentAccessLog.deleteMany.mockImplementation(async ({ where }) => ({
      count: where.id.in.length,
    }))
  })

  it('KST 03시 첫 회차에 2년 지난 기록만 1,000건씩 지운다', async () => {
    const result = await runCompanyFileCleanup(new Date('2029-03-10T18:00:05Z'))
    expect(result.expiredLogs).toBe(1001)
    expect(db.companyDocumentAccessLog.findMany.mock.calls[0][0]).toMatchObject({
      where: { createdAt: { lt: new Date('2027-03-10T18:00:05Z') } },
      take: 1000,
    })
  })

  it('다른 회차에는 지우지 않는다', async () => {
    for (const at of ['2029-03-10T18:30:00Z', '2029-03-10T17:59:00Z']) {
      await runCompanyFileCleanup(new Date(at))
    }
    expect(db.companyDocumentAccessLog.findMany).not.toHaveBeenCalled()
  })
})
