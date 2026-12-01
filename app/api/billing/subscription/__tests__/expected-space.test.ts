/** @jest-environment node */
import { NextRequest } from 'next/server'

const startSubscription = jest.fn()
const addDeck = jest.fn()
const cancelDeck = jest.fn()
jest.mock('@/lib/api-helpers', () => ({
  resolveSpaceContext: jest.fn(async () => ({ space: { id: 'sp_1' }, role: 'OWNER' })),
  assertRole: jest.fn(() => null),
  errorResponse: (message: string, status: number) =>
    new Response(JSON.stringify({ message }), { status }),
}))
jest.mock('@/lib/billing/subscription-service', () => ({
  startSubscription: (...a: unknown[]) => startSubscription(...a),
  addDeck: (...a: unknown[]) => addDeck(...a),
  cancelDeck: (...a: unknown[]) => cancelDeck(...a),
  BillingError: class extends Error {},
}))

import { POST as start } from '../start/route'
import { POST as decks, DELETE as removeDeck } from '../decks/route'

const req = (body: unknown, method = 'POST') =>
  new NextRequest('https://app.workdeck.work/x', { method, body: JSON.stringify(body) })

beforeEach(() => {
  startSubscription.mockReset().mockResolvedValue({ ok: true })
  addDeck.mockReset().mockResolvedValue({ ok: true })
  cancelDeck.mockReset().mockResolvedValue({ ok: true })
})

describe.each([
  ['start', start, { deckIds: ['a'] }, startSubscription],
  ['decks', decks, { deckAppId: 'a' }, addDeck],
] as const)('%s expectedSpaceId', (_n, handler, base, service) => {
  test('불일치하면 409 이고 서비스는 호출되지 않는다', async () => {
    const res = (await handler(req({ ...base, expectedSpaceId: 'sp_2' })))!
    expect(res.status).toBe(409)
    expect((await res.json()).message).toBe(
      '작업 공간이 바뀌었어요. 화면을 새로고침한 뒤 다시 확인하세요'
    )
    expect(service).not.toHaveBeenCalled()
  })

  test('일치하거나 없으면 통과', async () => {
    expect((await handler(req({ ...base, expectedSpaceId: 'sp_1' })))?.status).toBe(200)
    expect((await handler(req(base)))?.status).toBe(200)
    expect(service).toHaveBeenCalledTimes(2)
  })
})

describe('decks DELETE expectedSpaceId', () => {
  test('불일치하면 409 이고 해제하지 않는다', async () => {
    const res = (await removeDeck(req({ deckAppId: 'a', expectedSpaceId: 'sp_2' }, 'DELETE')))!
    expect(res.status).toBe(409)
    expect(cancelDeck).not.toHaveBeenCalled()
  })

  test('일치하거나 없으면 통과', async () => {
    expect(
      (await removeDeck(req({ deckAppId: 'a', expectedSpaceId: 'sp_1' }, 'DELETE')))?.status
    ).toBe(200)
    expect((await removeDeck(req({ deckAppId: 'a' }, 'DELETE')))?.status).toBe(200)
    expect(cancelDeck).toHaveBeenCalledTimes(2)
  })
})
