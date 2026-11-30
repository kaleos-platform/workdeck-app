/** @jest-environment node */
import { NextResponse } from 'next/server'
import { requireAdminPermission } from '@/lib/admin/auth'
import { enablePilotDeck, PilotDeckError } from '@/lib/spaces/enable-pilot-deck'
import { POST } from '../pilot-decks/route'

jest.mock('@/lib/admin/auth', () => ({ requireAdminPermission: jest.fn() }))
jest.mock('@/lib/spaces/enable-pilot-deck', () => ({
  enablePilotDeck: jest.fn(),
  PilotDeckError: class extends Error {
    constructor(
      public status: number,
      message: string
    ) {
      super(message)
    }
  },
}))
const request = (body: unknown) =>
  new Request('http://localhost/api/admin/subscriptions/pilot-decks', {
    method: 'POST',
    body: JSON.stringify(body),
  })
const valid = { spaceId: 's1', deckAppId: 'inquiry', note: ' 시범 ' }
beforeEach(() => {
  jest.clearAllMocks()
  ;(requireAdminPermission as jest.Mock).mockResolvedValue({ ok: true, user: { id: 'op' } })
})

test.each([401, 403])('권한 거절 응답을 그대로 반환한다: %s', async (status) => {
  ;(requireAdminPermission as jest.Mock).mockResolvedValue({
    ok: false,
    response: NextResponse.json({ message: 'denied' }, { status }),
  })
  expect((await POST(request(valid))).status).toBe(status)
  expect(requireAdminPermission).toHaveBeenCalledWith('SUBSCRIPTIONS')
  expect(enablePilotDeck).not.toHaveBeenCalled()
})

test.each([
  {},
  { ...valid, note: '   ' },
  { ...valid, note: 'a'.repeat(201) },
  { ...valid, spaceId: '' },
  { ...valid, deckAppId: undefined },
])('잘못된 본문은 400: %j', async (body) => {
  expect((await POST(request(body))).status).toBe(400)
  expect(enablePilotDeck).not.toHaveBeenCalled()
})

test('사유를 trim해 운영자·대상과 함께 전달한다', async () => {
  ;(enablePilotDeck as jest.Mock).mockResolvedValue({ deckAppId: 'inquiry' })
  expect((await POST(request(valid))).status).toBe(200)
  expect(enablePilotDeck).toHaveBeenCalledWith('op', {
    spaceId: 's1',
    deckAppId: 'inquiry',
    note: '시범',
  })
})

test.each([404, 409])('서비스 오류 상태와 메시지를 매핑한다: %s', async (status) => {
  ;(enablePilotDeck as jest.Mock).mockRejectedValue(new PilotDeckError(status, '안내'))
  const response = await POST(request(valid))
  expect(response.status).toBe(status)
  expect(await response.json()).toEqual({ message: '안내' })
})

test('예상 못한 오류는 500과 일반 메시지', async () => {
  ;(enablePilotDeck as jest.Mock).mockRejectedValue(new Error('db secret'))
  const response = await POST(request(valid))
  expect(response.status).toBe(500)
  expect(JSON.stringify(await response.json())).not.toContain('secret')
})
