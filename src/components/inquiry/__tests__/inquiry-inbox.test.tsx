import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { InquiryInbox } from '../inquiry-inbox'

const replace = jest.fn()
const push = jest.fn()
jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace, push }),
  usePathname: () => '/d/inquiry',
  useSearchParams: () => new URLSearchParams(''),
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
          counts: { NEEDS_REPLY: 3 },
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

it('상태 Select 변경이 status 파라미터를 바꾼다', async () => {
  render(<InquiryInbox />)
  const trigger = await screen.findByRole('combobox', { name: '상태 필터' })
  await waitFor(() => expect(trigger.textContent).toContain('답장 필요 (3)'))
  fireEvent.click(trigger)
  fireEvent.click(await screen.findByRole('option', { name: /스팸 의심/ }))
  expect(replace).toHaveBeenCalledWith('/d/inquiry?status=SPAM_SUSPECTED')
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
  global.fetch = jest
    .fn()
    .mockResolvedValue({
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
