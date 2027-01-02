import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  makePeriod,
  overviewHref,
  quickPeriods,
  searchTermsHref,
  type SearchTermParams,
  type ViewParams,
} from '@/lib/naver-ads/view-params'
import { NaverAdsFilters } from '../filters'

const replace = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }))

let mobile = false
beforeAll(() => {
  window.matchMedia = jest.fn().mockImplementation(() => ({
    matches: mobile,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  }))
})
beforeEach(() => {
  mobile = false
  replace.mockClear()
})

const brands = [
  { key: 'ameaning', label: '어미닝' },
  { key: 'kreamd', label: '크림드' },
]
const campaigns = [
  { id: 'cmp-1', name: '캠페인 하나' },
  { id: 'cmp-2', name: '캠페인 둘' },
]
const adgroups = [
  { id: 'grp-1', name: '그룹 하나', campaignId: 'cmp-1' },
  { id: 'grp-2', name: '그룹 둘', campaignId: 'cmp-2' },
  { id: 'grp-x', name: '남의 그룹', campaignId: 'cmp-x' },
  { id: 'grp-n', name: '부모 없는 그룹', campaignId: null },
]
const NOW = new Date('2027-01-02T03:00:00Z')
const quick = quickPeriods(NOW)
const last30 = makePeriod('2026-12-03', '2027-01-01', '2027-01-01')
const last7 = makePeriod('2026-12-26', '2027-01-01', '2027-01-01')
const last90 = makePeriod('2026-10-04', '2027-01-01', '2027-01-01')
const overview: ViewParams = { period: last30, brand: null }
const terms: SearchTermParams = {
  period: last30,
  brand: null,
  campaign: null,
  adgroup: null,
  q: '',
  page: 1,
  sort: 'cost',
  dir: 'desc',
}

const renderOverview = (params = overview, b = brands, q = quick, yesterday = '2027-01-01') =>
  render(
    <NaverAdsFilters screen="overview" params={params} brands={b} quick={q} yesterday={yesterday} />
  )
const renderTerms = (over: Partial<SearchTermParams> = {}) =>
  render(
    <NaverAdsFilters
      screen="search-terms"
      params={{ ...terms, ...over }}
      brands={brands}
      campaigns={campaigns}
      adgroups={adgroups}
      quick={quick}
      yesterday="2027-01-01"
    />
  )
const pick = async (label: string, option: string) => {
  await userEvent.click(screen.getByRole('combobox', { name: new RegExp(`${label}$`) }))
  await userEvent.click(screen.getByRole('option', { name: option }))
}
const period = (name: string) => screen.getByRole('link', { name })

describe('NaverAdsFilters', () => {
  it('기간 링크와 현재 값', () => {
    renderOverview()
    expect(period('최근 7일')).toHaveAttribute('href', overviewHref({ ...overview, period: last7 }))
    expect(period('최근 30일')).toHaveAttribute('aria-current', 'true')
    expect(period('최근 7일')).not.toHaveAttribute('aria-current')
  })

  it('같은 기간의 빠른 기간은 모두 현재 값', () => {
    const yesterday = makePeriod('2027-01-01', '2027-01-01', '2027-01-01')
    renderOverview({ period: yesterday, brand: null })
    expect(period('어제')).toHaveAttribute('aria-current', 'true')
    expect(period('이번 달')).toHaveAttribute('aria-current', 'true')
  })

  it('1일의 이번 달은 비활성', () => {
    renderOverview(overview, brands, quickPeriods(new Date('2027-01-01T03:00:00Z')), '2026-12-31')
    expect(screen.queryByRole('link', { name: '이번 달' })).toBeNull()
    expect(screen.getByText('이번 달')).toHaveAttribute('aria-disabled', 'true')
  })

  it('기간을 바꿔도 다른 필터는 유지하고 page 는 뺀다', () => {
    renderTerms({ adgroup: 'grp-1', q: '원피스', page: 3 })
    const href = period('최근 90일').getAttribute('href')
    expect(href).toBe(searchTermsHref({ period: last90, adgroup: 'grp-1', q: '원피스' }))
    expect(href).not.toContain('page=')
  })

  it('브랜드 선택과 전체', async () => {
    const { unmount } = renderOverview()
    await pick('브랜드', '크림드')
    expect(replace).toHaveBeenCalledWith('/d/naver-ads?brand=kreamd')
    unmount()
    renderOverview({ period: last30, brand: 'kreamd' })
    await pick('브랜드', '전체 브랜드')
    expect(replace).toHaveBeenLastCalledWith('/d/naver-ads')
  })

  it('접근 가능한 이름은 보이는 값을 포함한다', () => {
    renderTerms({ brand: 'kreamd' })
    expect(screen.getByRole('combobox', { name: '크림드 브랜드' })).toHaveTextContent('크림드')
    expect(screen.getByRole('combobox', { name: '전체 캠페인' })).toHaveTextContent('전체 캠페인')
  })

  it('브랜드를 바꾸면 캠페인·광고그룹을 지운다', async () => {
    renderTerms({ campaign: 'cmp-1', adgroup: 'grp-1', q: '원피스', page: 2 })
    await pick('브랜드', '크림드')
    expect(replace).toHaveBeenCalledWith(searchTermsHref({ brand: 'kreamd', q: '원피스' }))
  })

  it('목록에 없는 값은 빈 칸 대신 「목록에 없는 …」으로 보인다', () => {
    renderTerms({ brand: 'gone', campaign: 'cmp-gone', adgroup: 'grp-gone' })
    for (const label of ['브랜드', '캠페인', '광고그룹']) {
      expect(screen.getByRole('combobox', { name: new RegExp(`${label}$`) })).toHaveTextContent(
        `목록에 없는 ${label}`
      )
    }
  })

  it('필터를 바꾸면 page 를 초기화한다', async () => {
    renderTerms({ page: 3 })
    await pick('캠페인', '캠페인 하나')
    expect(replace).toHaveBeenCalledWith(searchTermsHref({ campaign: 'cmp-1' }))
  })

  it('캠페인을 바꾸면 맞지 않는 광고그룹을 지운다', async () => {
    renderTerms({ campaign: 'cmp-1', adgroup: 'grp-1' })
    await pick('캠페인', '캠페인 둘')
    expect(replace).toHaveBeenCalledWith(searchTermsHref({ campaign: 'cmp-2' }))
  })

  it('전체 캠페인으로 바꾸면 광고그룹은 남긴다', async () => {
    renderTerms({ campaign: 'cmp-1', adgroup: 'grp-1' })
    await pick('캠페인', '전체 캠페인')
    expect(replace).toHaveBeenCalledWith(searchTermsHref({ adgroup: 'grp-1' }))
  })

  it('광고그룹은 목록의 캠페인에 속한 것만, 캠페인을 고르면 그 캠페인 것만', async () => {
    const names = async () => {
      await userEvent.click(screen.getByRole('combobox', { name: /광고그룹$/ }))
      return screen.getAllByRole('option').map((o) => o.textContent)
    }
    const { unmount } = renderTerms()
    expect(await names()).toEqual(['전체 광고그룹', '그룹 하나', '그룹 둘'])
    unmount()
    renderTerms({ campaign: 'cmp-2' })
    expect(await names()).toEqual(['전체 광고그룹', '그룹 둘'])
  })

  it('검색은 Enter 또는 검색 버튼으로만', async () => {
    renderTerms({ page: 2 })
    const input = screen.getByRole('searchbox', { name: '검색어' })
    await userEvent.type(input, ' 원피스 ')
    expect(replace).not.toHaveBeenCalled()
    await userEvent.type(input, '{Enter}')
    expect(replace).toHaveBeenCalledTimes(1)
    expect(replace).toHaveBeenCalledWith(searchTermsHref({ q: '원피스' }))
    await userEvent.click(screen.getByRole('button', { name: '검색' }))
    expect(replace).toHaveBeenCalledTimes(2)
  })

  it('모바일은 Sheet 안에 컨트롤, 기간 링크는 바로 보인다', async () => {
    mobile = true
    renderTerms({ brand: 'kreamd', q: '원피스' })
    expect(period('최근 7일')).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: /브랜드$/ })).toBeNull()
    const trigger = screen.getByRole('button', { name: /필터/ })
    expect(trigger).toHaveTextContent('2')
    await userEvent.click(trigger)
    expect(screen.getByRole('combobox', { name: /브랜드$/ })).toBeInTheDocument()
  })

  it('브랜드가 1개면 숨긴다 — 개요 모바일은 필터 버튼도 없다', () => {
    const { unmount } = renderOverview(overview, brands.slice(0, 1))
    expect(screen.queryByRole('combobox', { name: /브랜드$/ })).toBeNull()
    unmount()
    mobile = true
    renderOverview(overview, brands.slice(0, 1))
    expect(screen.queryByRole('button', { name: /필터/ })).toBeNull()
  })
})
