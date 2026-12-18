import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { InquiryInternalMemo } from '../inquiry-internal-memo'

jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))

beforeEach(() => jest.clearAllMocks())

test('라벨·안내를 보이고 처음 값과 같으면 저장 비활성', () => {
  render(<InquiryInternalMemo id="c1" initial="기존" />)
  expect(screen.getByLabelText('내부 메모')).toHaveValue('기존')
  expect(screen.getByText(/고객에게는 보이지 않습니다/)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '저장' })).toBeDisabled()
  expect(screen.getByLabelText('내부 메모')).toHaveAttribute('maxlength', '2000')
})

test('입력 후 저장하면 PATCH 하고 toast', async () => {
  global.fetch = jest.fn().mockResolvedValue({ ok: true })
  render(<InquiryInternalMemo id="c1" initial={null} />)
  fireEvent.change(screen.getByLabelText('내부 메모'), { target: { value: '확인 중' } })
  fireEvent.click(screen.getByRole('button', { name: '저장' }))
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith('메모를 저장했습니다'))
  expect(global.fetch).toHaveBeenCalledWith('/api/d/inquiry/conversations/c1', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: '{"internalMemo":"확인 중"}',
  })
  expect(screen.getByRole('button', { name: '저장' })).toBeDisabled()
})

test('실패하면 오류 문구', async () => {
  global.fetch = jest.fn().mockResolvedValue({ ok: false })
  render(<InquiryInternalMemo id="c1" initial={null} />)
  fireEvent.change(screen.getByLabelText('내부 메모'), { target: { value: 'x' } })
  fireEvent.click(screen.getByRole('button', { name: '저장' }))
  expect(await screen.findByText('메모를 저장하지 못했습니다')).toBeInTheDocument()
})
