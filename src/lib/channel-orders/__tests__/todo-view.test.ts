/** @jest-environment node */
jest.mock('@/lib/prisma', () => ({
  prisma: {
    channelOrderAck: { findMany: jest.fn().mockResolvedValue([]) },
    channelOrderLine: { findMany: jest.fn().mockResolvedValue([]) },
    delOrder: { findMany: jest.fn().mockResolvedValue([]) },
  },
}))

jest.mock('../reconcile-run', () => ({
  ...jest.requireActual('../reconcile-run'),
  loadSettings: jest.fn(),
  reconcileChannel: jest.fn(),
  loadFulfillPreview: jest.fn(),
}))

import { prisma } from '@/lib/prisma'
import type { Finding, Verdict } from '../reconcile'
import {
  loadAckedKeys,
  loadFulfillPreview,
  loadSettings,
  reconcileChannel,
  type ChannelOutcome,
} from '../reconcile-run'
import { buildTodoView, lineKey, loadTodoView, type Outcome } from '../todo-view'

const NOW = new Date('2026-12-16T05:00:00.000Z')
const DAYMS = 86_400_000
const empty = (): Verdict => ({ A: [], B: [], C: [], D: [], E: [], F: [], X: [], R: [] })
const f = (key: string, extra: Partial<Finding> = {}): Finding => ({
  ref: key,
  note: '',
  key,
  productName: `상품${key}`,
  paidAt: new Date(NOW.getTime() - 50 * 3_600_000),
  ...extra,
})
const judged = (v: Partial<Verdict>, old: Finding[] = [], id = 'ch1'): ChannelOutcome => ({
  channel: `스토어${id}(naver)`,
  channelId: id,
  mode: 'judge',
  verdict: { ...empty(), ...v },
  old,
})
const line = (orderId: string, lineKey2: string, extra: Record<string, unknown> = {}) => ({
  channelId: 'ch1',
  externalLineKey: lineKey2,
  externalOrderId: orderId,
  productName: '노트',
  optionText: '크림',
  quantity: 2,
  paidAt: new Date('2026-12-14T01:00:00.000Z'),
  channelStatus: 'PAYED',
  claimStatus: null,
  trackingNumber: null,
  dispatchedAt: null,
  ...extra,
})
const ack = (orderKey: string, id = 'a1') => ({
  id,
  channelId: 'ch1',
  orderKey,
  orderRef: orderKey,
  productName: '상품',
  group: 'B',
  reason: 'FACTORY_DIRECT',
  memo: null,
  createdAt: NOW,
})
const rules = new Map([['ch1', { field: 'externalOrderId' as const }]])
const view = (outcomes: Outcome[], extra: Partial<Parameters<typeof buildTodoView>[0]> = {}) =>
  buildTodoView({ now: NOW, outcomes, rules, acks: [], lines: [], ...extra })

describe('buildTodoView', () => {
  it('규칙별 줄 맞추기: externalOrderId 규칙은 같은 주문의 모든 줄, 송장은 유무만', () => {
    const v = view([judged({ B: [f('1001')] })], {
      lines: [
        line('1001', 'x:1', { trackingNumber: 'SECRET-123' }),
        line('1001', 'x:2'),
        line('9999', 'y:1'),
      ],
    })
    const item = v.groups.find((g) => g.id === 'B')!.items[0]
    expect(item.lines).toHaveLength(2)
    expect(item.lines[0].hasTracking).toBe(true)
    expect(JSON.stringify(v)).not.toContain('SECRET-123')
    expect(item.lines[0].category).toBe('OTHER')
  })

  it('규칙 externalLineKey 는 줄 키와 같은 줄만, 규칙 없으면 주문번호 정규화', () => {
    const l = line('A-1', 'K1')
    expect(lineKey(l, { field: 'externalLineKey' })).toBe(lineKey(l, { field: 'externalLineKey' }))
    expect(lineKey(l, { field: 'externalLineKey' })).not.toBe(
      lineKey(line('A-1', 'K2'), { field: 'externalLineKey' })
    )
    expect(lineKey(l, null)).toBe(lineKey(line('a-1', 'ZZ'), null))
    const v = view([judged({ B: [f('K1')] })], {
      rules: new Map([['ch1', { field: 'externalLineKey' as const }]]),
      lines: [line('A-1', 'K1'), line('A-1', 'K2')],
    })
    expect(v.groups[0].items[0].lines).toHaveLength(1)
  })

  it('excel_missing_in_obs 는 줄 없음', () => {
    const v = view([judged({ A: [f('7', { code: 'excel_missing_in_obs' })] })], {
      lines: [line('7', 'k')],
    })
    const a = v.groups.find((g) => g.id === 'A')!.items[0]
    expect(a.code).toBe('excel_missing_in_obs')
    expect(a.lines).toHaveLength(0)
  })

  it('처리 완료 키는 묶음에서 빠지고 acked 구역에 ack 행과 함께 나온다', () => {
    const v = view([judged({ B: [f('1'), f('2')] })], { acks: [ack('1')] })
    expect(v.groups.find((g) => g.id === 'B')!.items.map((i) => i.orderKey)).toEqual(['2'])
    expect(v.counts.B).toBe(1)
    expect(v.acked).toHaveLength(1)
    expect(v.acked[0]).toMatchObject({
      id: 'a1',
      orderRef: '1',
      reason: 'FACTORY_DIRECT',
      group: 'B',
    })
  })

  it('X·R 행에 미리 채우기 값(줄 키·옵션·수량·단일 옵션 id·배송 방식)이 실린다', () => {
    const v = view([
      judged({
        X: [
          f('1', {
            code: 'exchange',
            lineKey: 'P1',
            optionText: '그린',
            quantity: 2,
            target: 'O:opt1',
            shippingMethodId: 'sm1',
          }),
        ],
      }),
    ])
    expect(v.groups.find((g) => g.id === 'X')!.items[0]).toMatchObject({
      lineKey: 'P1',
      optionText: '그린',
      quantity: 2,
      optionId: 'opt1',
      shippingMethodId: 'sm1',
    })
    // 판매채널 묶음(L:) 별칭은 회수 상품 후보가 아니다
    const l = view([judged({ X: [f('1', { code: 'exchange', target: 'L:lst1' })] })])
    expect(l.groups.find((g) => g.id === 'X')!.items[0].optionId).toBeNull()
  })

  it('R 처리 완료는 접두 키 R#로 찾고, B 처리 완료와 따로 acked 에 나온다', () => {
    const v = view([judged({ R: [f('1', { code: 'return' })] })], {
      acks: [{ ...ack('R#1', 'r1'), group: 'R' }, ack('1', 'b1')],
    })
    expect(v.groups.find((g) => g.id === 'R')!.items).toHaveLength(0)
    expect(v.acked.map((a) => a.id)).toEqual(['r1'])
  })

  it('지금 후보가 아닌 처리 완료는 acked 에 안 나온다', () => {
    expect(view([judged({ B: [f('2')] })], { acks: [ack('gone')] }).acked).toEqual([])
  })

  it('필터: group·channel 적용, 잘못된 값·다른 Space 채널은 무시', () => {
    const o = [judged({ B: [f('1')], D: [f('4')] }), judged({ B: [f('5')] }, [], 'ch2')]
    const g = (v: ReturnType<typeof view>) =>
      v.groups.map((x) => `${x.id}:${x.items.length}`).join(',')
    expect(g(view(o, { filter: { group: 'D' } }))).toBe('D:1')
    expect(g(view(o, { filter: { channel: 'ch2' } }))).toBe('B:1,X:0,R:0,E:0,A:0,D:0,OLD:0')
    expect(view(o, { filter: { channel: 'ch2' } }).counts.D).toBe(0)
    expect(g(view(o, { filter: { group: 'ZZ', channel: 'other-space' } }))).toBe(
      'B:2,X:0,R:0,E:0,A:0,D:1,OLD:0'
    )
  })

  it('채널 안내 줄: 게이트 실패·diagnose·예외 채널, 한 채널의 예외가 다른 채널을 막지 않는다', () => {
    const v = view([
      judged({ B: [f('1')] }),
      {
        channel: '쿠팡(coupang)',
        channelId: 'c3',
        mode: 'unjudgeable',
        reasons: ['cursor_lag', 'scan_missing'],
      },
      { channel: '네이버(naver)', channelId: 'c4', mode: 'diagnose', report: {} as never },
      { channel: '자사몰(cafe24)', channelId: 'c5', mode: 'failed' },
    ])
    expect(v.counts.B).toBe(1)
    expect(v.notes.map((n) => `${n.kind}`)).toEqual(['unjudgeable', 'diagnose', 'failed'])
    expect(v.notes[0].text).toContain('수집 지연, 전수 조회 없음')
  })

  it('관측 채널이 없으면 hasChannels false', () => {
    expect(view([]).hasChannels).toBe(false)
  })
})

describe('loadAckedKeys', () => {
  it('spaceId + 100일 창만 조회하고 개수 제한이 없다', async () => {
    const m = jest.mocked(prisma.channelOrderAck.findMany)
    m.mockResolvedValueOnce([ack('1')] as never)
    const keys = await loadAckedKeys('s1', NOW)
    expect([...keys]).toEqual(['ch1|1'])
    const arg = m.mock.calls.at(-1)![0] as { where: Record<string, unknown>; take?: number }
    expect(arg.where).toEqual({
      spaceId: 's1',
      createdAt: { gte: new Date(NOW.getTime() - 100 * DAYMS) },
    })
    expect(arg.take).toBeUndefined()
  })
})

describe('loadTodoView', () => {
  it('한 채널의 예외는 그 채널만 「확인 실패」로 바꾸고 나머지는 그대로 보인다', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    jest.mocked(loadSettings).mockResolvedValueOnce([
      {
        channelId: 'ch1',
        adapter: 'naver',
        matchKeyRule: { field: 'externalOrderId' },
        channel: { name: '스토어ch1' },
      },
      { channelId: 'ch2', adapter: 'coupang', matchKeyRule: null, channel: { name: '쿠팡' } },
    ] as never)
    jest.mocked(reconcileChannel).mockImplementation(async (s) => {
      if (s.channelId === 'ch2') throw new Error('boom')
      return judged({ B: [f('1')] })
    })
    jest.mocked(loadFulfillPreview).mockResolvedValue({ total: 4 } as never)
    const v = await loadTodoView('s1', NOW)
    expect(v.counts.B).toBe(1)
    // 미리보기는 판정된 채널만
    expect(v.preview).toEqual([{ total: 4, channelId: 'ch1', channel: '스토어ch1(naver)' }])
    expect(loadFulfillPreview).toHaveBeenCalledTimes(1)
    expect(v.notes).toEqual([expect.objectContaining({ channelId: 'ch2', kind: 'failed' })])
    // 줄 조회는 이 Space·판정된 채널의 주문만
    expect(jest.mocked(prisma.channelOrderLine.findMany).mock.calls.at(-1)![0]).toMatchObject({
      where: { spaceId: 's1', channelId: { in: ['ch1'] }, externalOrderId: { in: ['1'] } },
    })
  })
})
