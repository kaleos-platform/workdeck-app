import type { OrderRow } from './registration-table'
import type { OrderProduct } from './order-product-fields'

export type RegistrationChannel = {
  id: string
  name: string
  requireOrderNumber: boolean
  requirePayment: boolean
  requireOrderDate: boolean
}

export type RegistrationLocation = { id: string; name: string; type: string }

/** 자사 위치로 회수 입고하는 교환 행인가 — 3PL(THIRD_PARTY)·위치 없음은 기록하지 않는다. */
export function isOwnReturnLocation(row: OrderRow, locations: RegistrationLocation[]) {
  if (row.orderType !== 'EXCHANGE' || !row.returnLocationId) return false
  const loc = locations.find((l) => l.id === row.returnLocationId)
  return !!loc && loc.type !== 'THIRD_PARTY'
}

export function isOrderProductMatched(item: OrderProduct) {
  return !!item.optionId || !!item.listingId || (item.fulfillments?.length ?? 0) > 0
}

export function isRegistrationRowSavable(row: OrderRow) {
  return (
    !!(row.recipientName && row.phone && row.address) &&
    row.items.some((item) => item.name && item.quantity >= 1)
  )
}

export function getRegistrationRowValidation(
  row: OrderRow,
  channels: RegistrationChannel[],
  locations: RegistrationLocation[] = []
) {
  const channel = channels.find((item) => item.id === row.channelId)
  const exchange = row.orderType === 'EXCHANGE'
  const ownReturn = isOwnReturnLocation(row, locations)
  const named = row.items.filter((item) => item.name)
  return {
    // 교환: 원 주문번호 필수, 자사 위치 회수면 회수 상품 + 단일 상품(판매채널 묶음 제외) — 묶음 완료 서버 검증과 같다
    missingOriginalOrderNumber: exchange && !row.originalOrderNumber.trim(),
    missingReturnOption: ownReturn && !row.returnOptionId,
    returnItemsNotSingle:
      ownReturn &&
      (named.length > 1 ||
        named.some((item) => !!item.listingId || (item.fulfillments?.length ?? 0) > 0)),
    missingShipping: !row.shippingMethodId,
    missingChannel: !channel,
    missingRecipient: !row.recipientName,
    missingPhone: !row.phone,
    missingAddress: !row.address,
    missingProducts: !row.items.some((item) => item.name && item.quantity >= 1),
    missingQuantity: row.items.some((item) => !!item.name && (!item.quantity || item.quantity < 1)),
    missingOrderDate: !!channel?.requireOrderDate && !row.orderDate,
    missingOrderNumber: !!channel?.requireOrderNumber && !row.orderNumber,
    missingPayment: !!channel?.requirePayment && !row.paymentAmount,
  }
}

export function isRegistrationRowComplete(
  row: OrderRow,
  channels: RegistrationChannel[],
  locations: RegistrationLocation[] = []
) {
  const required = getRegistrationRowValidation(row, channels, locations)
  // 행별 수량 경고와 전체 완료 조건은 기존 판정대로 구분한다.
  return Object.entries(required).every(
    ([field, missing]) => field === 'missingQuantity' || !missing
  )
}

export type ExchangePrefill = {
  channelId: string
  originalOrderNumber: string
  name: string
  quantity: number
  optionId: string
  shippingMethodId: string
}

const ID = /^[A-Za-z0-9_-]{1,64}$/

/**
 * 채널 주문 대조의 「교환 배송 등록」 링크 파라미터 검증(`?exchange=1&ch&orig&name&qty&opt&method`).
 * 받는분·전화·주소는 URL 에 싣지 않는다. 채널이 활성 목록에 없으면 전체 무시, 나머지는 값별로 무시한다.
 * opt 는 형식만 본다 — 저장할 때 서버가 Space 를 다시 검증한다.
 */
export function parseExchangePrefill(
  params: { get(name: string): string | null },
  channels: Array<{ id: string }>,
  methods: Array<{ id: string }>
): ExchangePrefill | null {
  if (params.get('exchange') !== '1') return null
  const ch = params.get('ch') ?? ''
  if (!channels.some((c) => c.id === ch)) return null
  const orig = (params.get('orig') ?? '').trim().slice(0, 100)
  if (!orig) return null
  const qtyRaw = params.get('qty') ?? ''
  const qty = /^\d{1,3}$/.test(qtyRaw) ? Number(qtyRaw) : 0
  const opt = params.get('opt') ?? ''
  const method = params.get('method') ?? ''
  return {
    channelId: ch,
    originalOrderNumber: orig,
    name: (params.get('name') ?? '').trim().slice(0, 200),
    quantity: qty >= 1 && qty <= 999 ? qty : 1,
    optionId: ID.test(opt) ? opt : '',
    shippingMethodId: ID.test(method) && methods.some((m) => m.id === method) ? method : '',
  }
}
