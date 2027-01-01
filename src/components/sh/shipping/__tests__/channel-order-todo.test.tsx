import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ChannelOrderTodo } from '../channel-order-todo'
import type { TodoView } from '@/lib/channel-orders/todo-view'

const refresh = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push: jest.fn() }) }))
jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))

const row = {
  fullKey: 'ch1|20261210-0000014',
  channelId: 'ch1',
  channel: '자사몰(cafe24)',
  adminUrl: null,
  orderKey: '20261210-0000014',
  ref: '20261210-0000014',
  productName: '북커버 키트',
  paidAt: '2026-12-10T01:00:00.000Z',
  dueAt: null,
  overdueAt: '2026-12-13T01:00:00.000Z',
  code: null,
  registered: null,
  channelQty: null,
  lineKey: null,
  optionText: null,
  quantity: null,
  optionId: null,
  shippingMethodId: null,
  lines: [
    {
      productName: '북커버 키트',
      optionText: '네이비',
      quantity: 62,
      paidAt: '2026-12-10T01:00:00.000Z',
      category: 'OTHER' as const,
      rawStatus: 'PAYED',
      hasTracking: false,
      dispatchedAt: null,
    },
  ],
}
const base: TodoView = {
  now: '2026-12-16T05:32:00.000Z',
  hasChannels: true,
  channels: [{ id: 'ch1', name: '자사몰(cafe24)' }],
  notes: [],
  counts: { B: 1, X: 0, R: 0, E: 0, A: 0, D: 0, OLD: 0 },
  groups: [{ id: 'B', title: '배송 등록 안 된 주문', items: [row] }],
  acked: [],
  preview: [],
}
const renderView = (view: TodoView) =>
  render(<ChannelOrderTodo view={view} group={null} channel={null} />)

beforeEach(() => {
  jest.clearAllMocks()
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({}) }) as never
})

describe('ChannelOrderTodo', () => {
  it('자동 등록 미리보기: 펼치면 건수와 주문번호를 보이고 추적키는 숨긴다', () => {
    renderView({
      ...base,
      preview: [
        {
          channelId: 'ch1',
          channel: '자사몰(cafe24)',
          total: 3,
          ready: 0,
          holds: { cancelled: 1, registered_manual: 2 },
          agree: 1,
          merged_manual: 2,
          mismatch: 1,
          missing_manual: 0,
          unverified: 0,
          samples: [{ unitKey: 'WD-S-77', orderRef: '77', reason: '상품·수량이 다름' }],
        },
      ],
    })
    fireEvent.click(screen.getByRole('button', { name: '자동 등록 미리보기' }))
    const text = document.body.textContent
    expect(text).toContain('대상 3건')
    expect(text).toContain('일치 1')
    expect(text).toContain('주문 단위로 묶어 등록 2')
    expect(text).toContain('지금 자동 등록 가능 0')
    expect(text).toContain('직접 등록됨 2')
    expect(screen.getByText('77')).toBeTruthy()
    expect(document.body.textContent).not.toContain('WD-S-77')
  })

  it('B 묶음 행·기준 시각(KST)·출고 기한 경고·배송 등록 링크를 보여 준다', () => {
    renderView(base)
    expect(screen.getByText('기준: 지금 14:32')).toBeTruthy()
    expect(screen.getAllByText('20261210-0000014').length).toBeGreaterThan(0)
    expect(screen.getAllByText(/출고 기한 3일 지남/).length).toBeGreaterThan(0)
    expect(screen.getByRole('link', { name: /배송 등록하러 가기/ }).getAttribute('href')).toBe(
      '/d/seller-ops/shipping/registration'
    )
  })

  it('묶음 제목은 칩과 같은 짧은 이름, 채널은 영문 접미사 없이, 0건 칩은 흐리게', () => {
    renderView(base)
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('배송 등록 안 됨 1')
    expect(screen.queryByText(/\(cafe24\)/)).toBeNull()
    expect(screen.getAllByText('자사몰').length).toBeGreaterThan(0)
    const zero = screen.getByRole('link', { name: /교환 재발송 0/ })
    expect(zero.className).toContain('text-muted-foreground')
    // 한국어 어절 단위 줄바꿈 + 상품 칸 nowrap 해제(2줄 clamp 동작 조건)
    const cell = screen.getAllByText('북커버 키트 · 네이비')[0].closest('td')!
    expect(cell.className).toContain('whitespace-normal')
    expect(cell.className).toContain('break-keep')
    expect(screen.getByRole('link', { name: /배송 등록 안 됨 1/ }).className).not.toContain(
      'text-muted-foreground'
    )
  })

  it('채널에 없는 등록 주문은 「채널 주문 없음」으로 표시', () => {
    renderView({
      ...base,
      groups: [
        {
          id: 'A',
          title: 'x',
          items: [
            {
              ...row,
              lines: [],
              productName: null,
              overdueAt: null,
              code: 'excel_missing_in_obs',
              registered: 1,
            },
          ],
        },
      ],
    })
    expect(screen.getAllByText('채널 주문 없음').length).toBeGreaterThan(0)
    expect(
      screen.getAllByText(/채널에서 이 주문을 찾지 못함 · 워크덱 등록 1개/).length
    ).toBeGreaterThan(0)
  })

  it('처리 완료: 기본 사유를 서버에 보내고 refresh', async () => {
    renderView(base)
    fireEvent.click(screen.getAllByRole('button', { name: '처리 완료' })[0])
    const submit = screen.getAllByRole('button', { name: '처리 완료' }).at(-1)!
    fireEvent.click(submit)
    await waitFor(() => expect(global.fetch).toHaveBeenCalled())
    const [url, init] = jest.mocked(global.fetch).mock.calls[0]
    expect(url).toBe('/api/sh/shipping/channel-order-acks')
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({
      channelId: 'ch1',
      orderKey: '20261210-0000014',
      group: 'B',
      reason: 'FACTORY_DIRECT',
    })
    await waitFor(() => expect(refresh).toHaveBeenCalled())
  })

  const claimLine = (raw: string) => ({
    ...row.lines[0],
    productName: '텀블러',
    optionText: '그린',
    quantity: 2,
    category: 'SHIPPED' as const,
    rawStatus: raw,
    hasTracking: true,
  })
  const xRow = {
    ...row,
    fullKey: 'ch1|O1',
    orderKey: 'O1',
    ref: 'O1',
    productName: '텀블러',
    overdueAt: null,
    code: 'exchange',
    lineKey: 'P1',
    optionText: '그린',
    quantity: 2,
    optionId: 'opt1',
    shippingMethodId: 'sm1',
    lines: [claimLine('PAYED / EXCHANGE_REDELIVERING')],
  }
  const xView: TodoView = {
    ...base,
    counts: { ...base.counts, B: 0, X: 1, R: 1 },
    groups: [
      { id: 'X', title: '교환 재발송 필요', items: [xRow] },
      {
        id: 'R',
        title: '반품 — 3PL 환불 등록 확인',
        items: [
          {
            ...xRow,
            fullKey: 'ch1|O2',
            orderKey: 'O2',
            ref: 'O2',
            code: 'exchange_3pl',
            lines: [claimLine('PAYED / EXCHANGE_REDELIVERING')],
          },
        ],
      },
    ],
  }

  it('X 묶음: 교환 배송 등록 링크(미리 채우기 값)·교환 진행 배지·안내, 처리 완료는 group X + CLAIM_CHECKED', async () => {
    renderView(xView)
    const link = screen.getAllByRole('link', { name: '교환 배송 등록' })[0]
    const url = new URL(link.getAttribute('href')!, 'http://x')
    expect(url.pathname).toBe('/d/seller-ops/shipping/registration')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      exchange: '1',
      ch: 'ch1',
      orig: 'P1',
      name: '텀블러 그린',
      qty: '2',
      opt: 'opt1',
      method: 'sm1',
    })
    expect(screen.getAllByText('교환 진행').length).toBeGreaterThan(0)
    // 안내문은 묶음 제목 아래 한 번만(행마다 반복하지 않는다)
    expect(screen.getAllByText(/원 주문 환불은 위킵에 등록하세요/)).toHaveLength(1)
    expect(screen.getAllByText(/N배송 교환 건은 위킵에서 처리/)).toHaveLength(1)
    // R(N배송 교환)에는 교환 배송 등록 링크가 없다
    expect(screen.getAllByRole('link', { name: '교환 배송 등록' })).toHaveLength(2) // X 행의 표·모바일 목록
    fireEvent.click(screen.getAllByRole('button', { name: '처리 완료' })[0])
    fireEvent.click(screen.getAllByRole('button', { name: '처리 완료' }).at(-1)!)
    await waitFor(() => expect(global.fetch).toHaveBeenCalled())
    expect(
      JSON.parse((jest.mocked(global.fetch).mock.calls[0][1] as RequestInit).body as string)
    ).toEqual({ channelId: 'ch1', orderKey: 'O1', group: 'X', reason: 'CLAIM_CHECKED' })
  })

  it('반품 묶음: N배송 교환 행이 없으면 N배송 교환 문장은 없다', () => {
    renderView({ ...xView, groups: [{ id: 'R', title: 'r', items: [{ ...xRow, code: null }] }] })
    expect(screen.getAllByText(/위킵에 환불이 등록됐는지/)).toHaveLength(1)
    expect(screen.queryByText(/N배송 교환 건은/)).toBeNull()
  })

  it('처리 완료 창을 닫았다 다시 열면 사유·메모가 초기화된다', async () => {
    renderView(base)
    fireEvent.click(screen.getAllByRole('button', { name: '처리 완료' })[0])
    fireEvent.change(screen.getByLabelText('메모'), { target: { value: '남은 메모' } })
    fireEvent.click(screen.getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByLabelText('메모')).toBeNull())
    fireEvent.click(screen.getAllByRole('button', { name: '처리 완료' })[0])
    expect((screen.getByLabelText('메모') as HTMLTextAreaElement).value).toBe('')
  })

  it('되돌리기 실패 시 서버 메시지를 토스트로 보여 준다', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValue({ ok: false, json: async () => ({ message: '구독 만료' }) }) as never
    renderView({
      ...base,
      groups: [],
      acked: [
        {
          id: 'a1',
          channelId: 'ch1',
          channel: 'c',
          orderRef: 'r',
          productName: null,
          group: 'B',
          reason: 'TEST',
          memo: null,
          createdAt: '2026-12-16T01:00:00.000Z',
        },
      ],
    })
    fireEvent.click(screen.getByText(/처리 완료 1/))
    fireEvent.click(screen.getByRole('button', { name: '되돌리기' }))
    const { toast } = jest.requireMock('sonner')
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('구독 만료'))
  })

  it('처리 완료 구역: 되돌리기는 id 로 DELETE', async () => {
    renderView({
      ...base,
      groups: [],
      acked: [
        {
          id: 'a1',
          channelId: 'ch1',
          channel: '자사몰(cafe24)',
          orderRef: '20261210-0000014',
          productName: '북커버 키트',
          group: 'B',
          reason: 'FACTORY_DIRECT',
          memo: '공장 출고',
          createdAt: '2026-12-16T01:00:00.000Z',
        },
      ],
    })
    fireEvent.click(screen.getByText(/처리 완료 1/))
    fireEvent.click(screen.getByRole('button', { name: '되돌리기' }))
    await waitFor(() => expect(global.fetch).toHaveBeenCalled())
    const [url, init] = jest.mocked(global.fetch).mock.calls[0]
    expect(url).toBe('/api/sh/shipping/channel-order-acks?id=a1')
    expect((init as RequestInit).method).toBe('DELETE')
  })

  it('상태 화면: 관측 채널 없음 / 할 일 0건 / 게이트 안내 줄', () => {
    const { unmount } = renderView({ ...base, hasChannels: false, channels: [], groups: [] })
    expect(screen.getByText('주문 관측을 켠 판매채널이 없습니다.')).toBeTruthy()
    unmount()
    renderView({
      ...base,
      counts: { B: 0, X: 0, R: 0, E: 0, A: 0, D: 0, OLD: 0 },
      groups: [],
      notes: [
        {
          channelId: 'ch1',
          channel: '쿠팡(coupang)',
          kind: 'unjudgeable',
          text: '지금은 확인할 수 없습니다(수집 지연).',
        },
      ],
    })
    expect(screen.getByText('지금 확인할 주문이 없습니다.')).toBeTruthy()
    expect(screen.getByText(/쿠팡 — 지금은 확인할 수 없습니다\(수집 지연\)/)).toBeTruthy()
  })
})
