import { render, screen } from '@testing-library/react'
import { InquiryDetail } from '../inquiry-detail'

jest.mock('next/link', () => ({
  __esModule: true,
  default: (p: { children: React.ReactNode; href: string }) => <a href={p.href}>{p.children}</a>,
}))
jest.mock('../inquiry-delete-button', () => ({ InquiryDeleteButton: () => null }))
jest.mock('../inquiry-internal-memo', () => ({
  InquiryInternalMemo: (p: { initial: string | null }) => <div>메모:{p.initial}</div>,
}))
jest.mock('../inquiry-draft-panel', () => ({ InquiryDraftPanel: () => null }))

function mockDetail(aiMeta: unknown, customer: unknown = null, rawPurgedAt: string | null = null) {
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({
      conversation: {
        id: 'c1',
        status: 'NEW',
        category: null,
        internalMemo: '전화 예정',
        source: null,
        spamReason: null,
        rawPurgedAt,
        createdAt: '2026-12-01T00:00:00Z',
        form: { id: 'f', name: '폼' },
        brand: null,
        activeCategories: [{ key: 'quote', label: '견적' }],
        messages: [
          {
            id: 'm1',
            direction: 'INBOUND',
            bodyText: '본문',
            aiMeta,
            createdAt: '2026-12-01T00:00:00Z',
          },
        ],
      },
      contact: { name: '홍', email: 'a@b.c', phone: null },
      previous: [],
      customer,
    }),
  })
}

test('FAQ 대화와 고객이 고른 유형을 보인다', async () => {
  mockDetail({
    faqTurns: [{ q: '샘플 되나요?', a: '신청하시면 보내드려요.' }],
    customerCategory: 'quote',
  })
  render(<InquiryDetail id="c1" />)
  expect(await screen.findByText(/자동 FAQ 답변\(고객 측 대화/)).toBeInTheDocument()
  expect(screen.getByText('샘플 되나요?')).toBeInTheDocument()
  expect(screen.getByText('신청하시면 보내드려요.')).toBeInTheDocument()
  expect(screen.getByText('고객이 고른 유형')).toBeInTheDocument()
  expect(screen.getByText('견적')).toBeInTheDocument()
})

test('FAQ·유형이 없으면 해당 항목을 숨긴다', async () => {
  mockDetail({ company: null, answers: [] })
  render(<InquiryDetail id="c1" />)
  await screen.findByText('본문')
  expect(screen.queryByText(/자동 FAQ 답변/)).toBeNull()
  expect(screen.queryByText('고객이 고른 유형')).toBeNull()
  expect(screen.queryByText('로그인 확인됨')).toBeNull()
  expect(screen.queryByText('에이전트 제보')).toBeNull()
  expect(screen.queryByText('고객 UID')).toBeNull()
})

test.each([
  ['signed', '로그인 확인됨'],
  ['agent', '에이전트 제보'],
])('고객 %s 배지와 문맥을 표시한다', async (via, label) => {
  mockDetail(
    {},
    {
      verified: true,
      via,
      account: '고객사',
      accountId: 'a1',
      uid: 'u1',
      page: '/orders',
      previousCount: 2,
    }
  )
  render(<InquiryDetail id="c1" />)
  expect(await screen.findByText(label)).toBeInTheDocument()
  for (const value of ['고객사', 'a1', 'u1', '/orders', '이전 문의 2건'])
    expect(screen.getByText(value)).toBeInTheDocument()
})

test('내부 메모 칸에 저장된 메모를 넘긴다', async () => {
  mockDetail({})
  render(<InquiryDetail id="c1" />)
  expect(await screen.findByText('메모:전화 예정')).toBeInTheDocument()
})

test.each([
  ['/d/inquiry/home', '/d/inquiry/home'],
  ['/d/inquiry/inbox?status=ON_HOLD', '/d/inquiry/inbox?status=ON_HOLD'],
  ['//evil.com', '/d/inquiry/inbox'],
  [undefined, '/d/inquiry/inbox'],
])('목록으로 링크: from=%s', async (from, href) => {
  mockDetail({})
  render(<InquiryDetail id="c1" from={from} />)
  expect(await screen.findByText('본문')).toBeInTheDocument()
  expect(screen.getAllByRole('link', { name: /목록으로/ })[0]).toHaveAttribute('href', href)
})

test('원문이 파기된 문의는 메모 편집 칸을 숨긴다', async () => {
  mockDetail({}, null, '2026-12-18T00:00:00Z')
  render(<InquiryDetail id="c1" />)
  await screen.findByText('본문')
  expect(screen.queryByText('메모:전화 예정')).not.toBeInTheDocument()
})
