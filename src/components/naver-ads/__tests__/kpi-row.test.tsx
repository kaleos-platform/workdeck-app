import { render, screen } from '@testing-library/react'
import { KpiRow } from '../kpi-row'

const zero = {
  impressions: 0,
  clicks: 0,
  cost: 0,
  purchaseCount: 0,
  purchaseAmount: 0,
  purchaseDirect: 0,
  purchaseIndirect: 0,
  allConvAmount: 0,
  purchaseRoas: null,
  allRoas: null,
  cpc: null,
  ctr: null,
  cvr: null,
}
const values = (c: HTMLElement) => [...c.querySelectorAll('dd')].map((d) => d.textContent)

it('totals null 이면 6개 값 전부 —', () => {
  const { container } = render(<KpiRow totals={null} unknownDays={0} />)
  expect(values(container)).toEqual(Array(6).fill('—'))
  expect(container).not.toHaveTextContent('0원')
})

it('실제 0은 0, 계산 불가 ROAS 는 —', () => {
  const { container } = render(<KpiRow totals={zero} unknownDays={0} />)
  const [cost, count, , roas] = values(container)
  expect([cost, count, roas]).toEqual(['0원', '0', '—'])
  expect(screen.queryByText(/⚠/)).toBeNull()
})

it('수집 안 된 날·일부 계정·보관 시작 전을 따로 말한다', () => {
  render(<KpiRow totals={zero} unknownDays={2} partialDays={1} beforeDays={3} />)
  expect(screen.getByText(/수집 안 된 2일 제외/)).toHaveTextContent('1일은 일부 계정만')
  expect(screen.getByText(/보관 시작 전 3일/)).toBeInTheDocument()
})

it('전체 전환 ROAS 는 보조: 구매 ROAS 가 먼저', () => {
  const { container } = render(<KpiRow totals={zero} unknownDays={0} />)
  const labels = [...container.querySelectorAll('dt')].map((d) => d.textContent ?? '')
  const all = labels.findIndex((l) => l.includes('장바구니'))
  expect(all).toBeGreaterThan(labels.indexOf('구매 ROAS'))
})
