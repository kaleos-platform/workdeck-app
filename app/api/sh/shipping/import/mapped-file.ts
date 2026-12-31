import { createHash } from 'node:crypto'
import { NextResponse } from 'next/server'
import { errorResponse } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { parseWithMapping, type ColumnMapping } from '@/lib/del/channel-import-parser'
import { decryptXlsxBuffer, isEncryptedXlsx, WrongPasswordError } from '@/lib/sh/xlsx-encryption'

// 미리보기와 실제 등록이 같은 원본 행·열 매핑·복호화·판매채널을 사용한다.
export async function readMappedFile(formData: FormData, spaceId: string) {
  const file = formData.get('file')
  const batchId = formData.get('batchId') as string | null
  const channelId = formData.get('channelId') as string | null
  const mappingJson = formData.get('columnMapping') as string | null
  const retryRowsJson = formData.get('retryRows')
  const retryFileId = formData.get('retryFileId')

  if (!file || typeof file === 'string') return errorResponse('파일이 필요합니다', 400)
  if (typeof batchId !== 'string' || !batchId) return errorResponse('batchId가 필요합니다', 400)
  if (typeof channelId !== 'string' || channelId.trim() === '')
    return errorResponse('판매채널을 지정해 주세요', 400)
  if (!mappingJson) return errorResponse('columnMapping이 필요합니다', 400)

  let retryRows: Set<number> | undefined
  if (retryRowsJson != null || retryFileId != null) {
    if (
      typeof retryRowsJson !== 'string' ||
      typeof retryFileId !== 'string' ||
      !/^[0-9a-f]{64}$/.test(retryFileId)
    ) {
      return errorResponse('retryRows와 유효한 retryFileId를 함께 지정해 주세요', 400)
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(retryRowsJson)
    } catch {
      return errorResponse('retryRows JSON이 유효하지 않습니다', 400)
    }
    if (
      !Array.isArray(parsed) ||
      parsed.length === 0 ||
      parsed.some((row) => !Number.isSafeInteger(row) || row < 1) ||
      new Set(parsed).size !== parsed.length
    ) {
      return errorResponse('retryRows는 중복 없는 원본 행 번호 배열이어야 합니다', 400)
    }
    retryRows = new Set(parsed)
  }

  // 배송 묶음 확인
  const batch = await prisma.delBatch.findUnique({
    where: { id: batchId },
    select: { spaceId: true, status: true },
  })
  if (!batch || batch.spaceId !== spaceId) {
    return errorResponse('배송 묶음을 찾을 수 없습니다', 404)
  }
  if (batch.status !== 'DRAFT') {
    return errorResponse('완료된 배송 묶음에는 추가할 수 없습니다', 400)
  }

  let mapping: ColumnMapping
  try {
    mapping = JSON.parse(mappingJson)
  } catch {
    return errorResponse('columnMapping JSON이 유효하지 않습니다', 400)
  }

  let buffer = await file.arrayBuffer()
  // 복호화 전 원본 바이트를 비교해 다른 파일의 동일 행 번호가 등록되는 것을 막는다.
  const fileId = createHash('sha256').update(new Uint8Array(buffer)).digest('hex')
  if (retryRows && retryFileId !== fileId) {
    return NextResponse.json(
      { message: '처음 업로드한 파일을 다시 선택해 주세요', code: 'RETRY_FILE_MISMATCH' },
      { status: 400 }
    )
  }
  const password = (formData.get('password') as string | null) ?? ''

  if (isEncryptedXlsx(buffer)) {
    if (!password) {
      return NextResponse.json(
        { error: '비밀번호로 보호된 파일입니다', code: 'ENCRYPTED_FILE_PASSWORD_REQUIRED' },
        { status: 422 }
      )
    }
    try {
      buffer = await decryptXlsxBuffer(buffer, password)
    } catch (err) {
      if (err instanceof WrongPasswordError) {
        return NextResponse.json(
          { error: '비밀번호가 올바르지 않습니다', code: 'WRONG_PASSWORD' },
          { status: 422 }
        )
      }
      return errorResponse('암호화된 파일을 복호화하지 못했습니다', 400)
    }
  }

  let rows: import('@/lib/del/channel-import-parser').ParsedOrderRow[]
  let parseErrors: ReturnType<typeof parseWithMapping>['errors']
  try {
    const result = parseWithMapping(buffer, mapping)
    rows = result.rows
    parseErrors = result.errors
  } catch {
    return errorResponse(
      '파일 파싱 중 오류가 발생했습니다. 올바른 Excel/CSV 파일인지 확인해 주세요',
      400
    )
  }

  if (retryRows) {
    const sourceRows = new Set([
      ...rows.map((row) => row.sourceRowNumber),
      ...parseErrors.map((error) => error.row),
    ])
    if ([...retryRows].some((row) => !sourceRows.has(row))) {
      return errorResponse('retryRows에 파일에 없는 원본 행 번호가 포함되어 있습니다', 400)
    }
    // 매핑 변경으로 그룹이 달라져도 이미 성공한 행은 그룹화 전에 제외한다.
    rows = rows.filter((row) => retryRows.has(row.sourceRowNumber))
    parseErrors = parseErrors.filter((error) => retryRows.has(error.row))
  }

  // N배송 자동 수집으로 이미 들어온 주문(대표 채널 = 이 채널)은 엑셀로 다시 넣지 않는다 — 재고 이중 차감 방지.
  const orderNumbers = [...new Set(rows.map((r) => r.orderNumber).filter((n): n is string => !!n))]
  const lookup = new Set(orderNumbers)
  for (const error of parseErrors) if (error.orderNumber) lookup.add(error.orderNumber)
  const autoCollected =
    lookup.size > 0
      ? new Set(
          (
            await prisma.delOrder.findMany({
              where: {
                spaceId,
                orderNumber: { in: [...lookup] },
                batch: { source: 'NAVER_API' },
                channel: { representativeChannelId: channelId },
              },
              select: { orderNumber: true },
            })
          ).map((o) => o.orderNumber)
        )
      : new Set<string | null>()

  // ponytail: 주문번호가 없는 행은 안정적인 식별자가 없어 재업로드 중복을 막을 수 없다.
  const scope = { spaceId, batchId, channelId, orderType: 'NORMAL' as const }
  return { scope, buffer, fileId, rows, parseErrors, mapping, autoCollected, orderNumbers }
}
