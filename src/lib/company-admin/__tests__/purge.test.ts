/** @jest-environment node */
import { Prisma } from '@/generated/prisma/client'
import { buildPurgeNoticeEmail } from '@/lib/billing/purge-notice'
import { PURGERS } from '@/lib/billing/data-purge'
import { prisma } from '@/lib/prisma'
import { countCompanyAdmin, purgeCompanyAdminBatch, sweepPurgedSpace } from '../purge'
import { drainCompanyDocuments } from '../rollback'
import { listCompanyFiles, listCompanySpaceFolders, removeCompanyFiles } from '../storage'

jest.mock('@/lib/prisma', () => {
  const model = () => ({
    count: jest.fn(),
    findMany: jest.fn(),
    findFirst: jest.fn(),
    create: jest.fn(),
    deleteMany: jest.fn(),
  })
  const prisma = {
    companyDocument: model(),
    companyLegalProfile: model(),
    companyFileDeletion: model(),
    companyDocumentAccessLog: model(),
    deckDataPurge: model(),
    $transaction: jest.fn(),
  }
  return { prisma }
})
jest.mock('../storage', () => ({
  listCompanyFiles: jest.fn(),
  listCompanySpaceFolders: jest.fn(),
  removeCompanyFiles: jest.fn(),
}))

const db = prisma as unknown as Record<string, Record<string, jest.Mock>>
const tx = prisma as unknown as Prisma.TransactionClient
const createdAt = new Date('2027-01-01T00:00:00Z')
const file = (id: string, status = 'ACTIVE') => ({
  storagePath: `s1/documents/${id}.pdf`,
  sizeBytes: 5,
  status,
  createdAt,
})

beforeEach(() => {
  jest.resetAllMocks()
  ;(prisma.$transaction as unknown as jest.Mock).mockImplementation((fn) => fn(prisma))
  for (const m of [db.companyDocument, db.companyLegalProfile]) {
    m.count.mockResolvedValue(2)
    m.deleteMany.mockResolvedValue({ count: 2 })
  }
  db.companyDocument.findMany.mockResolvedValue([file('a'), file('b')])
  db.companyFileDeletion.create.mockResolvedValue({ id: 'l1' })
  db.companyFileDeletion.findFirst.mockResolvedValue(null)
})

it('Company* 모델은 빠짐없이 지우거나, 남기는 이유가 정해져 있다', async () => {
  const kept = [
    'CompanyDocumentAccessLog', // 2년 보관
    'CompanyFileDeletion', // 삭제 원장
    'CompanyProfile', // 설정 → 회사·브랜드 공용 데이터(다른 기능)
  ]
  const purged = Object.keys(await countCompanyAdmin(tx, 's1'))
  expect([...purged, ...kept].sort()).toEqual(
    Object.keys(Prisma.ModelName)
      .filter((name) => name.startsWith('Company'))
      .sort()
  )
  expect(Object.keys((await purgeCompanyAdminBatch(tx, 's1')).deleted)).toEqual(purged)
  expect(db.companyDocumentAccessLog.deleteMany).not.toHaveBeenCalled()
})

it('batch 는 경로를 원장에 남기고 Space 전체를 한 문장으로 지운다', async () => {
  const result = await purgeCompanyAdminBatch(tx, 's1')
  expect(db.companyFileDeletion.create.mock.calls[0][0].data).toMatchObject({
    spaceId: 's1',
    paths: ['s1/documents/a.pdf', 's1/documents/b.pdf'],
    bytes: 10,
  })
  expect(db.companyDocument.deleteMany).toHaveBeenCalledWith({ where: { spaceId: 's1' } })
  expect(result).toMatchObject({ done: true, ledgerIds: [] })
})

it('sweep 은 접두사를 비우고 파기 시작 기준의 2차 예약을 한 번만 남긴다', async () => {
  const startedAt = new Date()
  db.deckDataPurge.findFirst.mockResolvedValue({ startedAt })
  jest.mocked(listCompanyFiles).mockResolvedValue([{ path: 's1/documents/a.pdf', createdAt }])
  expect(await sweepPurgedSpace('s1')).toBe(1)
  expect(removeCompanyFiles).toHaveBeenCalledWith(['s1/documents/a.pdf'])
  const data = db.companyFileDeletion.create.mock.calls[0][0].data
  expect(data).toMatchObject({ spaceId: 's1', sweepPrefix: true, paths: [] })
  expect(data.sweepCutoffAt.getTime()).toBe(startedAt.getTime() + 7200_000)
  expect(data.claimableAt.getTime()).toBeGreaterThanOrEqual(startedAt.getTime() + 8400_000)

  db.companyFileDeletion.findFirst.mockResolvedValue({ id: 'l1' })
  await sweepPurgedSpace('s1')
  expect(db.companyFileDeletion.create).toHaveBeenCalledTimes(1)
})

it('PURGERS 등록과 안내 메일의 내려받기 링크', () => {
  const purger = PURGERS['company-admin']
  expect(purger.examples).toBe('회사 유형·서류함 파일')
  expect(purger.exportPath!('s1')).toBe('/settings/billing?space=s1&export=company-admin')
  const base = {
    deckName: '회사 관리',
    spaceName: 'S',
    trialEndsAt: createdAt,
    lastKeepDate: '1월 30일',
    purgeDate: '1월 31일',
    dataExamples: purger.examples,
    url: 'https://x/subscribe',
  }
  const mail = buildPurgeNoticeEmail({ ...base, exportUrl: 'https://x/export' })
  expect(mail.text).toContain('삭제 전에 서류 내려받기: https://x/export')
  expect(mail.html).toContain('https://x/export')
  expect(buildPurgeNoticeEmail(base).text).not.toContain('서류 내려받기')
})

it('롤백 dry-run 은 아무것도 바꾸지 않는다', async () => {
  db.companyDocument.count.mockResolvedValue(2)
  db.companyDocument.findMany.mockResolvedValue([{ spaceId: 's1' }])
  db.companyFileDeletion.findMany.mockResolvedValue([])
  jest.mocked(listCompanySpaceFolders).mockResolvedValue(['s1', 'orphan'])
  jest.mocked(listCompanyFiles).mockResolvedValue([{ path: 'p', createdAt }])
  expect(await drainCompanyDocuments(false)).toEqual({
    documents: 2,
    moved: 0,
    ledgerRows: 0,
    bucketObjects: 2,
  })
  expect(prisma.$transaction).not.toHaveBeenCalled()
  expect(removeCompanyFiles).not.toHaveBeenCalled()
})

it('롤백 apply 는 원장으로 옮긴 뒤 지우고, 원장이 남아 있으면 버킷을 건드리지 않는다', async () => {
  db.companyDocument.findMany.mockImplementation(async (args) =>
    args.distinct ? [{ spaceId: 's1' }] : [file('a'), file('p', 'PENDING')]
  )
  db.companyFileDeletion.findMany.mockResolvedValue([{ spaceId: 's1' }])
  jest.mocked(listCompanySpaceFolders).mockResolvedValue([])
  jest.mocked(listCompanyFiles).mockResolvedValue([{ path: 'p', createdAt }])
  await drainCompanyDocuments(true, createdAt)
  const rows = db.companyFileDeletion.create.mock.calls.map((c) => c[0].data)
  expect(rows.map((r) => r.claimableAt.getTime() - createdAt.getTime())).toEqual([0, 8400_000])
  expect(db.companyDocument.deleteMany).toHaveBeenCalledWith({ where: { spaceId: 's1' } })
  expect(db.companyDocumentAccessLog.deleteMany).not.toHaveBeenCalled()
  expect(db.companyLegalProfile.deleteMany).not.toHaveBeenCalled()
  expect(removeCompanyFiles).not.toHaveBeenCalled()
})
