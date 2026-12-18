import InquiryIndexPage from '../page'

const mockRedirect = jest.fn()
jest.mock('next/navigation', () => ({
  redirect: (url: string) => mockRedirect(url),
}))

beforeEach(() => jest.clearAllMocks())

it('쿼리가 없으면 현황으로 보낸다', async () => {
  await InquiryIndexPage({ searchParams: Promise.resolve({}) })
  expect(mockRedirect).toHaveBeenCalledWith('/d/inquiry/home')
})

it('쿼리가 있으면 같은 쿼리로 문의함에 보낸다', async () => {
  await InquiryIndexPage({ searchParams: Promise.resolve({ status: 'REPLIED', category: 'k1' }) })
  expect(mockRedirect).toHaveBeenCalledWith('/d/inquiry/inbox?status=REPLIED&category=k1')
})

it('반복 쿼리 값도 유지한다', async () => {
  await InquiryIndexPage({ searchParams: Promise.resolve({ status: ['A', 'B'] }) })
  expect(mockRedirect).toHaveBeenCalledWith('/d/inquiry/inbox?status=A&status=B')
})
