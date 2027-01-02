/** @jest-environment node */
import { NextRequest } from 'next/server'
import { GET as list } from '../route'
import { POST as uploadUrl } from '../upload-url/route'
import { POST as confirm } from '../[id]/confirm/route'
import { GET as fileUrl } from '../[id]/url/route'
import { DELETE as remove, GET as detail, PATCH as patch } from '../[id]/route'
import { resolveDeckContext } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import {
  createDocumentUploadUrl,
  removeCompanyFiles,
  signedFileUrl,
  statObject,
} from '@/lib/company-admin/storage'

jest.mock('@/lib/api-helpers', () => ({
  resolveDeckContext: jest.fn(),
  errorResponse: (message: string, status: number) => Response.json({ message }, { status }),
}))
jest.mock('@/lib/prisma', () => {
  const prisma = {
    companyDocument: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      deleteMany: jest.fn(),
    },
    companyLegalProfile: { findUnique: jest.fn() },
    companyDocumentAccessLog: { create: jest.fn() },
    companyFileDeletion: {
      create: jest.fn(),
      updateMany: jest.fn(),
      findUnique: jest.fn(),
      deleteMany: jest.fn(),
    },
    deckDataPurge: { findFirst: jest.fn() },
    accountDeletionJob: { findFirst: jest.fn() },
    $queryRaw: jest.fn(),
    $transaction: jest.fn(),
  }
  return { prisma }
})
jest.mock('@/lib/company-admin/storage', () => ({
  ...jest.requireActual('@/lib/company-admin/policy'),
  assertCompanyBucket: jest.fn(),
  createDocumentUploadUrl: jest.fn(),
  signedFileUrl: jest.fn(),
  statObject: jest.fn(),
  removeCompanyFiles: jest.fn(),
}))

const db = prisma as unknown as Record<string, Record<string, jest.Mock>>
const $transaction = prisma.$transaction as unknown as jest.Mock

const doc = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  spaceId: 's1',
  kind: 'CONTRACT',
  title: id,
  memo: null,
  storagePath: `s1/documents/${id}.pdf`,
  fileName: `${id}.pdf`,
  mimeType: 'application/pdf',
  sizeBytes: 10,
  issuedAt: null,
  expiresAt: null,
  sensitive: false,
  status: 'ACTIVE',
  supersedesId: null,
  createdAt: new Date('2027-01-01T00:00:00Z'),
  ...over,
})

/** findMany/findFirst 가 where 의 id·spaceId·status 를 실제로 거르는 저장소. */
function seed(...rows: ReturnType<typeof doc>[]) {
  const match = (where: Record<string, unknown>) => (r: Record<string, unknown>) =>
    ['id', 'spaceId', 'status'].every((k) => where[k] === undefined || r[k] === where[k])
  db.companyDocument.findMany.mockImplementation(async ({ where }) => rows.filter(match(where)))
  db.companyDocument.findFirst.mockImplementation(
    async ({ where }) => rows.find(match(where)) ?? null
  )
}

const asRole = (role: string) =>
  (resolveDeckContext as jest.Mock).mockResolvedValue({
    user: { id: 'u1' },
    space: { id: 's1' },
    role,
  })
const ctx = (id: string) => ({ params: Promise.resolve({ id }) })
const req = (path: string, method = 'GET', body?: unknown) =>
  new NextRequest(`http://x/api/${path}`, {
    method,
    ...(body !== undefined && { body: JSON.stringify(body) }),
  })
const res = (r: unknown) => r as Response
const upload = {
  kind: 'CONTRACT',
  title: '계약서',
  fileName: 'a.pdf',
  mimeType: 'application/pdf',
  sizeBytes: 10,
}
const postUpload = async (over: Record<string, unknown> = {}) =>
  res(await uploadUrl(req('upload-url', 'POST', { ...upload, ...over })))

beforeEach(() => {
  jest.resetAllMocks()
  delete process.env.COMPANY_ADMIN_WRITES_DISABLED
  asRole('ADMIN')
  seed()
  $transaction.mockImplementation((fn) => fn(prisma))
  db.companyDocument.create.mockResolvedValue({ id: 'new' })
  db.companyDocument.updateMany.mockResolvedValue({ count: 1 })
  db.companyFileDeletion.create.mockResolvedValue({ id: 'l1' })
  db.companyFileDeletion.updateMany.mockResolvedValue({ count: 0 })
  ;(createDocumentUploadUrl as jest.Mock).mockResolvedValue({ token: 't' })
  ;(signedFileUrl as jest.Mock).mockResolvedValue('https://storage.invalid/signed')
  ;(statObject as jest.Mock).mockResolvedValue({ size: 10 })
  ;(removeCompanyFiles as jest.Mock).mockResolvedValue({ failed: [] })
})

describe('목록', () => {
  const rows = [
    doc('plain', { memo: '임대 메모' }),
    doc('secret', { sensitive: true, memo: '비밀 단서', kind: 'BANK_ACCOUNT_COPY' }),
  ]
  const get = async (query = '') => res(await list(req(`documents${query}`))).json()

  it('MEMBER 검색은 민감 서류 메모로 맞지 않고 건수에도 드러나지 않는다', async () => {
    asRole('MEMBER')
    seed(...rows)
    const body = await get('?q=단서')
    expect(body.documents).toEqual([])
    expect(body.counts).toEqual({})
    expect(body.matched).toBe(0)
    expect(body.total).toBe(2)
    asRole('ADMIN')
    expect((await get('?q=단서')).documents).toHaveLength(1)
  })

  it('MEMBER 응답의 민감 서류에는 메모·파일 정보가 없고 저장 경로는 어디에도 없다', async () => {
    asRole('MEMBER')
    seed(...rows)
    const body = await get()
    const secret = body.documents.find((d: { id: string }) => d.id === 'secret')
    expect(secret).toMatchObject({ locked: true, title: 'secret' })
    for (const key of ['memo', 'fileName', 'mimeType', 'sizeBytes']) {
      expect(secret).not.toHaveProperty(key)
    }
    expect(JSON.stringify(body)).not.toContain('documents/')
  })

  it('PENDING 새 버전은 현재 버전을 가리지 않고, ACTIVE 가 되면 가린다', async () => {
    seed(doc('v1'), doc('v2', { supersedesId: 'v1', status: 'PENDING' }))
    expect((await get()).documents.map((d: { id: string }) => d.id)).toEqual(['v1'])
    seed(doc('v1'), doc('v2', { supersedesId: 'v1' }))
    expect((await get()).documents).toEqual([expect.objectContaining({ id: 'v2', version: 2 })])
  })

  it('잘못된 kind·긴 검색어는 400', async () => {
    for (const query of ['?kind=NOPE', `?q=${'a'.repeat(101)}`]) {
      expect(res(await list(req(`documents${query}`))).status).toBe(400)
    }
  })
})

describe('업로드', () => {
  it('PENDING 행을 Space 경로에 만들고 토큰을 준다', async () => {
    const r = await postUpload()
    expect(r.status).toBe(200)
    expect(await r.json()).toMatchObject({ id: 'new', token: 't' })
    const data = db.companyDocument.create.mock.calls[0][0].data
    expect(data.storagePath).toMatch(/^s1\/documents\/[0-9a-f-]{36}\.pdf$/)
    expect(data).toMatchObject({ spaceId: 's1', sensitive: false })
  })

  it('20MB 초과·허용하지 않는 형식은 400', async () => {
    expect((await postUpload({ sizeBytes: 20 * 1024 * 1024 + 1 })).status).toBe(400)
    expect((await postUpload({ mimeType: 'text/html' })).status).toBe(400)
    expect(createDocumentUploadUrl).not.toHaveBeenCalled()
  })

  it('MEMBER 는 민감 분류를 표시를 꺼도 올릴 수 없다', async () => {
    asRole('MEMBER')
    for (const sensitive of [undefined, false]) {
      expect((await postUpload({ kind: 'BANK_ACCOUNT_COPY', sensitive })).status).toBe(403)
    }
    expect(db.companyDocument.create).not.toHaveBeenCalled()
  })

  it('개인사업자는 법인 전용 분류를 고를 수 없다', async () => {
    db.companyLegalProfile.findUnique.mockResolvedValue({ entityType: 'SOLE' })
    expect((await postUpload({ kind: 'ARTICLES' })).status).toBe(400)
  })

  it('파기 중이면 upload-url·confirm 이 409', async () => {
    db.deckDataPurge.findFirst.mockResolvedValue({ id: 'p' })
    expect((await postUpload()).status).toBe(409)
    expect(res(await confirm(req('c', 'POST'), ctx('new'))).status).toBe(409)
    db.deckDataPurge.findFirst.mockResolvedValue(null)
    db.accountDeletionJob.findFirst.mockResolvedValue({ id: 'j' })
    expect((await postUpload()).status).toBe(409)
    expect(createDocumentUploadUrl).not.toHaveBeenCalled()
  })

  it('쓰기 중단이면 503, 만료 Space 가드 응답은 그대로', async () => {
    process.env.COMPANY_ADMIN_WRITES_DISABLED = '1'
    for (const r of [
      await postUpload(),
      res(await confirm(req('c', 'POST'), ctx('a'))),
      res(await patch(req('p', 'PATCH', {}), ctx('a'))),
      res(await remove(req('d', 'DELETE'), ctx('a'))),
    ]) {
      expect(r.status).toBe(503)
    }
    expect(resolveDeckContext).not.toHaveBeenCalled()
    delete process.env.COMPANY_ADMIN_WRITES_DISABLED
    ;(resolveDeckContext as jest.Mock).mockResolvedValue({
      error: Response.json({}, { status: 402 }),
    })
    expect((await postUpload()).status).toBe(402)
    expect(resolveDeckContext).toHaveBeenCalledWith('company-admin', { write: true })
  })

  it('다른 Space 의 서류는 새 버전으로 이을 수 없다(404)', async () => {
    seed(doc('other', { spaceId: 's2' }))
    expect((await postUpload({ supersedesId: 'other' })).status).toBe(404)
  })

  it('표시를 끈 민감 분류의 새 버전은 표시 없이 잇는다', async () => {
    seed(doc('v1', { kind: 'BANK_ACCOUNT_COPY' }))
    for (const role of ['MEMBER', 'ADMIN']) {
      asRole(role)
      expect((await postUpload({ kind: 'BANK_ACCOUNT_COPY', supersedesId: 'v1' })).status).toBe(200)
    }
    for (const call of db.companyDocument.create.mock.calls) {
      expect(call[0].data.sensitive).toBe(false)
    }
  })

  it('MEMBER 는 민감 서류의 새 버전을 못 올리고, ADMIN 의 새 버전은 민감·메모를 잇는다', async () => {
    seed(doc('v1', { sensitive: true, memo: '이전 메모' }))
    asRole('MEMBER')
    expect((await postUpload({ supersedesId: 'v1' })).status).toBe(403)
    asRole('ADMIN')
    expect((await postUpload({ supersedesId: 'v1', sensitive: false })).status).toBe(200)
    expect(db.companyDocument.create.mock.calls[0][0].data).toMatchObject({
      sensitive: true,
      memo: '이전 메모',
      supersedesId: 'v1',
    })
  })
})

describe('confirm', () => {
  const run = async () => res(await confirm(req('c', 'POST'), ctx('new')))

  it('객체가 없거나 크기가 다르면 400', async () => {
    seed(doc('new', { status: 'PENDING' }))
    for (const stored of [null, { size: 11 }]) {
      ;(statObject as jest.Mock).mockResolvedValue(stored)
      expect((await run()).status).toBe(400)
    }
    expect(db.companyDocument.updateMany).not.toHaveBeenCalled()
  })

  it('확인되면 PENDING 조건부로 ACTIVE', async () => {
    seed(doc('new', { status: 'PENDING' }))
    expect((await run()).status).toBe(200)
    expect(db.companyDocument.updateMany).toHaveBeenCalledWith({
      where: { id: 'new', status: 'PENDING' },
      data: { status: 'ACTIVE', sensitive: false },
    })
  })

  it('그 사이 정리 cron 이 행을 지웠으면 404', async () => {
    seed(doc('new', { status: 'PENDING' }))
    db.companyDocument.updateMany.mockResolvedValue({ count: 0 })
    expect((await run()).status).toBe(404)
  })

  it('다른 새 버전이 먼저 확정됐으면 409', async () => {
    seed(
      doc('v1'),
      doc('v2', { supersedesId: 'v1' }),
      doc('new', { supersedesId: 'v1', status: 'PENDING' })
    )
    expect((await run()).status).toBe(409)
    expect(db.companyDocument.updateMany).not.toHaveBeenCalled()
  })

  it('이전 버전이 그 사이 민감해졌으면 MEMBER 403, 민감 새 버전은 체인을 잠근다', async () => {
    const pending = doc('new', { supersedesId: 'v1', status: 'PENDING' })
    seed(doc('v1', { sensitive: true }), pending)
    asRole('MEMBER')
    expect((await run()).status).toBe(403)
    asRole('ADMIN')
    expect((await run()).status).toBe(200)
    expect(db.companyDocument.updateMany).toHaveBeenLastCalledWith({
      where: { id: { in: ['v1', 'new'] }, spaceId: 's1' },
      data: { sensitive: true },
    })
  })
})

describe('파일 URL', () => {
  const run = async (id: string, action = 'VIEW') =>
    res(await fileUrl(req(`url?action=${action}`), ctx(id)))

  it('MEMBER 의 민감 서류 요청은 403, 기록·서명 없음', async () => {
    asRole('MEMBER')
    seed(doc('secret', { sensitive: true }))
    expect((await run('secret')).status).toBe(403)
    expect(signedFileUrl).not.toHaveBeenCalled()
    expect(db.companyDocumentAccessLog.create).not.toHaveBeenCalled()
  })

  it('ADMIN 민감 서류는 60초 URL 과 기록 1건', async () => {
    seed(doc('secret', { sensitive: true }))
    const r = await run('secret', 'DOWNLOAD')
    expect(r.headers.get('Cache-Control')).toBe('no-store')
    expect(await r.json()).toEqual({ url: 'https://storage.invalid/signed', expiresIn: 60 })
    expect(signedFileUrl).toHaveBeenCalledWith('s1/documents/secret.pdf', {
      download: 'secret.pdf',
    })
    expect(db.companyDocumentAccessLog.create).toHaveBeenCalledTimes(1)
    expect(db.companyDocumentAccessLog.create).toHaveBeenCalledWith({
      data: { spaceId: 's1', userId: 'u1', documentId: 'secret', action: 'DOWNLOAD' },
    })
  })

  it('기록에 실패하면 URL 을 내주지 않는다', async () => {
    seed(doc('secret', { sensitive: true }))
    db.companyDocumentAccessLog.create.mockRejectedValue(new Error('db'))
    await expect(run('secret')).rejects.toThrow()
  })

  it('다른 Space·PENDING 은 404', async () => {
    seed(doc('other', { spaceId: 's2' }), doc('wait', { status: 'PENDING' }))
    expect((await run('other')).status).toBe(404)
    expect((await run('wait')).status).toBe(404)
  })
})

describe('상세·수정', () => {
  it('체인 전체를 최신부터, MEMBER 민감 서류는 메타데이터만', async () => {
    asRole('MEMBER')
    seed(
      doc('v1', { sensitive: true, memo: 'm' }),
      doc('v2', { supersedesId: 'v1', sensitive: true })
    )
    const body = await res(await detail(req('d'), ctx('v2'))).json()
    expect(body.versions.map((v: { version: number }) => v.version)).toEqual([2, 1])
    expect(JSON.stringify(body)).not.toMatch(/"memo"|fileName/)
    expect(res(await detail(req('d'), ctx('none'))).status).toBe(404)
  })

  it('MEMBER 는 일반 서류 메모는 고치고 민감 표시·민감 서류는 못 고친다', async () => {
    asRole('MEMBER')
    seed(doc('plain'), doc('secret', { sensitive: true }))
    const run = async (id: string, body: unknown) =>
      res(await patch(req('p', 'PATCH', body), ctx(id))).status
    expect(await run('plain', { memo: '새 메모' })).toBe(200)
    expect(await run('plain', { sensitive: true })).toBe(403)
    expect(await run('plain', { kind: 'BANK_ACCOUNT_COPY' })).toBe(403)
    expect(await run('secret', { memo: 'x' })).toBe(403)
    expect(await run('secret', { title: 'x' })).toBe(403)
  })

  it('민감 표시를 켜면 이전 버전까지 잠근다', async () => {
    seed(doc('v1'), doc('v2', { supersedesId: 'v1' }))
    await patch(req('p', 'PATCH', { sensitive: true }), ctx('v2'))
    expect(db.companyDocument.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['v1', 'v2'] }, spaceId: 's1' },
      data: { sensitive: true },
    })
  })
})

describe('삭제', () => {
  const run = async (id: string) => res(await remove(req('d', 'DELETE'), ctx(id)))

  it('체인 전체를 한 번에 지우고 모든 경로를 원장에 남긴다 — PENDING 은 URL 만료 뒤에', async () => {
    seed(
      doc('v1'),
      doc('v2', { supersedesId: 'v1' }),
      doc('v3', { supersedesId: 'v2', status: 'PENDING' }),
      doc('keep')
    )
    expect((await run('v1')).status).toBe(200)
    expect(db.companyDocument.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['v1', 'v2', 'v3'] }, spaceId: 's1' },
    })
    const ledger = db.companyFileDeletion.create.mock.calls.map((c) => c[0].data)
    expect(ledger.map((l) => l.paths)).toEqual([
      ['s1/documents/v1.pdf', 's1/documents/v2.pdf'],
      ['s1/documents/v3.pdf'],
    ])
    expect(ledger[1].claimableAt).toEqual(new Date('2027-01-01T02:20:00Z'))
  })

  it('막 확정된 서류는 바로 지우고, 업로드 URL 만료 뒤 같은 경로를 한 번 더 지운다', async () => {
    const createdAt = new Date()
    seed(doc('fresh', { createdAt }))
    expect((await run('fresh')).status).toBe(200)
    const ledger = db.companyFileDeletion.create.mock.calls.map((c) => c[0].data)
    expect(ledger.map((l) => l.paths)).toEqual([
      ['s1/documents/fresh.pdf'],
      ['s1/documents/fresh.pdf'],
    ])
    expect(ledger[1].claimableAt).toEqual(new Date(createdAt.getTime() + 140 * 60 * 1000))
  })

  it('MEMBER 403, 다른 Space 404', async () => {
    seed(doc('other', { spaceId: 's2' }))
    expect((await run('other')).status).toBe(404)
    asRole('MEMBER')
    expect((await run('other')).status).toBe(403)
    expect(db.companyDocument.deleteMany).not.toHaveBeenCalled()
  })
})
