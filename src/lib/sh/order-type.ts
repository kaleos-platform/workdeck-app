/**
 * 배송 주문 유형(일반/교환) — 판매·수요 집계 제외 필터와 교환 필드 서버 검증.
 * orderType 은 NOT NULL DEFAULT NORMAL 이라 `orderType: 'NORMAL'` 이 null 함정 없이 안전하다.
 */

import { prisma } from '@/lib/prisma'

export type DelOrderTypeValue = 'NORMAL' | 'EXCHANGE'

/** 판매 집계(매출·판매분석·랭킹)와 발주 수요에서 교환 재발송을 뺀다. */
export const SALES_ORDER_WHERE = { orderType: 'NORMAL' } as const

export const MAX_ORIGINAL_ORDER_NUMBER = 100

export type ExchangeFields = {
  orderType?: DelOrderTypeValue
  originalOrderNumber?: string | null
  returnLocationId?: string | null
  returnOptionId?: string | null
}

const KEYS = ['orderType', 'originalOrderNumber', 'returnLocationId', 'returnOptionId'] as const

const fail = (message: string) => ({ ok: false as const, message })

/**
 * 요청 body 의 교환 필드를 검증해 DB 저장용 부분 데이터로 만든다. 신뢰 경계라 서버에서 검증.
 * - 4필드 모두 없으면 null (변경 없음)
 * - orderType 생략 시 current(수정 대상 주문의 기존 유형)를 기준으로 본다
 * - NORMAL 이면 나머지 3필드를 비운다
 * - 위치·옵션은 반드시 spaceId 로 찾는다 (멀티테넌트)
 * - 원 주문번호 필수 검사는 묶음 완료 단계에서 한다(자동 저장 중 미완성 행 허용)
 */
export async function parseExchangeFields(
  body: Record<string, unknown> | null | undefined,
  spaceId: string,
  current: DelOrderTypeValue = 'NORMAL'
): Promise<{ ok: true; data: ExchangeFields } | { ok: false; message: string } | null> {
  if (!body || KEYS.every((k) => body[k] === undefined)) return null

  let type: DelOrderTypeValue = current
  if (body.orderType !== undefined) {
    if (body.orderType !== 'NORMAL' && body.orderType !== 'EXCHANGE') {
      return fail('주문 유형이 올바르지 않습니다')
    }
    type = body.orderType
  }

  if (type === 'NORMAL') {
    return {
      ok: true,
      data: {
        orderType: body.orderType === undefined ? undefined : 'NORMAL',
        originalOrderNumber: null,
        returnLocationId: null,
        returnOptionId: null,
      },
    }
  }

  const data: ExchangeFields = {}
  if (body.orderType !== undefined) data.orderType = 'EXCHANGE'

  if (body.originalOrderNumber !== undefined) {
    const raw = typeof body.originalOrderNumber === 'string' ? body.originalOrderNumber.trim() : ''
    data.originalOrderNumber = raw ? raw.slice(0, MAX_ORIGINAL_ORDER_NUMBER) : null
  }

  if (body.returnLocationId !== undefined) {
    const id = typeof body.returnLocationId === 'string' ? body.returnLocationId : ''
    if (id) {
      const found = await prisma.invStorageLocation.findFirst({
        where: { id, spaceId, isActive: true },
        select: { id: true },
      })
      if (!found) return fail('회수 위치를 찾을 수 없거나 비활성입니다')
    }
    data.returnLocationId = id || null
  }

  if (body.returnOptionId !== undefined) {
    const id = typeof body.returnOptionId === 'string' ? body.returnOptionId : ''
    if (id) {
      const found = await prisma.invProductOption.findFirst({
        where: { id, deletedAt: null, product: { spaceId } },
        select: { id: true },
      })
      if (!found) return fail('회수 상품을 찾을 수 없습니다')
    }
    data.returnOptionId = id || null
  }

  return { ok: true, data }
}
