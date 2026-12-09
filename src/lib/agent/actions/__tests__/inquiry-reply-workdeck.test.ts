/** @jest-environment node */
// inquiry.reply.send — 워크덱 기본 발송(via=workdeck) 승인 묶음·검증·분기·표시.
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
  brandId: string | null
}
const state: {
  conv: Conv
  msg: { bodyText: string; aiMeta: unknown; pendingActionId: string | null }
  settingRows: {
    brandId: string | null
    mailboxId: string | null
    replyVia: string | null
    mailFooterShow?: unknown
  }[]
  company: { contactEmail: string | null } | null
} = {
  conv: {} as Conv,
  msg: { bodyText: '', aiMeta: null, pendingActionId: null },
  settingRows: [],
  company: null,
}

jest.mock('@/lib/prisma', () => {
  const prisma: Record<string, unknown> = {
    inquiryMessage: {
      findFirst: jest.fn(async (args: { orderBy?: unknown }) =>
        args.orderBy
          ? { id: 'm1' }
          : {
              bodyText: state.msg.bodyText,
              aiMeta: state.msg.aiMeta,
              pendingActionId: state.msg.pendingActionId,
              conversation: {
                ...state.conv,
                source: null,
                category: null,
                summary: null,
                form: { name: '폼' },
                brand: null,
                contactNameEnc: null,
                contactNameIv: null,
                contactEmailEnc: null,
                contactEmailIv: null,
                contactPhoneEnc: null,
                contactPhoneIv: null,
              },
            }
      ),
      update: jest.fn(async () => ({})),
      findUnique: jest.fn(async () => ({ aiMeta: state.msg.aiMeta })),
    },
    inquiryBrandSetting: { findMany: jest.fn(async () => state.settingRows) },
    inquiryMailbox: { findFirst: jest.fn(async () => null) },
    companyProfile: { findUnique: jest.fn(async () => state.company) },
    brand: { findFirst: jest.fn(async () => null) },
    space: { findUnique: jest.fn(async () => ({ name: '워크덱' })) },
    inquirySettings: { findUnique: jest.fn(async () => null) },
    inquiryConversation: {
      updateMany: jest.fn(
        async ({ where, data }: { where: Record<string, unknown>; data: Partial<Conv> }) => {
          const hit = Object.entries(where).every(([k, v]) => {
            const cur = state.conv[k as keyof Conv]
            const inList = (v as { in?: unknown[] } | null)?.in
            return Array.isArray(inList) ? inList.includes(cur) : cur === v
          })
          if (hit) Object.assign(state.conv, data)
          return { count: hit ? 1 : 0 }
        }
      ),
    },
    $transaction: jest.fn(async (arg: unknown) =>
      typeof arg === 'function'
        ? (arg as (tx: unknown) => Promise<unknown>)(prisma)
        : Promise.all(arg as Promise<unknown>[])
    ),
  }
  return { prisma }
})
const workdeckSend = jest.fn()
jest.mock('@/lib/inquiry/workdeck-send', () => ({
  sendInquiryReplyViaWorkdeck: (...a: unknown[]) => workdeckSend(...a),
}))
const createPending = jest.fn()
jest.mock('@/lib/agent/actions/create', () => ({
  createPendingAction: (...a: unknown[]) => createPending(...a),
}))

import { prisma } from '@/lib/prisma'
import { loadReplyMailContext, replyMailContextHash } from '@/lib/inquiry/brand-setting'
import { replyToHash } from '@/lib/inquiry/workdeck-config'
import { proposeInquiryReply } from '@/lib/inquiry/reply'
import { getActionDefinition } from '../registry'
import type { ActionExecContext } from '../types'

const def = getActionDefinition('inquiry.reply.send')!
const sha = (s: string) => crypto.createHash('sha256').update(s, 'utf8').digest('hex')
const BODY = '안녕하세요. 답변드립니다.'
const FROM = 'reply@reply.workdeck.work'
const REPLY_TO = 'cs@meaninglab.kr'
const ctx = (actionId?: string): ActionExecContext => ({
  spaceId: 'sp1',
  actor: { type: 'system', id: 'workdeck-agent' },
  requesterUserId: null,
  workId: 'w',
  deciderId: 'u1',
  actionId,
  decryptedCredentialIds: [],
})
const WORKDECK_ROW = { brandId: null, mailboxId: null, replyVia: 'workdeck' }

async function workdeckParams(over: Record<string, unknown> = {}) {
  const mail = await loadReplyMailContext('sp1', null)
  return {
    conversationId: 'c1',
    messageId: 'm1',
    replyCycle: 0,
    bodySha256: sha(BODY),
    recipientHash: 'h-recipient',
    requiresWebReview: false,
    mailboxId: null,
    mailSha256: replyMailContextHash(mail),
    via: 'workdeck',
    replyToSha256: replyToHash(REPLY_TO),
    fromAddress: FROM,
    ...over,
  }
}
const exec = async (params: Record<string, unknown>) => {
  state.msg.pendingActionId = 'a1'
  return def.execute(ctx('a1'), def.paramsSchema.parse(params))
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
    brandId: null,
  }
  state.msg = { bodyText: BODY, aiMeta: { missingInfo: [] }, pendingActionId: null }
  state.settingRows = [WORKDECK_ROW]
  state.company = { contactEmail: REPLY_TO }
  process.env.INQUIRY_REPLY_FROM_ADDRESS = FROM
  process.env.RESEND_API_KEY = 're_x'
  process.env.INQUIRY_WORKDECK_SEND_SPACES = 'sp1'
  workdeckSend.mockResolvedValue({ sentMessageId: 'resend-1' })
  createPending.mockResolvedValue({ actionId: 'a-new' })
})
afterAll(() => {
  delete process.env.INQUIRY_REPLY_FROM_ADDRESS
  delete process.env.RESEND_API_KEY
  delete process.env.INQUIRY_WORKDECK_SEND_SPACES
})

describe('params 스키마', () => {
  it('via=workdeck 는 mailSha256·replyToSha256·fromAddress 가 모두 있어야 하고 mailboxId 와 함께 못 쓴다', async () => {
    const ok = await workdeckParams()
    expect(def.paramsSchema.safeParse(ok).success).toBe(true)
    for (const drop of ['mailSha256', 'replyToSha256', 'fromAddress']) {
      const { [drop]: _x, ...rest } = ok as Record<string, unknown>
      expect(def.paramsSchema.safeParse(rest).success).toBe(false)
    }
    expect(def.paramsSchema.safeParse({ ...ok, mailboxId: 'mb1' }).success).toBe(false)
  })
  it('via 없이 발송 주소만 묶는 것도 거부, 알 수 없는 키는 여전히 거부(strict)', async () => {
    const ok = await workdeckParams()
    const { via: _v, ...noVia } = ok as Record<string, unknown>
    expect(def.paramsSchema.safeParse(noVia).success).toBe(false)
    expect(def.paramsSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false)
  })
})

describe('실행 분기', () => {
  it('via=workdeck → Resend 경로로 검증된 mail·발신 주소를 넘기고 sentMail 에 via 를 남긴다', async () => {
    await exec(await workdeckParams())
    expect(workdeckSend).toHaveBeenCalledTimes(1)
    expect(workdeckSend.mock.calls[0][0]).toMatchObject({
      spaceId: 'sp1',
      messageId: 'm1',
      actionId: 'a1',
      fromAddress: FROM,
      mail: { identity: { contactEmail: REPLY_TO } },
    })
    expect(prisma.inquiryMessage.update as jest.Mock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          direction: 'OUTBOUND_SENT',
          sentMessageId: 'resend-1',
          aiMeta: { missingInfo: [], sentMail: expect.objectContaining({ v: 1, via: 'workdeck' }) },
        }),
      })
    )
    expect(state.conv.sendState).toBe('SENT')
  })

  it('via 없음 + mailboxId null(기존 승인) → 기존대로 「발신 메일함 미연결」 — Resend 경로 안 탐', async () => {
    state.settingRows = []
    const params = {
      conversationId: 'c1',
      messageId: 'm1',
      replyCycle: 0,
      bodySha256: sha(BODY),
      recipientHash: 'h-recipient',
      requiresWebReview: false,
      mailboxId: null,
    }
    await expect(exec(params)).rejects.toThrow('발신 메일함이 연결되지 않았습니다')
    expect(workdeckSend).not.toHaveBeenCalled()
  })

  it('via=workdeck 인데 설정이 Gmail 로 바뀜 → 검증 실패, 발송·게이트 없음', async () => {
    state.settingRows = [{ brandId: null, mailboxId: 'mb1', replyVia: null }]
    await expect(exec(await workdeckParams())).rejects.toThrow(
      '발송 설정이 승인 요청 이후 바뀌었습니다'
    )
    expect(workdeckSend).not.toHaveBeenCalled()
    expect(state.conv.sendState).toBe('IDLE')
  })

  it('허용 목록 밖 Space → 실행 거부', async () => {
    const params = await workdeckParams()
    process.env.INQUIRY_WORKDECK_SEND_SPACES = 'other'
    await expect(exec(params)).rejects.toThrow('워크덱 기본 발송을 쓸 수 없습니다')
    expect(workdeckSend).not.toHaveBeenCalled()
  })

  it('하단 연락처 표시를 끈 상태에서 대표 이메일이 바뀌면 replyToSha256 불일치로 실행 거부(mailSha256 은 그대로)', async () => {
    state.settingRows = [
      { ...WORKDECK_ROW, mailFooterShow: { logo: true, contact: false, links: true } },
    ]
    const params = await workdeckParams()
    state.company = { contactEmail: 'attacker@evil.example' }
    // 연락처를 끄면 이메일이 메일 본문에 안 그려져 mailSha256 은 같다 — 이 경로를 replyToSha256 이 막는다
    expect(replyMailContextHash(await loadReplyMailContext('sp1', null))).toBe(params.mailSha256)
    await expect(exec(params)).rejects.toThrow('발송 설정이 승인 요청 이후 바뀌었습니다')
    expect(workdeckSend).not.toHaveBeenCalled()
  })

  it('발신 주소 env 가 바뀌면 실행 거부', async () => {
    const params = await workdeckParams()
    process.env.INQUIRY_REPLY_FROM_ADDRESS = 'other@reply.workdeck.work'
    await expect(exec(params)).rejects.toThrow('발송 설정이 승인 요청 이후 바뀌었습니다')
  })
})

describe('생성 시점 검증·승인 요청 생성', () => {
  it('validateCreate 도 허용 목록·발송 경로를 검사한다', async () => {
    const params = def.paramsSchema.parse(await workdeckParams())
    await expect(def.validateCreate!(ctx(), params)).resolves.toBeUndefined()
    process.env.INQUIRY_WORKDECK_SEND_SPACES = 'other'
    await expect(def.validateCreate!(ctx(), params)).rejects.toThrow(
      '워크덱 기본 발송을 쓸 수 없습니다'
    )
  })

  it('proposeInquiryReply: 기본 발송이면 via·replyToSha256·fromAddress 를 묶는다', async () => {
    await proposeInquiryReply({
      spaceId: 'sp1',
      conversationId: 'c1',
      messageId: 'm1',
      actor: { type: 'system', id: 'x' },
      source: 'SYSTEM',
    })
    expect(createPending.mock.calls[0][0].params).toMatchObject({
      mailboxId: null,
      via: 'workdeck',
      replyToSha256: replyToHash(REPLY_TO),
      fromAddress: FROM,
    })
  })
  it('proposeInquiryReply: 회신 주소(대표 이메일)가 없으면 막고 입력 안내', async () => {
    state.company = { contactEmail: null }
    await expect(
      proposeInquiryReply({
        spaceId: 'sp1',
        conversationId: 'c1',
        messageId: 'm1',
        actor: { type: 'system', id: 'x' },
        source: 'SYSTEM',
      })
    ).rejects.toThrow('회사·브랜드에 대표 이메일을 입력해 주세요')
    expect(createPending).not.toHaveBeenCalled()
  })
  it('proposeInquiryReply: 허용 목록 밖 Space 는 생성 거부', async () => {
    process.env.INQUIRY_WORKDECK_SEND_SPACES = 'other'
    await expect(
      proposeInquiryReply({
        spaceId: 'sp1',
        conversationId: 'c1',
        messageId: 'm1',
        actor: { type: 'system', id: 'x' },
        source: 'SYSTEM',
      })
    ).rejects.toThrow('워크덱 기본 발송을 쓸 수 없습니다')
  })
  it('proposeInquiryReply: Gmail 이면 기존과 같은 params(via 없음)', async () => {
    state.settingRows = [{ brandId: null, mailboxId: 'mb1', replyVia: null }]
    await proposeInquiryReply({
      spaceId: 'sp1',
      conversationId: 'c1',
      messageId: 'm1',
      actor: { type: 'system', id: 'x' },
      source: 'SYSTEM',
    })
    const p = createPending.mock.calls[0][0].params
    expect(p.mailboxId).toBe('mb1')
    expect(p).not.toHaveProperty('via')
  })
})

describe('Slack 승인 카드', () => {
  it('발송 방식·보낸 사람·회신 주소를 params 에 묶인 값으로 표시한다', async () => {
    const params = def.paramsSchema.parse(await workdeckParams())
    const blocks = (await def.slackDetailBlocks!(params, { spaceId: 'sp1' } as never)) as unknown[]
    const text = JSON.stringify(blocks)
    expect(text).toContain('발송: 워크덱 기본 발송')
    expect(text).toContain(FROM)
    expect(text).toContain(REPLY_TO)
  })
  it('회신 주소가 승인 이후 바뀌었으면 주소를 보여 주지 않고 재승인 안내', async () => {
    const params = def.paramsSchema.parse(await workdeckParams())
    state.company = { contactEmail: 'changed@example.com' }
    const text = JSON.stringify(await def.slackDetailBlocks!(params, { spaceId: 'sp1' } as never))
    expect(text).not.toContain('changed@example.com')
    expect(text).toContain('다시 승인 요청 필요')
  })
})
