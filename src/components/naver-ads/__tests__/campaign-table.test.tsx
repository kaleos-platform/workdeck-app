import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { CampaignRow } from '@/lib/naver-ads/overview-core'
import { makePeriod, searchTermsHref, type ViewParams } from '@/lib/naver-ads/view-params'
import { CampaignTable } from '../campaign-table'

const push = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ push }) }))
beforeEach(() => push.mockClear())

const metrics = (cost: number) => ({
  impressions: 10,
  clicks: 1,
  cost,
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
  partial: false,
  unknownDays: 0,
})
const row = (id: string, cost: number, over: Partial<CampaignRow> = {}): CampaignRow => ({
  id,
  name: `캠페인 ${id}`,
  ...metrics(cost),
  adgroups: [
    { id: `grp-${id}`, name: `그룹 ${id}`, brandKey: 'a', brandLabel: '어미닝', ...metrics(cost) },
  ],
  ...over,
})
const period = makePeriod('2026-11-01', '2026-11-30', '2027-01-01')
const params: ViewParams = { period, brand: null }
const table = (campaigns: CampaignRow[]) =>
  render(<CampaignTable campaigns={campaigns} params={params} />)

it('광고비가 있는 캠페인만 처음에 펼친다', () => {
  table([row('cmp-1', 300), row('cmp-2', 0)])
  expect(screen.getByText('그룹 cmp-1')).toBeInTheDocument()
  expect(screen.queryByText('그룹 cmp-2')).toBeNull()
  const toggles = screen.getAllByRole('button', { name: '광고그룹 펼치기' })
  expect(toggles.map((t) => t.getAttribute('aria-expanded'))).toEqual(['true', 'false'])
})

it('펼침 토글은 이동하지 않는다', async () => {
  table([row('cmp-2', 0)])
  await userEvent.click(screen.getByRole('button', { name: '광고그룹 펼치기' }))
  expect(screen.getByText('그룹 cmp-2')).toBeInTheDocument()
  expect(push).not.toHaveBeenCalled()
})

it('이름 링크와 행 클릭은 같은 검색어 성과 주소', async () => {
  table([row('cmp-1', 300, { id: 'cmp-1' })])
  const href = searchTermsHref({ period, brand: null, campaign: 'cmp-1', adgroup: 'grp-cmp-1' })
  expect(href).toContain('from=2026-11-01&to=2026-11-30')
  expect(screen.getByRole('link', { name: '그룹 cmp-1' })).toHaveAttribute('href', href)
  await userEvent.click(screen.getByText('어미닝'))
  expect(push).toHaveBeenCalledTimes(1)
  expect(push).toHaveBeenCalledWith(href)
})

it('⚠ 는 partial 행에만, 눌러도 이동하지 않는다', async () => {
  table([row('cmp-1', 0, { partial: true, unknownDays: 2 }), row('cmp-2', 0)])
  const marks = screen.getAllByRole('button', { name: /수집되지 않아/ })
  expect(marks).toHaveLength(1)
  await userEvent.click(marks[0])
  await userEvent.click(screen.getByText(/빠져 있습니다/))
  expect(push).not.toHaveBeenCalled()
})
