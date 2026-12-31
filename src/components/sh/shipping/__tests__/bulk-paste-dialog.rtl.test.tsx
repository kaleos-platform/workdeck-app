import { fireEvent, render, screen } from '@testing-library/react'
import { BulkPasteDialog } from '../bulk-paste-dialog'

jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }))
const originalMedia = window.matchMedia
afterEach(() => {
  window.matchMedia = originalMedia
})

function openPaste(mobile: boolean) {
  window.matchMedia = jest
    .fn()
    .mockReturnValue({
      matches: mobile,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    })
  const onParsed = jest.fn()
  render(<BulkPasteDialog onParsed={onParsed} />)
  fireEvent.click(screen.getByRole('button', { name: /붙여넣기 대량 입력/ }))
  return onParsed
}

const line = [
  '가상',
  '010-0000-0000',
  '긴 주소'.repeat(10),
  '',
  '문 앞',
  '2026-12-31',
  '주문 1',
  '10000',
  '  상품',
  '2',
  '메모',
].join('\t')

test.each([true, false])('미리보기는 10행, 적용은 11행 전체 한 번 (모바일 %s)', (mobile) => {
  const onParsed = openPaste(mobile)
  fireEvent.change(screen.getByLabelText('데이터'), {
    target: { value: Array(11).fill(line).join('\n') },
  })
  fireEvent.click(screen.getByRole('button', { name: '미리보기' }))
  if (mobile) {
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /상세 보기/ })).toHaveLength(10)
    fireEvent.click(screen.getAllByRole('button', { name: /상세 보기/ })[0])
    expect(screen.getByText('주문 1')).toBeVisible()
  } else expect(screen.getAllByRole('row')).toHaveLength(11)
  expect(onParsed).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '11건 추가' }))
  expect(onParsed).toHaveBeenCalledTimes(1)
  const orders = onParsed.mock.calls[0][0]
  expect(orders).toHaveLength(11)
  expect(orders[10]).toMatchObject({
    recipientName: '가상',
    postalCode: '',
    deliveryMessage: '문 앞',
    items: [{ name: '상품', quantity: 2 }],
    memo: '메모',
  })
})

test('수정한 원문을 다시 미리보기 전에는 추가할 수 없고 취소는 주문을 만들지 않는다', () => {
  const onParsed = openPaste(true)
  fireEvent.click(screen.getByRole('button', { name: '미리보기' }))
  expect(screen.getByRole('button', { name: /건 추가/ })).toBeDisabled()
  fireEvent.change(screen.getByLabelText('데이터'), { target: { value: line } })
  fireEvent.click(screen.getByRole('button', { name: '미리보기' }))
  fireEvent.click(screen.getByRole('button', { name: '붙여넣은 데이터 수정' }))
  fireEvent.change(screen.getByLabelText('데이터'), { target: { value: '다른 주문' } })
  expect(screen.getByRole('button', { name: '1건 추가' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: '미리보기' }))
  expect(screen.getByText('다른 주문')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '취소' }))
  expect(onParsed).not.toHaveBeenCalled()
})
