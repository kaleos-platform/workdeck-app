/** @jest-environment node */
// inquiry.reply.send — execute 순서(해시 대조 → 발송 게이트 → 발송)와 승인 정책(external·웹 확인·역할).
import crypto from 'node:crypto'

type Conv = {
  id: string
  spaceId: string
  status: string
  rawPurgedAt: Date | null
  replyCycle: number
  contactEmailHash: string | null
  sendState: string
  sendLockActionId: string | null
}
const state: {
  conv: Conv
  msg: { bodyText: string; aiMeta: unknown; direction: string; pendingActionId: string | null }
  latestDraftId: string | null // 대화의 최신 OUTBOUND_DRAFT(createdAt desc 첫 행) id
} = {
  conv: {} as Conv,
  msg: { bodyText: '', aiMeta: null, direction: 'OUTBOUND_DRAFT', pendingActionId: null },
  latestDraftId: 'm1',
}

jest.mock('@/lib/agent/policy/check', () => ({
  checkPolicy: jest.fn(async () => ({ verdict: 'pass' })),
}))
jest.mock('@/lib/prisma', () => {
  const prisma: Record<string, unknown> = {
    inquiryMessage: {
      findFirst: jest.fn(async (args: { orderBy?: unknown }) =>
        // orderBy 가 있는 조회 = 최신 초안 확인
        args.orderBy
          ? state.latestDraftId
            ? { id: state.latestDraftId }
            : null
          : {
              bodyText: state.msg.bodyText,
              aiMeta: state.msg.aiMeta,
              pendingActionId: state.msg.pendingActionId,
              conversation: { ...state.conv },
            }
      ),
      update: jest.fn(async () => ({})),
      findUnique: jest.fn(async () => ({ aiMeta: state.msg.aiMeta })),
    },
    inquiryBrandSetting: {
      findMany: jest.fn(async () => [{ brandId: null, mailboxId: 'mb1' }]),
    },
    inquiryMailbox: { findFirst: jest.fn(async () => null) },
    companyProfile: { findUnique: jest.fn(async () => null) },
    brand: { findFirst: jest.fn(async () => null) },
    inquiryConversation: {
      updateMany: jest.fn(
        async ({ where, data }: { where: Record<string, unknown>; data: Partial<Conv> }) => {
          const c = state.conv
          const hit = Object.entries(where).every(([k, v]) => {
            const cur = c[k as keyof Conv]
            const inList = (v as { in?: unknown[] } | null)?.in
            return Array.isArray(inList) ? inList.includes(cur) : cur === v
          })
          if (hit) Object.assign(c, data)
          return { count: hit ? 1 : 0 }
        }
      ),
    },
    $transaction: jest.fn(async (arg: unknown) =>
      typeof arg === 'function'
        ? (arg as (tx: unknown) => Promise<unknown>)(prisma)
        : Promise.all(arg as Promise<unknown>[])
    ),
    $queryRaw: jest.fn(async () => [
      { status: state.conv.status, replyCycle: state.conv.replyCycle },
    ]),
    agentPendingAction: { findUnique: jest.fn() },
    spaceMember: { findUnique: jest.fn(async () => ({ role: 'MEMBER' })) },
    space: { findUnique: jest.fn(async () => ({ name: '워크덱', approvalLimitKrw: 0 })) },
  }
  return { prisma }
})
jest.mock('@/lib/billing/entitlement', () => ({
  deckUnavailableReason: jest.fn().mockResolvedValue(null),
}))
const sendMock = jest.fn()
jest.mock('@/lib/inquiry/gmail-send', () => {
  class InquirySendPreRequestError extends Error {}
  return { InquirySendPreRequestError, sendInquiryReply: (...a: unknown[]) => sendMock(...a) }
})

import { prisma } from '@/lib/prisma'
import { loadReplyMailContext, replyMailContextHash } from '@/lib/inquiry/brand-setting'
import { InquirySendPreRequestError } from '@/lib/inquiry/gmail-send'
import { approveAndExecute } from '../execute'
import { getActionDefinition } from '../registry'
import { isExternalParams, requiredDecisionRole, WEB_REVIEW_REQUIRED } from '../decision-policy'
import type { ActionExecContext } from '../types'

const def = getActionDefinition('inquiry.reply.send')!
const sha = (s: string) => crypto.createHash('sha256').update(s, 'utf8').digest('hex')
const BODY = '안녕하세요. 문의 주셔서 감사합니다.'
const baseParams = {
  conversationId: 'c1',
  messageId: 'm1',
  replyCycle: 0,
  bodySha256: sha(BODY),
  recipientHash: 'h-recipient',
  requiresWebReview: false,
  mailboxId: 'mb1',
}
const ctx = (actionId: string, source?: ActionExecContext['source']): ActionExecContext => ({
  ...(source ? { source } : {}),
  spaceId: 'sp1',
  actor: { type: 'system', id: 'workdeck-agent' },
  requesterUserId: null,
  workId: 'w',
  deciderId: 'u1',
  actionId,
  decryptedCredentialIds: [],
})
// linked: 초안에 연결된 action id(기본: 실행하는 action 자신)
const run = (
  params: Record<string, unknown> = baseParams,
  actionId = 'a1',
  linked: string | null = actionId,
  source?: ActionExecContext['source']
) => {
  state.msg.pendingActionId = linked
  return def.execute(ctx(actionId, source), def.paramsSchema.parse(params))
}
const db = prisma as unknown as {
  agentPendingAction: { findUnique: jest.Mock }
}

beforeEach(() => {
  jest.clearAllMocks()
  state.conv = {
    id: 'c1',
    spaceId: 'sp1',
    status: 'DRAFT_READY',
    rawPurgedAt: null,
    replyCycle: 0,
    contactEmailHash: 'h-recipient',
    sendState: 'IDLE',
    sendLockActionId: null,
  }
  state.msg = {
    bodyText: BODY,
    aiMeta: { missingInfo: [] },
    direction: 'OUTBOUND_DRAFT',
    pendingActionId: null,
  }
  state.latestDraftId = 'm1'
  sendMock.mockResolvedValue({ sentMessageId: 'g-1' })
})

describe('execute 대조 — 어긋나면 발송 없음·게이트 미진입', () => {
  const cases: [string, () => void | Record<string, unknown>][] = [
    ['본문 해시 불일치', () => ({ bodySha256: 'a'.repeat(64) })],
    ['수신자 해시 불일치', () => ({ recipientHash: 'h-other' })],
    [
      'requiresWebReview 위조(false 로 낮춤)',
      () => {
        state.msg.aiMeta = { missingInfo: ['납기'] }
      },
    ],
    ['requiresWebReview 위조(true 로 올림)', () => ({ requiresWebReview: true })],
  ]
  it.each(cases)('%s', async (_n, mutate) => {
    const override = mutate()
    await expect(run({ ...baseParams, ...(override ?? {}) })).rejects.toThrow()
    expect(sendMock).not.toHaveBeenCalled()
    expect(state.conv.sendState).toBe('IDLE')
  })

  it('더 새로운 초안이 있으면(이 메시지가 최신이 아님) 발송 없음', async () => {
    state.latestDraftId = 'm2'
    await expect(run()).rejects.toThrow('더 새로운 답장 초안')
    expect(sendMock).not.toHaveBeenCalled()
    expect(state.conv.sendState).toBe('IDLE')
  })

  it('초안이 다른 action 에 연결돼 있거나 연결 전이면 발송 없음', async () => {
    await expect(run(baseParams, 'a1', 'a-other')).rejects.toThrow('연결된 승인 요청이 아닙니다')
    await expect(run(baseParams, 'a1', null)).rejects.toThrow('연결된 승인 요청이 아닙니다')
    expect(sendMock).not.toHaveBeenCalled()
    expect(state.conv.sendState).toBe('IDLE')
  })

  it('발송 후 본문이 바뀐 초안(direction 변경)도 거부', async () => {
    state.msg.direction = 'OUTBOUND_SENT'
    // findFirst 는 OUTBOUND_DRAFT 조건으로 찾으므로 mock 이 못 찾은 경우를 흉내
    ;(prisma.inquiryMessage.findFirst as jest.Mock).mockResolvedValueOnce(null)
    await expect(run()).rejects.toThrow()
    expect(sendMock).not.toHaveBeenCalled()
  })
})

describe('발송 게이트', () => {
  it('이미 SENDING 이면 발송 미호출', async () => {
    state.conv.sendState = 'SENDING'
    state.conv.sendLockActionId = 'other'
    await expect(run()).rejects.toThrow('이미 발송 중')
    expect(sendMock).not.toHaveBeenCalled()
  })

  it('replyCycle 불일치면 거부', async () => {
    state.conv.replyCycle = 1
    await expect(run()).rejects.toThrow()
    expect(sendMock).not.toHaveBeenCalled()
  })

  it('두 action 이 동시에 execute 해도 sendInquiryReply 는 1회', async () => {
    let release!: () => void
    sendMock.mockImplementationOnce(
      () => new Promise((resolve) => (release = () => resolve({ sentMessageId: 'g-1' })))
    )
    const first = run(baseParams, 'a1')
    const second = run(baseParams, 'a2')
    await expect(second).rejects.toThrow('이미 발송 중')
    release()
    await expect(first).resolves.toBeTruthy()
    expect(sendMock).toHaveBeenCalledTimes(1)
  })
})

describe('발송 결과 처리', () => {
  it('PreRequestError → IDLE 복귀·락 해제·status 유지', async () => {
    sendMock.mockRejectedValue(new InquirySendPreRequestError('발송 채널 미연결'))
    await expect(run()).rejects.toThrow('발송 채널 미연결')
    expect(state.conv).toMatchObject({
      sendState: 'IDLE',
      sendLockActionId: null,
      status: 'DRAFT_READY',
    })
  })

  it('일반 Error → UNKNOWN·락 유지, 새 action 은 게이트에서 차단', async () => {
    sendMock.mockRejectedValue(new Error('timeout'))
    await expect(run()).rejects.toThrow('timeout')
    expect(state.conv).toMatchObject({ sendState: 'UNKNOWN', sendLockActionId: 'a1' })
    await expect(run(baseParams, 'a2')).rejects.toThrow('이미 발송 중')
    expect(sendMock).toHaveBeenCalledTimes(1)
  })

  it('성공 → SENT·REPLIED·메시지 OUTBOUND_SENT', async () => {
    await run()
    expect(state.conv).toMatchObject({ sendState: 'SENT', status: 'REPLIED' })
    expect(state.conv).toMatchObject({ sendLockActionId: 'a1' })
    expect(prisma.inquiryMessage.update).toHaveBeenCalledWith({
      where: { id: 'm1' },
      data: { direction: 'OUTBOUND_SENT', sentMessageId: 'g-1' },
    })
  })
})

describe('발신 메일함·늦은 성공', () => {
  it('params.mailboxId 를 그대로 발송에 넘긴다(대체 없음)', async () => {
    await run()
    expect(sendMock).toHaveBeenCalledWith(expect.objectContaining({ mailboxId: 'mb1' }))
  })

  it('mailboxId null 이면 null 그대로 넘긴다 — 발송 코어가 요청 전 실패 처리', async () => {
    await run({ ...baseParams, mailboxId: null })
    expect(sendMock).toHaveBeenCalledWith(expect.objectContaining({ mailboxId: null }))
  })

  it('sweep 이 UNKNOWN 으로 바꾼 뒤 늦게 성공해도 SENT·메시지 OUTBOUND_SENT', async () => {
    sendMock.mockImplementationOnce(async () => {
      state.conv.sendState = 'UNKNOWN'
      return { sentMessageId: 'g-late' }
    })
    await run()
    expect(state.conv).toMatchObject({ sendState: 'SENT', status: 'REPLIED' })
    expect(prisma.inquiryMessage.update).toHaveBeenCalledWith({
      where: { id: 'm1' },
      data: { direction: 'OUTBOUND_SENT', sentMessageId: 'g-late' },
    })
  })

  it.each([
    ['RELEASE 가 먼저(IDLE·락 해제)', { sendState: 'IDLE', sendLockActionId: null }],
    ['MARK_SENT 가 먼저(SENT)', { sendState: 'SENT', status: 'REPLIED' }],
  ])(
    '늦은 성공 vs %s → 대화·메시지 방향은 건드리지 않고 aiMeta 에 접수 id 만',
    async (_n, change) => {
      sendMock.mockImplementationOnce(async () => {
        Object.assign(state.conv, change)
        return { sentMessageId: 'g-late' }
      })
      await run()
      expect(state.conv.sendState).toBe((change as { sendState: string }).sendState)
      expect(prisma.inquiryMessage.update).toHaveBeenCalledTimes(1)
      expect(prisma.inquiryMessage.update).toHaveBeenCalledWith({
        where: { id: 'm1' },
        data: { aiMeta: { missingInfo: [], lateSentMessageId: 'g-late' } },
      })
    }
  )

  it('발송 후 DB 기록 실패 → UNKNOWN·락 유지', async () => {
    ;(prisma.inquiryMessage.update as jest.Mock).mockRejectedValueOnce(new Error('db down'))
    await expect(run()).rejects.toThrow('db down')
    expect(state.conv).toMatchObject({ sendState: 'UNKNOWN', sendLockActionId: 'a1' })
  })
})

describe('validateCreate', () => {
  const create = (params: Record<string, unknown> = baseParams) =>
    def.validateCreate!(ctx('a1'), def.paramsSchema.parse(params))
  it('정상이면 통과 — 생성 시점엔 아직 action 연결 전이라 연결 검사를 하지 않는다', async () => {
    state.msg.pendingActionId = null
    await expect(create()).resolves.toBeUndefined()
  })
  it('서버가 결정한 발신 메일함과 다르면 생성 거부(브랜드 → 공통)', async () => {
    await expect(create({ ...baseParams, mailboxId: 'mb-other' })).rejects.toThrow('발신 메일함')
    await expect(create({ ...baseParams, mailboxId: null })).rejects.toThrow('발신 메일함')
  })
  it('최신 초안이 아니면 생성 거부', async () => {
    state.latestDraftId = 'm2'
    await expect(create()).rejects.toThrow('더 새로운 답장 초안')
  })
  it.each(['SPAM_SUSPECTED', 'REPLIED', 'RESOLVED_NO_REPLY'])('%s 대화는 거부', async (s) => {
    state.conv.status = s
    await expect(create()).rejects.toThrow()
  })
  it('원문 파기(rawPurgedAt)면 거부', async () => {
    state.conv.rawPurgedAt = new Date()
    await expect(create()).rejects.toThrow()
  })
  it('params 에 본문 같은 추가 키가 있으면 strict 로 거부', () => {
    expect(def.paramsSchema.safeParse({ ...baseParams, bodyText: 'x' }).success).toBe(false)
  })
})

describe('승인 정책', () => {
  it('external=true — 쓰기 권한 바로 실행(autoGate)은 BLOCKED', async () => {
    expect(isExternalParams(def, baseParams)).toBe(true)
    db.agentPendingAction.findUnique.mockResolvedValue({
      status: 'PENDING',
      spaceId: 'sp1',
      deckKey: 'inquiry',
      actionType: 'inquiry.reply.send',
      payload: baseParams,
    })
    const r = await approveAndExecute('a1', 'u1', {
      autoGate: { kind: 'user', requiredScope: 'inquiry:write' },
    })
    expect(r).toMatchObject({ ok: false, status: 'BLOCKED' })
    expect(sendMock).not.toHaveBeenCalled()
  })

  it('requiresWebReview=true 는 webReviewed 없이 승인하면 서버가 거부', async () => {
    db.agentPendingAction.findUnique.mockResolvedValue({
      status: 'PENDING',
      spaceId: 'sp1',
      deckKey: 'inquiry',
      actionType: 'inquiry.reply.send',
      payload: { ...baseParams, requiresWebReview: true },
    })
    const r = await approveAndExecute('a1', 'u1')
    expect(r).toMatchObject({ ok: false, status: 'BLOCKED', message: WEB_REVIEW_REQUIRED })
  })

  it('승인 필요 역할은 MEMBER', async () => {
    await expect(
      requiredDecisionRole(
        { spaceId: 'sp1', actionType: 'inquiry.reply.send', payload: baseParams },
        'approve'
      )
    ).resolves.toBe('MEMBER')
  })
})

describe('이전 형식 승인 요청 호환', () => {
  it('mailboxId 없는 단계 2 payload 도 스키마를 통과한다(실행은 메일함 미연결로 실패)', () => {
    const { inquiryReplyParams } = jest.requireActual('../inquiry') as typeof import('../inquiry')
    const r = inquiryReplyParams.safeParse({
      conversationId: 'c1',
      messageId: 'm1',
      replyCycle: 0,
      bodySha256: 'a'.repeat(64),
      recipientHash: 'h',
      requiresWebReview: false,
    })
    expect(r.success).toBe(true)
  })
})

describe('메일 틀 묶음(mailSha256)', () => {
  const brandSetting = prisma.inquiryBrandSetting.findMany as jest.Mock
  const withMail = async () => ({
    ...baseParams,
    mailSha256: replyMailContextHash(await loadReplyMailContext('sp1', null)),
  })

  it('해시가 맞으면 검증한 컨텍스트를 sendInquiryReply 에 넘기고 sentMail 스냅샷을 남긴다', async () => {
    await run(await withMail())
    const arg = sendMock.mock.calls[0][0]
    expect(arg.mail).toMatchObject({
      identity: { name: '워크덱' },
      footerNote: '',
      show: { logo: true, contact: true, links: true },
    })
    const updates = (prisma.inquiryMessage.update as jest.Mock).mock.calls
    expect(updates[0][0].data).toMatchObject({
      direction: 'OUTBOUND_SENT',
      aiMeta: { sentMail: { v: 1, identity: { name: '워크덱' } } },
    })
  })

  it('승인 요청 뒤 하단 안내 문구가 바뀌면 거부 — 발송 없음·게이트 미진입', async () => {
    const params = await withMail()
    brandSetting.mockResolvedValueOnce([
      { brandId: null, mailboxId: 'mb1', mailFooterNote: '새로 바뀐 안내' },
    ])
    await expect(run(params)).rejects.toThrow('메일 머리·하단 설정이 승인 요청 이후 바뀌었습니다')
    expect(sendMock).not.toHaveBeenCalled()
    expect(state.conv.sendState).toBe('IDLE')
  })

  it('생성 시점 검증(validateCreate)도 같은 해시를 대조한다', async () => {
    const params = def.paramsSchema.parse({ ...(await withMail()), mailSha256: 'b'.repeat(64) })
    await expect(
      def.validateCreate!({ ...ctx('a1'), actionId: undefined }, params)
    ).rejects.toThrow('메일 머리·하단 설정이 승인 요청 이후 바뀌었습니다')
  })

  it('mailSha256 이 없는 기존 승인은 mail 없이(텍스트 단일 파트) 발송하고 sentMail 도 남기지 않는다', async () => {
    await run(baseParams)
    expect(sendMock.mock.calls[0][0]).not.toHaveProperty('mail')
    const updates = (prisma.inquiryMessage.update as jest.Mock).mock.calls
    expect(updates[0][0].data).not.toHaveProperty('aiMeta')
  })

  it('컨텍스트 해시는 키 순서와 무관하다', async () => {
    const ctxA = await loadReplyMailContext('sp1', null)
    const reordered = {
      show: { links: true, contact: true, logo: true },
      footerNote: ctxA.footerNote,
      identity: Object.fromEntries(Object.entries(ctxA.identity).reverse()),
    } as typeof ctxA
    expect(replyMailContextHash(reordered)).toBe(replyMailContextHash(ctxA))
    expect(replyMailContextHash({ ...ctxA, footerNote: 'x' })).not.toBe(replyMailContextHash(ctxA))
  })
})

describe('보류(ON_HOLD) 게이트', () => {
  const lock = (source: ActionExecContext['source'], skipNotify: boolean, params = baseParams) =>
    def.lockCreate!(prisma as never, ctx('', source), def.paramsSchema.parse(params), {
      skipNotify,
    })

  it('lockCreate — 보류 아님·주기 일치면 통과', async () => {
    await expect(lock('SYSTEM', false)).resolves.toBeUndefined()
  })
  it('lockCreate — ON_HOLD 는 WEB + skipNotify(웹 즉시 발송)만 통과', async () => {
    state.conv.status = 'ON_HOLD'
    await expect(lock('WEB', true)).resolves.toBeUndefined()
    const msg = '보류 중인 문의는 웹에서 직접 보낼 때만 답장할 수 있습니다'
    await expect(lock('WEB', false)).rejects.toThrow(msg) // 초안 다시 만들기
    await expect(lock('SYSTEM', false)).rejects.toThrow(msg)
    await expect(lock('MCP', true)).rejects.toThrow(msg)
    await expect(lock('WORKDECK_AGENT', false)).rejects.toThrow(msg)
  })
  it('lockCreate — 응대 주기 불일치·종료 상태는 거절', async () => {
    state.conv.replyCycle = 1
    await expect(lock('WEB', true)).rejects.toThrow('응대 주기가 바뀌었습니다')
    state.conv.replyCycle = 0
    state.conv.status = 'REPLIED'
    await expect(lock('WEB', true)).rejects.toThrow('답장할 수 없는 문의 상태입니다')
  })
  it('lockCreate — FOR UPDATE 로 읽는다', async () => {
    await lock('WEB', true)
    const q = (prisma as unknown as { $queryRaw: jest.Mock }).$queryRaw.mock.calls[0]![0]
    expect((q as string[]).join('?')).toContain('FOR UPDATE')
  })

  it('실행 — ON_HOLD + WEB 이면 게이트를 통과해 발송', async () => {
    state.conv.status = 'ON_HOLD'
    await run(baseParams, 'a1', 'a1', 'WEB')
    expect(sendMock).toHaveBeenCalledTimes(1)
    expect(state.conv).toMatchObject({ sendState: 'SENT', status: 'REPLIED' })
  })
  it('실행 — ON_HOLD + SYSTEM 이면 ToolUserError, 발송·게이트 진입 없음', async () => {
    state.conv.status = 'ON_HOLD'
    await expect(run(baseParams, 'a1', 'a1', 'SYSTEM')).rejects.toThrow('웹에서 직접 보낼 때만')
    await expect(run(baseParams, 'a1')).rejects.toThrow('웹에서 직접 보낼 때만') // source 없음
    expect(sendMock).not.toHaveBeenCalled()
    expect(state.conv.sendState).toBe('IDLE')
  })
  it('실행 — 보류 전에 만든 action(옛 replyCycle)은 WEB 이어도 실행 불가', async () => {
    state.conv.status = 'ON_HOLD'
    state.conv.replyCycle = 1 // 보류가 +1
    await expect(run(baseParams, 'a1', 'a1', 'WEB')).rejects.toThrow('응대 주기가 바뀌었습니다')
    expect(sendMock).not.toHaveBeenCalled()
  })
})
