import { render, screen } from '@testing-library/react'
import { resolveDeckContext } from '@/lib/api-helpers'
import { SCHEDULE_TEXT } from '@/components/naver-ads/status-line'
import { loadOverview } from '@/lib/naver-ads/view-data'
import { overviewHref, parseViewParams } from '@/lib/naver-ads/view-params'
import NaverAdsPage from '../page'

jest.mock('@/lib/api-helpers', () => ({ resolveDeckContext: jest.fn() }))
jest.mock('@/lib/naver-ads/view-data', () => ({ loadOverview: jest.fn() }))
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

const lastActive = { from: '2026-10-28', to: '2026-11-26', isDefault: false }
const load = (
  empty: string | null,
  unsyncedCampaigns = 0,
  over: { lastActive?: unknown; dataStart?: string } = {}
) =>
  jest.mocked(loadOverview).mockResolvedValue({
    view: {
      range: { from: '2026-12-01', to: '2026-12-30', days: 30 },
      brands: [],
      totals: null,
      unknownDates: [],
      zeroDates: [],
      unsyncedCampaigns,
      daily: [
        {
          date: '2026-12-30',
          state: 'OFF',
          cost: null,
          purchaseAmount: null,
          purchaseRoas: null,
        },
      ],
      dataStart: over.dataStart ?? null,
      campaigns: [],
      empty,
    },
    lastActive: over.lastActive ?? null,
    connection: { state: 'NO_CREDENTIAL' },
    status: {
      lastCollectedDate: '2026-12-30',
      missingRecent: [],
      backfill: null,
      retrying: 0,
      gaps: 0,
      lost: 0,
      termConvStarts: [],
    },
  } as never)
const show = async (sp: Record<string, string> = {}) =>
  render(await NaverAdsPage({ searchParams: Promise.resolve(sp) }))

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(resolveDeckContext).mockResolvedValue({ space: { id: 's1' } } as never)
  load('NO_ACTIVITY')
})

it('Space 는 컨텍스트에서만, 쿼리는 해석해서 넘긴다', async () => {
  const sp = { from: '2026-11-01', to: '2026-11-30', brand: 'ameaning' }
  await show({ ...sp, spaceId: 'other' })
  expect(resolveDeckContext).toHaveBeenCalledWith('naver-ads')
  // 해석과 조회가 같은 now 를 쓴다
  const now = jest.mocked(loadOverview).mock.calls[0][2]
  expect(loadOverview).toHaveBeenCalledWith('s1', parseViewParams(sp, now), now)
})

it('컨텍스트 오류면 /my-deck', async () => {
  jest.mocked(resolveDeckContext).mockResolvedValue({ error: { status: 403 } } as never)
  await expect(show()).rejects.toThrow('redirect:/my-deck')
  expect(loadOverview).not.toHaveBeenCalled()
})

it('빈 상태: 상태 줄은 남고 표·지표는 없다', async () => {
  await show()
  expect(screen.getByRole('heading', { level: 1, name: '개요' })).toBeInTheDocument()
  expect(screen.getByText('이 기간에는 광고 노출이 없었습니다')).toBeInTheDocument()
  expect(screen.getByText('마지막 수집 12월 30일')).toBeInTheDocument()
  expect(screen.queryByRole('table')).toBeNull()
  expect(screen.queryByText('광고비')).toBeNull()
  expect(screen.queryByText(/화면은 준비 중입니다/)).toBeNull()
})

it('NO_SPEND 는 지표 줄·추이를 남기고 표만 바꾼다', async () => {
  load('NO_SPEND')
  await show()
  expect(screen.getByText('광고비')).toBeInTheDocument()
  expect(screen.getByRole('img')).toBeInTheDocument()
  expect(screen.getByText('이 기간에는 광고비와 구매가 없었습니다')).toBeInTheDocument()
  expect(screen.queryByRole('table')).toBeNull()
})

it('NOT_COLLECTED + 미동기화 캠페인', async () => {
  load('NOT_COLLECTED', 1)
  await show()
  expect(screen.getByText('이 기간은 아직 수집되지 않았습니다')).toBeInTheDocument()
  expect(
    screen.getByText('캠페인 정보가 아직 없는 캠페인 1개(다음 수집 때 반영)')
  ).toBeInTheDocument()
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
  const page = await jest.mocked(loadOverview)('s1', {} as never, new Date())
  jest.mocked(loadOverview).mockResolvedValue({
    ...page,
    connection: { state, accounts: 1, shoppingCampaigns: 0, verifiedDate: '2027-01-02' },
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

it('첫 수집 전 NO_MATCH 는 상태 줄에 일정 한 번', async () => {
  await pending('NO_MATCH', 'OK')
  expect(screen.getAllByText(SCHEDULE_TEXT)).toHaveLength(1)
  expect(screen.getByText(SCHEDULE_TEXT).closest('.border-dashed')).toBeNull()
})

it.each(['FAILED', 'NO_CREDENTIAL'])('%s 면 어디에도 일정 문구가 없다', async (state) => {
  for (const empty of [null, 'NO_ACCOUNT', 'NOT_COLLECTED']) {
    await pending(empty, state)
    expect(screen.queryByText(SCHEDULE_TEXT)).toBeNull()
  }
})

it('마지막 광고 기간 링크는 필터를 유지한다', async () => {
  load('NO_ACTIVITY', 0, { lastActive })
  await show({ brand: 'ameaning' })
  const now = jest.mocked(loadOverview).mock.calls[0][2]
  expect(screen.getByRole('link', { name: /마지막 광고 기간 보기/ })).toHaveAttribute(
    'href',
    overviewHref({ ...parseViewParams({ brand: 'ameaning' }, now), period: lastActive })
  )
})

it('BEFORE_START 는 보관 시작일을 알린다', async () => {
  load('BEFORE_START', 0, { dataStart: '2026-07-05' })
  await show()
  expect(screen.getByText('광고 성과는 7월 5일부터 있습니다')).toBeInTheDocument()
})
