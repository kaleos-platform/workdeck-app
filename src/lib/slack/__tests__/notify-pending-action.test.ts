/** @jest-environment node */
import { notifyPendingAction } from '../notify-pending-action'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { __registerActionForTest } from '@/lib/agent/actions/registry'
import type { ActionDefinition } from '@/lib/agent/actions/types'

jest.mock('@/lib/prisma', () => ({
  prisma: {
    agentPendingAction: { findUnique: jest.fn(), update: jest.fn() },
    slackInstallation: { findUnique: jest.fn() },
    spaceSlackChannel: { findFirst: jest.fn() },
    user: { findMany: jest.fn(async () => [{ id: 'user-1', name: '빛그림', email: 'b@x' }]) },
    spaceAgent: {
      findMany: jest.fn(async () => [{ id: 'cm-agent-1', name: '에밀리', kind: 'agent' }]),
    },
  },
}))

const mockPrisma = prisma as unknown as {
  agentPendingAction: { findUnique: jest.Mock; update: jest.Mock }
  slackInstallation: { findUnique: jest.Mock }
  spaceSlackChannel: { findFirst: jest.Mock }
}

const baseAction = {
  id: 'act-1',
  spaceId: 'space-1',
  deckKey: 'finance',
  actionType: 'finance.transaction.reclassify',
  summary: '거래 재분류',
  actorType: 'agent',
  actorId: 'cm-agent-1',
  requesterUserId: 'user-1',
  requesterSlackUserId: 'U123',
  expiresAt: new Date(Date.now() + 72 * 3600 * 1000),
}

describe('notifyPendingAction — 실패 흡수', () => {
  const originalFetch = global.fetch
  beforeEach(() => {
    jest.clearAllMocks()
    process.env.ENCRYPTION_KEY = '0'.repeat(64) // 32바이트 hex
  })
  afterAll(() => {
    global.fetch = originalFetch
  })

  test('설치 없음 → fetch 호출 없이 조용히 반환(throw 아님)', async () => {
    mockPrisma.agentPendingAction.findUnique.mockResolvedValue(baseAction)
    mockPrisma.slackInstallation.findUnique.mockResolvedValue(null)
    const fetchMock = jest.fn()
    global.fetch = fetchMock as unknown as typeof fetch

    await expect(notifyPendingAction('act-1')).resolves.toEqual({
      ok: false,
      reason: 'no_installation',
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test('Slack fetch 실패 → throw하지 않음', async () => {
    mockPrisma.agentPendingAction.findUnique.mockResolvedValue(baseAction)
    mockPrisma.slackInstallation.findUnique.mockResolvedValue({
      // 유효한 AES-256-CBC 암호문이 아니어도, fetch가 먼저 reject되므로 복호화까지 안 감.
      // 안전하게 실제 암호화 대신 복호화 성공을 보장하려면 실암호문이 필요하므로
      // 여기서는 fetch reject 경로만 검증한다(복호화는 token-crypto 유닛에서 커버).
      botToken: encryptForTest('xoxb-fake'),
      botTokenIv: TEST_IV,
    })
    mockPrisma.spaceSlackChannel.findFirst.mockResolvedValue({ channelId: 'C123' })

    global.fetch = jest.fn().mockRejectedValue(new Error('network down')) as unknown as typeof fetch

    await expect(notifyPendingAction('act-1')).resolves.toEqual({ ok: false, reason: 'error' })
    expect(mockPrisma.agentPendingAction.update).not.toHaveBeenCalled()
  })

  test('요청 칸에는 id 대신 사람이 읽는 행위자·요청자 이름', async () => {
    mockPrisma.agentPendingAction.findUnique.mockResolvedValue(baseAction)
    mockPrisma.slackInstallation.findUnique.mockResolvedValue({
      botToken: encryptForTest('xoxb-fake'),
      botTokenIv: TEST_IV,
    })
    mockPrisma.spaceSlackChannel.findFirst.mockResolvedValue({ channelId: 'C123' })
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, ts: '1.1', channel: 'C123' }),
    })
    global.fetch = fetchMock as unknown as typeof fetch

    await notifyPendingAction('act-1')
    const body = String(fetchMock.mock.calls[0][1].body)
    expect(body).toContain('에이전트 에밀리 · 요청자 빛그림')
    expect(body).not.toContain('cm-agent-1')
    expect(body).not.toContain('user-1')
  })

  test('표시 이름의 mrkdwn 제어 문자는 이스케이프한다(<!channel> 주입 방지)', async () => {
    ;(
      mockPrisma as unknown as { user: { findMany: jest.Mock } }
    ).user.findMany.mockResolvedValueOnce([{ id: 'user-1', name: '<!channel> & co', email: 'b@x' }])
    mockPrisma.agentPendingAction.findUnique.mockResolvedValue(baseAction)
    mockPrisma.slackInstallation.findUnique.mockResolvedValue({
      botToken: encryptForTest('xoxb-fake'),
      botTokenIv: TEST_IV,
    })
    mockPrisma.spaceSlackChannel.findFirst.mockResolvedValue({ channelId: 'C123' })
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, ts: '1.1', channel: 'C123' }),
    })
    global.fetch = fetchMock as unknown as typeof fetch

    await notifyPendingAction('act-1')
    const body = String(fetchMock.mock.calls[0][1].body)
    expect(body).toContain('요청자 &lt;!channel&gt; &amp; co')
    expect(body).not.toContain('<!channel>')
  })

  test('요약의 mrkdwn 제어 문자도 이스케이프한다(에이전트가 쓴 요약)', async () => {
    mockPrisma.agentPendingAction.findUnique.mockResolvedValue({
      ...baseAction,
      summary: '<!here> 예산 <@U1> 변경',
    })
    mockPrisma.slackInstallation.findUnique.mockResolvedValue({
      botToken: encryptForTest('xoxb-fake'),
      botTokenIv: TEST_IV,
    })
    mockPrisma.spaceSlackChannel.findFirst.mockResolvedValue({ channelId: 'C123' })
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, ts: '1.1', channel: 'C123' }),
    })
    global.fetch = fetchMock as unknown as typeof fetch

    await notifyPendingAction('act-1')
    const body = String(fetchMock.mock.calls[0][1].body)
    expect(body).not.toContain('<!here>')
    expect(body).not.toContain('<@U1>')
    expect(body).toContain('&lt;!here&gt;')
  })

  test('요청 파라미터 블록: 이스케이프·마스킹하고 길면 잘라 "웹에서 전체 보기"를 붙인다', async () => {
    mockPrisma.agentPendingAction.findUnique.mockResolvedValue({
      ...baseAction,
      payload: {
        memo: '<!channel> 확인',
        accessToken: 'ya29.secret-value',
        note: 'Bearer abc.def',
        long: 'x'.repeat(5000),
        ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, 'y'.repeat(250)])),
      },
    })
    mockPrisma.slackInstallation.findUnique.mockResolvedValue({
      botToken: encryptForTest('xoxb-fake'),
      botTokenIv: TEST_IV,
    })
    mockPrisma.spaceSlackChannel.findFirst.mockResolvedValue({ channelId: 'C123' })
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, ts: '1.1', channel: 'C123' }),
    })
    global.fetch = fetchMock as unknown as typeof fetch

    await notifyPendingAction('act-1')
    const blocks = JSON.parse(String(fetchMock.mock.calls[0][1].body)).blocks as Array<{
      text?: { text: string }
    }>
    const params = blocks.find((b) => b.text?.text.startsWith('*요청 파라미터*'))!.text!.text
    expect(params).toContain('*memo*: &lt;!channel&gt; 확인')
    expect(params).not.toContain('<!channel>')
    expect(params).not.toContain('ya29.secret-value')
    expect(params).not.toContain('abc.def')
    expect(params).toContain('*accessToken*: [redacted]')
    expect(params).toContain('웹에서 전체 보기')
    expect(params.length).toBeLessThanOrEqual(2600)
  })

  test('액션 없음 → 조용히 반환', async () => {
    mockPrisma.agentPendingAction.findUnique.mockResolvedValue(null)
    await expect(notifyPendingAction('missing')).resolves.toEqual({
      ok: false,
      reason: 'not_found',
    })
    expect(mockPrisma.slackInstallation.findUnique).not.toHaveBeenCalled()
  })
})

describe('notifyPendingAction — 반환값·reviewUrl·slackChannelKind', () => {
  const originalFetch = global.fetch
  const okFetch = () =>
    jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, ts: '1.1', channel: 'C123' }),
    })
  const actionsOf = (fetchMock: jest.Mock) => {
    const blocks = JSON.parse(String(fetchMock.mock.calls[0][1].body)).blocks as Array<{
      type: string
      elements?: Array<{ action_id: string; url?: string }>
    }>
    return blocks.find((b) => b.type === 'actions')!.elements!
  }
  beforeEach(() => {
    jest.clearAllMocks()
    process.env.ENCRYPTION_KEY = '0'.repeat(64)
    mockPrisma.slackInstallation.findUnique.mockResolvedValue({
      botToken: encryptForTest('xoxb-fake'),
      botTokenIv: TEST_IV,
    })
  })
  afterAll(() => {
    global.fetch = originalFetch
  })

  test('두 필드 없는 기존 액션: 채널은 approvals 한 번만 조회, 버튼은 승인·거부·웹에서 보기뿐', async () => {
    mockPrisma.agentPendingAction.findUnique.mockResolvedValue(baseAction)
    mockPrisma.spaceSlackChannel.findFirst.mockResolvedValue({ channelId: 'C123' })
    const fetchMock = okFetch()
    global.fetch = fetchMock as unknown as typeof fetch

    const res = await notifyPendingAction('act-1')
    expect(res).toEqual({ ok: true, channelId: 'C123', ts: '1.1' })
    expect(mockPrisma.spaceSlackChannel.findFirst).toHaveBeenCalledTimes(1)
    expect(mockPrisma.spaceSlackChannel.findFirst.mock.calls[0][0].where).toEqual({
      spaceId: 'space-1',
      kind: 'approvals',
    })
    expect(JSON.parse(String(fetchMock.mock.calls[0][1].body)).channel).toBe('C123')
    expect(actionsOf(fetchMock).map((e) => e.action_id)).toEqual([
      'agent_action_approve',
      'agent_action_reject',
      'agent_action_open_web',
    ])
  })

  describe('reviewUrl·slackChannelKind 정의', () => {
    const inquiryAction = {
      ...baseAction,
      deckKey: 'inquiry',
      actionType: 'test.notify.hints',
      payload: { conversationId: 'c1' },
    }
    let unregister: () => void
    beforeEach(() => {
      unregister = __registerActionForTest({
        actionType: 'test.notify.hints',
        deckKey: 'inquiry',
        title: 't',
        paramsSchema: z.object({ conversationId: z.string() }),
        requiredRole: 'MEMBER',
        scope: 'inquiry:write',
        slackChannelKind: 'inquiry',
        reviewUrl: (p: { conversationId: string }) => `/d/inquiry/c/${p.conversationId}`,
        execute: async () => null,
      } as unknown as ActionDefinition)
      mockPrisma.agentPendingAction.findUnique.mockResolvedValue(inquiryAction)
    })
    afterEach(() => unregister())

    test('reviewUrl 값이 나오면 웹 버튼이 그 화면으로 가고(버튼 1개) inquiry 채널로 간다', async () => {
      mockPrisma.spaceSlackChannel.findFirst.mockImplementation(
        async ({ where }: { where: { kind: string } }) =>
          where.kind === 'inquiry' ? { channelId: 'CINQ' } : { channelId: 'CAPP' }
      )
      const fetchMock = okFetch()
      global.fetch = fetchMock as unknown as typeof fetch

      await notifyPendingAction('act-1')
      expect(JSON.parse(String(fetchMock.mock.calls[0][1].body)).channel).toBe('CINQ')
      const links = actionsOf(fetchMock).filter((e) => typeof e.url === 'string')
      expect(links).toHaveLength(1)
      expect(links[0]!.url).toContain('/d/inquiry/c/c1')
    })

    test('inquiry 채널이 없으면 approvals 로 폴백', async () => {
      mockPrisma.spaceSlackChannel.findFirst.mockImplementation(
        async ({ where }: { where: { kind: string } }) =>
          where.kind === 'approvals' ? { channelId: 'CAPP' } : null
      )
      const fetchMock = okFetch()
      global.fetch = fetchMock as unknown as typeof fetch

      await notifyPendingAction('act-1')
      expect(JSON.parse(String(fetchMock.mock.calls[0][1].body)).channel).toBe('CAPP')
    })
  })

  test('실패 reason: no_channel · post_failed', async () => {
    mockPrisma.agentPendingAction.findUnique.mockResolvedValue(baseAction)
    mockPrisma.spaceSlackChannel.findFirst.mockResolvedValue(null)
    await expect(notifyPendingAction('act-1')).resolves.toEqual({
      ok: false,
      reason: 'no_channel',
    })

    mockPrisma.spaceSlackChannel.findFirst.mockResolvedValue({ channelId: 'C123' })
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: false, error: 'channel_not_found' }),
    }) as unknown as typeof fetch
    jest.spyOn(console, 'error').mockImplementation(() => {})
    await expect(notifyPendingAction('act-1')).resolves.toEqual({
      ok: false,
      reason: 'post_failed',
    })
  })
})

describe('notifyPendingAction — slackDetailBlocks', () => {
  const originalFetch = global.fetch
  const detail = jest.fn()
  let unregister: () => void
  const blocksOf = (fetchMock: jest.Mock) =>
    JSON.parse(String(fetchMock.mock.calls[0][1].body)).blocks as Array<{
      type: string
      text?: { text: string }
      elements?: Array<{ action_id: string; url?: string }>
    }>
  beforeEach(() => {
    jest.clearAllMocks()
    process.env.ENCRYPTION_KEY = '0'.repeat(64)
    mockPrisma.slackInstallation.findUnique.mockResolvedValue({
      botToken: encryptForTest('xoxb-fake'),
      botTokenIv: TEST_IV,
    })
    mockPrisma.spaceSlackChannel.findFirst.mockResolvedValue({ channelId: 'C123' })
    mockPrisma.agentPendingAction.findUnique.mockResolvedValue({
      ...baseAction,
      actionType: 'test.notify.detail',
      payload: { conversationId: 'c1' },
    })
    unregister = __registerActionForTest({
      actionType: 'test.notify.detail',
      deckKey: 'finance',
      title: 't',
      paramsSchema: z.object({ conversationId: z.string() }),
      requiredRole: 'MEMBER',
      scope: 'inquiry:write',
      reviewUrl: (p: { conversationId: string }) => `/d/inquiry/c/${p.conversationId}`,
      slackDetailBlocks: (...a: unknown[]) => detail(...a),
      execute: async () => null,
    } as unknown as ActionDefinition)
  })
  afterEach(() => unregister())
  afterAll(() => {
    global.fetch = originalFetch
  })
  const okFetch = () => {
    const f = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, ts: '1.1', channel: 'C123' }),
    })
    global.fetch = f as unknown as typeof fetch
    return f
  }

  test('상세 블록이 있으면 "요청 파라미터" 대신 쓰고, 웹에서 보기는 reviewPath 로 간다', async () => {
    detail.mockResolvedValue([{ type: 'section', text: { type: 'mrkdwn', text: '초안 전문' } }])
    const f = okFetch()
    await notifyPendingAction('act-1')
    expect(detail).toHaveBeenCalledWith({ conversationId: 'c1' }, { spaceId: 'space-1' })
    const blocks = blocksOf(f)
    expect(blocks.some((b) => b.text?.text === '초안 전문')).toBe(true)
    expect(blocks.some((b) => b.text?.text.includes('요청 파라미터'))).toBe(false)
    const web = blocks
      .find((b) => b.type === 'actions')!
      .elements!.find((e) => e.action_id === 'agent_action_open_web')!
    expect(web.url).toContain('/d/inquiry/c/c1')
  })

  test.each([
    ['null', () => detail.mockResolvedValue(null)],
    ['예외', () => detail.mockRejectedValue(new Error('x'))],
  ])('상세 블록이 %s 이면 기존 "요청 파라미터" 블록', async (_n, arrange) => {
    arrange()
    const f = okFetch()
    await notifyPendingAction('act-1')
    expect(blocksOf(f).some((b) => b.text?.text.includes('요청 파라미터'))).toBe(true)
  })
})

describe('notifyPendingAction — slackThread', () => {
  const originalFetch = global.fetch
  const thread = jest.fn()
  let unregister: () => void
  beforeEach(() => {
    jest.clearAllMocks()
    process.env.ENCRYPTION_KEY = '0'.repeat(64)
    mockPrisma.slackInstallation.findUnique.mockResolvedValue({
      botToken: encryptForTest('xoxb-fake'),
      botTokenIv: TEST_IV,
    })
    mockPrisma.spaceSlackChannel.findFirst.mockResolvedValue({ channelId: 'C123' })
    mockPrisma.agentPendingAction.findUnique.mockResolvedValue({
      ...baseAction,
      actionType: 'test.notify.thread',
      payload: { conversationId: 'c1' },
    })
    unregister = __registerActionForTest({
      actionType: 'test.notify.thread',
      deckKey: 'inquiry',
      title: 't',
      paramsSchema: z.object({ conversationId: z.string() }),
      requiredRole: 'MEMBER',
      scope: 'inquiry:write',
      slackThread: (...a: unknown[]) => thread(...a),
      execute: async () => null,
    } as unknown as ActionDefinition)
  })
  afterEach(() => unregister())
  afterAll(() => {
    global.fetch = originalFetch
  })

  test.each([
    ['같은 채널', () => thread.mockResolvedValue({ channelId: 'C123', ts: '9.9' }), '9.9'],
    ['다른 채널', () => thread.mockResolvedValue({ channelId: 'COTHER', ts: '9.9' }), undefined],
    ['좌표 없음', () => thread.mockResolvedValue(null), undefined],
    ['예외', () => thread.mockRejectedValue(new Error('x')), undefined],
  ])('%s → thread_ts=%s 규칙, action 좌표는 게시 결과 ts', async (_n, arrange, expected) => {
    arrange()
    const f = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, ts: '1.1', channel: 'C123' }),
    })
    global.fetch = f as unknown as typeof fetch

    await notifyPendingAction('act-1')
    expect(thread).toHaveBeenCalledWith({ conversationId: 'c1' }, { spaceId: 'space-1' })
    expect(JSON.parse(String(f.mock.calls[0][1].body)).thread_ts).toBe(expected)
    expect(mockPrisma.agentPendingAction.update.mock.calls[0][0].data).toEqual({
      slackChannelId: 'C123',
      slackMessageTs: '1.1',
    })
  })

  test('루트가 지워져 thread_not_found → thread_ts 없이 한 번 더 게시', async () => {
    thread.mockResolvedValue({ channelId: 'C123', ts: '9.9' })
    const f = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ ok: false, error: 'thread_not_found' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ ok: true, ts: '2.2', channel: 'C123' }),
      })
    global.fetch = f as unknown as typeof fetch

    const res = await notifyPendingAction('act-1')
    expect(f).toHaveBeenCalledTimes(2)
    expect(JSON.parse(String(f.mock.calls[0][1].body)).thread_ts).toBe('9.9')
    expect(JSON.parse(String(f.mock.calls[1][1].body)).thread_ts).toBeUndefined()
    expect(res).toMatchObject({ ok: true, ts: '2.2' })
  })
})

// ─── 테스트용 실제 AES-256-CBC 암호화 (복호화가 성공하도록) ───
import crypto from 'node:crypto'
const TEST_IV = '00000000000000000000000000000000'
function encryptForTest(plaintext: string): string {
  const key = Buffer.from('0'.repeat(64), 'hex')
  const cipher = crypto.createCipheriv('aes-256-cbc', key, Buffer.from(TEST_IV, 'hex'))
  return cipher.update(plaintext, 'utf8', 'hex') + cipher.final('hex')
}
