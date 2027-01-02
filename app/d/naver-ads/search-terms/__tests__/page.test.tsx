import { render, screen } from '@testing-library/react'
import { resolveDeckContext } from '@/lib/api-helpers'
import { SCHEDULE_TEXT } from '@/components/naver-ads/status-line'
import { loadSearchTerms } from '@/lib/naver-ads/view-data'
import { parseSearchTermParams, searchTermsHref } from '@/lib/naver-ads/view-params'
import SearchTermsPage from '../page'

jest.mock('@/lib/api-helpers', () => ({ resolveDeckContext: jest.fn() }))
jest.mock('@/lib/naver-ads/view-data', () => ({ loadSearchTerms: jest.fn() }))
jest.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`)
  },
  useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
}))

beforeAll(() => {
  window.matchMedia = jest.fn(() => ({
    matches: false,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  })) as unknown as typeof window.matchMedia
})

const load = (empty: string | null, over: Record<string, unknown> = {}) =>
  jest.mocked(loadSearchTerms).mockResolvedValue({
    view: {
      range: { from: '2026-12-02', to: '2026-12-31', days: 30 },
      unsyncedCampaigns: 0,
      basis: {
        completeDays: 30,
        totalDays: 30,
        unknownDates: [],
        beforeDates: [],
        zeroDays: 0,
        starts: [],
      },
      rows: [],
      total: 0,
      page: 1,
      pageCount: 1,
      empty,
      dataStart: null,
      ...over,
    },
    lastActive: null,
    connection: { state: 'NO_CREDENTIAL' },
    status: {
      lastCollectedDate: '2026-12-31',
      missingRecent: [],
      backfill: null,
      retrying: 0,
      gaps: 0,
      lost: 0,
      termConvStarts: [],
    },
    brands: [],
    campaigns: [],
    adgroups: [],
  } as never)
const show = async (sp: Record<string, string> = {}) =>
  render(await SearchTermsPage({ searchParams: Promise.resolve(sp) }))

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(resolveDeckContext).mockResolvedValue({ space: { id: 's1' } } as never)
  load('NO_MATCH')
})

it('Space 는 컨텍스트에서만, 쿼리는 해석해서 넘긴다', async () => {
  const sp = {
    from: '2026-11-01',
    to: '2026-11-30',
    campaign: 'cmp-1',
    q: '원피스',
    sort: 'clicks:asc',
    page: '2',
  }
  await show({ ...sp, spaceId: 'other' })
  expect(resolveDeckContext).toHaveBeenCalledWith('naver-ads')
  // 해석과 조회가 같은 now 를 쓴다
  const now = jest.mocked(loadSearchTerms).mock.calls[0][2]
  expect(loadSearchTerms).toHaveBeenCalledWith('s1', parseSearchTermParams(sp, now), now)
})

it('컨텍스트 오류면 /my-deck', async () => {
  jest.mocked(resolveDeckContext).mockResolvedValue({ error: { status: 403 } } as never)
  await expect(show()).rejects.toThrow('redirect:/my-deck')
  expect(loadSearchTerms).not.toHaveBeenCalled()
})

it('NO_MATCH: 안내와 필터 지우기', async () => {
  await show({ from: '2026-11-01', to: '2026-11-30', q: '원피스' })
  expect(screen.getByRole('heading', { level: 1, name: '검색어 성과' })).toBeInTheDocument()
  expect(screen.getByText('조건에 맞는 검색어가 없습니다')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: '필터 지우기' })).toHaveAttribute(
    'href',
    searchTermsHref({ period: { from: '2026-11-01', to: '2026-11-30', isDefault: false } })
  )
  expect(screen.queryByRole('table')).toBeNull()
})

it('NOT_COLLECTED + 미동기화 캠페인', async () => {
  load('NOT_COLLECTED', { unsyncedCampaigns: 1 })
  await show()
  expect(screen.getByText('이 기간은 아직 수집되지 않았습니다')).toBeInTheDocument()
  expect(
    screen.getByText('캠페인 정보가 아직 없는 캠페인 1개(다음 수집 때 반영)')
  ).toBeInTheDocument()
})

it('행이 있으면 표·검색어 수·페이지 링크(필터·정렬 유지)', async () => {
  load(null, {
    rows: [
      {
        searchTerm: '선크림',
        impressions: 1,
        clicks: 1,
        cost: 1,
        purchaseCount: 0,
        purchaseAmount: 0,
        purchaseDirect: 0,
        purchaseIndirect: 0,
        allConvAmount: 0,
        purchaseRoas: 0,
        allRoas: 0,
        cpc: 1,
        ctr: 1,
        cvr: 0,
        adgroupCount: 1,
        adgroupName: '그룹',
        partial: false,
        unknownDays: 0,
      },
    ],
    total: 101,
    page: 2,
    pageCount: 3,
  })
  await show({ q: '선', sort: 'clicks', page: '2' })
  expect(screen.getByRole('table')).toBeInTheDocument()
  expect(screen.getByText('검색어 101개')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: '이전 페이지' })).toHaveAttribute(
    'href',
    searchTermsHref({ q: '선', sort: 'clicks' })
  )
  expect(screen.getByRole('link', { name: '다음 페이지' })).toHaveAttribute(
    'href',
    searchTermsHref({ q: '선', sort: 'clicks', page: 3 })
  )
})

it('연결 배지를 보이고 빈 상태에도 연결 상태를 넘긴다', async () => {
  load('NO_ACCOUNT')
  await show()
  // 상태 줄 배지에만(빈 상태는 제목만)
  expect(screen.getAllByText('API 키 미연결 — 설정에서 네이버 검색광고를 연결하세요')).toHaveLength(
    1
  )
})

// 첫 수집 전 + 채우는 중
const pending = async (empty: string | null, state: string) => {
  load(empty)
  const page = await jest.mocked(loadSearchTerms)('s1', {} as never, new Date())
  jest.mocked(loadSearchTerms).mockResolvedValue({
    ...page,
    connection: { state },
    status: { ...page.status, lastCollectedDate: null, backfill: { done: 0, total: 3 } },
  } as never)
  await show()
}

it.each(['NO_ACCOUNT', 'NOT_COLLECTED'])('%s: 일정 문구는 빈 상태에 한 번만', async (empty) => {
  await pending(empty, 'CHECKING')
  expect(screen.getAllByText(SCHEDULE_TEXT)).toHaveLength(1)
  // 상태 줄(space-y-2)이 아니라 빈 상태(border-dashed) 안
  expect(screen.getByText(SCHEDULE_TEXT).closest('.border-dashed')).not.toBeNull()
})

it('빈 상태가 없고 채우는 중이면 상태 줄에 일정', async () => {
  await pending(null, 'CHECKING')
  expect(screen.getAllByText(SCHEDULE_TEXT)).toHaveLength(1)
  expect(screen.getByText(SCHEDULE_TEXT).closest('.border-dashed')).toBeNull()
})

it.each(['FAILED', 'NO_CREDENTIAL'])('%s 면 어디에도 일정 문구가 없다', async (state) => {
  for (const empty of [null, 'NO_ACCOUNT', 'NOT_COLLECTED']) {
    await pending(empty, state)
    expect(screen.queryByText(SCHEDULE_TEXT)).toBeNull()
  }
})

it('마지막 광고 기간 링크는 필터·정렬을 유지하고 1쪽으로', async () => {
  load('NO_ACTIVITY')
  const lastActive = { from: '2026-10-28', to: '2026-11-26', isDefault: false }
  const page = await jest.mocked(loadSearchTerms)('s1', {} as never, new Date())
  jest.mocked(loadSearchTerms).mockResolvedValue({ ...page, lastActive })
  jest.mocked(loadSearchTerms).mockClear()
  const sp = { brand: 'ameaning', campaign: 'cmp-1', sort: 'clicks:asc', page: '3' }
  await show(sp)
  const now = jest.mocked(loadSearchTerms).mock.calls[0][2]
  expect(screen.getByRole('link', { name: /마지막 광고 기간 보기/ })).toHaveAttribute(
    'href',
    searchTermsHref({ ...parseSearchTermParams(sp, now), period: lastActive, page: 1 })
  )
})

it('BEFORE_START 는 보관 시작일을 알린다', async () => {
  const dates = ['2026-12-02']
  load('BEFORE_START', {
    dataStart: '2026-11-18',
    basis: {
      completeDays: 0,
      totalDays: 1,
      unknownDates: [],
      beforeDates: dates,
      zeroDays: 0,
      starts: [{ customerId: '1', start: '2026-11-18' }],
    },
  })
  await show()
  expect(
    screen.getByText('검색어별 구매는 11월 18일부터 볼 수 있습니다(네이버 보관 45일)')
  ).toBeInTheDocument()
  // 표 위 보관 안내와 겹치지 않는다
  expect(screen.queryByText(/보관 시작 전/)).toBeNull()
})
