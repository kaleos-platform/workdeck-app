import { fireEvent, render, screen, within, waitFor } from '@testing-library/react'
import { DeliveryFileDialog } from '../delivery-file-dialog'

jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }))

const originalFetch = global.fetch
const originalMedia = window.matchMedia
const method = {
  shippingMethodId: 'a',
  methodName: '가상 택배',
  totalOrders: 2,
  totalRows: 6,
  splitMode: 'option',
  headers: ['상품', '받는분', '상품', '', '개수'],
  columnFields: [
    { column: 'A', field: 'productName' },
    { column: 'B', field: 'recipientName' },
    { column: 'C', field: null },
    { column: 'D', field: null },
    { column: 'E', field: 'productQuantity' },
  ],
  sampleRows: Array.from({ length: 6 }, (_, i) => ({
    A: '상품' + i,
    B: '동명이인',
    C: '고정값',
    D: '',
    E: 0,
  })),
}
const response = {
  ok: true,
  json: async () => ({
    methods: [
      method,
      { ...method, shippingMethodId: 'b', methodName: '빈 방식', totalRows: 0, sampleRows: [] },
    ],
    methodCount: 2,
    totalOrders: 4,
  }),
}

beforeEach(() => {
  window.matchMedia = jest
    .fn()
    .mockReturnValue({ matches: true, addEventListener: jest.fn(), removeEventListener: jest.fn() })
  global.fetch = jest.fn().mockResolvedValue(response)
})
afterEach(() => {
  global.fetch = originalFetch
  window.matchMedia = originalMedia
  jest.restoreAllMocks()
})
function openDialog(registration = true) {
  const onGenerated = jest.fn()
  render(
    <DeliveryFileDialog registration={registration} batchId="draft" onGenerated={onGenerated} />
  )
  fireEvent.click(screen.getByRole('button', { name: '배송 파일 생성' }))
  return onGenerated
}
test('옵션 분리 행은 같은 수령인도 각각 표시하고 양식 순서·고정값·빈 이름과 0을 유지한다', async () => {
  const onGenerated = openDialog()
  expect(await screen.findByText('가상 택배')).toBeVisible()
  expect(screen.getByText(/2주문 → 6행/)).toHaveTextContent('옵션당 1행')
  expect(screen.queryByRole('table')).not.toBeInTheDocument()
  const cards = screen.getAllByRole('article')
  expect(cards).toHaveLength(5)
  expect(cards[4]).toHaveTextContent('상품4 × 0')
  expect(screen.getAllByText('동명이인')).toHaveLength(5)
  fireEvent.click(within(cards[0]).getByRole('button', { name: '출력 열 전체 보기' }))
  expect([...cards[0].querySelectorAll('dt')].map((e) => e.textContent)).toEqual([
    '상품',
    '받는분',
    '상품',
    '컬럼4',
    '개수',
  ])
  expect([...cards[0].querySelectorAll('dd')].map((e) => e.textContent)).toEqual([
    '상품0',
    '동명이인',
    '고정값',
    '—',
    '0',
  ])
  fireEvent.click(screen.getByRole('button', { name: /빈 방식/ }))
  expect(await screen.findByText('생성될 행이 없습니다')).toBeVisible()
  expect(screen.queryByRole('article')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '취소' }))
  expect(global.fetch).toHaveBeenCalledTimes(1)
  expect(onGenerated).not.toHaveBeenCalled()
})
test('주문 상세에서 열면 모바일에서도 표 유지', async () => {
  openDialog(false)
  expect(await screen.findAllByRole('table')).toHaveLength(2)
  expect(screen.queryByRole('article')).not.toBeInTheDocument()
})
test('미리보기 실패 후 재개하고 다운로드 실패 시 완료를 부르지 않는다', async () => {
  const failure = { ok: false, json: async () => ({ message: '실패' }) }
  const request = jest
    .fn()
    .mockResolvedValueOnce(failure)
    .mockResolvedValueOnce(response)
    .mockResolvedValueOnce(failure)
  global.fetch = request
  const onGenerated = openDialog()
  expect(screen.getByText('미리보기를 불러오는 중...')).toBeVisible()
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  fireEvent.click(screen.getByRole('button', { name: '배송 파일 생성' }))
  fireEvent.click(await screen.findByRole('button', { name: /6행 다운로드/ }))
  await waitFor(() => expect(screen.getByRole('button', { name: /다운로드/ })).toBeEnabled())
  expect(request.mock.calls.map(([, opts]) => JSON.parse(opts.body))).toEqual([
    { batchId: 'draft', preview: true },
    { batchId: 'draft', preview: true },
    { batchId: 'draft' },
  ])
  expect(onGenerated).not.toHaveBeenCalled()
})
