import { NextRequest, NextResponse } from 'next/server'
import { resolveDeckContext, errorResponse } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { productOptionSchema } from '@/lib/sh/schemas'
import { lockStockLevel, setStockLevel } from '@/lib/inv/movement-processor'
import { getTodayStrKst } from '@/lib/date-range'

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ productId: string; optionId: string }> }
) {
  const resolved = await resolveDeckContext('seller-hub')
  if ('error' in resolved) return resolved.error

  const { productId, optionId } = await params

  // 상품이 이 Space에 속하는지 확인
  const product = await prisma.invProduct.findFirst({
    where: { id: productId, spaceId: resolved.space.id },
    select: { id: true },
  })
  if (!product) return errorResponse('상품을 찾을 수 없습니다', 404)

  const option = await prisma.invProductOption.findFirst({
    where: { id: optionId, productId },
  })
  if (!option) return errorResponse('옵션을 찾을 수 없습니다', 404)

  // totalStock 집계
  const stockAgg = await prisma.invStockLevel.aggregate({
    where: { optionId },
    _sum: { quantity: true },
  })

  return NextResponse.json({ option: { ...option, totalStock: stockAgg._sum.quantity ?? 0 } })
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ productId: string; optionId: string }> }
) {
  const resolved = await resolveDeckContext('seller-hub', { write: true })
  if ('error' in resolved) return resolved.error

  const { productId, optionId } = await params

  // 상품이 이 Space에 속하는지 확인
  const product = await prisma.invProduct.findFirst({
    where: { id: productId, spaceId: resolved.space.id },
    select: { id: true },
  })
  if (!product) return errorResponse('상품을 찾을 수 없습니다', 404)

  // 옵션이 해당 상품에 속하는지 확인
  const existing = await prisma.invProductOption.findFirst({
    where: { id: optionId, productId },
    select: { id: true },
  })
  if (!existing) return errorResponse('옵션을 찾을 수 없습니다', 404)

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return errorResponse('잘못된 요청 형식입니다', 400)
  }

  const parsed = productOptionSchema.partial().safeParse(body)
  if (!parsed.success) {
    return errorResponse('invalid input', 400, { errors: parsed.error.flatten() })
  }

  const {
    name,
    sku,
    costPrice,
    costVatIncluded,
    retailPrice,
    sizeLabel,
    setSizeLabel,
    attributeValues,
  } = parsed.data

  const option = await prisma.invProductOption.update({
    where: { id: optionId },
    data: {
      ...(name !== undefined && { name }),
      ...(sku !== undefined && { sku: sku ?? null }),
      ...(costPrice !== undefined && { costPrice: costPrice ?? null }),
      ...(costVatIncluded !== undefined && { costVatIncluded }),
      ...(retailPrice !== undefined && { retailPrice: retailPrice ?? null }),
      ...(sizeLabel !== undefined && { sizeLabel: sizeLabel ?? null }),
      ...(setSizeLabel !== undefined && { setSizeLabel: setSizeLabel ?? null }),
      ...(attributeValues !== undefined && { attributeValues }),
    },
  })

  return NextResponse.json({ option })
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ productId: string; optionId: string }> }
) {
  const resolved = await resolveDeckContext('seller-hub', { write: true })
  if ('error' in resolved) return resolved.error
  const spaceId = resolved.space.id

  const { productId, optionId } = await params
  // 재고가 남은 옵션은 사용자가 「0으로 조정하고 삭제」를 확인했을 때만 지운다
  const zeroStock = req.nextUrl.searchParams.get('zeroStock') === '1'

  // 상품이 이 Space에 속하는지 확인
  const product = await prisma.invProduct.findFirst({
    where: { id: productId, spaceId },
    select: { id: true },
  })
  if (!product) return errorResponse('상품을 찾을 수 없습니다', 404)

  // 옵션이 해당 상품에 속하는지 확인
  const existing = await prisma.invProductOption.findFirst({
    where: { id: optionId, productId },
    select: { id: true },
  })
  if (!existing) return errorResponse('옵션을 찾을 수 없습니다', 404)

  // 재고가 남은 옵션을 그냥 지우면 soft-delete 경로에서 재고 현황·대조에서 옵션이
  // 사라지면서 그 수량만 장부에 떠돌게 된다. 플래그가 없으면 남은 수량을 알려 UI가 확인을 받게 한다.
  // 합계가 0이어도 위치별 +/- 가 상쇄된 재고가 있으면 막는다 — remaining 은 위치별 절대값 합
  // (합계를 주면 0이 돼 UI가 zeroStock 없이 재시도 → 409 반복).
  const levels = await prisma.invStockLevel.findMany({
    where: { optionId, quantity: { not: 0 } },
    select: { quantity: true },
  })
  const remaining = levels.reduce((sum, l) => sum + Math.abs(l.quantity), 0)
  if (remaining !== 0 && !zeroStock) {
    const net = levels.reduce((sum, l) => sum + l.quantity, 0)
    return errorResponse(
      net === 0
        ? `합계는 0개지만 위치별로 상쇄된 재고(${remaining.toLocaleString('ko-KR')}개)가 남아 있습니다. 위치별 재고를 0으로 조정하고 삭제할지 확인하세요`
        : `재고가 ${remaining.toLocaleString('ko-KR')}개 남아 있습니다. 재고를 0으로 조정하고 삭제할지 확인하세요`,
      409,
      { remaining }
    )
  }

  // 삭제 차단 테이블 존재 여부 병렬 확인 (Restrict FK 관계)
  // reorderAccuracy는 reorderItem 없이 잔존할 수 있으므로(plan CONSUMED 후 item 편집 등)
  // 별도로 확인해야 한다. 누락 시 하드삭제 경로로 빠져 FK Restrict 위반 → 500.
  const [runItem, scenarioItem, listingItem, fulfillment, reorderItem, reorderAccuracy] =
    await Promise.all([
      prisma.productionRunItem.findFirst({ where: { optionId }, select: { id: true } }),
      prisma.pricingScenarioItem.findFirst({ where: { optionId }, select: { id: true } }),
      prisma.productListingItem.findFirst({ where: { optionId }, select: { id: true } }),
      prisma.delOrderItemFulfillment.findFirst({ where: { optionId }, select: { id: true } }),
      prisma.reorderPlanItem.findFirst({ where: { optionId }, select: { id: true } }),
      prisma.reorderPlanAccuracy.findFirst({ where: { optionId }, select: { id: true } }),
    ])

  const blockers: string[] = []
  if (runItem) blockers.push('생산 차수')
  if (scenarioItem) blockers.push('가격 시뮬레이션')
  if (listingItem) blockers.push('판매채널 상품 구성')
  if (fulfillment) blockers.push('배송주문 이행 기록')
  if (reorderItem || reorderAccuracy) blockers.push('발주 계획')

  const result = await prisma.$transaction(async (tx) => {
    let adjusted = false
    if (zeroStock) {
      // 위치별로 0을 만든다 — 합계가 0이어도 +/- 가 섞인 위치는 각각 조정.
      // 화면 「조정」(movement-processor ADJUSTMENT)과 같은 잠금·기록 형태. 교착 방지로 위치 순 정렬.
      const levels = await tx.invStockLevel.findMany({
        where: { optionId, quantity: { not: 0 } },
        select: { locationId: true },
        orderBy: { locationId: 'asc' },
      })
      const movementDate = new Date(getTodayStrKst())
      for (const { locationId } of levels) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${optionId} || ':' || ${locationId}))`
        await lockStockLevel(tx, optionId, locationId)
        const { before } = await setStockLevel(tx, spaceId, optionId, locationId, 0)
        if (before === 0) continue
        await tx.invMovement.create({
          data: {
            spaceId,
            optionId,
            locationId,
            type: 'ADJUSTMENT',
            quantity: -before,
            movementDate,
            reason: '옵션 삭제',
          },
        })
        adjusted = true
      }
    }

    // 생산 차수·발주 등 연결 기록이 있는 옵션은 완전삭제 시 FK Restrict로 막힌다.
    // 대신 소프트삭제(deletedAt) 처리하여 연결 기록에는 옵션 값이 계속 표시되도록 보존한다.
    // 재고를 0으로 조정했으면 그 기록(과 이동 이력)이 cascade로 사라지지 않게 역시 소프트삭제.
    // 목록/피커는 deletedAt: null 필터로 이 옵션을 제외한다.
    if (blockers.length > 0 || adjusted) {
      if (blockers.length === 0) {
        // 조정 때문에 soft 로 돌린 경우 — 하드 삭제였다면 지워졌을 주문 별칭 매핑을 똑같이 지운다.
        // 남겨 두면 주문 매칭(resolve-order-items)이 deletedAt 을 안 봐서 숨은 옵션 재고를 다시 깎는다.
        await tx.channelProductAliasFulfillment.deleteMany({ where: { optionId } })
        await tx.channelProductAlias.deleteMany({ where: { optionId } })
      }
      await tx.invProductOption.update({
        where: { id: optionId },
        data: { deletedAt: new Date() },
      })
      return 'soft' as const
    }

    // 연결 기록 없음 — 완전삭제 (ChannelProductAliasFulfillment 먼저 삭제)
    await tx.channelProductAliasFulfillment.deleteMany({ where: { optionId } })
    await tx.invProductOption.delete({ where: { id: optionId } })
    return 'hard' as const
  })

  if (result === 'soft') return NextResponse.json({ ok: true, softDeleted: true })
  return new NextResponse(null, { status: 204 })
}
