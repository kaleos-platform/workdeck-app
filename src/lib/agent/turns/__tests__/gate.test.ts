import {
  matchCallWord,
  selectAgent,
  canUseAgent,
  loadMessengerAgents,
  hasCallWordCandidate,
  hasAgentThread,
  findThreadAgent,
  requesterStillAllowed,
} from '../gate'
import { replyTextFor, turnThreadTs } from '../types'
import type { MessengerAgent } from '../types'

const mockFindMany = jest.fn()
const mockMemberFind = jest.fn()
const mockTurnFind = jest.fn()
const mockInboxFind = jest.fn()
let mockWithdrawn = false
jest.mock('@/lib/account/withdrawn', () => ({ isUserWithdrawn: async () => mockWithdrawn }))
jest.mock('@/lib/prisma', () => ({
  prisma: {
    spaceMember: { findUnique: (...a: unknown[]) => mockMemberFind(...a) },
    spaceAgent: { findMany: (...a: unknown[]) => mockFindMany(...a) },
    spaceSlackChannel: { findFirst: jest.fn() },
    agentTurn: { findFirst: (...a: unknown[]) => mockTurnFind(...a) },
    slackEventInbox: { findFirst: (...a: unknown[]) => mockInboxFind(...a) },
  },
}))

const ag = (id: string, callWord: string | null): MessengerAgent => ({
  id,
  name: id,
  callWord,
  executor: 'workdeck',
  persona: null,
  model: null,
  iconUrl: null,
  restrictMembers: false,
  allowedUserIds: [],
  scopes: [],
})
const agents = [ag('em', '에밀리'), ag('mx', 'max')]

describe('gate', () => {
  it.each([
    ['에밀리야 재고', 'em'],
    ['안녕 에밀리, 이거', 'em'],
    ['MAX 확인', 'mx'],
    ['에밀리 그리고 max', 'em'],
    ['abc에밀리', null],
    ['<https://x.com/에밀리|링크>', null],
    ['`에밀리`', null],
    ['그냥 대화', null],
  ])('matchCallWord(%s)', (text, want) => expect(matchCallWord(text, agents)).toBe(want))

  it('같은 위치면 긴 호출어', () =>
    expect(
      matchCallWord('에밀리아 안녕', [
        { id: 'a', callWord: '에밀리' },
        { id: 'b', callWord: '에밀리아' },
      ])
    ).toBe('b'))

  it('selectAgent: 호출어 > 채널 기본', () =>
    expect(
      selectAgent({ text: 'max 확인', isMention: true, defaultAgentId: 'em', agents })
    ).toEqual({ kind: 'agent', agent: agents[1] }))
  it('selectAgent: 멘션 → 채널 기본', () =>
    expect(selectAgent({ text: '안녕', isMention: true, defaultAgentId: 'em', agents })).toEqual({
      kind: 'agent',
      agent: agents[0],
    }))
  it('selectAgent: 멘션 없음 + 호출어 없음 → ignore', () =>
    expect(selectAgent({ text: '안녕', isMention: false, defaultAgentId: 'em', agents })).toEqual({
      kind: 'ignore',
    }))
  it('selectAgent: 비활성 기본 에이전트 → builtin', () =>
    expect(selectAgent({ text: '안녕', isMention: true, defaultAgentId: 'gone', agents })).toEqual({
      kind: 'builtin',
    }))

  it('canUseAgent: restrictMembers=true + [] → false', () =>
    expect(canUseAgent({ restrictMembers: true, allowedUserIds: [] }, 'u1')).toBe(false))
  it('canUseAgent: 제한 꺼짐 → true, 목록 안 → true, 밖 → false', () => {
    expect(canUseAgent({ restrictMembers: false, allowedUserIds: [] }, 'u1')).toBe(true)
    expect(canUseAgent({ restrictMembers: true, allowedUserIds: ['u1'] }, 'u1')).toBe(true)
    expect(canUseAgent({ restrictMembers: true, allowedUserIds: ['u2'] }, 'u1')).toBe(false)
  })

  it('loadMessengerAgents: where { spaceId, status:"ACTIVE", kind:"agent" }, scopes 파싱', async () => {
    mockFindMany.mockResolvedValueOnce([{ ...ag('em', '에밀리'), scopes: ['hiring:read'] }])
    const r = await loadMessengerAgents('s1')
    expect(mockFindMany.mock.calls[0][0].where).toEqual({
      spaceId: 's1',
      status: 'ACTIVE',
      kind: 'agent',
    })
    expect(r[0].scopes).toEqual(['hiring:read'])
  })

  it('loadMessengerAgents: 불량 scope 행은 건너뛰고 나머지 반환', async () => {
    const err = jest.spyOn(console, 'error').mockImplementation(() => {})
    mockFindMany.mockResolvedValueOnce([
      { ...ag('bad', 'x'), scopes: ['bogus'] },
      { ...ag('good', 'y'), scopes: ['hiring:read'] },
    ])
    const r = await loadMessengerAgents('s1')
    expect(r.map((a) => a.id)).toEqual(['good'])
    expect(err).toHaveBeenCalled()
    err.mockRestore()
  })

  it('loadMessengerAgents: 알 수 없는 executor 는 fail closed 로 제외', async () => {
    const err = jest.spyOn(console, 'error').mockImplementation(() => {})
    mockFindMany.mockResolvedValueOnce([
      { ...ag('h', 'a'), executor: 'hermes' },
      { ...ag('w', 'b'), executor: 'workdeck' },
      { ...ag('z', 'c'), executor: 'zzz' },
    ])
    const r = await loadMessengerAgents('s1')
    expect(r.map((a) => a.id)).toEqual(['h', 'w'])
    expect(err).toHaveBeenCalled()
    err.mockRestore()
  })

  it('hasCallWordCandidate', async () => {
    mockFindMany.mockResolvedValueOnce([{ id: 'em', callWord: '에밀리' }])
    expect(await hasCallWordCandidate('T1', '에밀리 안녕')).toBe(true)
    mockFindMany.mockResolvedValueOnce([{ id: 'em', callWord: '에밀리' }])
    expect(await hasCallWordCandidate('T1', '안녕')).toBe(false)
  })
})

describe('types helpers', () => {
  it('replyTextFor', () => {
    expect(replyTextFor({ ok: true, text: '답' })).toBe('답')
    expect(replyTextFor({ ok: false, error: 'secret stack' })).not.toContain('secret')
  })
  it('turnThreadTs', () => {
    expect(turnThreadTs({ ts: '1.1' })).toBe('1.1')
    expect(turnThreadTs({ ts: '2.2', threadTs: '1.1' })).toBe('1.1')
  })
})

test('requesterStillAllowed — 구성원이어도 탈퇴 신청 중이면 거부', async () => {
  mockMemberFind.mockResolvedValue({ id: 'm1' })
  mockWithdrawn = false
  await expect(requesterStillAllowed(ag('a', null), 's1', 'u1')).resolves.toBe(true)
  mockWithdrawn = true
  await expect(requesterStillAllowed(ag('a', null), 's1', 'u1')).resolves.toBe(false)
  mockWithdrawn = false
})

describe('hasAgentThread', () => {
  beforeEach(() => {
    mockTurnFind.mockReset()
    mockInboxFind.mockReset()
  })
  it('같은 스레드·요청자 턴이 있으면 true(수신함 조회 없음)', async () => {
    mockTurnFind.mockResolvedValue({ id: 't' })
    expect(await hasAgentThread('T1', 'C1', '1.0', 'U1')).toBe(true)
    expect(mockTurnFind.mock.calls[0][0].where).toMatchObject({
      channelId: 'C1',
      threadTs: '1.0',
      requesterSlackUserId: 'U1',
      space: { slackInstallation: { teamId: 'T1' } },
    })
    expect(mockInboxFind).not.toHaveBeenCalled()
  })
  it('턴이 없어도 수신함에 같은 스레드·사용자 이벤트가 있으면 true', async () => {
    mockTurnFind.mockResolvedValue(null)
    mockInboxFind.mockResolvedValue({ id: 'i' })
    expect(await hasAgentThread('T1', 'C1', '1.0', 'U1')).toBe(true)
    expect(mockInboxFind.mock.calls[0][0].where).toMatchObject({ teamId: 'T1' })
    // 최근 15분 행만 본다(순서 경쟁용 대체 조회).
    const since = mockInboxFind.mock.calls[0][0].where.createdAt.gte as Date
    expect(Date.now() - since.getTime()).toBeGreaterThan(14 * 60_000)
    expect(Date.now() - since.getTime()).toBeLessThan(16 * 60_000)
  })
  it('둘 다 없으면 false', async () => {
    mockTurnFind.mockResolvedValue(null)
    mockInboxFind.mockResolvedValue(null)
    expect(await hasAgentThread('T1', 'C1', '1.0', 'U2')).toBe(false)
  })
})

describe('findThreadAgent', () => {
  const base = {
    spaceId: 'S1',
    teamId: 'T1',
    channel: 'C1',
    threadTs: '1.0',
    user: 'U1',
    defaultAgentId: 'em',
    agents,
  }
  beforeEach(() => {
    mockTurnFind.mockReset()
    mockInboxFind.mockReset()
  })
  it('가장 최근 턴의 에이전트(활성 목록에 있을 때)', async () => {
    mockTurnFind.mockResolvedValue({ agentId: 'mx' })
    expect(await findThreadAgent(base)).toBe(agents[1])
    expect(mockTurnFind.mock.calls[0][0]).toMatchObject({ orderBy: { createdAt: 'desc' } })
  })
  it('턴의 에이전트가 비활성(목록에 없음) → null', async () => {
    mockTurnFind.mockResolvedValue({ agentId: 'gone' })
    expect(await findThreadAgent(base)).toBeNull()
    expect(mockInboxFind).not.toHaveBeenCalled()
  })
  it('턴 없음 → 수신함 가장 이른 이벤트의 호출어로 다시 선택', async () => {
    mockTurnFind.mockResolvedValue(null)
    mockInboxFind.mockResolvedValue({ kind: 'message', event: { text: 'max 확인' } })
    expect(await findThreadAgent(base)).toBe(agents[1])
    expect(mockInboxFind.mock.calls[0][0]).toMatchObject({ orderBy: { createdAt: 'asc' } })
  })
  it('호출어 없는 멘션으로 시작한 스레드 → 채널 기본 에이전트', async () => {
    mockTurnFind.mockResolvedValue(null)
    mockInboxFind.mockResolvedValue({ kind: 'mention', event: { text: '<@UB> 안녕' } })
    expect(await findThreadAgent(base)).toBe(agents[0])
  })
  it('내장 봇·ignore·수신함 없음 → null', async () => {
    mockTurnFind.mockResolvedValue(null)
    mockInboxFind.mockResolvedValue({ kind: 'mention', event: { text: '안녕' } })
    expect(await findThreadAgent({ ...base, defaultAgentId: null })).toBeNull()
    mockInboxFind.mockResolvedValue({ kind: 'message', event: { text: '안녕' } })
    expect(await findThreadAgent(base)).toBeNull()
    mockInboxFind.mockResolvedValue(null)
    expect(await findThreadAgent(base)).toBeNull()
  })
})
