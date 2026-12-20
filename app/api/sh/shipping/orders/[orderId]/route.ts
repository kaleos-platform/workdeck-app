import { NextRequest, NextResponse } from 'next/server'
import { resolveDeckContext, errorResponse } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { encryptOrderPii } from '@/lib/del/encryption'
import { MAX_ITEMS_PER_ORDER } from '@/lib/sh/shipping-constants'
import { parseExchangeFields } from '@/lib/sh/order-type'

type Params = { params: Promise<{ orderId: string }> }

export async function PATCH(req: NextRequest, { params }: Params) {
  const resolved = await resolveDeckContext('seller-hub', { write: true })
  if ('error' in resolved) return resolved.error

  const { orderId } = await params
  const order = await prisma.delOrder.findUnique({
    where: { id: orderId },
    include: { batch: { select: { status: true, source: true } } },
  })
  if (!order || order.spaceId !== resolved.space.id) {
    return errorResponse('주문을 찾을 수 없습니다', 404)
  }
  if (order.batch.source === 'NAVER_API')
    return errorResponse('N배송 자동 수집 주문은 변경할 수 없습니다', 400)
  const body = await req.json().catch(() => ({}))
  const data: Record<string, unknown> = {}

  // PII 필드 업데이트 (3개 모두 제공되어야 함)
  const trimmedName = typeof body?.recipientName === 'string' ? body.recipientName.trim() : ''
  const trimmedPhone = typeof body?.phone === 'string' ? body.phone.trim() : ''
  const trimmedAddress = typeof body?.address === 'string' ? body.address.trim() : ''
  if (trimmedName && trimmedPhone && trimmedAddress) {
    const encrypted = encryptOrderPii({
      recipientName: trimmedName,
      phone: trimmedPhone,
      address: trimmedAddress,
    })
    Object.assign(data, encrypted)
  }

  if (typeof body?.postalCode === 'string') data.postalCode = body.postalCode || null
  if (typeof body?.deliveryMessage === 'string') data.deliveryMessage = body.deliveryMessage || null
  if (body?.shippingMethodId !== undefined) {
    data.shippingMethodId =
      typeof body.shippingMethodId === 'string' ? body.shippingMethodId || null : null
  }
  if (body?.channelId !== undefined) {
    // truthy channelId가 이 space 소속인지 검증 — null/''은 채널 해제라 검증 불필요
    if (body.channelId) {
      const ch = await prisma.channel.findFirst({
        where: { id: body.channelId, spaceId: resolved.space.id },
        select: { id: true },
      })
      if (!ch) return errorResponse('채널을 찾을 수 없습니다', 400)
    }
    data.channelId = body.channelId || null
  }
  if (typeof body?.orderDate === 'string') data.orderDate = new Date(body.orderDate)
  if (typeof body?.orderNumber === 'string') data.orderNumber = body.orderNumber || null
  if (body?.paymentAmount !== undefined) {
    data.paymentAmount = body.paymentAmount != null ? Number(body.paymentAmount) : null
  }
  if (typeof body?.memo === 'string') data.memo = body.memo || null

  // 교환 필드 — 서버 검증. 완료 묶음은 회수 필드 변경 불가, 회수 입고 기록이 있으면 일반 전환 불가.
  const exchange = await parseExchangeFields(body, resolved.space.id, order.orderType)
  if (exchange && !exchange.ok) return errorResponse(exchange.message, 400)
  if (exchange?.ok) {
    if (order.batch.status === 'COMPLETED') {
      if (body.returnLocationId !== undefined || body.returnOptionId !== undefined) {
        return errorResponse('완료된 묶음은 회수 위치·상품을 바꿀 수 없습니다', 400)
      }
      if (order.orderType === 'EXCHANGE' && exchange.data.orderType === 'NORMAL') {
        const returned = await prisma.invMovement.count({
          where: {
            spaceId: resolved.space.id,
            delBatchId: order.batchId,
            type: 'RETURN',
            referenceId: `delOrder:${orderId}`,
          },
        })
        if (returned > 0) {
          return errorResponse(
            '회수 입고 기록이 있어 일반으로 바꿀 수 없습니다. 재고 조정으로 먼저 정리하세요.',
            400
          )
        }
      }
    }
    for (const [k, v] of Object.entries(exchange.data)) if (v !== undefined) data[k] = v
  }

  // 상품 업데이트
  if (Array.isArray(body?.items)) {
    await prisma.delOrderItem.deleteMany({ where: { orderId } })
    await prisma.delOrderItem.createMany({
      data: body.items
        .slice(0, MAX_ITEMS_PER_ORDER)
        .map((item: { name: string; quantity: number }) => ({
          orderId,
          name: item.name,
          quantity: item.quantity,
        })),
    })
  }

  if (Object.keys(data).length > 0) {
    await prisma.delOrder.update({ where: { id: orderId }, data })
  }

  return NextResponse.json({ success: true })
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const resolved = await resolveDeckContext('seller-hub', { write: true })
  if ('error' in resolved) return resolved.error

  const { orderId } = await params
  const order = await prisma.delOrder.findUnique({
    where: { id: orderId },
    include: { batch: { select: { status: true, source: true } } },
  })
  if (!order || order.spaceId !== resolved.space.id) {
    return errorResponse('주문을 찾을 수 없습니다', 404)
  }
  if (order.batch.source === 'NAVER_API')
    return errorResponse('N배송 자동 수집 주문은 변경할 수 없습니다', 400)

  await prisma.delOrder.delete({ where: { id: orderId } })

  return NextResponse.json({ success: true })
}
