import { render, screen, within } from '@testing-library/react'
import type { SearchTermRow, SearchTermsView } from '@/lib/naver-ads/search-terms-core'
import { parseSearchTermParams, type RawQuery } from '@/lib/naver-ads/view-params'
import { Pager } from '../pager'
import { SearchTermTable } from '../search-term-table'

const row = (searchTerm: string, over: Partial<SearchTermRow> = {}): SearchTermRow => ({
  searchTerm,
  impressions: 100,
  clicks: 10,
  cost: 1000,
  purchaseCount: 1,
  purchaseAmount: 3000,
  purchaseDirect: 2000,
  purchaseIndirect: 1000,
  allConvAmount: 3000,
  purchaseRoas: 300,
  allRoas: 300,
  cpc: 100,
  ctr: 10,
  cvr: 10,
  adgroupCount: 1,
  adgroupName: '선크림 50ml',
  partial: false,
  unknownDays: 0,
  ...over,
})

const basis: SearchTermsView['basis'] = {
  completeDays: 30,
  totalDays: 30,
  unknownDates: [],
  beforeDates: [],
  zeroDays: 0,
  starts: [],
}

const show = (
  rows: SearchTermRow[],
  sp: RawQuery = {},
  over: Partial<SearchTermsView['basis']> = {}
) =>
  render(
    <SearchTermTable
      view={{
        range: { from: '2026-12-02', to: '2026-12-31', days: 30 },
        unsyncedCampaigns: 0,
        basis: { ...basis, ...over },
        rows,
        total: rows.length,
        page: 1,
        pageCount: 1,
        dataStart: null,
        empty: rows.length ? null : 'NO_MATCH',
      }}
      params={parseSearchTermParams(sp, new Date('2027-01-02T03:00:00Z'))}
    />
  )

const cells = (term: string) => within(screen.getByText(term).closest('tr')!).getAllByRole('cell')
const head = (name: string) => screen.getByRole('link', { name }).closest('th')!
const href = (name: string) => screen.getByRole('link', { name }).getAttribute('href')!
const dates = (n: number) => Array.from({ length: n }, (_, i) => `2026-11-${10 + i}`)

it('합친 행은 광고그룹 수, 하나면 이름', () => {
  show([row('가', { adgroupCount: 3, adgroupName: null }), row('나')])
  expect(cells('가')[0]).toHaveTextContent('광고그룹 3개')
  expect(cells('나')[0]).toHaveTextContent('선크림 50ml')
})

it('구매 0은 0, 계산 불가는 —', () => {
  show([
    row('가', { purchaseCount: 0, purchaseRoas: 0 }),
    row('나', { cost: 0, purchaseRoas: null }),
  ])
  expect(cells('가')[5]).toHaveTextContent(/^0$/)
  expect(cells('가')[8]).toHaveTextContent(/^0%$/)
  expect(cells('나')[8]).toHaveTextContent(/^—$/)
})

it('클릭률·전환율은 소수 첫째 자리, 계산 불가는 —', () => {
  show([row('가', { ctr: 1.857, cvr: 2.5 }), row('나', { ctr: null, cvr: null })])
  expect(cells('가')[3]).toHaveTextContent(/^1\.9%$/)
  expect(cells('가')[6]).toHaveTextContent(/^2\.5%$/)
  expect(cells('나')[3]).toHaveTextContent(/^—$/)
  expect(cells('나')[6]).toHaveTextContent(/^—$/)
})

it('구매 금액에 직접·간접을 나눠 보여 준다', () => {
  show([row('가')])
  expect(cells('가')[7]).toHaveTextContent('직접 2,000 · 간접 1,000')
})

it('정렬 링크: 현재 열은 반대 방향, 다른 열은 desc', () => {
  show([row('가')])
  expect(href('광고비')).toContain('sort=cost%3Aasc')
  expect(href('구매 ROAS')).toMatch(/sort=purchaseRoas$/)
  expect(head('광고비')).toHaveAttribute('aria-sort', 'descending')
  expect(head('구매 ROAS')).not.toHaveAttribute('aria-sort')
})

it('정렬을 바꾸면 1쪽으로', () => {
  show([row('가')], { page: '3', campaign: 'cmp-1' })
  expect(href('광고비')).not.toContain('page')
  expect(href('클릭')).not.toContain('page')
  expect(href('클릭')).toContain('campaign=cmp-1')
})

it('기준 안내', () => {
  const { container } = show(
    [row('가')],
    {},
    {
      completeDays: 18,
      beforeDates: dates(10),
      unknownDates: dates(2),
      starts: [{ customerId: 'A', start: '2026-11-17' }],
    }
  )
  expect(container).toHaveTextContent('30일 중 18일이 모든 계정에서 수집됨')
  expect(container).toHaveTextContent(
    '검색어별 구매는 11월 17일부터 볼 수 있습니다(네이버 보관 45일)'
  )
  expect(container).toHaveTextContent('보관 시작 전 10일')
  expect(container).toHaveTextContent('수집 안 된 2일 제외')
})

it('보관 시작 전만 있으면 수집 안 됨은 말하지 않는다', () => {
  const { container } = show(
    [row('가')],
    {},
    { completeDays: 27, beforeDates: dates(3), starts: [{ customerId: 'A', start: '2026-11-17' }] }
  )
  expect(container).toHaveTextContent('보관 시작 전 3일')
  expect(container).not.toHaveTextContent('수집 안 된')
})

it('계정마다 시작일이 다르면 따로 적는다', () => {
  const { container } = show(
    [row('가')],
    {},
    {
      completeDays: 10,
      beforeDates: dates(3),
      starts: [
        { customerId: '2630153', start: '2026-10-17', name: 'ameaning' },
        { customerId: '4409937', start: '2026-11-17' },
      ],
    }
  )
  // 브랜드 키가 있으면 그 이름, 없으면 계정 ID
  expect(container).toHaveTextContent('ameaning: 10월 17일부터 · 계정 4409937: 11월 17일부터')
})

it('전부 수집됐으면 안내 없음', () => {
  const { container } = show([row('가')])
  expect(container).not.toHaveTextContent('수집됨')
})

it('한 계정만 빠져도 안내가 나오고, 행이 없어도 남는다', () => {
  const { container } = show([], {}, { completeDays: 29, unknownDates: dates(1) })
  expect(container).toHaveTextContent('30일 중 29일이 모든 계정에서 수집됨')
  expect(container).toHaveTextContent('수집 안 된 1일 제외')
  expect(screen.queryByRole('table')).toBeNull()
})

it('노출 수 미집계', () => {
  const { container } = show([row('가')], {}, { zeroDays: 4 })
  expect(container).toHaveTextContent('노출 수 미집계 4일(광고비·구매 0은 확인됨)')
})

it('⚠ 는 partial 행에만', () => {
  show([row('가', { partial: true, unknownDays: 2 }), row('나')])
  expect(screen.getAllByRole('button', { name: '수집되지 않아 빠진 날 2일' })).toHaveLength(1)
  expect(within(cells('가')[0]).getByRole('button')).toBeInTheDocument()
})

describe('Pager', () => {
  const hrefFor = (page: number) => `/x?q=a&page=${page}`

  it('이전·다음 링크', () => {
    render(<Pager page={2} pageCount={3} hrefFor={hrefFor} />)
    expect(href('이전 페이지')).toBe('/x?q=a&page=1')
    expect(href('다음 페이지')).toBe('/x?q=a&page=3')
    expect(screen.getByText('2 / 3')).toBeInTheDocument()
  })

  it('끝에서는 링크가 아니다', () => {
    render(<Pager page={1} pageCount={2} hrefFor={hrefFor} />)
    expect(screen.queryByRole('link', { name: '이전 페이지' })).toBeNull()
    expect(screen.getByText('이전')).toHaveAttribute('aria-disabled', 'true')
  })

  it('한 쪽이면 그리지 않는다', () => {
    const { container } = render(<Pager page={1} pageCount={1} hrefFor={hrefFor} />)
    expect(container).toBeEmptyDOMElement()
  })
})
