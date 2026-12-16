import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { errorResponse, resolveDeckContext } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { collectTodos, loadSettings, reconcileChannel } from '@/lib/channel-orders/reconcile-run'

const ACK_GROUPS = ['B', 'E', 'OLD'] as const

const BodySchema = z
  .object({
    channelId: z.string().min(1).max(64),
    orderKey: z.string().min(1).max(120),
    reason: z.enum(['FACTORY_DIRECT', 'TEST', 'OTHER']),
    memo: z.string().trim().max(200).optional(),
  })
  .refine((v) => v.reason !== 'OTHER' || !!v.memo, {
    message: '기타 사유는 메모가 필요합니다',
    path: ['memo'],
  })

/**
 * 채널 주문 처리 완료. 요청의 channelId·orderKey 는 믿지 않는다 — 그 채널을 서버에서 다시 판정해
 * 지금도 B·E·오래된 미처리 후보인 키만 받고, 표시값(주문번호·상품명·묶음)은 판정 결과에서 꺼낸다.
 */
export async function POST(req: NextRequest) {
  const ctx = await resolveDeckContext('seller-hub', { write: true })
  if ('error' in ctx) return ctx.error

  const parsed = BodySchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success)
    return errorResponse(parsed.error.issues[0]?.message ?? '잘못된 요청입니다', 400)
  const { channelId, orderKey, reason, memo } = parsed.data

  // 설정은 이 Space 것만 읽는다 — 다른 Space 채널은 여기서 걸린다.
  const setting = (await loadSettings(ctx.space.id)).find((s) => s.channelId === channelId)
  if (!setting) return errorResponse('주문 관측이 켜진 판매채널을 찾을 수 없습니다', 404)

  const outcome = await reconcileChannel(setting, new Date())
  if (outcome.mode !== 'judge')
    return errorResponse('수집 상태 확인 중이라 지금은 처리할 수 없습니다', 409)

  const { groups } = collectTodos([outcome], {})
  const fullKey = `${channelId}|${orderKey}`
  for (const g of groups) {
    if (!(ACK_GROUPS as readonly string[]).includes(g.id)) continue
    const item = g.items.find((i) => i.fullKey === fullKey)
    if (!item) continue
    const data = {
      orderRef: item.f.ref,
      productName: item.f.productName ?? null,
      group: g.id,
      reason,
      memo: memo || null,
      userId: ctx.user.id,
    }
    const ack = await prisma.channelOrderAck.upsert({
      where: { channelId_orderKey: { channelId, orderKey } },
      create: { spaceId: ctx.space.id, channelId, orderKey, ...data },
      update: data,
      select: { id: true },
    })
    return NextResponse.json({ ack }, { status: 201 })
  }
  return errorResponse('이미 처리됐거나 목록에서 빠진 주문입니다. 새로고침해 주세요.', 409)
}

export async function DELETE(req: NextRequest) {
  const ctx = await resolveDeckContext('seller-hub', { write: true })
  if ('error' in ctx) return ctx.error

  const id = req.nextUrl.searchParams.get('id')
  if (!id) return errorResponse('id 가 필요합니다', 400)
  // spaceId 조건으로 다른 Space 의 처리 완료는 지울 수 없다.
  const { count } = await prisma.channelOrderAck.deleteMany({
    where: { id, spaceId: ctx.space.id },
  })
  if (count === 0) return errorResponse('처리 완료 기록을 찾을 수 없습니다', 404)
  return NextResponse.json({ ok: true })
}
