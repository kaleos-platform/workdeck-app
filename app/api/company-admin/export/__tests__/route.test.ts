/** @jest-environment node */
import { NextRequest } from 'next/server'
import { POST as manifest } from '../route'
import { POST as file } from '../file/route'
import { resolveDeckContext, resolveRequestedSpaceContext } from '@/lib/api-helpers'
import { signedFileUrl } from '@/lib/company-admin/storage'
import { prisma } from '@/lib/prisma'

jest.mock('@/lib/api-helpers', () => ({
  resolveDeckContext: jest.fn(),
  resolveRequestedSpaceContext: jest.fn(),
  errorResponse: (message: string, status: number) => Response.json({ message }, { status }),
}))
jest.mock('@/lib/prisma', () => ({
  prisma: {
    companyDocument: { findMany: jest.fn(), findFirst: jest.fn(), count: jest.fn() },
    companyDocumentAccessLog: { create: jest.fn() },
    deckDataPurge: { findFirst: jest.fn() },
  },
}))
jest.mock('@/lib/company-admin/storage', () => ({
  ...jest.requireActual('@/lib/company-admin/policy'),
  signedFileUrl: jest.fn(),
}))

const db = prisma as unknown as Record<string, Record<string, jest.Mock>>
const post = (route: typeof manifest, body: unknown) =>
  route(new NextRequest('http://x', { method: 'POST', body: JSON.stringify(body) }))
const as = (role: string) =>
  jest
    .mocked(resolveRequestedSpaceContext)
    .mockResolvedValue({ user: { id: 'u1' }, space: { id: 's1', name: 'S' }, role } as never)
const EXPORT_ID = '3f1d2c4b-8a4e-4f0a-9a61-1d2f3a4b5c6d'
const fileBody = { spaceId: 's1', exportId: EXPORT_ID, documentId: 'd2' }
const row = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  supersedesId: null,
  kind: 'CONTRACT',
  title: id,
  memo: '메모',
  storagePath: `s1/documents/${id}.pdf`,
  fileName: `${id}.pdf`,
  sizeBytes: 150 * 1024 * 1024,
  issuedAt: null,
  expiresAt: null,
  sensitive: false,
  ...over,
})

beforeEach(() => {
  jest.resetAllMocks()
  as('ADMIN')
  db.deckDataPurge.findFirst.mockResolvedValue(null)
  db.companyDocument.findMany.mockResolvedValue([
    row('d1'),
    row('d2', { supersedesId: 'd1', sensitive: true }),
  ])
  db.companyDocument.findFirst.mockResolvedValue(row('d2', { sensitive: true }))
  jest.mocked(signedFileUrl).mockResolvedValue('https://signed')
})

it('목록은 URL·경로·메모 없이 모든 버전과 200MB 묶음을 준다', async () => {
  const res = await post(manifest, { spaceId: 's1' })
  expect(res.status).toBe(200)
  const body = await res.json()
  expect(body.documents.map((d: never) => [d['id'], d['version'], d['latest']])).toEqual([
    ['d1', 1, false],
    ['d2', 2, true],
  ])
  expect(body.bundles).toEqual([['d1'], ['d2']])
  expect(JSON.stringify(body)).not.toMatch(/https:|storagePath|documents\/|메모/)
  expect(resolveRequestedSpaceContext).toHaveBeenCalledWith('s1')
  // 만료·해지 Space 도 내보낸다 — deck 설치·구독 판정을 타지 않는다.
  expect(resolveDeckContext).not.toHaveBeenCalled()
})

it('spaceId 가 없으면 400, 비로그인·타 Space 는 그대로 거부', async () => {
  expect((await post(manifest, {})).status).toBe(400)
  expect((await post(file, { exportId: EXPORT_ID, documentId: 'd2' })).status).toBe(400)
  for (const status of [401, 403]) {
    jest
      .mocked(resolveRequestedSpaceContext)
      .mockResolvedValue({ error: Response.json({}, { status }) } as never)
    expect((await post(manifest, { spaceId: 'other' })).status).toBe(status)
    expect((await post(file, fileBody)).status).toBe(status)
  }
  expect(signedFileUrl).not.toHaveBeenCalled()
})

it('MEMBER 는 목록도 파일(민감 포함)도 403', async () => {
  as('MEMBER')
  expect((await post(manifest, { spaceId: 's1' })).status).toBe(403)
  expect((await post(file, fileBody)).status).toBe(403)
  expect(signedFileUrl).not.toHaveBeenCalled()
  expect(db.companyDocumentAccessLog.create).not.toHaveBeenCalled()
})

it('파기가 끝났고 서류가 없으면 410, 다시 올린 서류가 있으면 허용', async () => {
  db.deckDataPurge.findFirst.mockResolvedValue({ id: 'p1' })
  db.companyDocument.count.mockResolvedValue(0)
  expect((await post(manifest, { spaceId: 's1' })).status).toBe(410)
  expect((await post(file, fileBody)).status).toBe(410)
  db.companyDocument.count.mockResolvedValue(1)
  expect((await post(manifest, { spaceId: 's1' })).status).toBe(200)
})

it('파일마다 60초 URL 을 새로 발급하고 민감 여부와 무관하게 EXPORT 를 남긴다', async () => {
  db.companyDocument.findFirst.mockResolvedValue(row('d2'))
  const res = await post(file, fileBody)
  expect(await res.json()).toEqual({ url: 'https://signed', expiresIn: 60 })
  expect(db.companyDocument.findFirst.mock.calls[0][0].where).toEqual({
    id: 'd2',
    spaceId: 's1',
    status: 'ACTIVE',
  })
  expect(db.companyDocumentAccessLog.create).toHaveBeenCalledWith({
    data: { spaceId: 's1', userId: 'u1', documentId: 'd2', exportId: EXPORT_ID, action: 'EXPORT' },
  })
})

it('다른 Space 의 서류 id 는 404, 기록에 실패하면 URL 을 주지 않는다', async () => {
  db.companyDocument.findFirst.mockResolvedValueOnce(null)
  expect((await post(file, fileBody)).status).toBe(404)
  db.companyDocumentAccessLog.create.mockRejectedValue(new Error('db'))
  await expect(post(file, fileBody)).rejects.toThrow('db')
})
