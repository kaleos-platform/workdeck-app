/** @jest-environment node */
jest.mock('@/lib/prisma', () => ({ prisma: {} }))
jest.mock('@/lib/domain', () => ({ buildAppUrl: (p: string) => `https://app.test${p}` }))

import { deckForScope, deckUnavailableReason } from '../entitlement'

const FUTURE = new Date(Date.now() + 3 * 86_400_000)
const PAST = new Date(Date.now() - 3 * 86_400_000)

interface Fx {
  instance?: { isActive: boolean } | null
  product?: {
    id: string
    isActive: boolean
    pricingMode: string
    paidActivatedAt: Date | null
  } | null
  subscription?: Record<string, unknown> | null
  access?: Array<Record<string, unknown>>
}

function fakeDb(fx: Fx) {
  const product =
    fx.product === undefined
      ? { id: 'finance', isActive: true, pricingMode: 'SUBSCRIPTION', paidActivatedAt: null }
      : fx.product
  return {
    deckInstance: {
      findUnique: jest
        .fn()
        .mockResolvedValue(fx.instance === undefined ? { isActive: true } : fx.instance),
      findMany: jest.fn().mockResolvedValue([{ deckAppId: 'finance', createdAt: new Date() }]),
    },
    billingDeckProduct: {
      findUnique: jest.fn().mockResolvedValue(product),
      findMany: jest.fn().mockResolvedValue(product ? [product] : []),
    },
    spaceSubscription: { findUnique: jest.fn().mockResolvedValue(fx.subscription ?? null) },
    spaceDeckAccess: { findMany: jest.fn().mockResolvedValue(fx.access ?? []) },
  } as never
}

describe('deckForScope', () => {
  it.each([
    ['sellerhub:read', 'seller-hub'],
    ['sellerhub:write', 'seller-hub'],
    ['finance:read', 'finance'],
    ['ads:write', 'coupang-ads'],
    ['sc:read', 'sales-content'],
    ['hiring:write', 'recruiting'],
    ['inquiry:read', 'inquiry'],
  ])('%s → %s', (scope, deck) => {
    expect(deckForScope(scope)).toBe(deck)
  })
  it.each([
    'meta:read',
    'google:write',
    'naver:read',
    'secret:read',
    'feedback:write',
    '',
    null,
    undefined,
  ])('%p → null', (scope) => {
    expect(deckForScope(scope as string | null | undefined)).toBeNull()
  })
})

describe('deckUnavailableReason', () => {
  it('Deck 목록 밖 키는 DB 를 보지 않고 null', async () => {
    const db = fakeDb({})
    expect(await deckUnavailableReason('sp1', 'meta-ads', db)).toBeNull()
    expect(
      (db as never as { deckInstance: { findUnique: jest.Mock } }).deckInstance.findUnique
    ).not.toHaveBeenCalled()
  })
  it('DeckInstance 없음·비활성 → 켜져 있지 않다는 안내', async () => {
    for (const instance of [null, { isActive: false }]) {
      const r = await deckUnavailableReason('sp1', 'finance', fakeDb({ instance }))
      expect(r).toContain('‘재무 관리’ 업무가 이 공간에서 켜져 있지 않습니다')
    }
  })
  it('체험 미시작(LOCKED) → 구독 안내, 링크에 deck·space 포함', async () => {
    const r = await deckUnavailableReason('sp1', 'finance', fakeDb({}))
    expect(r).toContain('‘재무 관리’ 업무는 구독(또는 체험)이 필요합니다')
    expect(r).toContain('subscribe=finance')
    expect(r).toContain('space=sp1')
    expect(r).toContain('https://app.test')
  })
  it('체험 중 → null', async () => {
    const db = fakeDb({
      access: [{ deckAppId: 'finance', trialEndsAt: FUTURE, exemptFlag: false }],
    })
    expect(await deckUnavailableReason('sp1', 'finance', db)).toBeNull()
  })
  it('체험 만료 → 구독 안내', async () => {
    const db = fakeDb({ access: [{ deckAppId: 'finance', trialEndsAt: PAST, exemptFlag: false }] })
    expect(await deckUnavailableReason('sp1', 'finance', db)).toContain('구독(또는 체험)이 필요')
  })
  it('결제 중지(BILLING_CHECKOUT_PAUSED) → 만료여도 null', async () => {
    process.env.BILLING_CHECKOUT_PAUSED = '1'
    try {
      const db = fakeDb({
        access: [{ deckAppId: 'finance', trialEndsAt: PAST, exemptFlag: false }],
      })
      expect(await deckUnavailableReason('sp1', 'finance', db)).toBeNull()
    } finally {
      delete process.env.BILLING_CHECKOUT_PAUSED
    }
  })
  it('무료 베타 → null', async () => {
    const product = {
      id: 'finance',
      isActive: true,
      pricingMode: 'FREE_BETA',
      paidActivatedAt: null,
    }
    expect(await deckUnavailableReason('sp1', 'finance', fakeDb({ product }))).toBeNull()
  })
  it('면제 → null', async () => {
    const db = fakeDb({ access: [{ deckAppId: 'finance', trialEndsAt: null, exemptFlag: true }] })
    expect(await deckUnavailableReason('sp1', 'finance', db)).toBeNull()
  })
  it('구독 중 → null', async () => {
    const subscription = {
      status: 'ACTIVE',
      trialEndsAt: null,
      currentPeriodEnd: FUTURE,
      exemptFlag: false,
      items: [{ deckAppId: 'finance' }],
    }
    expect(await deckUnavailableReason('sp1', 'finance', fakeDb({ subscription }))).toBeNull()
  })
  it('준비 중(과금 카탈로그 비활성)이어도 활성이면 통과', async () => {
    const product = {
      id: 'finance',
      isActive: false,
      pricingMode: 'SUBSCRIPTION',
      paidActivatedAt: null,
    }
    expect(await deckUnavailableReason('sp1', 'finance', fakeDb({ product }))).toBeNull()
  })
  it('조회 오류는 그대로 던진다(fail closed)', async () => {
    const db = fakeDb({})
    ;(
      db as never as { deckInstance: { findUnique: jest.Mock } }
    ).deckInstance.findUnique.mockRejectedValue(new Error('db down'))
    await expect(deckUnavailableReason('sp1', 'finance', db)).rejects.toThrow('db down')
  })
})
