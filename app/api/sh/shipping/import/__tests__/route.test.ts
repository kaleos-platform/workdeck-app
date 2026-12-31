/**
 * @jest-environment node
 */
import { createHash } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import * as XLSX from 'xlsx'
import { prisma } from '@/lib/prisma'
import { resolveDeckContext } from '@/lib/api-helpers'
import { type ColumnMapping } from '@/lib/del/channel-import-parser'
import { decryptXlsxBuffer, isEncryptedXlsx, WrongPasswordError } from '@/lib/sh/xlsx-encryption'
import { POST } from '../route'
import { POST as preview } from '../preview/route'

jest.mock('@/lib/api-helpers', () => ({
  resolveDeckContext: jest.fn(),
  errorResponse: (message: string, status: number) => NextResponse.json({ message }, { status }),
}))
jest.mock('@/lib/prisma', () => ({
  prisma: {
    delBatch: { findUnique: jest.fn() },
    delOrder: { findMany: jest.fn() },
    $transaction: jest.fn(),
  },
}))
jest.mock('@/lib/del/encryption', () => ({
  encryptOrderPii: (data: unknown) => data,
}))
jest.mock('@/lib/del/resolve-order-items', () => ({
  loadItemResolver: jest.fn().mockResolvedValue((name: string, quantity: number) => ({
    name,
    quantity,
    optionId: 'option-1',
    listingId: null,
    fulfillments: [{ optionId: 'option-1', quantity }],
  })),
}))
jest.mock('@/lib/sh/xlsx-encryption', () => ({
  isEncryptedXlsx: jest.fn(),
  decryptXlsxBuffer: jest.fn(),
  WrongPasswordError: class extends Error {},
}))

const db = prisma as unknown as {
  delBatch: { findUnique: jest.Mock }
  delOrder: { findMany: jest.Mock }
  $transaction: jest.Mock
}
const mapping: ColumnMapping = {
  recipientName: 0,
  phone: 1,
  address: 2,
  orderDate: 3,
  productName: 4,
  productQuantity: 5,
  paymentAmount: 6,
}

function workbook(rows: unknown[][]): ArrayBuffer {
  const sheet = XLSX.utils.aoa_to_sheet([
    ['배송 주문 다운로드 안내'],
    [],
    [
      '받는분',
      '전화',
      '주소',
      '주문일시',
      '상품명',
      '수량',
      '결제금액',
      '주문번호',
      '수정 받는분',
      '수정 주소',
    ],
    ...rows,
  ])
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, sheet, '주문')
  return XLSX.write(book, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer
}

function orderRow(name: string, product: string, overrides: Partial<Record<number, unknown>> = {}) {
  const row: unknown[] = [
    name,
    '01012345678',
    '서울',
    '2026-12-31',
    product,
    1,
    100,
    '',
    name,
    '서울',
  ]
  for (const [index, value] of Object.entries(overrides)) row[Number(index)] = value
  return row
}

function fileId(buffer: ArrayBuffer) {
  return createHash('sha256').update(new Uint8Array(buffer)).digest('hex')
}

async function importFile(
  buffer: ArrayBuffer,
  columnMapping = mapping,
  fields: Record<string, string | Blob> = {},
  handler = POST
) {
  const formData = new FormData()
  formData.set('file', new Blob([buffer]), 'orders.xlsx')
  formData.set('batchId', 'batch-1')
  formData.set('channelId', 'channel-1')
  formData.set('shippingMethodId', 'shipping-1')
  formData.set('columnMapping', JSON.stringify(columnMapping))
  for (const [key, value] of Object.entries(fields)) formData.set(key, value)
  const response = (await handler(
    new NextRequest('http://localhost/api/sh/shipping/import', { method: 'POST', body: formData })
  ))!
  return { status: response.status, body: await response.json() }
}

type OrderData = {
  batchId: string
  spaceId: string
  channelId: string
  orderType?: 'NORMAL' | 'EXCHANGE'
  recipientName: string
  orderNumber: string | null
  paymentAmount: number | null
}
type ItemData = { name: string; quantity: number; orderId: string }
function sameScope(o: OrderData, scope: OrderData) {
  return (
    o.batchId === scope.batchId &&
    o.spaceId === scope.spaceId &&
    o.channelId === scope.channelId &&
    (o.orderType ?? 'NORMAL') === scope.orderType
  )
}
const lock = jest.fn()
let committedOrders: OrderData[]
let committedItems: ItemData[]
let failingProduct: string | undefined

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(resolveDeckContext).mockResolvedValue({ space: { id: 'space-1' } } as never)
  db.delBatch.findUnique.mockResolvedValue({ spaceId: 'space-1', status: 'DRAFT' })
  db.delOrder.findMany.mockImplementation(({ where }) =>
    where.batch
      ? []
      : committedOrders.filter(
          (o) => sameScope(o, where) && where.orderNumber.in.includes(o.orderNumber)
        )
  )
  jest.mocked(isEncryptedXlsx).mockReturnValue(false)
  jest.mocked(decryptXlsxBuffer).mockReset()
  committedOrders = []
  committedItems = []
  failingProduct = undefined
  // 실제 transaction처럼 콜백 전체가 성공한 뒤에만 주문과 품목을 기록한다.
  db.$transaction.mockImplementation(async (run) => {
    const orders: OrderData[] = []
    const items: ItemData[] = []
    const tx = {
      $executeRaw: lock,
      delOrder: {
        findFirst: async ({ where }: { where: OrderData }) =>
          committedOrders.find((o) => sameScope(o, where) && o.orderNumber === where.orderNumber) ??
          null,
        create: async ({ data }: { data: OrderData }) => {
          orders.push(data)
          return { id: `order-${committedOrders.length + orders.length}` }
        },
      },
      delOrderItem: {
        create: async ({ data }: { data: ItemData }) => {
          if (data.name === failingProduct) throw new Error('품목 저장 실패')
          items.push(data)
          return { id: `item-${items.length}` }
        },
      },
      delOrderItemFulfillment: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
    }
    const result = await run(tx)
    committedOrders.push(...orders)
    committedItems.push(...items)
    return result
  })
  jest.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  jest.restoreAllMocks()
})

test('여러 행의 실패 그룹을 새 매핑으로 재시도해도 성공한 원본 행은 한 번만 저장한다', async () => {
  const buffer = workbook([
    orderRow('성공', '성공-1', { 7: 'A', 8: '새 수취인', 9: '새 주소' }),
    orderRow('성공', '성공-2', { 5: 2, 6: 150, 7: 'B', 8: '새 수취인', 9: '새 주소' }),
    orderRow('실패', '실패-1', { 5: 3, 7: 'A', 8: '새 수취인', 9: '새 주소' }),
    orderRow('실패', '실패-2', { 5: 4, 7: 'B', 8: '새 수취인', 9: '새 주소' }),
  ])
  failingProduct = '실패-2'

  const first = await importFile(buffer)
  expect(first.status).toBe(200)
  expect(first.body).toMatchObject({
    totalRows: 4,
    created: 1,
    errorCount: 1,
    errors: [{ row: 6, recipientName: '실패', message: '품목 저장 실패' }],
    retryRows: [6, 7],
    retryFileId: fileId(buffer),
  })
  expect(committedOrders).toEqual([
    expect.objectContaining({
      recipientName: '성공',
      spaceId: 'space-1',
      batchId: 'batch-1',
      channelId: 'channel-1',
      shippingMethodId: 'shipping-1',
      paymentAmount: 250,
    }),
  ])

  failingProduct = undefined
  const second = await importFile(
    buffer,
    { ...mapping, recipientName: 8, address: 9, orderNumber: 7 },
    { retryRows: JSON.stringify(first.body.retryRows), retryFileId: first.body.retryFileId }
  )

  expect(second.body).toMatchObject({
    totalRows: 2,
    created: 2,
    matchedItemCount: 2,
    errorCount: 0,
    errors: [],
  })
  expect(second.body).not.toHaveProperty('retryRows')
  expect(second.body).not.toHaveProperty('retryFileId')
  expect(committedOrders.map((order) => order.orderNumber)).toEqual([null, 'A', 'B'])
  expect(committedItems.map((item) => [item.name, item.quantity])).toEqual([
    ['성공-1', 1],
    ['성공-2', 2],
    ['실패-1', 3],
    ['실패-2', 4],
  ])
})

const numbered = { ...mapping, orderNumber: 7 }
const repeatFile = () =>
  workbook([
    orderRow('가상', '상품1', { 7: 'A' }),
    orderRow('가상', '상품2', { 7: 'A' }),
    orderRow('수취인', '상품3', { 7: 'B' }),
  ])

test('재업로드는 저장 직전 검사로 기본 건너뛰고 명시적 허용만 분할 등록한다', async () => {
  const buffer = repeatFile()
  expect((await importFile(buffer, numbered)).body.created).toBe(2)
  expect((await importFile(buffer, numbered, {}, preview)).body.duplicateCount).toBe(2)
  expect(committedOrders).toHaveLength(2)
  const policies: Record<string, string>[] = [{}, { duplicatePolicy: 'skip' }]
  for (const fields of policies) {
    const { body } = await importFile(buffer, numbered, fields)
    expect(body).toMatchObject({
      created: 0,
      matchedItemCount: 0,
      errorCount: 0,
      skippedCount: 2,
      skipped: [
        { rows: [4, 5], orderNumber: 'A', reason: '이미 등록됨' },
        { rows: [6], orderNumber: 'B', reason: '이미 등록됨' },
      ],
    })
    expect(body).not.toHaveProperty('retryRows')
  }
  expect(lock).toHaveBeenCalledTimes(6)
  expect(committedItems).toHaveLength(3)
  expect((await importFile(buffer, numbered, { duplicatePolicy: 'allow' })).body).toMatchObject({
    created: 2,
    skippedCount: 0,
  })
  expect(committedOrders).toHaveLength(4)
  expect(committedItems).toHaveLength(6)
})

test('판매채널·묶음·교환이 다르면 같은 번호도 새로 등록한다', async () => {
  const buffer = repeatFile()
  await importFile(buffer, numbered)
  const contexts: Record<string, string>[] = [{ channelId: 'another' }, { batchId: 'another' }]
  for (const fields of contexts) {
    expect((await importFile(buffer, numbered, fields, preview)).body.duplicateCount).toBe(0)
    expect((await importFile(buffer, numbered, fields)).body.created).toBe(2)
  }
  for (const o of committedOrders) o.orderType = 'EXCHANGE'
  expect((await importFile(buffer, numbered, {}, preview)).body.duplicateCount).toBe(0)
  expect((await importFile(buffer, numbered)).body.created).toBe(2)
})

test('주문번호가 비면 중복 검사 없이 등록하며 잘못된 정책은 쓰기 전에 거부한다', async () => {
  const buffer = workbook([orderRow('가상', '상품', { 7: '  ' })])
  expect((await importFile(buffer, numbered, { duplicatePolicy: 'yes' })).status).toBe(400)
  expect(committedOrders).toHaveLength(0)
  await importFile(buffer, numbered)
  expect((await importFile(buffer, numbered)).body.created).toBe(1)
  expect(lock).not.toHaveBeenCalled()
})

test('미리보기는 첫 다섯 행 밖의 번호와 실패 행 범위를 반영하고 다른 Space를 거부한다', async () => {
  await importFile(repeatFile(), numbered)
  const buffer = workbook([
    ...Array.from({ length: 5 }, (_, i) => orderRow('별도', '상품', { 7: 'N' + i })),
    orderRow('가상', '상품', { 7: 'A' }),
    orderRow('다른 이름', '다른 상품', { 7: 'A' }),
  ])
  const { body } = await importFile(buffer, numbered, {}, preview)
  expect(body.sampleRows).toHaveLength(5)
  expect(body.duplicateCount).toBe(1)
  expect(
    (await importFile(buffer, numbered, { retryRows: '[4]', retryFileId: fileId(buffer) }, preview))
      .body.duplicateCount
  ).toBe(0)
  db.delBatch.findUnique.mockResolvedValue({ spaceId: 'other', status: 'DRAFT' })
  expect((await importFile(buffer, numbered, {}, preview)).status).toBe(404)
})

test('N배송은 allow에도 건너뛰며 실제 파싱 실패 행만 재시도한다', async () => {
  const buffer = workbook([
    orderRow('성공', '성공'),
    orderRow('', '복구', { 8: '수정 수취인' }),
    orderRow('N배송', '상품1', { 7: 'AUTO' }),
    orderRow('N배송', '상품2', { 7: 'AUTO' }),
  ])
  db.delOrder.findMany.mockResolvedValue([{ orderNumber: 'AUTO' }])
  expect((await importFile(buffer, numbered, {}, preview)).body.duplicateCount).toBe(0)
  const first = await importFile(buffer, numbered, { duplicatePolicy: 'allow' })
  expect(first.body).toMatchObject({
    created: 1,
    errorCount: 1,
    skippedCount: 1,
    skipped: [{ orderNumber: 'AUTO', rows: [6, 7], reason: 'N배송 자동 수집 주문' }],
    retryRows: [5],
  })
  const second = await importFile(
    buffer,
    { ...numbered, recipientName: 8 },
    { retryRows: '[5]', retryFileId: fileId(buffer) }
  )
  expect(second.body).toMatchObject({ totalRows: 1, created: 1, errorCount: 0 })
  expect(second.body).not.toHaveProperty('retryRows')
  const only = await importFile(workbook([orderRow('N배송', '상품1', { 7: 'AUTO' })]), numbered)
  expect(only.body).toMatchObject({ created: 0, errorCount: 0, skippedCount: 1 })
  expect(only.body).not.toHaveProperty('retryRows')
  expect(committedItems.map((item) => item.name)).toEqual(['성공', '복구'])
})

test('표시 오류가 50개를 넘더라도 재시도에는 파싱 실패와 실패 그룹의 모든 원본 행을 포함한다', async () => {
  const buffer = workbook([
    orderRow('성공', '성공'),
    ...Array.from({ length: 55 }, (_, index) =>
      orderRow(`누락-${index}`, `상품-${index}`, { 3: '' })
    ),
    orderRow('실패', '실패-1'),
    orderRow('실패', '실패-2'),
  ])
  failingProduct = '실패-2'
  const first = await importFile(buffer)
  expect(first.body.created).toBe(1)
  expect(first.body.errorCount).toBe(56)
  expect(first.body.errors).toHaveLength(50)
  expect(first.body.retryRows).toEqual(Array.from({ length: 57 }, (_, index) => index + 5))

  failingProduct = undefined
  const second = await importFile(
    buffer,
    { ...mapping, orderDate: { fixed: '2026-12-31' } },
    { retryRows: JSON.stringify(first.body.retryRows), retryFileId: first.body.retryFileId }
  )
  expect(second.body).toMatchObject({ totalRows: 57, created: 56, errorCount: 0 })
  expect(committedItems).toHaveLength(58)
  expect(new Set(committedItems.map((item) => item.name)).size).toBe(58)
})

test.each([
  { retryRows: 'not-json' },
  { retryRows: '{}' },
  { retryRows: 'null' },
  { retryRows: '[]' },
  { retryRows: '[4.5]' },
  { retryRows: '[0]' },
  { retryRows: '[-1]' },
  { retryRows: '["4"]' },
  { retryRows: '[4,4]' },
  { retryRows: '[9007199254740992]' },
  { retryRows: '[4]', retryFileId: '' },
  { retryRows: '[4]', retryFileId: 'invalid' },
  { retryRows: '[4]', retryFileId: new Blob(['hash']) },
  { retryRows: new Blob(['[4]']) },
])('유효하지 않은 재시도 필드 %p를 쓰기 전에 거부한다', async (fields) => {
  const buffer = workbook([orderRow('수취인', '상품')])
  const response = await importFile(buffer, mapping, { retryFileId: fileId(buffer), ...fields })
  expect(response.status).toBe(400)
  expect(db.$transaction).not.toHaveBeenCalled()
  expect(committedOrders).toEqual([])
})

test.each(['retryRows', 'retryFileId'])('재시도 필드 중 %s만 있으면 거부한다', async (field) => {
  const buffer = workbook([orderRow('수취인', '상품')])
  const response = await importFile(buffer, mapping, {
    [field]: field === 'retryRows' ? '[4]' : fileId(buffer),
  })
  expect(response.status).toBe(400)
  expect(db.$transaction).not.toHaveBeenCalled()
})

test.each([2, 3, 5])('빈 행·헤더·없는 원본 행 %i는 쓰기 전에 거부한다', async (row) => {
  const buffer = workbook([orderRow('수취인', '상품')])
  const response = await importFile(buffer, mapping, {
    retryRows: JSON.stringify([4, row]),
    retryFileId: fileId(buffer),
  })
  expect(response.status).toBe(400)
  expect(db.$transaction).not.toHaveBeenCalled()
})

test('같은 이름으로 다시 선택한 다른 파일은 복호화나 쓰기 전에 거부한다', async () => {
  const original = workbook([orderRow('수취인', '원본 상품')])
  const changed = workbook([orderRow('수취인', '다른 상품')])
  jest.mocked(isEncryptedXlsx).mockReturnValue(true)
  const response = await importFile(changed, mapping, {
    retryRows: '[4]',
    retryFileId: fileId(original),
    password: 'password',
  })
  expect(response.status).toBe(400)
  expect(response.body.code).toBe('RETRY_FILE_MISMATCH')
  expect(decryptXlsxBuffer).not.toHaveBeenCalled()
  expect(db.$transaction).not.toHaveBeenCalled()
})

test('암호 보호 파일은 복호화 이전 원본 바이트로 재시도 파일을 식별한다', async () => {
  const raw = new Uint8Array([1, 2, 3, 4]).buffer
  const decrypted = workbook([orderRow('', '상품')])
  jest.mocked(isEncryptedXlsx).mockReturnValue(true)
  jest.mocked(decryptXlsxBuffer).mockResolvedValue(decrypted)
  const first = await importFile(raw, mapping, { password: 'password' })
  expect(first.body).toMatchObject({ retryRows: [4], retryFileId: fileId(raw) })
  const second = await importFile(
    raw,
    { ...mapping, recipientName: 4 },
    { retryRows: '[4]', retryFileId: first.body.retryFileId, password: 'password' }
  )
  expect(second.body).toMatchObject({ created: 1, errorCount: 0 })
})

test('재시도 필드 없는 일반 업로드는 주문 총액 그룹과 기존 응답을 유지한다', async () => {
  const buffer = workbook([
    orderRow('수취인', '상품-1', { 6: 500 }),
    orderRow('수취인', '상품-2', { 6: 500 }),
  ])
  const response = await importFile(buffer, { ...mapping, paymentIsOrderTotal: true })
  expect(response.body).toEqual({
    totalRows: 2,
    created: 1,
    skipped: [],
    skippedCount: 0,
    matchedItemCount: 2,
    errorCount: 0,
    errors: [],
  })
  expect(committedOrders[0].paymentAmount).toBe(500)
  expect(committedItems.map((item) => item.name)).toEqual(['상품-1', '상품-2'])
})

test('암호 파일 비밀번호 오류는 기존 422 응답을 유지한다', async () => {
  const buffer = workbook([orderRow('수취인', '상품')])
  jest.mocked(isEncryptedXlsx).mockReturnValue(true)
  expect(await importFile(buffer)).toMatchObject({
    status: 422,
    body: { code: 'ENCRYPTED_FILE_PASSWORD_REQUIRED' },
  })
  jest.mocked(decryptXlsxBuffer).mockRejectedValue(new WrongPasswordError())
  expect(await importFile(buffer, mapping, { password: 'wrong' })).toMatchObject({
    status: 422,
    body: { code: 'WRONG_PASSWORD' },
  })
  expect(db.$transaction).not.toHaveBeenCalled()
})

test('한 파일의 신규 분할 배송은 모두 등록하고 재업로드 때만 두 그룹을 건너뛴다', async () => {
  const buffer = workbook([
    orderRow('수령인', '상품1', { 7: 'SPLIT' }),
    orderRow('수령인', '상품2', { 7: 'SPLIT', 2: '다른 배송지' }),
  ])
  expect((await importFile(buffer, numbered, {}, preview)).body.duplicateCount).toBe(0)
  expect((await importFile(buffer, numbered)).body).toMatchObject({ created: 2, skippedCount: 0 })
  expect((await importFile(buffer, numbered)).body).toMatchObject({ created: 0, skippedCount: 2 })
  expect((await importFile(buffer, numbered, { duplicatePolicy: 'allow' })).body).toMatchObject({
    created: 2,
    skippedCount: 0,
  })
})

test('다른 탭에서 미리보기 후 등록한 번호도 최종 트랜잭션에서 건너뛴다', async () => {
  const buffer = workbook([orderRow('가상', '상품', { 7: 'TAB' })])
  expect((await importFile(buffer, numbered, {}, preview)).body.duplicateCount).toBe(0)
  lock.mockImplementationOnce(async () => {
    committedOrders.push({
      batchId: 'batch-1',
      spaceId: 'space-1',
      channelId: 'channel-1',
      orderNumber: 'TAB',
      recipientName: '가상',
      paymentAmount: 100,
    })
  })
  expect((await importFile(buffer, numbered)).body).toMatchObject({
    created: 0,
    skippedCount: 1,
    errorCount: 0,
  })
  expect(committedOrders).toHaveLength(1)
})

test('미리보기에서 사용자가 허용한 A 외에 다른 탭에서 추가한 B는 건너뛴다', async () => {
  const buffer = repeatFile()
  await importFile(workbook([orderRow('가상', '상품', { 7: 'A' })]), numbered)
  const seen = await importFile(buffer, numbered, {}, preview)
  expect(seen.body.duplicateOrderNumbers).toEqual(['A'])
  await importFile(workbook([orderRow('가상', '상품', { 7: 'B' })]), numbered)
  const result = await importFile(buffer, numbered, {
    duplicatePolicy: 'allow',
    confirmedOrderNumber: 'A',
  })
  expect(result.body).toMatchObject({
    created: 1,
    skippedCount: 1,
    skipped: [{ orderNumber: 'B', reason: '이미 등록됨' }],
  })
})

test('필수값·날짜가 누락된 N배송도 오류나 재시도에 남지 않는다', async () => {
  db.delOrder.findMany.mockResolvedValue([{ orderNumber: 'AUTO' }])
  const result = await importFile(
    workbook([
      orderRow('', '상품', { 7: 'AUTO' }),
      orderRow('가상', '상품2', { 7: 'AUTO', 3: '' }),
    ]),
    numbered
  )
  expect(result.body).toMatchObject({
    created: 0,
    skippedCount: 1,
    skipped: [{ orderNumber: 'AUTO', rows: [4, 5] }],
    errorCount: 0,
    errors: [],
  })
  expect(result.body).not.toHaveProperty('retryRows')
})
