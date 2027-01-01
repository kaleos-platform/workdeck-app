/** @jest-environment node */
import { NextResponse } from 'next/server'
import { requireAdminPermission } from '@/lib/admin/auth'
import { enablePilotDeck, PilotDeckError } from '@/lib/spaces/enable-pilot-deck'
import { checkCredentialHealthFor } from '@/lib/agent/integrations/credential-health'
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
const request = (body: unknown) =>
  new Request('http://localhost/api/admin/subscriptions/pilot-decks', {
    method: 'POST',
    body: JSON.stringify(body),
  })
const valid = { spaceId: 's1', deckAppId: 'inquiry', note: ' 시범 ' }
beforeEach(() => {
  jest.clearAllMocks()
  afterTasks.length = 0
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

describe('naver-ads 켜기 직후 연결 점검', () => {
  const naver = { ...valid, deckAppId: 'naver-ads' }
  beforeEach(() => {
    ;(enablePilotDeck as jest.Mock).mockResolvedValue({ deckAppId: 'naver-ads' })
  })

  test('성공하면 응답 뒤에 한 번 점검한다', async () => {
    expect((await POST(request(naver))).status).toBe(200)
    expect(checkCredentialHealthFor).not.toHaveBeenCalled()
    await runAfter()
    expect(jest.mocked(checkCredentialHealthFor).mock.calls).toEqual([['s1', 'naver-searchad']])
  })

  test('다른 업무는 점검하지 않는다', async () => {
    await POST(request({ ...valid, deckAppId: 'finance' }))
    expect(afterTasks).toHaveLength(0)
  })

  test('켜기 실패면 점검하지 않는다', async () => {
    ;(enablePilotDeck as jest.Mock).mockRejectedValue(new PilotDeckError(409, '안내'))
    expect((await POST(request(naver))).status).toBe(409)
    expect(afterTasks).toHaveLength(0)
  })

  test('점검이 실패해도 응답은 그대로이고 spaceId 와 오류 이름만 남긴다', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {})
    jest.mocked(checkCredentialHealthFor).mockRejectedValueOnce(new Error('db secret'))
    expect((await POST(request(naver))).status).toBe(200)
    await expect(runAfter()).resolves.toBeUndefined()
    expect(log.mock.calls).toEqual([[expect.any(String), 's1', 'Error']])
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret')
    log.mockRestore()
  })
})
