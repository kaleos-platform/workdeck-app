import { render, screen } from '@testing-library/react'
import { HomeSection } from '../home-section'
import { StockAlertsCard } from '../stock-alerts-card'

const originalFetch = global.fetch
afterEach(() => {
  global.fetch = originalFetch
})

test('재고 경고는 같은 상품의 옵션 수량을 합치고 소진일 미산출도 표시한다', async () => {
  const item = {
    productId: 'a',
    productName: '긴 상품명',
    productCode: 'LONG-CODE',
    estimatedDepletionDays: null,
  }
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      data: [
        { ...item, currentStock: 40 },
        { ...item, currentStock: -97 },
      ],
    }),
  })
  render(
    <HomeSection title="재고">
      <StockAlertsCard />
    </HomeSection>
  )
  expect(await screen.findByText('-57개')).toBeVisible()
  expect(screen.getByText('소진일 미산출')).toBeVisible()
  expect(screen.getByText('긴 상품명')).toHaveAttribute('title', '긴 상품명')
  expect(screen.getByText('LONG-CODE')).toHaveAttribute('title', 'LONG-CODE')
})
