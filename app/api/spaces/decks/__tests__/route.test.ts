/** @jest-environment node */
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { resolveSpaceContext } from '@/lib/api-helpers'
import { ensureFinanceSeeded, seedFinanceCategories } from '@/lib/finance/kifrs-seed'
import { canUseDeck, ensureTrialStarted } from '@/lib/billing/entitlement'
import { findClosedDecks } from '@/lib/billing/deck-release'
import { checkCredentialHealthFor } from '@/lib/agent/integrations/credential-health'
import { POST } from '../route'

jest.mock('@/lib/prisma', () => ({
  prisma: {
    $transaction: jest.fn(),
    deckApp: { findUnique: jest.fn() },
    spaceMember: { findMany: jest.fn().mockResolvedValue([]) },
    billingDeckProduct: { findUnique: jest.fn() },
    deckInstance: { findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
  },
}))
jest.mock('@/lib/api-helpers', () => ({
  ...jest.requireActual('@/lib/api-helpers'),
  resolveSpaceContext: jest.fn(),
}))
jest.mock('@/lib/billing/entitlement', () => ({
  canUseDeck: jest.fn(),
  ensureTrialStarted: jest.fn(),
  findTrialUsedElsewhere: jest.fn().mockResolvedValue(['recruiting']),
}))
jest.mock('@/lib/billing/deck-release', () => ({ findClosedDecks: jest.fn() }))
jest.mock('@/lib/finance/kifrs-seed', () => ({
  seedFinanceCategories: jest.fn(),
  ensureFinanceSeeded: jest.fn(),
}))

const afterTasks: Array<() => Promise<void>> = []
jest.mock('next/server', () => ({
  ...jest.requireActual('next/server'),
  after: (fn: () => Promise<void>) => afterTasks.push(fn),
}))
jest.mock('@/lib/agent/integrations/credential-health', () => ({
  checkCredentialHealthFor: jest.fn(async () => ({ found: true, failed: false })),
}))
jest.mock('@/lib/agent/integrations/naver-searchad', () => ({ PROVIDER: 'naver-searchad' }))
const runAfter = async () => {
  for (const task of afterTasks.splice(0)) await task()
}

const p = prisma as unknown as {
  deckApp: { findUnique: jest.Mock }
  billingDeckProduct: { findUnique: jest.Mock }
  deckInstance: { findUnique: jest.Mock; create: jest.Mock; update: jest.Mock }
}

const req = (deckAppId: string) =>
  new NextRequest('http://localhost/api/spaces/decks', {
    method: 'POST',
    body: JSON.stringify({ deckAppId }),
  })

beforeEach(() => {
  jest.clearAllMocks()
  afterTasks.length = 0
  jest
    .mocked(prisma.$transaction)
    .mockImplementation(async (fn) =>
      (fn as unknown as (tx: typeof prisma) => Promise<unknown>)(prisma)
    )
  jest.mocked(resolveSpaceContext).mockResolvedValue({ space: { id: 's1' } } as never)
  p.deckApp.findUnique.mockResolvedValue({ id: 'finance', name: '재무 관리', isActive: true })
  p.billingDeckProduct.findUnique.mockResolvedValue({
    id: 'finance',
    isActive: true,
    pricingMode: 'SUBSCRIPTION',
  })
  jest.mocked(canUseDeck).mockResolvedValue(true)
  p.deckInstance.findUnique.mockResolvedValue(null)
  p.deckInstance.create.mockResolvedValue({ id: 'i1', deckAppId: 'finance', isActive: true })
})

describe('POST /api/spaces/decks — 준비중 가드', () => {
  it('준비중·미설치 업무는 403, Trial 도 시작하지 않는다', async () => {
    jest.mocked(findClosedDecks).mockResolvedValue(['finance'])
    const res = (await POST(req('finance')))!
    expect(res?.status).toBe(403)
    expect(findClosedDecks).toHaveBeenCalledWith('s1', ['finance'], prisma)
    expect(ensureTrialStarted).not.toHaveBeenCalled()
    expect(p.deckInstance.create).not.toHaveBeenCalled()
  })

  it('열린 업무는 추가된다', async () => {
    jest.mocked(findClosedDecks).mockResolvedValue([])
    const res = (await POST(req('finance')))!
    expect(res?.status).toBe(201)
  })

  it.each([true, false])('응답에 trialStarted(%s)를 그대로 담는다', async (started) => {
    jest.mocked(findClosedDecks).mockResolvedValue([])
    jest.mocked(ensureTrialStarted).mockResolvedValueOnce(started)
    const res = (await POST(req('finance')))!
    expect((await res.json()).trialStarted).toBe(started)
  })
  it('업무 추가 실패는 500으로 반환하고 체험 생성도 설치 transaction 안에서 수행한다', async () => {
    jest.mocked(findClosedDecks).mockResolvedValue([])
    p.deckInstance.create.mockRejectedValueOnce(new Error('write failed'))
    const res = await POST(req('finance'))
    expect(res?.status).toBe(500)
    expect(ensureTrialStarted).toHaveBeenCalledWith('s1', 'finance', prisma, {})
  })
  it('체험이 만료된 업무는 402이고 설치하지 않는다', async () => {
    jest.mocked(findClosedDecks).mockResolvedValue([])
    jest.mocked(canUseDeck).mockResolvedValueOnce(false)
    const res = await POST(req('finance'))
    expect(res?.status).toBe(402)
    expect(await res?.json()).toMatchObject({
      code: 'DECK_SUBSCRIPTION_REQUIRED',
      trialUsedElsewhere: true,
    })
    expect(p.deckInstance.create).not.toHaveBeenCalled()
  })
})

describe('POST /api/spaces/decks — 추출 후 동작 불변', () => {
  beforeEach(() => jest.mocked(findClosedDecks).mockResolvedValue([]))

  it('이미 활성이면 409, finance 는 시드 복구만 하고 체험·생성은 건드리지 않는다', async () => {
    p.deckInstance.findUnique.mockResolvedValue({ id: 'i1', isActive: true })
    const res = await POST(req('finance'))
    expect(res?.status).toBe(409)
    expect(ensureFinanceSeeded).toHaveBeenCalledWith('s1')
    expect(ensureTrialStarted).not.toHaveBeenCalled()
    expect(p.deckInstance.create).not.toHaveBeenCalled()
  })

  it('비활성 인스턴스는 재활성하고 200', async () => {
    p.deckInstance.findUnique.mockResolvedValue({ id: 'i1', isActive: false })
    p.deckInstance.update.mockResolvedValue({ id: 'i1', deckAppId: 'finance', isActive: true })
    const res = await POST(req('finance'))
    expect(res?.status).toBe(200)
    expect(p.deckInstance.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'i1' }, data: { isActive: true } })
    )
  })

  it('finance 신규 추가는 transaction 뒤에 계정과목을 시드한다', async () => {
    const res = await POST(req('finance'))
    expect(res?.status).toBe(201)
    expect(seedFinanceCategories).toHaveBeenCalledWith('s1')
  })
})

describe('POST /api/spaces/decks — naver-ads 켜기 직후 연결 점검', () => {
  beforeEach(() => {
    jest.mocked(findClosedDecks).mockResolvedValue([])
    p.deckApp.findUnique.mockResolvedValue({ id: 'naver-ads', name: '광고', isActive: true })
    p.deckInstance.create.mockResolvedValue({ id: 'i1', deckAppId: 'naver-ads', isActive: true })
  })

  it('성공하면 응답 뒤에 한 번 점검한다', async () => {
    expect((await POST(req('naver-ads')))?.status).toBe(201)
    expect(checkCredentialHealthFor).not.toHaveBeenCalled()
    await runAfter()
    expect(jest.mocked(checkCredentialHealthFor).mock.calls).toEqual([['s1', 'naver-searchad']])
  })

  it('다른 업무는 점검하지 않는다', async () => {
    expect((await POST(req('finance')))?.status).toBe(201)
    expect(afterTasks).toHaveLength(0)
  })

  it('이미 활성(409)이면 점검하지 않는다', async () => {
    p.deckInstance.findUnique.mockResolvedValue({ id: 'i1', isActive: true })
    expect((await POST(req('naver-ads')))?.status).toBe(409)
    expect(afterTasks).toHaveLength(0)
  })

  it('점검이 실패해도 응답은 그대로이고 spaceId 와 오류 이름만 남긴다', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {})
    jest.mocked(checkCredentialHealthFor).mockRejectedValueOnce(new Error('db secret'))
    expect((await POST(req('naver-ads')))?.status).toBe(201)
    await expect(runAfter()).resolves.toBeUndefined()
    expect(log.mock.calls).toEqual([[expect.any(String), 's1', 'Error']])
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret')
    log.mockRestore()
  })
})
