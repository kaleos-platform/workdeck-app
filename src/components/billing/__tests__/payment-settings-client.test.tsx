import { render, screen } from '@testing-library/react'
import { PaymentSettingsClient } from '../payment-settings-client'

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn() }),
  useSearchParams: () => new URLSearchParams(''),
}))

const base = {
  paymentKey: null,
  periodStart: '2026-11-03T00:00:00Z',
  periodEnd: '2026-12-03T00:00:00Z',
  createdAt: '2026-11-03T00:00:00Z',
}
test('결제 내역은 모바일용 줄에 업무·금액·일할·실패 사유를 함께 보여 준다', async () => {
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      role: 'OWNER',
      products: [],
      subscription: null,
      method: null,
      entitlement: { allowedDecks: [], lockedDecks: [], decks: {} },
      charges: [
        {
          ...base,
          orderId: 'o1',
          status: 'PAID',
          amount: 30000,
          breakdown: [
            { deckAppId: 'unknown-deck-a', price: 10000 },
            { deckAppId: 'unknown-deck-b', price: 20000, prorated: true },
          ],
        },
        {
          ...base,
          orderId: 'o2',
          status: 'FAILED',
          amount: 5000,
          failReason: '한도 초과',
          breakdown: [],
        },
      ],
    }),
  })
  render(<PaymentSettingsClient cardRegistered={null} initialError={null} />)
  expect(await screen.findByText(/unknown-deck-a · 10,000원/)).toBeInTheDocument()
  expect(screen.getByText(/unknown-deck-b · 20,000원 \(일할\)/)).toBeInTheDocument()
  expect(screen.getAllByText('11.03 ~ 12.03').length).toBe(2)
  // 모바일 줄 + 상태 툴팁 아이콘은 별개 — 모바일 줄의 사유 문구는 한 번 보인다.
  expect(screen.getByText('한도 초과')).toBeInTheDocument()
})
