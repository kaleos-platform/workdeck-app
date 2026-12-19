/**
 * @jest-environment node
 */
const requireAdminPermission = jest.fn()
const writeAuditLog = jest.fn()
const listComments = jest.fn()
const addComment = jest.fn()
const getIssueLastSeen = jest.fn()

jest.mock('server-only', () => ({}))
jest.mock('@/lib/admin/auth', () => ({
  requireAdminPermission: (k: string) => requireAdminPermission(k),
  writeAuditLog: (...a: unknown[]) => writeAuditLog(...a),
}))
jest.mock('@/lib/sentry/api', () => ({
  isSentryApiConfigured: () => true,
  listComments: (...a: unknown[]) => listComments(...a),
  addComment: (...a: unknown[]) => addComment(...a),
  getIssueLastSeen: (...a: unknown[]) => getIssueLastSeen(...a),
}))

import { noteSig, urgentNote } from '@/lib/sentry/autofix-sig'
import { POST } from '../route'

const N = '20261127-010203-0a1b2c3d'
const call = (body: unknown) =>
  POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }), {
    params: Promise.resolve({ issueId: '99' }),
  })

beforeEach(() => {
  jest.clearAllMocks()
  process.env.SENTRY_AUTOFIX_NOTE_SECRET = 's'.repeat(40)
  requireAdminPermission.mockResolvedValue({ ok: true, user: { id: 'u1' } })
  listComments.mockResolvedValue([])
  addComment.mockResolvedValue(undefined)
  getIssueLastSeen.mockResolvedValue(new Date().toISOString())
})

describe('POST action=analyze', () => {
  it('감사 후 서명된 analyze-request 메모를 쓴다', async () => {
    const order: string[] = []
    writeAuditLog.mockImplementation(async () => void order.push('audit'))
    addComment.mockImplementation(async () => void order.push('comment'))
    const res = await call({ action: 'analyze' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(order).toEqual(['audit', 'comment'])
    const m =
      /^autofix:analyze-request id=(\d{8}-\d{6}-[0-9a-f]{8}) by=admin sig=([0-9a-f]{32})$/.exec(
        addComment.mock.calls[0][1]
      )
    expect(m).not.toBeNull()
    expect(m![2]).toBe(noteSig('analyze-request', '99', m![1], '0'.repeat(16)))
    expect(writeAuditLog).toHaveBeenCalledWith('u1', 'sentryIssue.autofix', 'sentryIssue', '99', {
      action: 'analyze',
      status: 'requested',
    })
    expect(requireAdminPermission).toHaveBeenCalledWith('ERRORS')
  })

  it('이미 요청됨이면 skipped, 메모·감사 없음', async () => {
    listComments.mockResolvedValue([
      {
        text: `autofix:analyze-request id=${N} by=admin sig=${noteSig('analyze-request', '99', N, '0'.repeat(16))}`,
        dateCreated: '2026-11-27T01:00:00Z',
      },
    ])
    const res = await call({ action: 'analyze' })
    expect(await res.json()).toEqual({ ok: true, skipped: true })
    expect(addComment).not.toHaveBeenCalled()
    expect(writeAuditLog).not.toHaveBeenCalled()
  })

  it('분석 중(만료 전)이면 skipped, 만료되면 다시 요청 가능', async () => {
    const ing = (until: string) => [
      { text: `autofix:analyzing id=${N} until=${until}`, dateCreated: '2026-11-27T01:00:00Z' },
    ]
    listComments.mockResolvedValue(ing('2999-01-01T00:00:00Z'))
    expect(await (await call({ action: 'analyze' })).json()).toEqual({ ok: true, skipped: true })
    listComments.mockResolvedValue(ing('2000-01-01T00:00:00Z'))
    expect(await (await call({ action: 'analyze' })).json()).toEqual({ ok: true })
    expect(addComment).toHaveBeenCalledTimes(1)
  })

  it('서명 키가 없으면 503 이고 아무것도 쓰지 않는다', async () => {
    delete process.env.SENTRY_AUTOFIX_NOTE_SECRET
    const res = await call({ action: 'analyze' })
    expect(res.status).toBe(503)
    expect(addComment).not.toHaveBeenCalled()
    expect(writeAuditLog).not.toHaveBeenCalled()
  })

  it('메모 쓰기 실패: 502 + failed 감사', async () => {
    addComment.mockRejectedValue(new Error('boom'))
    const res = await call({ action: 'analyze' })
    expect(res.status).toBe(502)
    expect(writeAuditLog.mock.calls[1][4]).toMatchObject({ action: 'analyze', status: 'failed' })
  })

  it('기존 request 는 서명 키 없이도 동작', async () => {
    delete process.env.SENTRY_AUTOFIX_NOTE_SECRET
    expect((await call({ action: 'request' })).status).toBe(200)
    expect(addComment).toHaveBeenCalledWith('99', 'autofix:request')
  })
})

describe('POST action=approve', () => {
  const ID = '20261125-070000-ab12-APP-1'
  const SHA = '0123456789abcdef'
  const ready = {
    text: `autofix:ready id=${ID} sha=${SHA} files=1 lines=2 verify=ok review=approve`,
    dateCreated: '2026-11-25T00:00:00Z',
  }
  const preview = (id: string, sha: string) => ({
    text: `autofix:preview id=${id} sha=${sha} issue=12 sig=${'a'.repeat(32)}`,
    dateCreated: '2026-11-25T00:00:01Z',
  })

  it('수정안 미리보기가 없으면 409 이고 아무것도 쓰지 않는다', async () => {
    listComments.mockResolvedValue([ready])
    const res = await call({ action: 'approve', id: ID, sha: SHA })
    expect(res.status).toBe(409)
    expect(addComment).not.toHaveBeenCalled()
    expect(writeAuditLog).not.toHaveBeenCalled()
  })

  it('id·sha 가 다른 미리보기면 409', async () => {
    listComments.mockResolvedValue([ready, preview(ID, 'f'.repeat(16))])
    expect((await call({ action: 'approve', id: ID, sha: SHA })).status).toBe(409)
    expect(addComment).not.toHaveBeenCalled()
  })

  it('일치하는 미리보기가 있으면 서명된 approve 메모를 쓴다', async () => {
    listComments.mockResolvedValue([ready, preview(ID, SHA)])
    const res = await call({ action: 'approve', id: ID, sha: SHA })
    expect(res.status).toBe(200)
    expect(addComment.mock.calls[0][1]).toBe(
      `autofix:approve id=${ID} sha=${SHA} by=admin sig=${noteSig('approve', '99', ID, SHA)}`
    )
  })
})

describe('긴급 action', () => {
  const urgentOn = () => [
    { text: urgentNote('99', 'admin'), dateCreated: new Date().toISOString() },
  ]

  it('request-urgent: 비긴급이면 409', async () => {
    const res = await call({ action: 'request-urgent' })
    expect(res.status).toBe(409)
    expect(addComment).not.toHaveBeenCalled()
  })
  it('request-urgent: 긴급이면 서명된 요청 메모', async () => {
    listComments.mockResolvedValue(urgentOn())
    const res = await call({ action: 'request-urgent' })
    expect(res.status).toBe(200)
    expect(addComment.mock.calls[0][1]).toMatch(
      /^autofix:request urgent id=\d{8}-\d{6}-[0-9a-f]{8} sig=[0-9a-f]{32}$/
    )
    expect(writeAuditLog.mock.calls[0][4]).toMatchObject({ action: 'request-urgent' })
  })
  it('request-urgent: 최신이 일반 request 여도 서명된 긴급 요청을 쓴다', async () => {
    listComments.mockResolvedValue([
      ...urgentOn(),
      { text: 'autofix:request', dateCreated: new Date(Date.now() + 1000).toISOString() },
    ])
    const res = await call({ action: 'request-urgent' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(addComment.mock.calls[0][1]).toMatch(
      /^autofix:request urgent id=\d{8}-\d{6}-[0-9a-f]{8} sig=[0-9a-f]{32}$/
    )
  })
  it('request-urgent: 이미 긴급 요청이면 skipped, 진행 중이면 409', async () => {
    const urgentReq = {
      text: `autofix:request urgent id=${N} sig=${'0'.repeat(32)}`,
      dateCreated: new Date(Date.now() + 1000).toISOString(),
    }
    listComments.mockResolvedValue([...urgentOn(), urgentReq])
    expect(await (await call({ action: 'request-urgent' })).json()).toEqual({
      ok: true,
      skipped: true,
    })
    listComments.mockResolvedValue([
      ...urgentOn(),
      { text: 'autofix:running until=2099-01-01T00:00:00Z', dateCreated: urgentReq.dateCreated },
    ])
    expect((await call({ action: 'request-urgent' })).status).toBe(409)
    expect(addComment).not.toHaveBeenCalled()
  })
  it('서명 키 없으면 urgent·request-urgent 503', async () => {
    delete process.env.SENTRY_AUTOFIX_NOTE_SECRET
    expect((await call({ action: 'urgent' })).status).toBe(503)
    expect((await call({ action: 'request-urgent' })).status).toBe(503)
  })
  it('urgent: 활성이면 skipped, 아니면 urgent 메모', async () => {
    listComments.mockResolvedValue(urgentOn())
    expect(await (await call({ action: 'urgent' })).json()).toEqual({ ok: true, skipped: true })
    listComments.mockResolvedValue([])
    expect((await call({ action: 'urgent' })).status).toBe(200)
    expect(addComment.mock.calls[0][1]).toMatch(/^autofix:urgent since=\S+ by=admin sig=/)
  })
  it('urgent: 24시간 넘게 재발 없는 오류는 409(러너가 곧바로 해제하므로)', async () => {
    getIssueLastSeen.mockResolvedValue(new Date(Date.now() - 25 * 3_600_000).toISOString())
    listComments.mockResolvedValue([])
    const res = await call({ action: 'urgent' })
    expect(res.status).toBe(409)
    expect(addComment).not.toHaveBeenCalled()
  })
  it('urgent-clear: 활성일 때만', async () => {
    expect(await (await call({ action: 'urgent-clear' })).json()).toEqual({
      ok: true,
      skipped: true,
    })
    listComments.mockResolvedValue(urgentOn())
    expect((await call({ action: 'urgent-clear' })).status).toBe(200)
    expect(addComment.mock.calls[0][1]).toMatch(/^autofix:urgent-clear at=\S+ by=admin sig=/)
  })
})
