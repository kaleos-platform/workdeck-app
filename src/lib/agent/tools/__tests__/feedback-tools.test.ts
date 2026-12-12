/** @jest-environment node */
const tx = {
  $executeRaw: jest.fn(),
  inquiryConversation: { count: jest.fn() },
  userFeedback: { count: jest.fn(), create: jest.fn() },
}
jest.mock('@/lib/prisma', () => ({
  prisma: {
    $transaction: jest.fn(async (cb: (t: typeof tx) => unknown) => cb(tx)),
    spaceAgent: { findUnique: jest.fn() },
    space: { findUnique: jest.fn() },
    spaceMember: { findFirst: jest.fn() },
  },
}))
jest.mock('next/server', () => ({ after: jest.fn((fn: () => unknown) => void fn()) }))
jest.mock('@/lib/feedback/notify', () => ({ notifyFeedbackSlack: jest.fn() }))
jest.mock('@/lib/agent/audit', () => ({
  AUDIT_UNAVAILABLE: 'x',
  startToolAudit: jest.fn().mockResolvedValue('aud1'),
  finishToolAudit: jest.fn().mockResolvedValue(undefined),
  maskSecrets: (s: string) => s,
}))
jest.mock('@/lib/inquiry/submit', () => ({ submitTrustedInquiry: jest.fn() }))
jest.mock('@/lib/inquiry/ai-triage', () => ({ runTriageAfterSubmit: jest.fn() }))
import { submitTrustedInquiry } from '@/lib/inquiry/submit'
import { runTriageAfterSubmit } from '@/lib/inquiry/ai-triage'
import { after } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { notifyFeedbackSlack } from '@/lib/feedback/notify'
import { startToolAudit } from '@/lib/agent/audit'
import { feedbackSubmitTool } from '../feedback-tools'
import { runTool } from '../run-tool'
import type { McpToolContext } from '../types'

const ctx = (over: Partial<McpToolContext> = {}): McpToolContext => ({
  spaceId: 'sp1',
  actor: { type: 'agent', id: 'ag1' },
  scopes: ['feedback:write'],
  workId: 'wk_t',
  requesterUserId: null,
  requesterSlackUserId: null,
  decryptedCredentialIds: [],
  ...over,
})
const input = { type: 'BUG', feature: '주문 목록', steps: '열기', expected: '표시', actual: '오류' }

beforeEach(() => {
  jest.clearAllMocks()
  delete process.env.WORKDECK_INQUIRY_SPACE_ID
  delete process.env.NEXT_PUBLIC_INQUIRY_FORM_ID
  ;(prisma.spaceMember.findFirst as jest.Mock).mockResolvedValue({
    user: { name: '소유자', email: 'owner@example.com' },
  })
  ;(submitTrustedInquiry as jest.Mock).mockResolvedValue({
    ok: true,
    conversationId: 'inq1',
    status: 'NEEDS_REPLY',
  })
  tx.inquiryConversation.count.mockResolvedValue(0)
  ;(prisma.spaceAgent.findUnique as jest.Mock).mockResolvedValue({ name: '에밀리' })
  ;(prisma.space.findUnique as jest.Mock).mockResolvedValue({ name: '의식주' })
  tx.userFeedback.count.mockResolvedValue(0)
  tx.userFeedback.create.mockResolvedValue({ id: 'fb1' })
})

describe('feedback_submit', () => {
  it('MCP 등록용 JSON schema 로 변환된다(pagePath transform 포함)', () => {
    const js = z.toJSONSchema(z.object(feedbackSubmitTool.inputSchema), { io: 'input' }) as {
      properties: Record<string, { enum?: string[]; description?: string }>
    }
    expect(js.properties.type.enum).not.toContain('REVIEW')
    expect(js.properties.steps.description).toMatch(/주문번호·고객 정보·매출/)
  })
  it('agent: 저장하고 { id, status } 만 돌려준다 + 알림', async () => {
    await expect(runTool(feedbackSubmitTool, ctx(), input)).resolves.toEqual({
      id: 'fb1',
      status: 'NEW',
    })
    const data = tx.userFeedback.create.mock.calls[0][0].data
    expect(data).toMatchObject({
      spaceId: 'sp1',
      agentId: 'ag1',
      agentLabel: '에밀리',
      type: 'BUG',
      body: '기능: 주문 목록\n재현: 열기\n기대: 표시\n실제: 오류',
    })
    expect(data).not.toHaveProperty('userId')
    expect(notifyFeedbackSlack).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'fb1',
        submitter: { kind: 'agent', label: '에밀리' },
        spaceName: '의식주',
      })
    )
  })
  it('integration 도 허용', async () => {
    await runTool(feedbackSubmitTool, ctx({ actor: { type: 'integration', id: 'ag1' } }), input)
    expect(tx.userFeedback.create).toHaveBeenCalled()
  })
  it.each(['user', 'system'] as const)('%s 는 잠금 전에 거부', async (type) => {
    await expect(
      runTool(feedbackSubmitTool, ctx({ actor: { type, id: 'x' } }), input)
    ).rejects.toThrow(/에이전트/)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })
  it('scope 없으면 거부', async () => {
    await expect(runTool(feedbackSubmitTool, ctx({ scopes: ['sc:write'] }), input)).rejects.toThrow(
      /권한/
    )
    expect(tx.userFeedback.create).not.toHaveBeenCalled()
  })
  it('Space 는 ctx 에서만 — 입력의 spaceId·agentId 는 무시', async () => {
    await runTool(feedbackSubmitTool, ctx(), { ...input, spaceId: 'evil', agentId: 'evil' })
    const data = tx.userFeedback.create.mock.calls[0][0].data
    expect(data.spaceId).toBe('sp1')
    expect(data.agentId).toBe('ag1')
    expect(tx.userFeedback.count.mock.calls[0][0].where.spaceId).toBe('sp1')
  })
  it('REVIEW 와 길이 초과 거부', async () => {
    await expect(runTool(feedbackSubmitTool, ctx(), { ...input, type: 'REVIEW' })).rejects.toThrow()
    await expect(
      runTool(feedbackSubmitTool, ctx(), { ...input, steps: 'a'.repeat(2001) })
    ).rejects.toThrow()
    await expect(
      runTool(feedbackSubmitTool, ctx(), { ...input, feature: 'a'.repeat(101) })
    ).rejects.toThrow()
  })
  it('body 는 최대 한도에서도 5000자 이하', async () => {
    await runTool(feedbackSubmitTool, ctx(), {
      type: 'BUG',
      feature: 'a'.repeat(100),
      steps: 'b'.repeat(2000),
      expected: 'c'.repeat(1000),
      actual: 'd'.repeat(1000),
    })
    expect(tx.userFeedback.create.mock.calls[0][0].data.body.length).toBeLessThanOrEqual(5000)
  })
  it('pagePath 는 query 제거, 잘못된 값은 거부', async () => {
    await runTool(feedbackSubmitTool, ctx(), { ...input, pagePath: '/a/b?x=1#h' })
    expect(tx.userFeedback.create.mock.calls[0][0].data.pagePath).toBe('/a/b')
    await expect(
      runTool(feedbackSubmitTool, ctx(), { ...input, pagePath: 'nope' })
    ).rejects.toThrow()
  })
  it('잠금(advisory) → 집계 → 저장 순서, 10건 이상이면 거부·미저장·미알림', async () => {
    tx.userFeedback.count.mockResolvedValue(10)
    await expect(runTool(feedbackSubmitTool, ctx(), input)).rejects.toThrow(/하루|10/)
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1)
    expect(tx.userFeedback.create).not.toHaveBeenCalled()
    expect(notifyFeedbackSlack).not.toHaveBeenCalled()
    const where = tx.userFeedback.count.mock.calls[0][0].where
    expect(where).toMatchObject({ spaceId: 'sp1', agentLabel: { not: null } })
    expect(where.createdAt.gt).toBeInstanceOf(Date)
  })
  it('9건이면 저장', async () => {
    tx.userFeedback.count.mockResolvedValue(9)
    await expect(runTool(feedbackSubmitTool, ctx(), input)).resolves.toMatchObject({ id: 'fb1' })
  })
  it('ignoreRequester: 다른 구성원 Slack ID·요청자를 줘도 감사·의견 어디에도 안 남는다', async () => {
    await runTool(
      feedbackSubmitTool,
      ctx({ requesterUserId: 'u-other', requesterSlackUserId: 'U123ABC' }),
      { ...input, requesterSlackUserId: 'U123ABC' }
    )
    for (const [a] of (startToolAudit as jest.Mock).mock.calls) {
      expect(a.requesterUserId).toBeNull()
      expect(a.args).not.toHaveProperty('requesterSlackUserId')
    }
    expect(JSON.stringify(tx.userFeedback.create.mock.calls)).not.toMatch(/u-other|U123ABC/)
    expect(JSON.stringify((notifyFeedbackSlack as jest.Mock).mock.calls)).not.toMatch(
      /u-other|U123ABC/
    )
  })
  it('ignoreRequester: 거부 경로(scope 없음) 감사에도 요청자 없음', async () => {
    await expect(
      runTool(feedbackSubmitTool, ctx({ scopes: [], requesterUserId: 'u-other' }), input)
    ).rejects.toThrow()
    expect((startToolAudit as jest.Mock).mock.calls[0][0].requesterUserId).toBeNull()
  })
})

describe('feedback_submit 문의 전환', () => {
  beforeEach(() => {
    process.env.WORKDECK_INQUIRY_SPACE_ID = 'workdeck-space'
    process.env.NEXT_PUBLIC_INQUIRY_FORM_ID = 'workdeck-form'
  })
  it('소유자 프로필·Space 문맥·에이전트 첫 줄로 같은 tx에 접수하고 커밋 후 triage한다', async () => {
    await expect(runTool(feedbackSubmitTool, ctx(), input)).resolves.toEqual({
      id: 'inq1',
      status: 'NEW',
    })
    expect(prisma.spaceMember.findFirst).toHaveBeenCalledWith({
      where: { spaceId: 'sp1', role: 'OWNER' },
      orderBy: { createdAt: 'asc' },
      select: { user: { select: { name: true, email: true } } },
    })
    expect(submitTrustedInquiry).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        formUuid: 'workdeck-form',
        expectedSpaceId: 'workdeck-space',
        requesterSpaceId: 'sp1',
        name: '소유자',
        email: 'owner@example.com',
        category: 'BUG',
        context: { account: '의식주', accountId: 'sp1' },
        body: '[에이전트 에밀리 제보]\n기능: 주문 목록\n재현: 열기\n기대: 표시\n실제: 오류',
      })
    )
    expect(tx.$executeRaw.mock.calls[0][0].join('')).toContain("feedback:' || ")
    expect(tx.$executeRaw.mock.calls[0][1]).toBe('sp1')
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.inquiryConversation.count.mock.invocationCallOrder[0]
    )
    expect(tx.inquiryConversation.count.mock.invocationCallOrder[0]).toBeLessThan(
      (submitTrustedInquiry as jest.Mock).mock.invocationCallOrder[0]
    )
    expect(tx.userFeedback.create).not.toHaveBeenCalled()
    expect(tx.userFeedback.count).not.toHaveBeenCalled()
    expect(notifyFeedbackSlack).not.toHaveBeenCalled()
    expect(runTriageAfterSubmit).toHaveBeenCalledWith('inq1')
  })
  it.each(['', '  ', null])('소유자 이름이 %p이면 이메일 앞부분을 이름으로 접수한다', async (name) => {
    ;(prisma.spaceMember.findFirst as jest.Mock).mockResolvedValue({
      user: { name, email: 'owner@example.com' },
    })
    await runTool(feedbackSubmitTool, ctx(), input)
    expect(submitTrustedInquiry).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ name: 'owner', email: 'owner@example.com' })
    )
  })
  it('제공된 화면 경로는 본문에 보존하고 확인된 고객 문맥에는 넣지 않는다', async () => {
    await runTool(feedbackSubmitTool, ctx(), { ...input, pagePath: '/orders/list?secret=x#detail' })
    expect(submitTrustedInquiry).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        body: '[에이전트 에밀리 제보]\n화면: /orders/list\n기능: 주문 목록\n재현: 열기\n기대: 표시\n실제: 오류',
        context: { account: '의식주', accountId: 'sp1' },
      })
    )
  })
  it('화면 경로가 없으면 추가 화면 줄 없이 접수한다', async () => {
    await runTool(feedbackSubmitTool, ctx(), input)
    const body = (submitTrustedInquiry as jest.Mock).mock.calls[0][1].body
    expect(body).toBe('[에이전트 에밀리 제보]\n기능: 주문 목록\n재현: 열기\n기대: 표시\n실제: 오류')
    expect(body).not.toContain('화면:')
  })
  it('transaction 커밋 성공 뒤에만 after를 등록한다', async () => {
    let committed = false
    ;(prisma.$transaction as jest.Mock).mockImplementationOnce(
      async (callback: (t: typeof tx) => Promise<unknown>) => {
        const result = await callback(tx)
        expect(after).not.toHaveBeenCalled()
        committed = true
        return result
      }
    )
    ;(after as jest.Mock).mockImplementationOnce((callback: () => unknown) => {
      expect(committed).toBe(true)
      return callback()
    })
    await runTool(feedbackSubmitTool, ctx(), input)
    expect(runTriageAfterSubmit).toHaveBeenCalledWith('inq1')
  })
  it('transaction 실패 시 후처리나 legacy 저장을 하지 않는다', async () => {
    ;(prisma.$transaction as jest.Mock).mockRejectedValueOnce(new Error('transaction failed'))
    await expect(runTool(feedbackSubmitTool, ctx(), input)).rejects.toThrow()
    expect(after).not.toHaveBeenCalled()
    expect(tx.userFeedback.create).not.toHaveBeenCalled()
    expect(notifyFeedbackSlack).not.toHaveBeenCalled()
  })
  it('24시간 10건이면 거부하고 문의/알림을 만들지 않는다', async () => {
    tx.inquiryConversation.count.mockResolvedValue(10)
    await expect(runTool(feedbackSubmitTool, ctx(), input)).rejects.toThrow(/10/)
    expect(tx.inquiryConversation.count).toHaveBeenCalledWith({
      where: {
        source: 'agent',
        requesterSpaceId: 'sp1',
        createdAt: { gt: expect.any(Date) },
      },
    })
    expect(submitTrustedInquiry).not.toHaveBeenCalled()
    expect(after).not.toHaveBeenCalled()
  })
  it.each(['WORKDECK_INQUIRY_SPACE_ID', 'NEXT_PUBLIC_INQUIRY_FORM_ID'])(
    '%s 누락 시 기존 경로',
    async (key) => {
      delete process.env[key]
      await expect(runTool(feedbackSubmitTool, ctx(), input)).resolves.toEqual({
        id: 'fb1',
        status: 'NEW',
      })
      expect(tx.userFeedback.create).toHaveBeenCalled()
      expect(submitTrustedInquiry).not.toHaveBeenCalled()
      expect(notifyFeedbackSlack).toHaveBeenCalled()
    }
  )
  it.each(['NOT_FOUND', 'WRITE_BLOCKED'])(
    '접수 실패 %s면 triage·Slack·legacy 저장 없음',
    async (reason) => {
      ;(submitTrustedInquiry as jest.Mock).mockResolvedValue({ ok: false, reason })
      await expect(runTool(feedbackSubmitTool, ctx(), input)).rejects.toThrow()
      expect(after).not.toHaveBeenCalled()
      expect(tx.userFeedback.create).not.toHaveBeenCalled()
      expect(notifyFeedbackSlack).not.toHaveBeenCalled()
    }
  )
  it('소유자가 없으면 저장하지 않는다', async () => {
    ;(prisma.spaceMember.findFirst as jest.Mock).mockResolvedValue(null)
    await expect(runTool(feedbackSubmitTool, ctx(), input)).rejects.toThrow(/소유자/)
    expect(submitTrustedInquiry).not.toHaveBeenCalled()
    expect(after).not.toHaveBeenCalled()
  })
  it('동시 12건도 lock→count→동일 tx 저장으로 10건 이내', async () => {
    let queue = Promise.resolve()
    let created = 0
    ;(prisma.$transaction as jest.Mock).mockImplementation(
      (callback: (t: typeof tx) => Promise<unknown>) => {
        const result = queue.then(() => callback(tx))
        queue = result.then(
          () => undefined,
          () => undefined
        )
        return result
      }
    )
    tx.inquiryConversation.count.mockImplementation(async () => created)
    ;(submitTrustedInquiry as jest.Mock).mockImplementation(async (client) => {
      expect(client).toBe(tx)
      created++
      return { ok: true, conversationId: `inq${created}`, status: 'NEEDS_REPLY' }
    })
    try {
      const results = await Promise.allSettled(
        Array.from({ length: 12 }, () => runTool(feedbackSubmitTool, ctx(), input))
      )
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(10)
      expect(created).toBe(10)
      expect(tx.$executeRaw).toHaveBeenCalledTimes(12)
    } finally {
      ;(prisma.$transaction as jest.Mock).mockImplementation(
        async (cb: (t: typeof tx) => unknown) => cb(tx)
      )
    }
  })
})
