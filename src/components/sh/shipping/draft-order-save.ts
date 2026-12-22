import type { OrderRow } from './registration-table'
import type { OrderProduct } from './order-product-fields'
import { MAX_ITEMS_PER_ORDER } from '@/lib/sh/shipping-constants'

type CreatedItem = { id: string; name: string; quantity: number }
type CreatedOrder = { index: number; id: string; items: CreatedItem[] }
export type DraftReceipt = {
  orderId: string
  fields: ReturnType<typeof orderFields>
  items: Map<string, CreatedItem>
}

function orderFields(row: OrderRow) {
  return {
    shippingMethodId: row.shippingMethodId,
    channelId: row.channelId || null,
    recipientName: row.recipientName,
    phone: row.phone,
    address: row.address,
    postalCode: row.postalCode,
    deliveryMessage: row.deliveryMessage,
    orderDate: row.orderDate,
    orderNumber: row.orderNumber,
    paymentAmount: row.paymentAmount ? Number(row.paymentAmount) : null,
    memo: row.memo,
    // 교환 4필드 — NORMAL 이면 서버가 나머지를 비운다
    orderType: row.orderType,
    originalOrderNumber:
      row.orderType === 'EXCHANGE' ? row.originalOrderNumber.trim() || null : null,
    returnLocationId: row.orderType === 'EXCHANGE' ? row.returnLocationId || null : null,
    returnOptionId: row.orderType === 'EXCHANGE' ? row.returnOptionId || null : null,
  }
}

function productFields({ name, quantity, optionId }: OrderProduct) {
  return { name, quantity, optionId }
}

const path = '/api/sh/shipping/orders'
async function send(url: string, method: string, body?: unknown) {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data?.message ?? '주문 저장 실패')
  return data
}

// DB의 반환 순서와 무관하게 요청 시점의 상품에만 ID를 배정한다.
// 이름·수량이 같은 별도 행도 응답 하나를 두 번 소비하지 않는다.
function receipt(row: OrderRow, created: CreatedOrder): DraftReceipt {
  const remaining = [...created.items]
  const items = new Map<string, CreatedItem>()
  for (const product of row.items) {
    if (!product.name) continue
    const idx = remaining.findIndex(
      (i) => i.name === product.name && i.quantity === product.quantity
    )
    if (idx >= 0) items.set(product.clientKey!, remaining.splice(idx, 1)[0])
  }
  return { orderId: created.id, fields: orderFields(row), items }
}

// 주문 생성 중 발생한 편집은 다음 저장에서 상품 단위로만 전송한다.
// 각 성공 직후 결과를 기록하므로 후속 저장 실패를 재시도해도 주문을 다시 만들지 않는다.
async function syncChanges(saved: DraftReceipt, row: OrderRow) {
  const url = path + '/' + saved.orderId
  const fields = orderFields(row)
  if (JSON.stringify(saved.fields) !== JSON.stringify(fields)) {
    if (!fields.recipientName || !fields.phone || !fields.address || !fields.orderDate)
      throw new Error('변경된 주문의 필수 정보를 입력해 주세요')
    await send(url, 'PATCH', fields)
    saved.fields = fields
  }
  const named = row.items.filter((i) => i.name)
  for (const [key, item] of saved.items) {
    if (named.some((i) => i.clientKey === key)) continue
    await send(url + '/items/' + item.id, 'DELETE')
    saved.items.delete(key)
  }
  for (const product of named) {
    const key = product.clientKey!
    const previous = saved.items.get(key)
    const { name, quantity } = product
    if (!previous) {
      const data = await send(url + '/items', 'POST', { name, quantity })
      if (!data.item?.id) throw new Error('새 상품 ID가 없습니다')
      saved.items.set(key, { id: data.item.id, name, quantity })
    } else if (name !== previous.name || quantity !== previous.quantity) {
      await send(url + '/items/' + previous.id, 'PATCH', { name, quantity })
      saved.items.set(key, { id: previous.id, name, quantity })
    }
  }
}

export async function saveDraftOrders(
  batchId: string,
  drafts: OrderRow[],
  receipts: Map<string, DraftReceipt>,
  current: (id: string) => OrderRow | undefined,
  accept: (row: OrderRow, saved: DraftReceipt) => void
) {
  const fresh = drafts.filter((r) => !receipts.has(r.tempId))
  let error: string | undefined
  if (fresh.length) {
    if (fresh.some((r) => r.items.filter((i) => i.name).length > MAX_ITEMS_PER_ORDER))
      throw new Error('주문당 상품 수 한도를 초과했습니다')
    const data = await send(path, 'POST', {
      batchId,
      orders: fresh.map((row) => ({
        ...orderFields(row),
        postalCode: row.postalCode || null,
        deliveryMessage: row.deliveryMessage || null,
        orderDate: row.orderDate || null,
        orderNumber: row.orderNumber || null,
        memo: row.memo || null,
        items: row.items.filter((i) => i.name).map(productFields),
      })),
    })
    for (const order of (data.orders ?? []) as CreatedOrder[]) {
      const row = fresh[order.index]
      if (row) receipts.set(row.tempId, receipt(row, order))
    }
    if (fresh.some((r) => !receipts.has(r.tempId)))
      error = data.errors?.[0]?.message ?? '일부 주문을 저장하지 못했습니다'
  }
  const tempToSaved = new Map<string, DraftReceipt>()
  for (const [id, saved] of receipts) {
    let row = current(id)
    while (row) {
      await syncChanges(saved, row)
      const latest = current(id)
      if (row === latest) break
      row = latest
    }
    if (row) {
      accept(row, saved)
      tempToSaved.set(id, saved)
    } else {
      // 생성 응답 전에 로컬에서 제거한 임시 주문이다.
      await send(path + '/' + saved.orderId, 'DELETE')
    }
    receipts.delete(id)
  }
  return { tempToSaved, error }
}
