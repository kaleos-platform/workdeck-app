import React from 'react'
import { render, screen, waitFor, fireEvent, within, cleanup } from '@testing-library/react'
import { NegativeKeywordsView } from '../negative-keywords-view'

jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn(), info: jest.fn() } }))

const cand = (keyword: string) => ({
  keyword,
  adCost30: 20000,
  clicks30: 15,
  orders30: 0,
  lastSpendDate: '2026-11-20',
})
const base = {
  termCandidates: [],
  review: [],
  marginLoss: [],
  breakevenRoas: null,
  minAdCost: 10000,
  terms: [],
}
const data = {
  rules: { WINDOW_DAYS: 30, MIN_AD_COST: 10000, MIN_CLICKS: 10, PROTECT_DAYS: 90 },
  period: { start: '2026-10-26', end: '2026-11-24' },
  spendingAfterRemoval: [],
  campaigns: [
    {
      campaignId: 'c1',
      ...base,
      campaignName: '캠페인A',
      removedCount: 0,
      candidates: [cand('가'), cand('나')],
      protected: [
        { ...cand('보호어'), orders90: 2, revenue90: 50000, adCost90: 25000, roas90: 200 },
      ],
    },
    {
      campaignId: 'c2',
      ...base,
      campaignName: '캠페인B',
      removedCount: 1,
      candidates: [cand('다')],
      protected: [],
    },
  ],
}

let fetchMock: jest.Mock
beforeEach(() => {
  fetchMock = jest.fn().mockResolvedValue({ ok: true, json: async () => data })
  global.fetch = fetchMock as unknown as typeof fetch
})

async function ready() {
  render(<NegativeKeywordsView />)
  await screen.findByText('캠페인A')
}

describe('NegativeKeywordsView', () => {
  it('다른 카드에서 체크하면 이전 카드 선택이 해제된다', async () => {
    await ready()
    fireEvent.click(screen.getByLabelText('가 선택'))
    expect(screen.getByLabelText('가 선택')).toBeChecked()
    fireEvent.click(screen.getByLabelText('다 선택'))
    expect(screen.getByLabelText('다 선택')).toBeChecked()
    expect(screen.getByLabelText('가 선택')).not.toBeChecked()
  })

  it('shift+클릭으로 범위 선택, 선택하면 하단 바에 개수가 보인다', async () => {
    await ready()
    expect(screen.queryByText(/개 선택됨/)).toBeNull()
    fireEvent.click(screen.getByLabelText('가 선택'))
    fireEvent.click(screen.getByLabelText('나 선택'), { shiftKey: true })
    expect(screen.getByLabelText('가 선택')).toBeChecked()
    expect(screen.getByLabelText('나 선택')).toBeChecked()
    expect(screen.getByText('2개 선택됨')).toBeInTheDocument()
    // shift+클릭한 행이 해제되면 범위 전체가 해제된다
    fireEvent.click(screen.getByLabelText('가 선택'), { shiftKey: true })
    expect(screen.getByLabelText('나 선택')).not.toBeChecked()
    expect(screen.queryByText(/개 선택됨/)).toBeNull()
    fireEvent.click(screen.getByLabelText('가 선택'))
    fireEvent.click(screen.getByRole('button', { name: '선택 해제' }))
    expect(screen.queryByText(/개 선택됨/)).toBeNull()
    // 해제 후 shift+클릭은 직전 기준 행을 쓰지 않고 그 행만 선택한다
    fireEvent.click(screen.getByLabelText('나 선택'), { shiftKey: true })
    expect(screen.getByLabelText('나 선택')).toBeChecked()
    expect(screen.getByLabelText('가 선택')).not.toBeChecked()
  })

  it('보호 키워드는 체크박스가 없다', async () => {
    await ready()
    expect(screen.getByText('보호어')).toBeInTheDocument()
    expect(screen.queryByLabelText('보호어 선택')).toBeNull()
  })

  it('클립보드 실패 시 제거 POST 를 호출하지 않는다', async () => {
    Object.assign(navigator, {
      clipboard: { writeText: jest.fn().mockRejectedValue(new Error('denied')) },
    })
    await ready()
    fireEvent.click(screen.getByLabelText('가 선택'))
    fireEvent.click(
      within(screen.getByTestId('campaign-c1')).getByRole('button', { name: /제거 후 복사/ })
    )
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith('가'))
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0)
  })

  it('복사 성공 시 remove POST 후 목록에서 빠진다', async () => {
    Object.assign(navigator, { clipboard: { writeText: jest.fn().mockResolvedValue(undefined) } })
    fetchMock.mockImplementation(async (_u: string, init?: RequestInit) =>
      init?.method === 'POST'
        ? { ok: true, json: async () => ({ success: true, count: 1, removedAt: 'T' }) }
        : { ok: true, json: async () => data }
    )
    await ready()
    fireEvent.click(screen.getByLabelText('가 선택'))
    fireEvent.click(
      within(screen.getByTestId('campaign-c1')).getByRole('button', { name: /제거 후 복사/ })
    )
    await waitFor(() => expect(screen.queryByLabelText('가 선택')).toBeNull())
  })

  describe('2단계 탭', () => {
    const loss = (keyword: string) => ({
      keyword,
      adCost: 50000,
      clicks: 40,
      orders: 3,
      revenue: 60000,
      roas: 120,
      estimatedLoss: -12000,
      roas30: 150,
      recovered: true,
    })
    const rev = (keyword: string) => ({ ...cand(keyword), orders30: 0, orders90: 0 })
    const withCampaign = (over: object) => {
      const d = {
        ...data,
        campaigns: [
          {
            ...base,
            campaignId: 'c9',
            campaignName: '캠페인Z',
            removedCount: 0,
            candidates: [],
            protected: [],
            ...over,
          },
        ],
      }
      fetchMock.mockImplementation(async (_u: string, init?: RequestInit) =>
        init?.method === 'POST'
          ? { ok: true, json: async () => ({ success: true, count: 1, removedAt: 'T' }) }
          : { ok: true, json: async () => d }
      )
    }
    const ready9 = async () => {
      render(<NegativeKeywordsView />)
      await screen.findByText('캠페인Z')
    }

    it('제외 후보가 없고 마진 손실이 있으면 마진 손실 탭이 먼저 열린다', async () => {
      withCampaign({ breakevenRoas: 150, marginLoss: [loss('손해어')] })
      await ready9()
      expect(screen.getByRole('tab', { name: /마진 손실/ })).toHaveAttribute(
        'aria-selected',
        'true'
      )
      expect(screen.getByText('손해어')).toBeInTheDocument()
      expect(screen.getByText('회복')).toBeInTheDocument()
    })

    it('손익분기가 없으면 설정 안내만, 선택하면 매출 손실 경고가 보인다', async () => {
      withCampaign({ review: [rev('검토어')] })
      await ready9()
      fireEvent.mouseDown(screen.getByRole('tab', { name: /마진 손실/ }), { button: 0 })
      expect(await screen.findByText(/손익분기 ROAS를 설정하면/)).toBeInTheDocument()
      cleanup()

      withCampaign({ breakevenRoas: 150, marginLoss: [loss('손해어')] })
      await ready9()
      expect(screen.queryByText(/함께 사라져요/)).toBeNull()
      fireEvent.click(screen.getByLabelText('손해어 선택'))
      expect(screen.getByText(/함께 사라져요/)).toHaveTextContent('60,000원')
    })

    it('관련 있음: relevant POST 후 행이 사라진다', async () => {
      withCampaign({ review: [rev('검토어')] })
      await ready9()
      fireEvent.click(screen.getByLabelText('검토어 관련 있음'))
      await waitFor(() => expect(screen.queryByLabelText('검토어 선택')).toBeNull())
      const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')
      expect(JSON.parse(post[1].body)).toMatchObject({ action: 'relevant', keywords: ['검토어'] })
    })

    it('상품과 안 맞음: 클립보드 실패 시 POST 하지 않는다', async () => {
      Object.assign(navigator, {
        clipboard: { writeText: jest.fn().mockRejectedValue(new Error('denied')) },
      })
      withCampaign({ review: [rev('검토어')] })
      await ready9()
      fireEvent.click(screen.getByLabelText('검토어 상품과 안 맞음'))
      await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith('검토어'))
      expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0)
    })

    it('사전 후보에 「사전: 단어」 Badge 가 붙는다', async () => {
      withCampaign({ termCandidates: [{ ...cand('사전어'), matchedTerm: '금지' }] })
      await ready9()
      expect(screen.getByText('사전: 금지')).toBeInTheDocument()
    })

    it('사전 Dialog: 1글자는 추가 비활성, 2글자는 미리보기', async () => {
      withCampaign({})
      const base0 = fetchMock.getMockImplementation()!
      fetchMock.mockImplementation(async (u: string, init?: RequestInit) =>
        String(u).includes('negative-keyword-terms')
          ? String(u).includes('preview=')
            ? {
                ok: true,
                json: async () => ({
                  preview: {
                    term: '고양',
                    matchedCount: 3,
                    withOrdersCount: 1,
                    keywords: [{ keyword: '고양이 장난감', adCost30: 5000, orders90: 0 }],
                  },
                }),
              }
            : { ok: true, json: async () => ({ terms: [] }) }
          : base0(u, init)
      )
      await ready9()
      fireEvent.click(screen.getByRole('button', { name: /제외 단어 0개/ }))
      const input = await screen.findByLabelText('제외 단어')
      fireEvent.change(input, { target: { value: '고' } })
      expect(screen.getByRole('button', { name: '추가' })).toBeDisabled()
      fireEvent.change(input, { target: { value: '고양' } })
      expect(screen.getByRole('button', { name: '추가' })).toBeEnabled()
      expect(await screen.findByText('3개', { exact: false })).toBeInTheDocument()
      expect(screen.getByText(/고양이 장난감/)).toBeInTheDocument()
    })
  })
})
