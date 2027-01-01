import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { CollectionStatus } from '@/lib/naver-ads/coverage'
import { CONV_METHOD_HELP } from '@/lib/naver-ads/format'
import { AmountSplit } from '../amount-split'
import { ConvHelp } from '../conv-help'
import { EmptyState } from '../empty-state'
import { PartialMark } from '../partial-mark'
import { StatusLine, UnsyncedNotice } from '../status-line'

const base: CollectionStatus = {
  lastCollectedDate: '2027-01-01',
  missingRecent: [],
  backfill: null,
  retrying: 0,
  gaps: 0,
  lost: 0,
  termConvStarts: [],
}
const line = (over: Partial<CollectionStatus> = {}) =>
  render(<StatusLine status={{ ...base, ...over }} />)

describe('StatusLine', () => {
  it('정상: 마지막 수집만 emerald, 누락·채우기 배지 없음', () => {
    line()
    expect(screen.getByText('마지막 수집 1월 1일').className).toContain('emerald')
    expect(screen.queryByText(/누락|채우는 중|재시도/)).toBeNull()
  })

  it('수집 전', () => {
    line({ lastCollectedDate: null })
    expect(screen.getByText('아직 수집 전')).toBeInTheDocument()
  })

  it('누락: amber + 날짜 title', () => {
    line({ missingRecent: ['2026-12-30', '2026-12-31'] })
    const badge = screen.getByText('누락 2일')
    expect(badge.className).toContain('amber')
    expect(badge).toHaveAttribute('title', '12월 30일, 12월 31일')
  })

  it('채우기 blue, 오래된 실패 amber', () => {
    line({ backfill: { done: 40, total: 100 }, retrying: 1 })
    expect(screen.getByText('지난 데이터 채우는 중 40/100').className).toContain('blue')
    expect(screen.getByText('수집 실패 1일 재시도 중').className).toContain('amber')
  })

  it('영구 누락·무일지 공백은 red 로 따로 나온다', () => {
    line({ lost: 3, gaps: 3 })
    const lost = screen.getByText('영구 누락 3일')
    expect(lost.className).toContain('red')
    expect(lost).toHaveAttribute('title', '네이버 보관 기간이 지나 다시 받을 수 없습니다')
    expect(screen.getByText('수집 누락 3일(자동 복구 안 됨)').className).toContain('red')
  })

  it('검색어 전환 보관 안내', () => {
    const { unmount } = line({ termConvStarts: [{ customerId: 'A', start: '2026-11-17' }] })
    expect(screen.getByText('검색어별 구매는 11월 17일부터(네이버 보관 45일)')).toBeInTheDocument()
    unmount()
    const two = line({
      termConvStarts: [
        { customerId: 'A', start: '2026-11-17' },
        { customerId: 'B', start: '2026-11-18' },
      ],
    })
    expect(
      screen.getByText('검색어별 구매는 A 11월 17일 · B 11월 18일부터(네이버 보관 45일)')
    ).toBeInTheDocument()
    two.unmount()
    line()
    expect(screen.getByText('검색어별 구매는 아직 없음(네이버 보관 45일)')).toBeInTheDocument()
  })
})

describe('UnsyncedNotice', () => {
  it('미동기화 캠페인 수를 알리고 0이면 아무것도 안 그린다', () => {
    const { rerender, container } = render(<UnsyncedNotice campaigns={1} />)
    expect(
      screen.getByText('캠페인 정보가 아직 없는 캠페인 1개(다음 수집 때 반영)')
    ).toBeInTheDocument()
    rerender(<UnsyncedNotice campaigns={0} />)
    expect(container).toBeEmptyDOMElement()
  })
})

describe('AmountSplit', () => {
  it('합산 + 직접·간접', () => {
    render(<AmountSplit amount={1021000} direct={802000} indirect={219000} />)
    expect(screen.getByText('1,021,000원')).toBeInTheDocument()
    expect(screen.getByText('직접 802,000 · 간접 219,000')).toBeInTheDocument()
  })

  it('없음이면 — 만', () => {
    const { container } = render(<AmountSplit amount={null} direct={null} indirect={null} />)
    expect(container).toHaveTextContent(/^—$/)
  })

  it('실제 0은 0원', () => {
    render(<AmountSplit amount={0} direct={0} indirect={0} />)
    expect(screen.getByText('0원')).toBeInTheDocument()
    expect(screen.getByText('직접 0 · 간접 0')).toBeInTheDocument()
  })
})

describe('Popover 조각', () => {
  it('ⓘ 를 누르면 직접·간접 정의가 보이고 클릭이 부모로 새지 않는다', async () => {
    const parent = jest.fn()
    render(
      <div onClick={parent}>
        <ConvHelp />
      </div>
    )
    await userEvent.click(screen.getByRole('button', { name: '직접·간접 전환 설명' }))
    expect(screen.getByText(CONV_METHOD_HELP.direct)).toBeInTheDocument()
    await userEvent.click(screen.getByText(CONV_METHOD_HELP.indirect))
    expect(parent).not.toHaveBeenCalled()
  })

  it('⚠ 를 누르면 빠진 날 수가 보이고 클릭이 부모로 새지 않는다', async () => {
    const parent = jest.fn()
    render(
      <div onClick={parent}>
        <PartialMark days={3} />
      </div>
    )
    await userEvent.click(screen.getByRole('button', { name: '수집되지 않아 빠진 날 3일' }))
    await userEvent.click(screen.getByText('수집 안 된 3일이 빠져 있습니다'))
    expect(parent).not.toHaveBeenCalled()
  })
})

describe('EmptyState', () => {
  it.each([
    ['NO_ACCOUNT', '아직 수집된 광고 데이터가 없습니다'],
    ['NOT_COLLECTED', '이 기간은 아직 수집되지 않았습니다'],
    ['NO_ACTIVITY', '이 기간에는 광고 노출이 없었습니다'],
    ['NO_SPEND', '이 기간에는 광고비와 구매가 없었습니다'],
  ] as const)('%s 제목', (reason, title) => {
    render(<EmptyState screen="overview" reason={reason} />)
    expect(screen.getByText(title)).toBeInTheDocument()
    expect(screen.queryByRole('link')).toBeNull()
  })

  it.each([
    ['overview', '조건에 맞는 광고 데이터가 없습니다', '필터를 바꿔 보세요'],
    ['searchTerms', '조건에 맞는 검색어가 없습니다', '검색어나 필터를 바꿔 보세요'],
  ] as const)('NO_MATCH 문구는 화면별(%s)', (screenName, title, description) => {
    render(<EmptyState screen={screenName} reason="NO_MATCH" />)
    expect(screen.getByText(title)).toBeInTheDocument()
    expect(screen.getByText(description)).toBeInTheDocument()
  })

  it('NO_MATCH 는 필터 지우기 링크', () => {
    render(
      <EmptyState screen="searchTerms" reason="NO_MATCH" clearHref="/clear" widerHref="/wider" />
    )
    expect(screen.getByRole('link', { name: '필터 지우기' })).toHaveAttribute('href', '/clear')
    expect(screen.queryByRole('link', { name: '90일로 보기' })).toBeNull()
  })

  it.each(['NO_ACTIVITY', 'NO_SPEND'] as const)('%s 는 widerHref 가 있으면 90일 링크', (reason) => {
    render(<EmptyState screen="overview" reason={reason} widerHref="/wider" />)
    expect(screen.getByRole('link', { name: '90일로 보기' })).toHaveAttribute('href', '/wider')
  })

  it('NOT_COLLECTED 설명은 상태 줄과 같은 값', () => {
    const missingRecent = ['2026-12-30', '2026-12-31']
    const { rerender } = render(
      <EmptyState
        screen="overview"
        reason="NOT_COLLECTED"
        status={{ ...base, missingRecent, backfill: { done: 40, total: 100 } }}
      />
    )
    expect(screen.getByText('지난 데이터 채우는 중 40/100')).toBeInTheDocument()
    rerender(
      <EmptyState screen="overview" reason="NOT_COLLECTED" status={{ ...base, missingRecent }} />
    )
    expect(screen.getByText('누락 2일')).toBeInTheDocument()
    rerender(
      <EmptyState screen="overview" reason="NOT_COLLECTED" status={{ ...base, gaps: 3, lost: 4 }} />
    )
    expect(screen.getByText('수집 누락 3일(자동 복구 안 됨) · 영구 누락 4일')).toBeInTheDocument()
  })
})
