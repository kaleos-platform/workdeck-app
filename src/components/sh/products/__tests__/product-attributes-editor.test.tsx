import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { ProductAttributesEditor } from '../product-attributes-editor'

jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn(), info: jest.fn() } }))
// 조합 편집기는 "모든 조합 제거" 버튼으로 대체 — 기존 옵션 'o' 가 삭제 대상이 된다.
jest.mock('../product-option-attributes-editor', () => ({
  ProductOptionAttributesEditor: ({
    onCombinationsChange,
  }: {
    onCombinationsChange: (v: unknown[]) => void
  }) => <button onClick={() => onCombinationsChange([])}>조합 제거</button>,
}))

const product = {
  id: 'p',
  code: 'P',
  optionAttributes: [{ name: '색상', values: [{ value: '빨강', code: 'R' }] }],
  options: [
    {
      id: 'o',
      name: '빨강',
      sku: null,
      costPrice: null,
      retailPrice: null,
      attributeValues: { 색상: '빨강' },
    },
  ],
}

const fetchMock = jest.fn()
const zeroStockCalled = () =>
  fetchMock.mock.calls.some(([url]) => String(url).includes('zeroStock=1'))

beforeEach(() => {
  jest.clearAllMocks()
  global.fetch = fetchMock
  // 첫 DELETE 는 재고 남음(409), 나머지는 성공
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'DELETE' && !url.includes('zeroStock')) {
      return { ok: false, status: 409, json: async () => ({ message: '재고', remaining: 5 }) }
    }
    return { ok: true, status: 200, json: async () => ({ product }) }
  })
})

async function removeOption() {
  render(<ProductAttributesEditor productId="p" />)
  fireEvent.click(await screen.findByText('옵션 속성 수정'))
  fireEvent.click(screen.getByText('조합 제거'))
  fireEvent.click(screen.getByText('옵션 적용'))
  fireEvent.click(screen.getByText('계속'))
  await screen.findByText('5개 → 0')
}

it('재고 남은 옵션은 옵션명·수량을 보여주고 확인 후에만 zeroStock 으로 삭제한다', async () => {
  await removeOption()
  expect(screen.getByText('빨강')).toBeInTheDocument()
  expect(zeroStockCalled()).toBe(false)

  fireEvent.click(screen.getByRole('button', { name: '삭제' }))
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith('/api/sh/products/p/options/o?zeroStock=1', {
      method: 'DELETE',
    })
  )
  await waitFor(() => expect(toast.success).toHaveBeenCalled())
})

it('취소하면 보존을 알리고 zeroStock 요청을 보내지 않는다', async () => {
  await removeOption()
  fireEvent.click(screen.getAllByRole('button', { name: '취소' }).at(-1)!)
  await waitFor(() => expect(toast.info).toHaveBeenCalledWith(expect.stringContaining('보존')))
  expect(zeroStockCalled()).toBe(false)
})

it('zeroStock 삭제가 실패하면 오류를 알린다', async () => {
  await removeOption()
  fetchMock.mockImplementation(async (url: string) =>
    url.includes('zeroStock')
      ? { ok: false, status: 500, json: async () => ({}) }
      : { ok: true, status: 200, json: async () => ({ product }) }
  )
  fireEvent.click(screen.getByRole('button', { name: '삭제' }))
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('빨강')))
  expect(toast.success).not.toHaveBeenCalled()
})

it('409 가 아닌 삭제 실패는 조용히 넘기지 않고 오류를 알린다', async () => {
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
    init?.method === 'DELETE'
      ? { ok: false, status: 500, json: async () => ({ message: '서버 오류' }) }
      : { ok: true, status: 200, json: async () => ({ product }) }
  )
  render(<ProductAttributesEditor productId="p" />)
  fireEvent.click(await screen.findByText('옵션 속성 수정'))
  fireEvent.click(screen.getByText('조합 제거'))
  fireEvent.click(screen.getByText('옵션 적용'))
  fireEvent.click(screen.getByText('계속'))
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('서버 오류'))
  expect(toast.success).not.toHaveBeenCalled()
})
