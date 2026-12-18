import type { OrderRow } from './registration-table'
import type { OrderProduct } from './order-product-fields'

export type RegistrationChannel = {
  id: string
  name: string
  requireOrderNumber: boolean
  requirePayment: boolean
  requireOrderDate: boolean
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

export function getRegistrationRowValidation(row: OrderRow, channels: RegistrationChannel[]) {
  const channel = channels.find((item) => item.id === row.channelId)
  return {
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

export function isRegistrationRowComplete(row: OrderRow, channels: RegistrationChannel[]) {
  const required = getRegistrationRowValidation(row, channels)
  // 행별 수량 경고와 전체 완료 조건은 기존 판정대로 구분한다.
  return Object.entries(required).every(
    ([field, missing]) => field === 'missingQuantity' || !missing
  )
}
