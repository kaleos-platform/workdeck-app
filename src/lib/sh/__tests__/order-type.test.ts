import { parseExchangeFields, SALES_ORDER_WHERE } from '../order-type'
import { prisma } from '@/lib/prisma'

jest.mock('@/lib/prisma', () => ({
  prisma: {
    invStorageLocation: { findFirst: jest.fn() },
    invProductOption: { findFirst: jest.fn() },
  },
}))

const loc = prisma.invStorageLocation.findFirst as jest.Mock
const opt = prisma.invProductOption.findFirst as jest.Mock

beforeEach(() => jest.resetAllMocks())

it('SALES_ORDER_WHERE 는 NORMAL 만', () => {
  expect(SALES_ORDER_WHERE).toEqual({ orderType: 'NORMAL' })
})

it('유형 필드가 하나도 없으면 null(변경 없음)', async () => {
  expect(await parseExchangeFields({ memo: 'x' }, 's')).toBeNull()
})

it('잘못된 orderType 은 400', async () => {
  const r = await parseExchangeFields({ orderType: 'REFUND' }, 's')
  expect(r).toMatchObject({ ok: false })
})

it('NORMAL 이면 나머지 3필드를 비운다', async () => {
  const r = await parseExchangeFields(
    { orderType: 'NORMAL', originalOrderNumber: '123', returnLocationId: 'l', returnOptionId: 'o' },
    's'
  )
  expect(r).toEqual({
    ok: true,
    data: {
      orderType: 'NORMAL',
      originalOrderNumber: null,
      returnLocationId: null,
      returnOptionId: null,
    },
  })
  expect(loc).not.toHaveBeenCalled()
})

it('EXCHANGE: 원 주문번호 trim·100자 절단, 위치·옵션 spaceId 로 확인', async () => {
  loc.mockResolvedValue({ id: 'l' })
  opt.mockResolvedValue({ id: 'o' })
  const r = await parseExchangeFields(
    {
      orderType: 'EXCHANGE',
      originalOrderNumber: `  ${'1'.repeat(120)} `,
      returnLocationId: 'l',
      returnOptionId: 'o',
    },
    's'
  )
  expect(r).toMatchObject({
    ok: true,
    data: { orderType: 'EXCHANGE', returnLocationId: 'l', returnOptionId: 'o' },
  })
  if (r?.ok) expect(r.data.originalOrderNumber).toHaveLength(100)
  expect(loc).toHaveBeenCalledWith({
    where: { id: 'l', spaceId: 's', isActive: true },
    select: { id: true },
  })
  expect(opt).toHaveBeenCalledWith({
    where: { id: 'o', deletedAt: null, product: { spaceId: 's' } },
    select: { id: true },
  })
})

it('EXCHANGE: 다른 Space 위치는 400', async () => {
  loc.mockResolvedValue(null)
  const r = await parseExchangeFields({ orderType: 'EXCHANGE', returnLocationId: 'x' }, 's')
  expect(r).toMatchObject({ ok: false })
})

it('EXCHANGE: 다른 Space·삭제 옵션은 400', async () => {
  opt.mockResolvedValue(null)
  const r = await parseExchangeFields({ orderType: 'EXCHANGE', returnOptionId: 'x' }, 's')
  expect(r).toMatchObject({ ok: false })
})

it('EXCHANGE: 원 주문번호 비어도 저장 단계는 통과(null)', async () => {
  const r = await parseExchangeFields({ orderType: 'EXCHANGE', originalOrderNumber: '  ' }, 's')
  expect(r).toMatchObject({ ok: true, data: { originalOrderNumber: null } })
})

it('orderType 생략 + current=EXCHANGE: 나머지 필드만 갱신', async () => {
  const r = await parseExchangeFields({ originalOrderNumber: '77' }, 's', 'EXCHANGE')
  expect(r).toMatchObject({ ok: true, data: { originalOrderNumber: '77' } })
  if (r?.ok) expect(r.data.orderType).toBeUndefined()
})
