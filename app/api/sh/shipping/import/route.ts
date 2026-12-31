import { NextRequest, NextResponse } from 'next/server'
import { resolveDeckContext, errorResponse } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { readMappedFile } from './mapped-file'
import { encryptOrderPii } from '@/lib/del/encryption'
import { loadItemResolver } from '@/lib/del/resolve-order-items'

/**
 * 에러 메시지를 사용자 친화적인 한글로 변환
 */
function normalizeError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err)
  if (/Foreign key constraint/i.test(msg)) {
    return '배송방식 또는 판매채널 ID가 유효하지 않습니다'
  }
  if (/Invalid (?:Date|date value)/i.test(msg) || /RangeError.*time value/i.test(msg)) {
    return '주문일자 형식이 올바르지 않습니다 (YYYY-MM-DD)'
  }
  if (/ENCRYPTION_KEY|암호화 키|암호화/i.test(msg)) {
    return '서버 암호화 설정 오류 (관리자에게 문의)'
  }
  if (/Unique constraint/i.test(msg)) {
    return '중복된 주문 데이터입니다'
  }
  return msg
}

export async function POST(req: NextRequest) {
  const resolved = await resolveDeckContext('seller-hub', { write: true })
  if ('error' in resolved) return resolved.error

  const formData = await req.formData().catch(() => null)
  if (!formData) return errorResponse('FormData가 필요합니다', 400)

  const policy = formData.get('duplicatePolicy') ?? 'skip'
  if (policy !== 'skip' && policy !== 'allow')
    return errorResponse('중복 처리 방식을 확인해 주세요', 400)
  // 화면이 확인한 번호만 허용해 미리보기 후 다른 탭에서 등록한 번호는 보호한다.
  const confirmed = new Set(policy === 'allow' ? formData.getAll('confirmedOrderNumber') : [])
  const input = await readMappedFile(formData, resolved.space.id)
  if (!('scope' in input)) return input
  const { scope, rows, parseErrors, mapping, autoCollected, fileId } = input
  const { batchId, channelId } = scope
  const shippingMethodId = formData.get('shippingMethodId') as string | null

  // 동일 주문(받는분·전화·주소·주문일자·주문번호) 행을 묶어 하나의 배송으로 등록
  // 묶인 행들의 상품은 items에 누적, 결제금액은 합산한다.
  type Group = {
    firstRowNum: number
    rows: import('@/lib/del/channel-import-parser').ParsedOrderRow[]
  }
  const groups = new Map<string, Group>()
  for (const row of rows) {
    const key = [
      row.recipientName,
      row.phone,
      row.address,
      row.orderDate,
      row.orderNumber ?? '',
    ].join('\u0000')
    const existing = groups.get(key)
    if (existing) {
      existing.rows.push(row)
    } else {
      groups.set(key, { firstRowNum: row.sourceRowNumber, rows: [row] })
    }
  }

  // 채널별 상품 별칭으로 자동 매칭 (별칭은 채널 스코프, 우선순위 fulfillments > listing > option)
  const resolveItem = await loadItemResolver(
    resolved.space.id,
    [channelId],
    Array.from(groups.values()).flatMap((g) => g.rows.map((r) => r.productName as string))
  )

  // 주문 생성
  let created = 0
  let matchedItemCount = 0
  const createErrors: { row: number; recipientName?: string; message: string }[] = []
  const naverRows = new Map<string, number[]>()
  for (const { row, orderNumber, message } of parseErrors) {
    if (orderNumber && autoCollected.has(orderNumber)) {
      const list = naverRows.get(orderNumber) ?? []
      list.push(row)
      naverRows.set(orderNumber, list)
    } else createErrors.push({ row, message })
  }
  const failedRows = new Set(createErrors.map((error) => error.row))

  // 이번 요청에서 처음 등록한 번호는 배송지가 다른 나머지 그룹도 기존대로 등록한다.
  const createdHere = new Set<string>()
  const skipped: { rows: number[]; orderNumber: string; reason: string }[] = []
  for (const group of groups.values()) {
    const first = group.rows[0]
    const rowNum = group.firstRowNum

    const orderNumber = first.orderNumber
    const sourceRows = group.rows.map((row) => row.sourceRowNumber)
    if (orderNumber && autoCollected.has(orderNumber)) {
      const list = naverRows.get(orderNumber) ?? []
      list.push(...sourceRows)
      naverRows.set(orderNumber, list)
      continue
    }

    try {
      const encrypted = encryptOrderPii({
        recipientName: first.recipientName,
        phone: first.phone,
        address: first.address,
      })

      const items = group.rows
        .filter((r) => r.productName)
        .map((r) => resolveItem(r.productName as string, r.productQuantity ?? 1))

      const hasPayment = group.rows.some((r) => r.paymentAmount != null)
      // paymentIsOrderTotal: 각 행에 동일한 "주문 총액"이 반복되는 채널 → 1회만 사용(max는 일부 행 공백에 강건).
      // 기본(false): 행별 금액을 합산.
      const paymentTotal = mapping.paymentIsOrderTotal
        ? Math.max(...group.rows.map((r) => r.paymentAmount ?? 0))
        : group.rows.reduce((sum, r) => sum + (r.paymentAmount ?? 0), 0)

      const inserted = await prisma.$transaction(async (tx) => {
        if (orderNumber) {
          // 별도 탭의 요청이 미리보기를 동시에 통과해도 앞선 커밋을 확인한 뒤 생성한다.
          const key = JSON.stringify(['shipping-import', batchId, channelId, orderNumber])
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`
          if (
            (policy === 'skip' || (confirmed.size > 0 && !confirmed.has(orderNumber))) &&
            !createdHere.has(orderNumber) &&
            (await tx.delOrder.findFirst({
              where: { ...scope, orderNumber },
              select: { id: true },
            }))
          )
            return false
        }
        const order = await tx.delOrder.create({
          data: {
            spaceId: resolved.space.id,
            batchId,
            shippingMethodId: shippingMethodId || null,
            channelId: channelId || null,
            ...encrypted,
            postalCode: first.postalCode || null,
            deliveryMessage: first.deliveryMessage || null,
            memo: first.memo || null,
            orderDate: new Date(first.orderDate),
            orderNumber: first.orderNumber || null,
            paymentAmount: hasPayment ? paymentTotal : null,
          },
        })
        for (const it of items) {
          const created = await tx.delOrderItem.create({
            data: {
              orderId: order.id,
              name: it.name,
              quantity: it.quantity,
              optionId: it.optionId,
              listingId: it.listingId,
            },
          })
          if (it.fulfillments.length > 0) {
            await tx.delOrderItemFulfillment.createMany({
              data: it.fulfillments.map((f) => ({
                orderItemId: created.id,
                optionId: f.optionId,
                quantity: f.quantity,
              })),
            })
          }
        }
        return true
      })
      if (!inserted && orderNumber) {
        skipped.push({ rows: sourceRows, orderNumber, reason: '이미 등록됨' })
        continue
      }
      if (orderNumber) createdHere.add(orderNumber)
      matchedItemCount += items.filter(
        (it) => it.optionId || it.listingId || it.fulfillments.length > 0
      ).length
      created++
    } catch (err) {
      // 수취인명(PII)은 서버 로그에서 제외 — 행 번호로 위치 식별 가능
      console.error('[del/import]', { row: rowNum, error: err })
      createErrors.push({
        row: rowNum,
        recipientName: first.recipientName,
        message: normalizeError(err),
      })
      for (const row of group.rows) failedRows.add(row.sourceRowNumber)
    }
  }

  for (const [orderNumber, numbers] of naverRows) {
    skipped.push({
      orderNumber,
      rows: numbers.sort((a, b) => a - b),
      reason: 'N배송 자동 수집 주문',
    })
  }
  return NextResponse.json({
    totalRows: rows.length + parseErrors.length,
    created,
    matchedItemCount,
    skippedCount: skipped.length,
    skipped,
    errorCount: createErrors.length,
    errors: createErrors.slice(0, 50),
    ...(failedRows.size > 0 && {
      retryRows: [...failedRows].sort((a, b) => a - b),
      retryFileId: fileId,
    }),
  })
}
