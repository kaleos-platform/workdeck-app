import React, { useState } from 'react'
import { act, fireEvent, render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RegistrationTable, type OrderRow } from '../registration-table'

const channel = {
  id: 'channel',
  name: '예시몰',
  requireOrderNumber: true,
  requirePayment: false,
  requireOrderDate: false,
  requireProducts: false,
}
const row: OrderRow = {
  tempId: 'saved-one',
  shippingMethodId: 'courier',
  channelId: 'channel',
  recipientName: '김예시',
  phone: '010-1234-5678',
  address: '서울시 예시로 1',
  postalCode: '',
  deliveryMessage: '',
  orderDate: '2026-12-18',
  orderNumber: 'ORDER-001',
  paymentAmount: '',
  memo: '',
  items: [{ itemId: 'item-one', name: '예시 상품', quantity: 2, optionId: 'option' }],
  orderType: 'NORMAL',
  originalOrderNumber: '',
  returnLocationId: '',
  returnOptionId: '',
}
const originalMedia = window.matchMedia
beforeEach(() => {
  window.matchMedia = jest.fn().mockReturnValue({
    matches: true,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  })
})
afterEach(() => {
  window.matchMedia = originalMedia
})

function Harness({
  patch = jest.fn(),
  initialRows = [row],
  itemPatch = jest.fn(),
  openMatch = jest.fn(),
  matchOpen = false,
}: {
  patch?: jest.Mock
  initialRows?: OrderRow[]
  itemPatch?: jest.Mock
  openMatch?: jest.Mock
  matchOpen?: boolean
}) {
  const [rows, setRows] = useState(initialRows)
  const [selectedIds, setSelectedIds] = useState(new Set<string>())
  const [editingId, setEditingId] = useState<string | null>(null)
  return (
    <RegistrationTable
      rows={rows}
      onChange={setRows}
      selectedIds={selectedIds}
      onSelectionChange={setSelectedIds}
      editingId={editingId}
      onEditingIdChange={setEditingId}
      shippingMethods={[{ id: 'courier', name: '택배' }]}
      channels={[channel]}
      onRowPatch={patch}
      onItemPatch={itemPatch}
      onOpenMatch={openMatch}
      matchOpen={matchOpen}
    />
  )
}

test('모바일에서 행 선택과 편집을 분리하고 닫을 때 변경 필드를 한 번 저장한다', async () => {
  const user = userEvent.setup()
  const patch = jest.fn()
  render(<Harness patch={patch} />)
  expect(screen.queryByRole('table')).not.toBeInTheDocument()
  await user.click(screen.getByRole('checkbox', { name: '행 선택' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: '김예시 · ORDER-001 편집' }))
  const dialog = screen.getByRole('dialog')
  const recipient = within(dialog).getByRole('textbox', { name: '받는분' })
  await user.clear(recipient)
  await user.type(recipient, '김수정')
  await user.click(within(dialog).getByRole('button', { name: '닫기' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(patch).toHaveBeenCalledTimes(1)
  expect(patch).toHaveBeenCalledWith('saved-one', {
    recipientName: '김수정',
    phone: row.phone,
    address: row.address,
  })
  const trigger = screen.getByRole('button', { name: '김수정 · ORDER-001 편집' })
  await waitFor(() => expect(trigger).toHaveFocus())
  await user.click(trigger)
  expect(within(screen.getByRole('dialog')).getByLabelText('받는분')).toHaveValue('김수정')
})

test('목록은 채널별 필수값 누락과 미매칭을 별도로 표시한다', () => {
  render(
    <Harness
      initialRows={[{ ...row, orderNumber: '', items: [{ name: '미매칭 상품', quantity: 1 }] }]}
    />
  )
  expect(screen.getByText('필수 정보 누락')).toBeInTheDocument()
  expect(screen.getByText('미매칭 1개')).toBeInTheDocument()
})

test('상품마다 이름과 수량을 함께 편집하고 상품 삭제와 주문 삭제를 분리한다', async () => {
  const user = userEvent.setup()
  const itemPatch = jest.fn()
  const openMatch = jest.fn()
  render(
    <Harness
      itemPatch={itemPatch}
      openMatch={openMatch}
      initialRows={[
        {
          ...row,
          items: [row.items[0], { itemId: 'item-two', name: '다른 상품', quantity: 5 }],
        },
      ]}
    />
  )
  await user.click(screen.getByRole('button', { name: '김예시 · ORDER-001 편집' }))
  const dialog = screen.getByRole('dialog')
  const firstProduct = within(dialog).getByRole('group', { name: '상품 1' })
  expect(within(firstProduct).getByLabelText('상품명 1')).toHaveValue('예시 상품')
  const quantity = within(firstProduct).getByLabelText('수량 1')
  await user.clear(quantity)
  await user.type(quantity, '0{Enter}')
  expect(quantity).toHaveValue('1')
  expect(itemPatch).toHaveBeenCalledWith('saved-one', 'item-one', { quantity: 1 })
  await user.click(
    within(within(dialog).getByRole('group', { name: '상품 2' })).getByRole('button', {
      name: '상품 옵션 매칭',
    })
  )
  expect(openMatch).toHaveBeenCalledWith(expect.objectContaining({ tempId: 'saved-one' }), 1)
  await user.click(within(firstProduct).getByRole('button', { name: '상품 1 삭제' }))
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  expect(within(dialog).getByLabelText('상품명 1')).toHaveValue('다른 상품')
  expect(within(dialog).getByLabelText('수량 1')).toHaveValue('5')
  await user.click(within(dialog).getByRole('button', { name: '주문 삭제' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.getByText('주문을 추가해 주세요')).toBeInTheDocument()
})

test('행 추가는 임시 주문 한 건만 만들고 닫아도 입력을 유지한다', async () => {
  const user = userEvent.setup()
  const patch = jest.fn()
  render(<Harness initialRows={[]} patch={patch} />)
  await user.click(screen.getByRole('button', { name: '행 추가' }))
  const dialog = screen.getByRole('dialog')
  await user.type(within(dialog).getByLabelText('받는분'), '신규 주문')
  await user.click(within(dialog).getByRole('button', { name: '닫기' }))
  expect(screen.getAllByRole('checkbox', { name: '행 선택' })).toHaveLength(1)
  const trigger = screen.getByRole('button', { name: '신규 주문 · 주문 1 편집' })
  await user.click(trigger)
  expect(within(screen.getByRole('dialog')).getByLabelText('받는분')).toHaveValue('신규 주문')
  expect(patch).not.toHaveBeenCalled()
})

test('매칭 중에는 편집 대상과 선택을 유지한 채 Sheet만 숨긴다', async () => {
  const user = userEvent.setup()
  const view = render(<Harness />)
  await user.click(screen.getByRole('checkbox', { name: '행 선택' }))
  await user.click(screen.getByRole('button', { name: '김예시 · ORDER-001 편집' }))
  await user.type(within(screen.getByRole('dialog')).getByLabelText('메모'), '매칭 전 입력')
  view.rerender(<Harness matchOpen />)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  view.rerender(<Harness matchOpen={false} />)
  expect(within(screen.getByRole('dialog')).getByLabelText('메모')).toHaveValue('매칭 전 입력')
  await user.keyboard('{Escape}')
  expect(screen.getByRole('checkbox', { name: '행 선택' })).toBeChecked()
})

test('선택은 Shift 범위와 전체 선택을 유지하고 동명이인 주문번호로 편집한다', async () => {
  const user = userEvent.setup()
  render(
    <Harness
      initialRows={[
        row,
        { ...row, tempId: 'two', orderNumber: 'ORDER-002' },
        { ...row, tempId: 'three', orderNumber: 'ORDER-003' },
      ]}
    />
  )
  const checks = screen.getAllByRole('checkbox', { name: '행 선택' })
  await user.click(checks[0])
  expect(screen.getByRole('checkbox', { name: '전체 선택' })).toHaveAttribute(
    'aria-checked',
    'mixed'
  )
  fireEvent.click(checks[2], { shiftKey: true })
  expect(checks.every((check) => check.getAttribute('aria-checked') === 'true')).toBe(true)
  await user.click(screen.getByRole('checkbox', { name: '전체 선택' }))
  expect(checks.every((check) => check.getAttribute('aria-checked') === 'false')).toBe(true)
  await user.click(screen.getByRole('button', { name: '김예시 · ORDER-002 편집' }))
  expect(within(screen.getByRole('dialog')).getByLabelText('주문번호')).toHaveValue('ORDER-002')
})

test('모바일에서 PC로 전환할 때 수량 blur를 마치고 표만 남긴다', async () => {
  const user = userEvent.setup()
  let matches = true
  let changed: () => void = () => {}
  window.matchMedia = jest.fn().mockImplementation(() => ({
    get matches() {
      return matches
    },
    addEventListener: (_event: string, listener: () => void) => {
      changed = listener
    },
    removeEventListener: jest.fn(),
  }))
  const patch = jest.fn()
  render(<Harness itemPatch={patch} />)
  await user.click(screen.getByRole('button', { name: '김예시 · ORDER-001 편집' }))
  const qty = within(screen.getByRole('dialog')).getByLabelText('수량 1')
  await user.clear(qty)
  await user.type(qty, '7')
  act(() => {
    matches = false
    changed()
  })
  expect(patch).toHaveBeenCalledTimes(1)
  expect(patch).toHaveBeenCalledWith('saved-one', 'item-one', { quantity: 7 })
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.getByRole('table')).toBeInTheDocument()
  expect(screen.getByDisplayValue('7')).toBeInTheDocument()
})
