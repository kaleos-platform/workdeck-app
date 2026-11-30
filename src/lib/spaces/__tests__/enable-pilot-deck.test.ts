/** @jest-environment node */
jest.mock('server-only', () => ({}))
jest.mock('@/lib/prisma', () => ({ prisma: { $transaction: jest.fn() } }))
jest.mock('@/lib/admin/auth', () => ({ writeAuditLog: jest.fn() }))

import { prisma } from '@/lib/prisma'
import { writeAuditLog } from '@/lib/admin/auth'
import { enablePilotDeck, PilotDeckError } from '../enable-pilot-deck'

const tx = {
  $queryRaw: jest.fn(),
  space: { findUnique: jest.fn() },
  billingDeckProduct: { findUnique: jest.fn() },
  deckInstance: { findUnique: jest.fn(), update: jest.fn(), create: jest.fn() },
  spaceDeckAccess: { findUnique: jest.fn(), create: jest.fn() },
  subscriptionItem: { findFirst: jest.fn() },
  billingCharge: { findFirst: jest.fn() },
}
const input = { spaceId: 's1', deckAppId: 'inquiry', note: '운영 시범' }
const run = () => enablePilotDeck('op', input)
const product = (over = {}) => ({
  id: 'inquiry',
  released: false,
  isActive: true,
  pricingMode: 'SUBSCRIPTION',
  ...over,
})

beforeEach(() => {
  jest.resetAllMocks()
  ;(prisma.$transaction as jest.Mock).mockImplementation((fn) => fn(tx))
  tx.space.findUnique.mockResolvedValue({ id: 's1' })
  tx.billingDeckProduct.findUnique.mockResolvedValue(product())
  tx.deckInstance.findUnique.mockResolvedValue(null)
  tx.spaceDeckAccess.findUnique.mockResolvedValue(null)
  tx.subscriptionItem.findFirst.mockResolvedValue(null)
  tx.billingCharge.findFirst.mockResolvedValue(null)
})

async function status(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (e) => e
  )
  expect(error).toBeInstanceOf(PilotDeckError)
  return (error as PilotDeckError).status
}

test('Space 행을 잠근다', async () => {
  await run()
  expect(tx.$queryRaw).toHaveBeenCalledTimes(1)
})

test.each([
  ['Space 없음', () => tx.space.findUnique.mockResolvedValue(null), 404],
  ['상품 없음', () => tx.billingDeckProduct.findUnique.mockResolvedValue(null), 404],
  [
    '비활성 상품',
    () => tx.billingDeckProduct.findUnique.mockResolvedValue(product({ isActive: false })),
    404,
  ],
  [
    '공개 업무',
    () => tx.billingDeckProduct.findUnique.mockResolvedValue(product({ released: true })),
    409,
  ],
  ['기존 정책', () => tx.spaceDeckAccess.findUnique.mockResolvedValue({ id: 'a' }), 409],
  ['구독 항목', () => tx.subscriptionItem.findFirst.mockResolvedValue({ id: 'i' }), 409],
  ['진행 중 청구', () => tx.billingCharge.findFirst.mockResolvedValue({ id: 'c' }), 409],
  [
    '활성 인스턴스',
    () => tx.deckInstance.findUnique.mockResolvedValue({ id: 'd', isActive: true }),
    409,
  ],
])('%s는 거절하고 아무것도 쓰지 않는다', async (_name, arrange, code) => {
  arrange()
  expect(await status(run())).toBe(code)
  expect(tx.deckInstance.create).not.toHaveBeenCalled()
  expect(tx.deckInstance.update).not.toHaveBeenCalled()
  expect(tx.spaceDeckAccess.create).not.toHaveBeenCalled()
  expect(writeAuditLog).not.toHaveBeenCalled()
})

test('비활성 인스턴스는 다시 켠다', async () => {
  tx.deckInstance.findUnique.mockResolvedValue({ id: 'd', isActive: false })
  expect(await run()).toEqual({ deckAppId: 'inquiry', reactivated: true, exemptCreated: true })
  expect(tx.deckInstance.update).toHaveBeenCalledWith({
    where: { id: 'd' },
    data: { isActive: true },
  })
  expect(tx.deckInstance.create).not.toHaveBeenCalled()
})

test('SUBSCRIPTION 업무는 인스턴스를 만들고 면제 행을 만든다', async () => {
  expect(await run()).toEqual({ deckAppId: 'inquiry', reactivated: false, exemptCreated: true })
  expect(tx.deckInstance.create).toHaveBeenCalledWith({
    data: { spaceId: 's1', deckAppId: 'inquiry' },
  })
  expect(tx.spaceDeckAccess.create).toHaveBeenCalledWith({
    data: { spaceId: 's1', deckAppId: 'inquiry', exemptFlag: true, exemptNote: '시범: 운영 시범' },
  })
})

test('FREE_BETA 업무는 면제 행을 만들지 않는다', async () => {
  tx.billingDeckProduct.findUnique.mockResolvedValue(product({ pricingMode: 'FREE_BETA' }))
  expect(await run()).toEqual({ deckAppId: 'inquiry', reactivated: false, exemptCreated: false })
  expect(tx.deckInstance.create).toHaveBeenCalled()
  expect(tx.spaceDeckAccess.create).not.toHaveBeenCalled()
})

test('감사 로그를 같은 트랜잭션으로 남긴다', async () => {
  await run()
  expect(writeAuditLog).toHaveBeenCalledWith(
    'op',
    'deck.pilot_enable',
    'space',
    's1',
    {
      deckAppId: 'inquiry',
      note: '운영 시범',
      pricingMode: 'SUBSCRIPTION',
      reactivated: false,
      exemptCreated: true,
    },
    tx
  )
})
