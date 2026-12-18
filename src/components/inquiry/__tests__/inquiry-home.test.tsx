import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { InquiryHome } from '../inquiry-home'
import {
  INQUIRY_FORM_NEW_PATH,
  INQUIRY_HOME_PATH,
  INQUIRY_INBOX_PATH,
  getInquiryConversationPath,
} from '@/lib/deck-routes'

let mockSearch = ''
jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace: jest.fn() }),
  usePathname: () => '/d/inquiry/home',
  useSearchParams: () => new URLSearchParams(mockSearch),
}))
jest.mock('../inquiry-daily-chart', () => ({
  InquiryDailyChart: () => <div data-testid="chart" role="img" aria-label="최근 30일 접수 0건" />,
}))

const NOW = new Date('2026-12-18T12:00:00.000Z').getTime()
const hoursAgo = (h: number) => new Date(NOW - h * 3600e3).toISOString()

const base = {
  hasAny: true,
  counts: { needsReply: 4, draftReady: 2, onHold: 1, spam: 3, open: 7, over24h: 1, today: 5 },
  oldest: [
    {
      id: 'a1',
      status: 'NEEDS_REPLY',
      summary: '견적 문의',
      name: '홍길동',
      createdAt: hoursAgo(26),
    },
    { id: 'a2', status: 'DRAFT_READY', summary: '배송 문의', name: null, createdAt: hoursAgo(2) },
  ],
  last30: { received: 42, replied: 38, medianFirstReplyMs: 3 * 3600e3, daily: [] },
  topCategories: [{ key: 'k1', label: '배송', count: 9 }],
  knowledgeGaps: 3 as number | null,
}

let overview: unknown
let overviewStatus = 200
let brands: { id: string; name: string }[] = []
beforeEach(() => {
  mockSearch = ''
  overview = base
  overviewStatus = 200
  brands = []
  jest.spyOn(Date, 'now').mockReturnValue(NOW)
  global.fetch = jest.fn().mockImplementation(async (url: string) => ({
    ok: url.includes('/overview') ? overviewStatus === 200 : true,
    json: async () => (url.includes('/brands') ? { brands } : overview),
  }))
})

const href = (name: RegExp) => screen.getByRole('link', { name }).getAttribute('href')

describe('InquiryHome', () => {
  it('제목과 칩 링크', async () => {
    render(<InquiryHome canAdmin />)
    expect(await screen.findByText('처리할 문의 7건')).toBeInTheDocument()
    expect(href(/^답장 필요 4$/)).toBe(`${INQUIRY_INBOX_PATH}?status=NEEDS_REPLY`)
    expect(href(/24시간 넘게 대기/)).toBe(`${INQUIRY_INBOX_PATH}?status=OPEN`)
    expect(href(/오늘 접수/)).toBe(`${INQUIRY_INBOX_PATH}?status=ALL`)
  })

  it('대기 목록', async () => {
    render(<InquiryHome canAdmin />)
    await screen.findByText('처리할 문의 7건')
    expect(screen.getAllByText('24시간 넘음')).toHaveLength(1)
    expect(screen.getByRole('link', { name: /견적 문의/ }).getAttribute('href')).toBe(
      getInquiryConversationPath('a1', INQUIRY_HOME_PATH)
    )
    expect(href(/문의함에서 모두 보기/)).toBe(`${INQUIRY_INBOX_PATH}?status=OPEN`)
  })

  it('대기 목록 비면 문구', async () => {
    overview = { ...base, oldest: [] }
    render(<InquiryHome canAdmin />)
    expect(await screen.findByText('지금 처리할 문의가 없어요')).toBeInTheDocument()
  })

  it('분류 행 링크', async () => {
    render(<InquiryHome canAdmin />)
    await screen.findByText('처리할 문의 7건')
    expect(href(/배송\s*9/)).toBe(`${INQUIRY_INBOX_PATH}?status=ALL&category=k1`)
  })

  it('접수 없음: ADMIN 은 폼 만들기 링크', async () => {
    overview = { ...base, hasAny: false }
    render(<InquiryHome canAdmin />)
    expect(await screen.findByText('아직 접수된 문의가 없어요')).toBeInTheDocument()
    expect(href(/문의 폼 만들기/)).toBe(INQUIRY_FORM_NEW_PATH)
  })

  it('접수 없음: MEMBER 는 링크 없음', async () => {
    overview = { ...base, hasAny: false }
    render(<InquiryHome canAdmin={false} />)
    await screen.findByText('아직 접수된 문의가 없어요')
    expect(screen.queryByRole('link', { name: /문의 폼 만들기/ })).toBeNull()
  })

  it('hasAny 이고 수가 모두 0 이면 빈 페이지 문구 없음', async () => {
    overview = {
      ...base,
      counts: { needsReply: 0, draftReady: 0, onHold: 0, spam: 0, open: 0, over24h: 0, today: 0 },
      oldest: [],
      topCategories: [],
    }
    render(<InquiryHome canAdmin />)
    await screen.findByText('처리할 문의 0건')
    expect(screen.queryByText('아직 접수된 문의가 없어요')).toBeNull()
  })

  it('오류 시 다시 불러오기', async () => {
    overviewStatus = 500
    render(<InquiryHome canAdmin />)
    fireEvent.click(await screen.findByRole('button', { name: '다시 불러오기' }))
    await waitFor(() =>
      expect(
        (global.fetch as jest.Mock).mock.calls.filter((c) => String(c[0]).includes('/overview'))
      ).toHaveLength(2)
    )
  })

  it('응대 지식 줄', async () => {
    overview = { ...base, knowledgeGaps: null }
    const { unmount } = render(<InquiryHome canAdmin />)
    await screen.findByText('처리할 문의 7건')
    expect(screen.queryByText(/응대 지식/)).toBeNull()
    unmount()
    overview = base
    render(<InquiryHome canAdmin />)
    expect(await screen.findByText(/응대 지식이 부족/)).toBeInTheDocument()
  })

  it('브랜드 Select 는 2개 이상일 때만', async () => {
    brands = [{ id: 'b1', name: '미닝랩' }]
    const { unmount } = render(<InquiryHome canAdmin />)
    await screen.findByText('처리할 문의 7건')
    expect(screen.queryByRole('combobox', { name: '브랜드' })).toBeNull()
    unmount()
    brands = [
      { id: 'b1', name: '미닝랩' },
      { id: 'b2', name: '피크' },
    ]
    render(<InquiryHome canAdmin />)
    expect(await screen.findByRole('combobox', { name: '브랜드' })).toBeInTheDocument()
  })

  it('브랜드 선택 시 지식 줄에 전체 브랜드 기준 문구가 없다', async () => {
    mockSearch = 'brandId=b1'
    render(<InquiryHome canAdmin />)
    await screen.findByText(/응대 지식이 부족한 질문/)
    expect(screen.queryByText(/전체 브랜드 기준/)).toBeNull()
  })

  it('로딩 중 스켈레톤, 로딩 끝나면 차트 이미지 역할', async () => {
    const { container } = render(<InquiryHome canAdmin />)
    expect(container.querySelector('.animate-pulse')).not.toBeNull()
    await screen.findByText('처리할 문의 7건')
    expect(container.querySelector('.animate-pulse')).toBeNull()
    expect(screen.getByRole('img')).toHaveAttribute(
      'aria-label',
      expect.stringContaining('최근 30일')
    )
  })

  it('MEMBER(knowledgeGaps null)는 응대 지식 보기 링크 없음', async () => {
    overview = { ...base, knowledgeGaps: null }
    render(<InquiryHome canAdmin={false} />)
    await screen.findByText('처리할 문의 7건')
    expect(screen.queryByRole('link', { name: '응대 지식 보기' })).toBeNull()
  })

  it('브랜드 A→B 전환: 늦게 온 A 응답을 무시한다', async () => {
    mockSearch = 'brandId=A'
    const resolvers: Record<string, (v: unknown) => void> = {}
    global.fetch = jest.fn().mockImplementation((url: string) => {
      if (url.includes('/brands'))
        return Promise.resolve({ ok: true, json: async () => ({ brands: [] }) })
      const id = url.includes('brandId=A') ? 'A' : 'B'
      return new Promise((res) => {
        resolvers[id] = (counts) => res({ ok: true, json: async () => ({ ...base, counts }) })
      })
    })
    const { rerender } = render(<InquiryHome canAdmin />)
    mockSearch = 'brandId=B'
    rerender(<InquiryHome canAdmin />)
    await waitFor(() => expect(resolvers.B).toBeDefined())
    resolvers.B({ ...base.counts, open: 8 })
    await screen.findByText('처리할 문의 8건')
    resolvers.A({ ...base.counts, open: 99 })
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.getByText('처리할 문의 8건')).toBeInTheDocument()
  })
})
