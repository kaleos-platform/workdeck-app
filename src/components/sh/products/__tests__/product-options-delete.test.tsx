import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { ProductOptionsTable } from '../product-options-table'

jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn(), info: jest.fn() } }))

const option = {
  id: 'o1',
  name: '빨강',
  sku: null,
  costPrice: null,
  retailPrice: null,
  attributeValues: null,
  totalStock: 0, // 합계 0 — 보관 장소별 +5/-5 상쇄
}

const fetchMock = jest.fn()
const deleteUrls = () =>
  fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE').map(([url]) => String(url))

beforeEach(() => {
  jest.clearAllMocks()
  global.fetch = fetchMock
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'DELETE') {
      if (url.includes('zeroStock=1')) return { ok: true, status: 200, json: async () => ({}) }
      return {
        ok: false,
        status: 409,
        json: async () => ({ message: '보관 장소별 재고', remaining: 0, stockedLocations: 2 }),
      }
    }
    if (url.endsWith('/options')) return { ok: true, json: async () => ({ options: [option] }) }
    return {
      ok: true,
      json: async () => ({ product: { id: 'p', code: null, optionAttributes: [], options: [] } }),
    }
  })
})

it('합계 0·보관 장소별 재고 → 409 후 확인 팝업, 확인하면 zeroStock=1 한 번으로 끝난다', async () => {
  render(<ProductOptionsTable productId="p" />)
  fireEvent.click(await screen.findByLabelText('빨강 삭제'))
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '삭제' }))

  // 409 → 같은 팝업이 보관 장소별 문구로 다시 열린다
  const dialog = await screen.findByRole('dialog')
  await waitFor(() => expect(dialog).toHaveTextContent('보관 장소별 재고(합계 0)'))
  fireEvent.click(within(dialog).getByRole('button', { name: '삭제' }))

  await waitFor(() =>
    expect(deleteUrls()).toEqual([
      '/api/sh/products/p/options/o1',
      '/api/sh/products/p/options/o1?zeroStock=1',
    ])
  )
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
})

it('일괄 삭제도 409 옵션은 재확인 팝업으로 받고 zeroStock=1 로 삭제한다', async () => {
  render(<ProductOptionsTable productId="p" />)
  fireEvent.click(await screen.findByLabelText('빨강 선택'))
  fireEvent.click(await screen.findByRole('button', { name: '삭제' }))
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '삭제' }))

  const recheck = await screen.findByText('재고가 남은 옵션 1개')
  const dialog = recheck.closest('[role="dialog"]') as HTMLElement
  expect(dialog).toHaveTextContent('보관 장소별 재고(합계 0) → 0')
  fireEvent.click(within(dialog).getByRole('button', { name: '삭제' }))

  await waitFor(() =>
    expect(deleteUrls()).toEqual([
      '/api/sh/products/p/options/o1',
      '/api/sh/products/p/options/o1?zeroStock=1',
    ])
  )
})
