/**
 * 배송 묶음 완료 시 위치 재고 차감 — 출고 위치(locationId)가 설정된 배송 방식의 주문만.
 * 예: "3PL" 배송 방식 → 3PL 창고 위치 OUTBOUND. 멱등: delBatchId 기존 movement 있으면 skip.
 * 호출 측 트랜잭션 내에서 사용한다 (배치 완료 tx).
 */

import {
  applyBatchOutbound,
  MovementError,
  type BatchOutboundItem,
} from '@/lib/inv/movement-processor'
import { prisma } from '@/lib/prisma'

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0]

// 삭제(소프트삭제)된 옵션에 매칭된 주문 품목이 있으면 묶음 완료 전체를 막는다 — 일부만 차감 금지.
export const DELETED_OPTION_MATCH_MESSAGE =
  '삭제된 옵션이 매칭된 주문이 있습니다. 주문 상품을 다시 매칭하세요'

export const EXCHANGE_REQUIRED_MESSAGE =
  '교환 주문에 원 주문번호와 판매채널이 필요합니다. 주문을 수정하세요'
export const EXCHANGE_RETURN_OPTION_MESSAGE =
  '자사 위치로 회수하는 교환 주문에는 회수 상품이 필요합니다. 회수 상품을 고르거나 「입고 안 함」으로 바꾸세요'
export const EXCHANGE_RETURN_SINGLE_MESSAGE =
  '자사 위치 회수 입고는 상품 1개(판매채널 묶음 제외) 교환만 가능합니다. 「입고 안 함」으로 등록하고 회수분은 재고 입출고에서 기록하세요'

export async function applyBatchOutboundForBatch(
  tx: Tx,
  spaceId: string,
  batchId: string,
  movementDate: Date
): Promise<void> {
  const alreadyMoved = await tx.invMovement.count({ where: { delBatchId: batchId } })
  if (alreadyMoved > 0) return

  // 교환 재발송 검증·회수 입고 대상 — 출고 위치 유무와 무관하게 조회한다.
  const exchangeOrders = await tx.delOrder.findMany({
    where: { batchId, spaceId, orderType: 'EXCHANGE' },
    select: {
      id: true,
      channelId: true,
      originalOrderNumber: true,
      returnLocationId: true,
      returnOptionId: true,
      returnLocation: { select: { type: true } },
      items: {
        select: {
          quantity: true,
          optionId: true,
          listingId: true,
          fulfillments: { select: { id: true } },
        },
      },
    },
  })
  const returns: BatchOutboundItem[] = []
  for (const ex of exchangeOrders) {
    if (!ex.originalOrderNumber?.trim() || !ex.channelId) {
      throw new MovementError(EXCHANGE_REQUIRED_MESSAGE, 400)
    }
    // 자사 위치로 회수 입고(3PL·위치 없음은 기록하지 않는다)
    if (!ex.returnLocationId || ex.returnLocation?.type === 'THIRD_PARTY') continue
    if (!ex.returnOptionId) throw new MovementError(EXCHANGE_RETURN_OPTION_MESSAGE, 400)
    const [only] = ex.items
    if (ex.items.length !== 1 || only.listingId || only.fulfillments.length > 0) {
      throw new MovementError(EXCHANGE_RETURN_SINGLE_MESSAGE, 400)
    }
    returns.push({
      type: 'RETURN',
      optionId: ex.returnOptionId,
      locationId: ex.returnLocationId,
      channelId: ex.channelId,
      quantity: only.quantity,
      reason: '교환 회수 입고',
      referenceId: `delOrder:${ex.id}`,
    })
  }

  const outboundLines = await tx.delOrderItem.findMany({
    where: {
      order: { batchId, shippingMethod: { locationId: { not: null } } },
    },
    select: {
      quantity: true,
      optionId: true,
      option: { select: { deletedAt: true } },
      fulfillments: {
        select: { optionId: true, quantity: true, option: { select: { deletedAt: true } } },
      },
      order: {
        select: {
          id: true,
          orderType: true,
          channelId: true,
          shippingMethod: { select: { locationId: true } },
        },
      },
    },
  })

  const hasDeleted = outboundLines.some((line) =>
    line.fulfillments.length > 0
      ? line.fulfillments.some((f) => f.option.deletedAt !== null)
      : line.option?.deletedAt != null
  )
  if (hasDeleted) throw new MovementError(DELETED_OPTION_MATCH_MESSAGE, 400)

  // 옵션×위치×채널 단위 합산 (fulfillments 있으면 팬아웃, 없으면 단일 옵션 직접 — option-demand와 동일 규칙)
  const agg = new Map<string, BatchOutboundItem>()
  const addOut = (
    optionId: string,
    locationId: string,
    channelId: string | null,
    quantity: number,
    exchangeOrderId?: string
  ) => {
    // 교환은 주문별로 분리해 「교환 출고」로 표시한다(일반 출고와 합치지 않음)
    const key = `${optionId}|${locationId}|${channelId ?? ''}${exchangeOrderId ? `|ex:${exchangeOrderId}` : ''}`
    const cur = agg.get(key)
    if (cur) cur.quantity += quantity
    else {
      agg.set(key, {
        optionId,
        locationId,
        channelId,
        quantity,
        ...(exchangeOrderId
          ? { reason: '교환 출고', referenceId: `delOrder:${exchangeOrderId}` }
          : {}),
      })
    }
  }
  for (const line of outboundLines) {
    const locationId = line.order.shippingMethod!.locationId!
    const channelId = line.order.channelId
    const ex = line.order.orderType === 'EXCHANGE' ? line.order.id : undefined
    if (line.fulfillments.length > 0) {
      for (const f of line.fulfillments) addOut(f.optionId, locationId, channelId, f.quantity, ex)
    } else if (line.optionId) {
      addOut(line.optionId, locationId, channelId, line.quantity, ex)
    }
    // 미매칭(option·fulfillment 둘 다 없음)은 옵션 귀속 불가 → 차감 제외
  }

  // OUTBOUND 와 RETURN 을 한 번에 — 잠금 정렬·delBatchId(멱등·묶음 삭제 역산)를 그대로 쓴다.
  await applyBatchOutbound(tx, spaceId, [...agg.values(), ...returns], movementDate, batchId)
}
