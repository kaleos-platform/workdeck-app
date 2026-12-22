/** @jest-environment node */

jest.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}))
jest.mock('@/lib/api-helpers', () => ({
  resolveDeckContext: jest.fn(),
  errorResponse: (message: string, status: number) => ({ status, json: async () => ({ message }) }),
}))
jest.mock('@/lib/prisma', () => ({
  prisma: { channelOrderAck: { upsert: jest.fn(), deleteMany: jest.fn(), findMany: jest.fn() } },
}))
jest.mock('@/lib/channel-orders/reconcile-run', () => ({
  ...jest.requireActual('@/lib/channel-orders/reconcile-run'),
  loadSettings: jest.fn(),
  reconcileChannel: jest.fn(),
}))

import { resolveDeckContext } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import {
  loadSettings,
  reconcileChannel,
  type ChannelOutcome,
} from '@/lib/channel-orders/reconcile-run'
import type { Finding, Verdict } from '@/lib/channel-orders/reconcile'
import { DELETE, POST } from '../route'

const empty = (): Verdict => ({ A: [], B: [], C: [], D: [], E: [], F: [], X: [], R: [] })
const fnd = (key: string, extra: Partial<Finding> = {}): Finding => ({
  ref: `REF-${key}`,
  note: '',
  key,
  productName: `상품${key}`,
  paidAt: new Date('2026-12-10T00:00:00Z'),
  ...extra,
})
const judge = (v: Partial<Verdict>, old: Finding[] = []): ChannelOutcome => ({
  channel: '자사몰(cafe24)',
  channelId: 'ch1',
  mode: 'judge',
  verdict: { ...empty(), ...v },
  old,
})
const post = async (body: unknown) =>
  (await POST({ json: async () => body } as Parameters<typeof POST>[0]))!
const upsert = jest.mocked(prisma.channelOrderAck.upsert)
const ok = { channelId: 'ch1', orderKey: '1', group: 'B', reason: 'FACTORY_DIRECT' }

beforeEach(() => {
  jest.clearAllMocks()
  jest
    .mocked(resolveDeckContext)
    .mockResolvedValue({ space: { id: 'space-1' }, user: { id: 'u1' } } as never)
  jest.mocked(loadSettings).mockResolvedValue([{ channelId: 'ch1' }] as never)
  jest.mocked(reconcileChannel).mockResolvedValue(judge({ B: [fnd('1')] }))
  upsert.mockResolvedValue({ id: 'ack1' } as never)
  jest.mocked(prisma.channelOrderAck.findMany).mockResolvedValue([] as never)
})

describe('POST channel-order-acks', () => {
  it('쓰기 권한(write)으로 deck 컨텍스트를 푼다', async () => {
    await post(ok)
    expect(resolveDeckContext).toHaveBeenCalledWith('seller-hub', { write: true })
  })

  it('후보(B)면 201 — 표시값은 요청 본문이 아니라 판정 결과에서, spaceId 는 ctx 에서 저장', async () => {
    const res = await post({
      ...ok,
      orderRef: '해킹',
      productName: '해킹',
      spaceId: 'other',
    })
    expect(res.status).toBe(201)
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { channelId_orderKey: { channelId: 'ch1', orderKey: '1' } },
        create: expect.objectContaining({
          spaceId: 'space-1',
          orderRef: 'REF-1',
          productName: '상품1',
          group: 'B',
          userId: 'u1',
          reason: 'FACTORY_DIRECT',
          memo: null,
        }),
      })
    )
  })

  it('E·OLD 후보도 받는다', async () => {
    jest
      .mocked(reconcileChannel)
      .mockResolvedValue(judge({ E: [fnd('1', { dueAt: new Date() })] }, [fnd('9')]))
    expect((await post({ ...ok, group: 'E' })).status).toBe(201)
    expect((await post({ ...ok, group: 'OLD', orderKey: '9' })).status).toBe(201)
    expect(upsert.mock.calls[1][0].create).toMatchObject({ group: 'OLD' })
  })

  it('다른 Space 채널(설정에 없음) 404, 채널 판정은 부르지 않는다', async () => {
    jest.mocked(loadSettings).mockResolvedValue([] as never)
    expect((await post(ok)).status).toBe(404)
    expect(reconcileChannel).not.toHaveBeenCalled()
  })

  it('diagnose·게이트 실패 채널 409', async () => {
    jest.mocked(reconcileChannel).mockResolvedValue({
      channel: 'x',
      channelId: 'ch1',
      mode: 'unjudgeable',
      reasons: ['cursor_lag'],
    })
    expect((await post(ok)).status).toBe(409)
    jest.mocked(reconcileChannel).mockResolvedValue({
      channel: 'x',
      channelId: 'ch1',
      mode: 'diagnose',
      report: {} as never,
    })
    expect((await post(ok)).status).toBe(409)
    expect(upsert).not.toHaveBeenCalled()
  })

  it('후보에 없는 키(미래 키·오래된 화면) 409', async () => {
    expect((await post({ ...ok, orderKey: 'future' })).status).toBe(409)
    expect(upsert).not.toHaveBeenCalled()
  })

  it('A·D 에만 있는 키 409', async () => {
    jest
      .mocked(reconcileChannel)
      .mockResolvedValue(judge({ A: [fnd('1', { code: 'qty_lt_excel' })], D: [fnd('2')] }))
    expect((await post(ok)).status).toBe(409)
    expect((await post({ ...ok, orderKey: '2' })).status).toBe(409)
  })

  it('요청한 묶음에 없는 항목은 409 — B 후보를 OLD 로 처리 완료할 수 없다', async () => {
    expect((await post({ ...ok, group: 'OLD' })).status).toBe(409)
    expect((await post({ ...ok, group: 'ZZ' })).status).toBe(400)
    expect((await post({ ...ok, group: undefined })).status).toBe(400)
    expect(upsert).not.toHaveBeenCalled()
  })

  it('X·R 은 접두 키(X#/R#)로 저장한다', async () => {
    jest
      .mocked(reconcileChannel)
      .mockResolvedValue(
        judge({ X: [fnd('1', { code: 'exchange' })], R: [fnd('2', { code: 'return' })] })
      )
    expect((await post({ ...ok, group: 'X', reason: 'CLAIM_CHECKED' })).status).toBe(201)
    expect(upsert.mock.calls[0][0].where).toEqual({
      channelId_orderKey: { channelId: 'ch1', orderKey: 'X#1' },
    })
    expect(upsert.mock.calls[0][0].create).toMatchObject({ orderKey: 'X#1', group: 'X' })
    expect((await post({ ...ok, group: 'R', orderKey: '2', reason: 'CLAIM_CHECKED' })).status).toBe(
      201
    )
    expect(upsert.mock.calls[1][0].where).toEqual({
      channelId_orderKey: { channelId: 'ch1', orderKey: 'R#2' },
    })
  })

  it('B 처리 완료가 있는 주문의 R 처리 완료 → R#K 가 생기고 B 행은 건드리지 않는다', async () => {
    jest
      .mocked(prisma.channelOrderAck.findMany)
      .mockResolvedValue([{ channelId: 'ch1', orderKey: '1' }] as never)
    jest
      .mocked(reconcileChannel)
      .mockResolvedValue(judge({ B: [fnd('1')], R: [fnd('1', { code: 'return' })] }))
    expect((await post({ ...ok, group: 'R', reason: 'CLAIM_CHECKED' })).status).toBe(201)
    expect(upsert).toHaveBeenCalledTimes(1)
    expect(upsert.mock.calls[0][0].where).toEqual({
      channelId_orderKey: { channelId: 'ch1', orderKey: 'R#1' },
    })
  })

  it('이미 처리 완료한 X 는 409, CLAIM_CHECKED 는 X·R 외 묶음에서 400', async () => {
    jest
      .mocked(prisma.channelOrderAck.findMany)
      .mockResolvedValue([{ channelId: 'ch1', orderKey: 'X#1' }] as never)
    jest.mocked(reconcileChannel).mockResolvedValue(judge({ X: [fnd('1', { code: 'exchange' })] }))
    expect((await post({ ...ok, group: 'X', reason: 'CLAIM_CHECKED' })).status).toBe(409)
    expect((await post({ ...ok, reason: 'CLAIM_CHECKED' })).status).toBe(400)
  })

  it('검증: OTHER 는 메모 필수(공백뿐이면 400), 잘못된 사유·긴 값 400, 메모 trim', async () => {
    expect((await post({ ...ok, reason: 'OTHER' })).status).toBe(400)
    expect((await post({ ...ok, reason: 'OTHER', memo: '   ' })).status).toBe(400)
    expect((await post({ ...ok, reason: 'NOPE' })).status).toBe(400)
    expect((await post({ ...ok, orderKey: 'x'.repeat(121) })).status).toBe(400)
    expect((await post({ ...ok, memo: 'm'.repeat(201) })).status).toBe(400)
    expect((await post(null)).status).toBe(400)
    expect((await post({ ...ok, reason: 'OTHER', memo: '  현장 판매  ' })).status).toBe(201)
    expect(upsert.mock.calls[0][0].create).toMatchObject({ memo: '현장 판매' })
  })

  it('공백뿐인 메모는 null 로 저장', async () => {
    expect((await post({ ...ok, memo: '   ' })).status).toBe(201)
    expect(upsert.mock.calls[0][0].create).toMatchObject({ memo: null })
  })

  it('구독 만료(402) 등 컨텍스트 오류는 그대로 돌려준다', async () => {
    const err = { status: 402 }
    jest.mocked(resolveDeckContext).mockResolvedValue({ error: err } as never)
    expect(await post(ok)).toBe(err)
  })
})

describe('DELETE channel-order-acks', () => {
  const del = async (id?: string) =>
    (await DELETE({
      nextUrl: new URL(`http://x/api/sh/shipping/channel-order-acks${id ? `?id=${id}` : ''}`),
    } as Parameters<typeof DELETE>[0]))!
  const deleteMany = jest.mocked(prisma.channelOrderAck.deleteMany)

  it('{id, spaceId} 로만 지운다', async () => {
    deleteMany.mockResolvedValue({ count: 1 } as never)
    expect((await del('a1')).status).toBe(200)
    expect(deleteMany).toHaveBeenCalledWith({ where: { id: 'a1', spaceId: 'space-1' } })
  })

  it('지운 행이 없으면(다른 Space 의 id 포함) 404, id 없으면 400', async () => {
    deleteMany.mockResolvedValue({ count: 0 } as never)
    expect((await del('foreign')).status).toBe(404)
    expect((await del()).status).toBe(400)
  })
})
