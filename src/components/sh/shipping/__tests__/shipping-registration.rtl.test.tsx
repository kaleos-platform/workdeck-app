import React from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import ShippingRegistrationPage from '../../../../../app/d/seller-ops/shipping/registration/page'
import type { RegistrationTable, OrderRow } from '../registration-table'

let mockTable: React.ComponentProps<typeof RegistrationTable>
const mockMatch = jest.fn()
jest.mock('next/navigation', () => ({
  useRouter: () => ({}),
  useSearchParams: () => new URLSearchParams(),
}))
jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn(), warning: jest.fn() } }))
jest.mock('../registration-table', () => ({
  RegistrationTable: (props: typeof mockTable) => {
    mockTable = props
    return null
  },
}))
jest.mock('../product-match-dialog', () => ({
  ProductMatchDialog: (props: unknown) => {
    mockMatch(props)
    return null
  },
}))
jest.mock('../delivery-file-dialog', () => ({ DeliveryFileDialog: () => null }))
jest.mock('../bulk-paste-dialog', () => ({ BulkPasteDialog: () => null }))
jest.mock('../upload-dialog', () => ({
  UploadDialog: ({ open }: { open: boolean }) => (open ? <span>파일 선택</span> : null),
}))
const originalFetch = global.fetch
afterEach(() => {
  global.fetch = originalFetch
  jest.clearAllMocks()
})
const response = (data: unknown, ok = true) => ({ ok, json: async () => data }) as Response
const draft = (): OrderRow => ({
  tempId: 'temp-a',
  channelId: 'c',
  shippingMethodId: 'm',
  recipientName: '김예시',
  phone: '000',
  address: '예시로',
  postalCode: '',
  orderDate: '2026-12-18',
  deliveryMessage: '',
  memo: '',
  paymentAmount: '',
  orderNumber: '',
  items: ['가', '나', '다'].map((name) => ({ name, quantity: 1, optionId: 'matched' })),
  orderType: 'NORMAL',
  originalOrderNumber: '',
  returnLocationId: '',
  returnOptionId: '',
})
const saved = {
  index: 0,
  id: 'order',
  items: draft().items.map(({ name, quantity }, i) => ({ name, quantity, id: 'id' + i })),
}
async function setup(failFirstPatch = false) {
  let release!: (value: Response) => void
  const delayed = new Promise<Response>((resolve) => {
    release = resolve
  })
  const writes: { path: string; method: string; body: unknown }[] = []
  global.fetch = jest.fn(async (input, init) => {
    const path = String(input).split('?')[0].replace('/api/sh/shipping/', '')
    if (init?.method && init.method !== 'GET') {
      writes.push({
        path,
        method: init.method,
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      })
      if (path === 'postal-lookup')
        return response({ results: [{ id: 'temp-a', postalCode: '00001' }] })
      if (failFirstPatch && init.method === 'PATCH') {
        failFirstPatch = false
        return response({ message: '후속 저장 실패' }, false)
      }
      if (path === 'orders') {
        if (writes.filter((w) => w.path === 'orders').length === 1) return delayed
        return response({
          orders: [
            { ...saved, id: 'order-b', items: saved.items.map((i) => ({ ...i, id: 'b-' + i.id })) },
          ],
        })
      }
      if (path === 'orders/order/items') return response({ item: { id: 'extra' } })
      return response({})
    }
    if (path === 'batches') return response({ data: [{ id: 'draft', orderCount: 0 }] })
    if (path === 'shipping-methods') return response({ methods: [{ id: 'm', name: '택배' }] })
    if (path === '/api/del/channels')
      return response({
        channels: [
          { id: 'c', name: '판매점' },
          {
            id: 'strict',
            name: '필수',
            requireOrderNumber: true,
            requirePayment: true,
            requireOrderDate: true,
          },
        ],
      })
    if (path === '/api/sh/inventory/locations') return response({ locations: [] })
    if (path === 'batches/draft/orders') return response({ data: [] })
    throw Error(path)
  }) as typeof fetch
  render(<ShippingRegistrationPage />)
  const upload = screen.getByRole('button', { name: '파일 업로드' })
  await waitFor(() => expect(upload).toBeEnabled())
  act(() => mockTable.onChange([draft()]))
  const match = (index: number) => mockTable.onOpenMatch!(mockTable.rows[0], index)
  return { upload, match, writes, release }
}

test('매칭·업로드·처리 완료가 동시에 시작해도 주문은 한 번만 생성한다', async () => {
  const { upload, match, writes, release } = await setup()
  fireEvent.click(screen.getByRole('button', { name: '처리 완료' }))
  const confirm = screen.getByRole('button', { name: '완료' })
  act(() => {
    void match(1)
    fireEvent.click(upload)
    fireEvent.click(confirm)
  })
  expect(writes.map((w) => w.path)).toEqual(['orders'])
  expect(mockMatch).not.toHaveBeenCalled()
  expect(screen.queryByText('파일 선택')).toBeNull()
  await act(async () => release(response({ orders: [saved] })))
  await waitFor(() => expect(writes.map((w) => w.path)).toEqual(['orders', 'batches/draft']))
  expect(screen.queryByText('파일 선택')).toBeNull()
  expect(mockMatch).not.toHaveBeenCalled()
})

test('지연 중 삭제·개명·동명 추가가 섞여도 요청 당시 상품 키로 매칭하고 변경분만 후속 저장한다', async () => {
  const { match, writes, release } = await setup()
  act(() => {
    mockTable.onEditingIdChange?.('temp-a')
    mockTable.onSelectionChange!(new Set(['temp-a']))
  })
  act(() => {
    void match(2)
  })
  const row = mockTable.rows[0]
  act(() =>
    mockTable.onChange([
      {
        ...row,
        items: [{ ...row.items[1], name: '변경' }, row.items[2], { name: '다', quantity: 1 }],
      },
    ])
  )
  await act(async () =>
    release(response({ orders: [{ ...saved, items: [...saved.items].reverse() }] }))
  )
  expect(mockTable.rows[0].items.map((i) => i.itemId)).toEqual(['id1', 'id2', 'extra'])
  expect(mockMatch).toHaveBeenCalledWith(
    expect.objectContaining({ itemId: 'id2', orderId: 'order', rawName: '다' })
  )
  expect(mockTable.selectedIds).toEqual(new Set(['order']))
  expect(mockTable.editingId).toBe('order')
  expect(writes).toContainEqual(
    expect.objectContaining({ path: 'orders/order/items/id0', method: 'DELETE' })
  )
  expect(writes).toContainEqual(
    expect.objectContaining({
      path: 'orders/order/items/id1',
      method: 'PATCH',
      body: expect.objectContaining({ name: '변경' }),
    })
  )
  expect(writes.filter((w) => w.path === 'orders')).toHaveLength(1)
})
test('대기 중 개명한 매칭 대상은 이전 이름으로 열지 않고 다음 탭에서 같은 ID와 새 이름을 쓴다', async () => {
  const { match, release } = await setup()
  act(() => {
    void match(1)
  })
  const row = mockTable.rows[0]
  act(() =>
    mockTable.onChange([
      { ...row, items: row.items.map((p, i) => (i === 1 ? { ...p, name: '수정' } : p)) },
    ])
  )
  await act(async () => release(response({ orders: [saved] })))
  expect(mockMatch).not.toHaveBeenCalled()
  await act(async () => {
    await match(1)
  })
  expect(mockMatch).toHaveBeenCalledWith(
    expect.objectContaining({ itemId: 'id1', rawName: '수정' })
  )
})
test('주문 저장이 실패하면 매칭하지 않고 임시 입력을 보존한다', async () => {
  const { match, release } = await setup()
  act(() => {
    void match(1)
  })
  await act(async () => release(response({ message: '실패' }, false)))
  expect(mockTable.rows[0].tempId).toBe('temp-a')
  expect(mockMatch).not.toHaveBeenCalled()
  expect(toast.error).toHaveBeenCalledWith('실패')
})
test('채널 필수 정보와 매칭이 갖춰져야 완료 가능하다', async () => {
  await setup()
  const complete = screen.getByRole('button', { name: '처리 완료' })
  expect(complete).toBeEnabled()
  const row = { ...draft(), channelId: 'strict' }
  act(() => mockTable.onChange([row]))
  expect(complete).toBeDisabled()
  act(() => mockTable.onChange([{ ...row, orderNumber: '1', paymentAmount: '100' }]))
  expect(complete).toBeEnabled()
  act(() => mockTable.onChange([{ ...draft(), items: [{ name: '상품', quantity: 1 }] }]))
  expect(complete).toBeDisabled()
})

test('주문일자가 비어 있는 다른 행은 남기고 정상 주문만 생성해 매칭한다', async () => {
  const { match, release, writes } = await setup()
  act(() => mockTable.onChange([draft(), { ...draft(), tempId: 'temp-b', orderDate: '' }]))
  act(() => {
    void match(0)
  })
  expect(writes[0].body).toMatchObject({
    orders: [expect.objectContaining({ orderDate: '2026-12-18' })],
  })
  await act(async () => release(response({ orders: [saved] })))
  expect(mockTable.rows.map((r) => r.tempId)).toEqual(['order', 'temp-b'])
  expect(mockMatch).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'id0' }))
})
test('매칭 저장 중 새 임시 주문이 추가되면 strict 완료는 차단한다', async () => {
  const { upload, writes, release } = await setup()
  fireEvent.click(screen.getByRole('button', { name: '처리 완료' }))
  const confirm = screen.getByRole('button', { name: '완료' })
  fireEvent.click(upload)
  act(() => mockTable.onChange([...mockTable.rows, { ...draft(), tempId: 'temp-b', phone: '' }]))
  fireEvent.click(confirm)
  await act(async () => release(response({ orders: [saved] })))
  expect(writes.map((w) => w.path)).toEqual(['orders'])
  expect(mockTable.rows.map((r) => r.tempId)).toEqual(['order', 'temp-b'])
})
test('주소가 있는 미입력 임시 주문만 우편번호를 조회하고 생성 요청에 포함한다', async () => {
  const { upload, writes, release } = await setup()
  act(() => mockTable.onChange([draft(), { ...draft(), tempId: 'temp-b', address: '' }]))
  fireEvent.click(screen.getByRole('button', { name: '우편번호 자동조회' }))
  await waitFor(() => expect(mockTable.rows[0].postalCode).toBe('00001'))
  expect(writes[0].body).toEqual({ items: [{ id: 'temp-a', address: '예시로' }] })
  fireEvent.click(upload)
  await act(async () => release(response({ orders: [saved] })))
  expect(writes[1].body).toMatchObject({
    orders: [expect.objectContaining({ postalCode: '00001' })],
  })
  expect(screen.getByText('파일 선택')).toBeVisible()
})

test('상품 변경분 저장 실패 후 재시도해도 주문 생성과 성공한 삭제를 반복하지 않는다', async () => {
  const { match, release, writes } = await setup(true)
  act(() => {
    void match(2)
  })
  const row = mockTable.rows[0]
  act(() =>
    mockTable.onChange([{ ...row, items: [{ ...row.items[1], name: '변경' }, row.items[2]] }])
  )
  await act(async () => release(response({ orders: [saved] })))
  expect(mockMatch).not.toHaveBeenCalled()
  expect(toast.error).toHaveBeenCalledWith('후속 저장 실패')
  await act(async () => {
    await match(1)
  })
  expect(mockMatch).toHaveBeenCalledWith(
    expect.objectContaining({ orderId: 'order', itemId: 'id2' })
  )
  expect(writes.map((w) => w.method)).toEqual(['POST', 'DELETE', 'PATCH', 'PATCH'])
})

test('저장 주문에 상품을 추가할 때 이름 blur와 매칭이 신규 상품 POST를 공유한다', async () => {
  const { match, writes } = await setup()
  act(() =>
    mockTable.onChange([
      {
        ...draft(),
        tempId: 'order',
        items: [
          { name: '동일', quantity: 1 },
          { name: '동일', quantity: 1 },
        ],
      },
    ])
  )
  const product = mockTable.rows[0].items[1]
  await act(async () => {
    await Promise.all([mockTable.onItemNameCommit!('order', 1, product.name, product), match(1)])
  })
  expect(writes.map((w) => w.path)).toEqual(['orders/order/items'])
  expect(mockTable.rows[0].items.map((i) => i.itemId)).toEqual([undefined, 'extra'])
  expect(mockMatch).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'extra' }))
})

test('A 생성 대기 중 입력을 마친 B는 한 번만 추가 생성하고 B 매칭을 연다', async () => {
  const { match, writes, release } = await setup()
  const b = { ...draft(), tempId: 'temp-b', recipientName: '두번째', phone: '' }
  act(() => mockTable.onChange([draft(), b]))
  act(() => {
    void match(0)
  })
  act(() => mockTable.onChange([mockTable.rows[0], { ...mockTable.rows[1], phone: '111' }]))
  act(() => {
    void mockTable.onOpenMatch!(mockTable.rows[1], 1)
  })
  expect(writes).toHaveLength(1)
  expect(mockMatch).not.toHaveBeenCalled()
  await act(async () => release(response({ orders: [saved] })))
  expect(writes.map((w) => w.body)).toMatchObject([
    { orders: [{ recipientName: '김예시' }] },
    { orders: [{ recipientName: '두번째' }] },
  ])
  expect(mockMatch).toHaveBeenCalledWith(
    expect.objectContaining({ orderId: 'order-b', itemId: 'b-id1' })
  )
  expect(toast.error).not.toHaveBeenCalled()
})

test('일부 생성 실패 시 성공한 A는 매칭하고 실패한 B만 임시 행으로 남겨 오류를 알린다', async () => {
  const { match, writes, release } = await setup()
  act(() =>
    mockTable.onChange([draft(), { ...draft(), tempId: 'temp-b', recipientName: '두번째' }])
  )
  act(() => {
    void match(0)
  })
  await act(async () =>
    release(
      response({ orders: [saved], errors: [{ index: 1, message: '채널을 찾을 수 없습니다' }] })
    )
  )
  expect(mockMatch).toHaveBeenCalledWith(
    expect.objectContaining({ orderId: 'order', itemId: 'id0' })
  )
  expect(mockTable.rows.map((row) => row.tempId)).toEqual(['order', 'temp-b'])
  expect(writes).toHaveLength(1)
  expect(toast.error).toHaveBeenCalledTimes(1)
  expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/주문 2.*채널을 찾을 수 없습니다/))
})
