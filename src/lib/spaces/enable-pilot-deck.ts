import 'server-only'
import { prisma } from '@/lib/prisma'
import { writeAuditLog } from '@/lib/admin/auth'
import { isDeckReleased } from '@/lib/billing/deck-release'

export class PilotDeckError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message)
  }
}

/**
 * 준비중(released=false) 업무를 특정 Space에만 켠다 — 운영자 시범용.
 * 결제·체험 상태는 건드리지 않으므로 기존 정책·구독 항목·진행 중 청구가 있으면 거절한다.
 */
export async function enablePilotDeck(
  actorUserId: string,
  input: { spaceId: string; deckAppId: string; note: string }
) {
  const { spaceId, deckAppId, note } = input
  return prisma.$transaction(async (tx) => {
    // 같은 Space의 청구 예약·정책 변경과 같은 행 잠금으로 직렬화한다.
    await tx.$queryRaw`SELECT id FROM "Space" WHERE id=${spaceId} FOR UPDATE`
    const [space, product, instance, access, item, pendingCharge] = await Promise.all([
      tx.space.findUnique({ where: { id: spaceId }, select: { id: true } }),
      tx.billingDeckProduct.findUnique({ where: { id: deckAppId } }),
      tx.deckInstance.findUnique({
        where: { spaceId_deckAppId: { spaceId, deckAppId } },
        select: { id: true, isActive: true },
      }),
      tx.spaceDeckAccess.findUnique({
        where: { spaceId_deckAppId: { spaceId, deckAppId } },
        select: { id: true },
      }),
      tx.subscriptionItem.findFirst({
        where: { deckAppId, subscription: { spaceId } },
        select: { id: true },
      }),
      tx.billingCharge.findFirst({ where: { spaceId, status: 'PENDING' }, select: { id: true } }),
    ])
    if (!space || !product?.isActive)
      throw new PilotDeckError(404, '대상 Space 또는 업무를 찾을 수 없습니다')
    if (isDeckReleased(product))
      throw new PilotDeckError(409, '공개된 업무는 일반 경로로 켜 주세요')
    if (access || item) throw new PilotDeckError(409, '이미 이용·구독 이력이 있는 업무입니다')
    if (pendingCharge)
      throw new PilotDeckError(
        409,
        '처리 중인 청구가 있습니다. 결제 결과 확인 후 다시 시도해 주세요'
      )
    if (instance?.isActive) throw new PilotDeckError(409, '이미 켜져 있는 업무입니다')

    const reactivated = !!instance
    if (instance)
      await tx.deckInstance.update({ where: { id: instance.id }, data: { isActive: true } })
    else await tx.deckInstance.create({ data: { spaceId, deckAppId } })

    const exemptCreated = product.pricingMode === 'SUBSCRIPTION'
    if (exemptCreated)
      await tx.spaceDeckAccess.create({
        data: { spaceId, deckAppId, exemptFlag: true, exemptNote: `시범: ${note}` },
      })

    await writeAuditLog(
      actorUserId,
      'deck.pilot_enable',
      'space',
      spaceId,
      { deckAppId, note, pricingMode: product.pricingMode, reactivated, exemptCreated },
      tx
    )
    return { deckAppId, reactivated, exemptCreated }
  })
}
