import { act, fireEvent, render, screen } from '@testing-library/react'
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
const custom = (from: string, to: string) => makePeriod(from, to, '2027-01-01')
const dateInput = (name: string) => screen.getByLabelText<HTMLInputElement>(name)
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

  it('모바일은 빠른 기간 Select 와 날짜 칸이 바로 보이고, 나머지는 Sheet 안', async () => {
    mobile = true
    renderTerms({ brand: 'kreamd', q: '원피스' })
    expect(screen.queryByRole('link', { name: '최근 7일' })).toBeNull()
    expect(dateInput('시작일')).toBeInTheDocument()
    expect(dateInput('종료일')).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: /브랜드$/ })).toBeNull()
    const trigger = screen.getByRole('button', { name: /필터/ })
    expect(trigger).toHaveTextContent('2')
    await userEvent.click(trigger)
    expect(screen.getByRole('combobox', { name: /브랜드$/ })).toBeInTheDocument()
  })

  it('모바일 빠른 기간: 6개, 고르면 이동', async () => {
    mobile = true
    renderOverview()
    const select = screen.getByRole('combobox', { name: '최근 30일 기간' })
    expect(select).toHaveTextContent('최근 30일')
    await userEvent.click(select)
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(
      quick.map((q) => q.label)
    )
    await userEvent.click(screen.getByRole('option', { name: '최근 7일' }))
    expect(replace).toHaveBeenCalledWith(overviewHref({ ...overview, period: last7 }))
  })

  it('모바일: 맞는 빠른 기간이 없으면 직접 선택', async () => {
    mobile = true
    renderOverview({ period: custom('2026-11-10', '2026-11-30'), brand: null })
    await userEvent.click(screen.getByRole('combobox', { name: '직접 선택 기간' }))
    expect(screen.getAllByRole('option')).toHaveLength(7)
  })

  it('모바일: 1일의 이번 달은 비활성', async () => {
    mobile = true
    renderOverview(overview, brands, quickPeriods(new Date('2027-01-01T03:00:00Z')), '2026-12-31')
    await userEvent.click(screen.getByRole('combobox', { name: /기간$/ }))
    expect(screen.getByRole('option', { name: '이번 달' })).toHaveAttribute('aria-disabled', 'true')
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

describe('NaverAdsFilters 날짜 입력', () => {
  const custom1130 = custom('2026-11-10', '2026-11-30')
  const change = (name: string, value: string) =>
    fireEvent.change(dateInput(name), { target: { value } })
  const key = (name: string, k = '2') => fireEvent.keyDown(dateInput(name), { key: k })
  const blur = (name: string) => fireEvent.blur(dateInput(name))
  const to = (from: string, end: string) =>
    overviewHref({ brand: null, period: makePeriod(from, end, '2027-01-01') })

  it('값·max·min', () => {
    renderOverview()
    expect(dateInput('시작일')).toHaveValue('2026-12-03')
    expect(dateInput('시작일')).toHaveAttribute('max', '2027-01-01')
    expect(dateInput('종료일')).toHaveValue('2027-01-01')
    expect(dateInput('종료일')).toHaveAttribute('max', '2027-01-01')
    expect(dateInput('종료일')).toHaveAttribute('min', '2026-12-03')
  })

  it('달력에서 고르면 바로 한 번 이동', () => {
    renderOverview()
    change('시작일', '2026-12-20')
    blur('시작일')
    expect(replace).toHaveBeenCalledTimes(1)
    expect(replace).toHaveBeenCalledWith(to('2026-12-20', '2027-01-01'))
  })

  it('검색어 성과는 page 를 빼고 q 를 남긴다', () => {
    renderTerms({ q: '원피스', page: 3 })
    change('시작일', '2026-12-20')
    expect(replace).toHaveBeenCalledWith(
      searchTermsHref({ q: '원피스', period: custom('2026-12-20', '2027-01-01') })
    )
  })

  it.each(['2', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown'])(
    '키 %s 로 편집 중에는 blur 에서 확정',
    (k) => {
      renderOverview({ period: custom1130, brand: null })
      key('종료일', k)
      change('종료일', '2026-11-02')
      expect(replace).not.toHaveBeenCalled()
      change('종료일', '2026-11-26')
      blur('종료일')
      expect(replace).toHaveBeenCalledTimes(1)
      expect(replace).toHaveBeenCalledWith(to('2026-11-10', '2026-11-26'))
    }
  )

  it('Enter 는 blur 처럼 확정', () => {
    renderOverview()
    key('시작일')
    change('시작일', '2026-12-20')
    key('시작일', 'Enter')
    blur('시작일')
    expect(replace).toHaveBeenCalledTimes(1)
    expect(replace).toHaveBeenCalledWith(to('2026-12-20', '2027-01-01'))
  })

  it.each(['0002-12-03', ''])('확정한 값이 %p 면 적용된 날짜로 돌아온다', (value) => {
    renderOverview()
    key('종료일')
    change('종료일', value)
    blur('종료일')
    expect(replace).not.toHaveBeenCalled()
    expect(dateInput('종료일')).toHaveValue('2027-01-01')
  })

  it('어제로 줄였더니 같으면 이동 없이 되돌린다', () => {
    renderOverview()
    key('종료일')
    change('종료일', '2027-03-01')
    blur('종료일')
    expect(replace).not.toHaveBeenCalled()
    expect(dateInput('종료일')).toHaveValue('2027-01-01')
  })

  it('서버 응답 전 두 번째 편집은 앞 변경을 유지한다', () => {
    renderOverview()
    change('시작일', '2026-12-10')
    change('종료일', '2026-12-20')
    expect(replace).toHaveBeenCalledTimes(2)
    expect(replace).toHaveBeenLastCalledWith(to('2026-12-10', '2026-12-20'))
  })

  it('어제로 줄인 값은 응답 전에도 칸에 바로 보인다', () => {
    renderOverview({ period: custom1130, brand: null })
    key('종료일')
    change('종료일', '2027-03-01')
    blur('종료일')
    expect(dateInput('종료일')).toHaveValue('2027-01-01')
    expect(replace).toHaveBeenCalledWith(to('2026-11-10', '2027-01-01'))
  })

  it('서버 응답 전에 다른 필터를 바꿔도 날짜 변경은 남는다', async () => {
    renderTerms({ q: '원피스' })
    change('시작일', '2026-12-20')
    await userEvent.click(screen.getByRole('button', { name: '검색' }))
    expect(replace).toHaveBeenLastCalledWith(
      searchTermsHref({ q: '원피스', period: custom('2026-12-20', '2027-01-01') })
    )
  })

  const view = (p: ViewParams['period']) => (
    <NaverAdsFilters
      screen="overview"
      params={{ period: p, brand: null }}
      brands={brands}
      quick={quick}
      yesterday="2027-01-01"
    />
  )

  it('새 period 가 내려오면 같은 입력칸의 값과 min 이 바뀐다', () => {
    const { rerender } = render(view(last30))
    const [from, end] = [dateInput('시작일'), dateInput('종료일')]
    rerender(view(custom1130))
    expect(dateInput('시작일')).toBe(from)
    expect(dateInput('종료일')).toBe(end)
    expect(from).toHaveValue('2026-11-10')
    expect(end).toHaveValue('2026-11-30')
    expect(end).toHaveAttribute('min', '2026-11-10')
  })

  it('적용 안 된 값은 같은 날짜의 period 가 다시 내려와도 되돌린다', () => {
    const { rerender } = render(view(last30))
    change('시작일', '2026-12-20')
    rerender(view({ ...last30 }))
    expect(dateInput('시작일')).toHaveValue('2026-12-03')
    expect(dateInput('종료일')).toHaveAttribute('min', '2026-12-03')
  })

  it('확정하면 반대쪽 값과 종료일 min 이 응답 전에 맞춰진다', () => {
    renderOverview()
    change('시작일', '2026-12-10')
    expect(dateInput('종료일')).toHaveAttribute('min', '2026-12-10')
    change('종료일', '2026-11-01')
    expect(dateInput('시작일')).toHaveValue('2026-11-01')
    expect(dateInput('종료일')).toHaveAttribute('min', '2026-11-01')
  })

  it('모바일은 change 로는 이동하지 않고 blur 에서 확정한다', () => {
    mobile = true
    renderOverview()
    change('시작일', '2026-11-20')
    change('시작일', '2026-12-20')
    expect(replace).not.toHaveBeenCalled()
    blur('시작일')
    expect(replace).toHaveBeenCalledTimes(1)
    expect(replace).toHaveBeenCalledWith(to('2026-12-20', '2027-01-01'))
  })

  it('고르는 중인 칸은 늦게 온 응답이 덮지 않는다', () => {
    mobile = true
    const { rerender } = render(view(last30))
    act(() => dateInput('종료일').focus())
    change('종료일', '2026-12-20')
    rerender(view(custom('2026-12-10', '2027-01-01')))
    expect(dateInput('시작일')).toHaveValue('2026-12-10')
    expect(dateInput('종료일')).toHaveValue('2026-12-20')
    act(() => dateInput('종료일').blur())
    expect(replace).toHaveBeenCalledWith(to('2026-12-10', '2026-12-20'))
  })

  it('period 가 새로 내려오면 그 값을 기준으로 한다', () => {
    const { rerender } = render(view(last30))
    change('시작일', '2026-12-10')
    rerender(view(custom1130))
    change('종료일', '2026-11-26')
    expect(replace).toHaveBeenLastCalledWith(to('2026-11-10', '2026-11-26'))
  })
})
