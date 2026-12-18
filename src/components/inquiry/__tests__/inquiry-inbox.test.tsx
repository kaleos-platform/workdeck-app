import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { InquiryInbox } from '../inquiry-inbox'

let mockSearch = ''
const replace = jest.fn()
const push = jest.fn()
jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace, push }),
  usePathname: () => '/d/inquiry/inbox',
  useSearchParams: () => new URLSearchParams(mockSearch),
}))

const row = {
  id: 'c1',
  status: 'NEEDS_REPLY',
  category: null,
  spamReason: null,
  createdAt: '2026-12-01T01:00:00.000Z',
  brand: { id: 'b1', name: '미닝랩' },
  summary: '견적 문의드립니다',
  preview: null,
  name: '홍길동',
  company: '가나다',
  triageState: 'FAILED',
  customerVia: 'signed',
}

beforeEach(() => {
  mockSearch = ''
  replace.mockClear()
  push.mockClear()
  global.fetch = jest.fn().mockImplementation(async (url: string) => ({
    ok: true,
    json: async () => {
      if (url.includes('/conversations'))
        return {
          conversations: [row],
          total: 1,
          page: 1,
          pageSize: 30,
          counts: { OPEN: 3, NEEDS_REPLY: 3, SPAM_SUSPECTED: 2 },
          categories: [],
        }
      if (url.includes('/brands')) return { brands: [] }
      return {
        aiEnabled: true,
        slackInstalled: true,
        inquiryChannel: { channelId: 'C1' },
        approvalsChannel: null,
      }
    },
  })) as unknown as typeof fetch
})

it('모바일 목록 행이 상세 링크·요약·상태 배지를 가진다', async () => {
  render(<InquiryInbox />)
  const list = within(await screen.findByRole('region', { name: '모바일 문의 목록' }))
  const link = await list.findByRole('link')
  expect(link.getAttribute('href')).toContain('c1')
  const scope = within(link)
  expect(scope.getByText('견적 문의드립니다')).toBeTruthy()
  expect(scope.getByText('답장 필요')).toBeTruthy()
  expect(scope.getByText('분석 실패')).toBeTruthy()
})

const lastListUrl = () =>
  (global.fetch as jest.Mock).mock.calls
    .map((c) => c[0] as string)
    .filter((u) => u.includes('/conversations'))
    .at(-1)!

it('파라미터가 없으면 진행 중(OPEN)으로 조회한다', async () => {
  render(<InquiryInbox />)
  await screen.findByRole('region', { name: '모바일 문의 목록' })
  expect(lastListUrl()).toContain('status=OPEN')
})

it('상태 Select 에서 보류를 고르면 status=ON_HOLD', async () => {
  render(<InquiryInbox />)
  const trigger = await screen.findByRole('combobox', { name: '상태 필터' })
  await waitFor(() => expect(trigger.textContent).toContain('진행 중 (3)'))
  fireEvent.click(trigger)
  fireEvent.click(await screen.findByRole('option', { name: /^보류/ }))
  expect(replace).toHaveBeenCalledWith('/d/inquiry/inbox?status=ON_HOLD')
})

it('오른쪽 스팸 의심 버튼이 status=SPAM_SUSPECTED 로 바꾼다', async () => {
  render(<InquiryInbox />)
  const btn = await screen.findByRole('button', { name: /스팸 의심/ })
  await waitFor(() => expect(btn.textContent).toContain('2'))
  fireEvent.click(btn)
  expect(replace).toHaveBeenCalledWith('/d/inquiry/inbox?status=SPAM_SUSPECTED')
})

it('category 딥링크가 요청에 실린다', async () => {
  mockSearch = 'category=k1'
  render(<InquiryInbox />)
  await screen.findByRole('region', { name: '모바일 문의 목록' })
  expect(lastListUrl()).toContain('category=k1')
})

it('보류 행은 사유를 보이고, 진행 중 행은 대기 시간·종결 행은 접수 시각을 보인다', async () => {
  const old = new Date(Date.now() - 3 * 3600e3).toISOString()
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      conversations: [
        { ...row, id: 'h1', status: 'ON_HOLD', holdReason: '재고 확인 중', createdAt: old },
        {
          ...row,
          id: 'r1',
          status: 'REPLIED',
          summary: '끝난 문의',
          createdAt: '2026-12-01T01:00:00.000Z',
        },
      ],
      total: 2,
      page: 1,
      pageSize: 30,
      counts: {},
      categories: [],
      brands: [],
    }),
  }) as unknown as typeof fetch
  render(<InquiryInbox />)
  const table = within(await screen.findByRole('table'))
  expect((await table.findAllByText(/재고 확인 중/)).length).toBeGreaterThan(0)
  expect(table.getByText('3시간')).toBeTruthy()
  expect(table.queryAllByText('3시간')).toHaveLength(1)
})

it('행 링크 href 에 현재 목록 주소가 from 으로 실린다', async () => {
  mockSearch = 'status=ON_HOLD'
  render(<InquiryInbox />)
  const link = await within(
    await screen.findByRole('region', { name: '모바일 문의 목록' })
  ).findByRole('link')
  expect(link.getAttribute('href')).toBe(
    '/d/inquiry/c/c1?from=%2Fd%2Finquiry%2Finbox%3Fstatus%3DON_HOLD'
  )
})

it('표 행 클릭은 상세로 이동하고 링크 클릭은 행 이동을 만들지 않는다', async () => {
  render(<InquiryInbox />)
  const table = within(await screen.findByRole('table'))
  const tr = (await table.findByText('홍길동')).closest('tr')!
  fireEvent.click(tr)
  expect(push).toHaveBeenCalledTimes(1)
  expect(push.mock.calls[0]![0]).toContain('c1')

  push.mockClear()
  fireEvent.click(table.getByText('견적 문의드립니다'))
  expect(push).not.toHaveBeenCalled()
})

it.each([
  ['signed', '로그인 확인됨'],
  ['agent', '에이전트 제보'],
])('desktop·mobile 목록에 %s 배지를 표시한다', async (via, label) => {
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      conversations: [{ ...row, customerVia: via }],
      total: 1,
      page: 1,
      pageSize: 30,
      counts: {},
      categories: [],
      brands: [],
    }),
  })
  render(<InquiryInbox />)
  expect(await screen.findAllByText(label)).toHaveLength(2)
})
