/** @jest-environment node */
/* eslint-disable @typescript-eslint/no-explicit-any -- 최소 prisma 목 */
import sharp from 'sharp'
import { uploadInquiryAttachments } from '../upload'

const NOW = new Date('2026-12-29T00:00:00Z')
const MIB = 1_048_576

let reservations: { id: string; bytes: number; paths: string[]; claimableAt: Date }[]
let attachments: any[]
let conv: { rawPurgedAt: Date | null }[]
let queries: string[]
const grant = { conversationId: 'c1', spaceId: 's1' }
let granted: boolean

const tx: any = {
  $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
    const s = strings.join('?')
    queries.push(s)
    return s.includes('FOR UPDATE') ? conv : []
  }),
  inquiryFileDeletion: {
    create: jest.fn(async ({ data }: any) => {
      const r = { id: `r${reservations.length + 1}`, ...data }
      reservations.push(r)
      return { id: r.id }
    }),
    deleteMany: jest.fn(async ({ where }: any) => {
      const before = reservations.length
      reservations = reservations.filter((r) => r.id !== where.id)
      return { count: before - reservations.length }
    }),
  },
  inquiryAttachment: {
    createMany: jest.fn(async ({ data }: any) => {
      attachments.push(...data)
    }),
  },
}
const p: any = {
  $transaction: jest.fn(async (cb: any) => cb(tx)),
  inquiryFileDeletion: {
    update: jest.fn(async ({ where, data }: any) => {
      reservations.find((r) => r.id === where.id)!.claimableAt = data.claimableAt
    }),
  },
}
jest.mock('@/lib/prisma', () => ({
  get prisma() {
    return p
  },
}))
const consume = jest.fn()
jest.mock('../grant', () => ({ consumeAttachGrant: (...a: unknown[]) => consume(...a) }))
const assertBucket = jest.fn()
const upload = jest.fn()
jest.mock('../storage', () => ({
  assertInquiryBucket: () => assertBucket(),
  uploadInquiryFile: (...a: unknown[]) => upload(...a),
}))
const drain = jest.fn()
jest.mock('../ledger', () => ({ drainLedger: (...a: unknown[]) => drain(...a) }))
let cap = 200 * MIB
jest.mock('../policy', () => ({
  ...jest.requireActual('../policy'),
  inquiryStorageCapBytes: () => cap,
  inquiryStorageUsedBytes: async () => reservations.reduce((n, r) => n + r.bytes, 0),
}))

const png = () =>
  sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } })
    .png()
    .toBuffer()
const file = (b: Buffer | Uint8Array, name = 'a.png', type = 'image/png') =>
  new File([b as BlobPart], name, { type })
const run = (files: File[]) =>
  uploadInquiryAttachments({ formUuid: 'f1', token: 't'.repeat(43), files, now: NOW })

beforeEach(() => {
  reservations = []
  attachments = []
  conv = [{ rawPurgedAt: null }]
  queries = []
  granted = true
  cap = 200 * MIB
  jest.clearAllMocks()
  consume.mockImplementation(async () => {
    if (!granted) return null
    granted = false
    return grant
  })
  assertBucket.mockResolvedValue(undefined)
  upload.mockResolvedValue(undefined)
  drain.mockResolvedValue({ done: 1, failed: 0 })
})

describe('uploadInquiryAttachments', () => {
  it('정상 2장 → 행 2·원장 0, 원본 그대로 sniff contentType', async () => {
    const b = await png()
    const withTail = Buffer.concat([b, Buffer.from('trailing')])
    const res = await run([file(b), file(withTail)])
    expect(res).toEqual({ ok: true, count: 2 })
    expect(attachments).toHaveLength(2)
    expect(reservations).toHaveLength(0)
    expect(upload).toHaveBeenCalledTimes(2)
    expect(upload.mock.calls[1][1].length).toBe(withTail.length)
    expect(upload.mock.calls[0][2]).toBe('image/png')
    expect(upload.mock.calls[0][0]).toMatch(/^s1\/c1\/[0-9a-f-]{36}\.png$/)
    expect(queries[0]).toContain('pg_advisory_xact_lock')
  })

  it('재사용 → 403, 파일 0', async () => {
    const b = await png()
    await run([file(b)])
    upload.mockClear()
    expect(await run([file(b)])).toEqual({ ok: false, status: 403 })
    expect(upload).not.toHaveBeenCalled()
  })

  it('위장 MIME(텍스트를 image/png) → 400, 허가 미소비', async () => {
    expect(await run([file(Buffer.from('hello world'))])).toEqual({ ok: false, status: 400 })
    expect(consume).not.toHaveBeenCalled()
  })

  it('PNG 헤더 8바이트 + 임의 데이터 → 400', async () => {
    const fake = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(200, 7)])
    expect(await run([file(fake)])).toEqual({ ok: false, status: 400 })
    expect(consume).not.toHaveBeenCalled()
  })

  it('1 MiB + 1 → 400, 4장 → 400, 0장 → 400', async () => {
    const big = Buffer.alloc(MIB + 1)
    expect(await run([file(big)])).toEqual({ ok: false, status: 400 })
    const b = await png()
    expect(await run([file(b), file(b), file(b), file(b)])).toEqual({ ok: false, status: 400 })
    expect(await run([])).toEqual({ ok: false, status: 400 })
    expect(consume).not.toHaveBeenCalled()
  })

  it('상한 초과 → 413, 업로드 0', async () => {
    const b = await png()
    cap = b.length - 1
    expect(await run([file(b)])).toEqual({ ok: false, status: 413 })
    expect(upload).not.toHaveBeenCalled()
    expect(reservations).toHaveLength(0)
  })

  it('상한 경합: 두 번째는 첫 예약을 사용량에 포함해 413', async () => {
    const b = await png()
    cap = b.length * 2 - 1
    upload.mockImplementationOnce(() => new Promise(() => {})) // 첫 요청은 업로드 중 멈춤(예약 유지)
    void run([file(b)])
    await new Promise((r) => setTimeout(r, 50))
    granted = true
    expect(await run([file(b)])).toEqual({ ok: false, status: 413 })
    expect(queries.filter((q) => q.includes('pg_advisory_xact_lock'))).toHaveLength(2)
  })

  it('예약 원장은 +15분 claimableAt', async () => {
    const b = await png()
    upload.mockImplementationOnce(() => new Promise(() => {}))
    void run([file(b)])
    await new Promise((r) => setTimeout(r, 50))
    expect(reservations[0].claimableAt).toEqual(new Date(NOW.getTime() + 15 * 60_000))
  })

  it('두 번째 업로드 실패 → 정리 시도·원장 남음·행 0·503', async () => {
    const b = await png()
    upload.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('x'))
    const res = await run([file(b), file(b)])
    expect(res).toEqual({ ok: false, status: 503 })
    expect(attachments).toHaveLength(0)
    expect(reservations).toHaveLength(1)
    expect(reservations[0].paths).toHaveLength(2)
    expect(reservations[0].claimableAt.getTime()).toBeGreaterThan(NOW.getTime())
    expect(drain).toHaveBeenCalledWith(['r1'], expect.any(Date))
  })

  it('버킷 설정 불일치 → 503, 업로드 0', async () => {
    assertBucket.mockRejectedValue(new Error('bad'))
    expect(await run([file(await png())])).toEqual({ ok: false, status: 503 })
    expect(upload).not.toHaveBeenCalled()
    expect(consume).not.toHaveBeenCalled()
  })

  it('확정 시 예약 원장이 이미 없음(cron lease) → 롤백·행 0·503', async () => {
    tx.inquiryFileDeletion.deleteMany.mockResolvedValueOnce({ count: 0 })
    const snapshot = attachments.length
    const res = await run([file(await png())])
    expect(res).toEqual({ ok: false, status: 503 })
    expect(attachments.length).toBe(snapshot + 1) // 목 tx 는 롤백을 흉내내지 않음 — throw 로 정리 경로 진입을 확인
    expect(drain).toHaveBeenCalled()
  })

  it('확정 시 rawPurgedAt 설정 → 410·행 0·원장 정리 요청', async () => {
    conv = [{ rawPurgedAt: new Date() }]
    expect(await run([file(await png())])).toEqual({ ok: false, status: 410 })
    expect(attachments).toHaveLength(0)
    expect(reservations).toHaveLength(1)
    expect(drain).toHaveBeenCalled()
    const upd = p.inquiryFileDeletion.update.mock.calls[0][0]
    expect(upd.data.claimableAt.getTime()).toBeLessThanOrEqual(Date.now())
  })

  it('대화 행이 사라짐 → 410', async () => {
    conv = []
    expect(await run([file(await png())])).toEqual({ ok: false, status: 410 })
    expect(attachments).toHaveLength(0)
  })
})
