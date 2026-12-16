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
  counts: { B: 1, E: 0, A: 0, D: 0, OLD: 0 },
  groups: [{ id: 'B', title: '배송 등록 안 된 주문', items: [row] }],
  acked: [],
}
const renderView = (view: TodoView) =>
  render(<ChannelOrderTodo view={view} group={null} channel={null} />)

beforeEach(() => {
  jest.clearAllMocks()
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({}) }) as never
})

describe('ChannelOrderTodo', () => {
  it('B 묶음 행·기준 시각(KST)·출고 기한 경고·배송 등록 링크를 보여 준다', () => {
    renderView(base)
    expect(screen.getByText('기준: 지금 14:32')).toBeTruthy()
    expect(screen.getAllByText('20261210-0000014').length).toBeGreaterThan(0)
    expect(screen.getAllByText(/출고 기한 3일 지남/).length).toBeGreaterThan(0)
    expect(screen.getByRole('link', { name: /배송 등록하러 가기/ }).getAttribute('href')).toBe(
      '/d/seller-ops/shipping/registration'
    )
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
      reason: 'FACTORY_DIRECT',
    })
    await waitFor(() => expect(refresh).toHaveBeenCalled())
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
      counts: { B: 0, E: 0, A: 0, D: 0, OLD: 0 },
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
    expect(
      screen.getByText(/쿠팡\(coupang\) — 지금은 확인할 수 없습니다\(수집 지연\)/)
    ).toBeTruthy()
  })
})
