/** @jest-environment node */
/**
 * 보류 ↔ 답장 승인 요청 생성·실행 직렬화 통합 테스트 — 실제 dev DB 의 행 잠금(FOR UPDATE)을 쓴다.
 * 발송 모듈·Slack 알림·구독 확인만 mock 한다.
 * 실행: npx jest --config jest.config.e2e.ts src/lib/inquiry/__tests__/hold-concurrency.e2e.test.ts --runInBand
 * (dev DB 직결이 IPv6 전용이라 EAGAIN 이면 reference_devdb_ipv6_pooler 의 pooler URL 로 DATABASE_URL 을 덮어쓴다)
 */
import path from 'path'
import { config } from 'dotenv'

config({ path: path.resolve(process.cwd(), '.env.local') })
process.env.INQUIRY_HMAC_KEY ||= 'd'.repeat(64)
process.env.ENCRYPTION_KEY_V1 ||= 'e'.repeat(64)

const sendGmail = jest.fn()
const sendWorkdeck = jest.fn()
jest.mock('@/lib/inquiry/gmail-send', () => {
  class InquirySendPreRequestError extends Error {}
  return {
    InquirySendPreRequestError,
    sendInquiryReply: (...a: unknown[]) => sendGmail(...a),
  }
})
jest.mock('@/lib/inquiry/workdeck-send', () => ({
  sendInquiryReplyViaWorkdeck: (...a: unknown[]) => sendWorkdeck(...a),
}))
jest.mock('@/lib/slack/notify-pending-action', () => ({ notifyPendingAction: jest.fn() }))
jest.mock('@/lib/slack/notify-auto-executed', () => ({
  notifyAutoExecuted: jest.fn(),
  resolveApprovalsTarget: jest.fn(async () => null),
}))
jest.mock('@/lib/slack/sync-decision', () => ({ syncSlackDecision: jest.fn() }))
jest.mock('@/lib/billing/entitlement', () => ({
  ...jest.requireActual('@/lib/billing/entitlement'),
  deckUnavailableReason: jest.fn(async () => null),
}))
// PENDING 거절을 일부러 막는다 — 보류 전 action 은 replyCycle 만으로 실행이 막혀야 한다
jest.mock('@/lib/inquiry/reply-actions', () => ({
  ...jest.requireActual('@/lib/inquiry/reply-actions'),
  rejectPendingReplies: jest.fn(async () => true),
}))

import crypto from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { ToolUserError } from '@/lib/agent/tools/errors'
import { getActionDefinition } from '@/lib/agent/actions/registry'
import { decideAction } from '@/lib/agent/actions/decide'
import { proposeInquiryReply } from '@/lib/inquiry/reply'
import { holdConversation, sendWebReply } from '@/lib/inquiry/conversation-ops'
import { DEFAULT_INQUIRY_FIELDS } from '@/lib/validations/inquiry'

const USER_ID = 'e2e00000-0000-4000-8000-00000000ab01'
const BODY = '안녕하세요. 문의 주셔서 감사합니다.'
const sha = (s: string) => crypto.createHash('sha256').update(s, 'utf8').digest('hex')

describe('보류 직렬화(실제 DB)', () => {
  let spaceId: string
  let formId: string
  let mailboxId: string

  beforeAll(async () => {
    await prisma.user.upsert({
      where: { id: USER_ID },
      update: {},
      create: { id: USER_ID, email: 'e2e-hold@throwaway.test', name: 'e2e hold' },
    })
    const space = await prisma.space.create({ data: { name: 'inquiry-hold-e2e' } })
    spaceId = space.id
    await prisma.spaceMember.create({ data: { spaceId, userId: USER_ID, role: 'OWNER' } })
    await prisma.deckApp.upsert({
      where: { id: 'inquiry' },
      create: { id: 'inquiry', name: '문의 관리', isActive: true },
      update: {},
    })
    await prisma.deckInstance.create({ data: { spaceId, deckAppId: 'inquiry', isActive: true } })
    const form = await prisma.inquiryForm.create({
      data: { spaceId, name: 'e2e', fields: DEFAULT_INQUIRY_FIELDS },
    })
    formId = form.id
    const mailbox = await prisma.inquiryMailbox.create({
      data: {
        spaceId,
        emailAddress: 'cs@e2e.test',
        refreshTokenEnc: 'x',
        refreshTokenIv: 'x',
        connectedByUserId: USER_ID,
      },
    })
    mailboxId = mailbox.id
    await prisma.inquiryBrandSetting.create({ data: { spaceId, brandId: null, mailboxId } })
  })

  afterAll(async () => {
    // Space 삭제 → 폼·문의·메시지·action·메일함 cascade
    await prisma.space.delete({ where: { id: spaceId } }).catch(() => {})
    await prisma.user.delete({ where: { id: USER_ID } }).catch(() => {})
    await prisma.$disconnect()
  })

  beforeEach(() => {
    jest.clearAllMocks()
    sendGmail.mockResolvedValue({ sentMessageId: 'g-1' })
  })

  async function seedConversation() {
    const conv = await prisma.inquiryConversation.create({
      data: {
        spaceId,
        formId,
        status: 'DRAFT_READY',
        ipHash: 'h',
        consentAt: new Date(),
        contactEmailHash: 'h-e2e-recipient',
      },
    })
    const draft = await prisma.inquiryMessage.create({
      data: {
        conversationId: conv.id,
        direction: 'OUTBOUND_DRAFT',
        bodyText: BODY,
        bodySha256: sha(BODY),
        aiMeta: { missingInfo: [] },
      },
    })
    return { convId: conv.id, draftId: draft.id }
  }
  const propose = (convId: string, messageId: string, source: 'SYSTEM' | 'WEB' = 'SYSTEM') =>
    proposeInquiryReply({
      spaceId,
      conversationId: convId,
      messageId,
      source,
      actor: source === 'WEB' ? { type: 'user', id: USER_ID } : { type: 'system', id: 'e2e' },
      requesterUserId: source === 'WEB' ? USER_ID : null,
    })

  it('(a) validateCreate 직후 보류가 끼어들면 승인 요청이 만들어지지 않는다', async () => {
    const { convId, draftId } = await seedConversation()
    const def = getActionDefinition('inquiry.reply.send')!
    const orig = def.validateCreate!
    const spy = jest.spyOn(def, 'validateCreate').mockImplementation(async (ctx, params) => {
      await orig(ctx, params)
      const r = await holdConversation(spaceId, convId, USER_ID, '결제 확인 대기')
      expect(r.ok).toBe(true)
    })
    try {
      await expect(propose(convId, draftId)).rejects.toBeInstanceOf(ToolUserError)
    } finally {
      spy.mockRestore()
    }
    const conv = await prisma.inquiryConversation.findUniqueOrThrow({ where: { id: convId } })
    expect(conv).toMatchObject({ status: 'ON_HOLD', replyCycle: 1, holdReason: '결제 확인 대기' })
    expect(conv.heldAt).toBeInstanceOf(Date)
    expect(conv.lastHandledAt).toBeNull()
    const pending = await prisma.agentPendingAction.count({
      where: { spaceId, payload: { path: ['conversationId'], equals: convId } },
    })
    expect(pending).toBe(0)
  })

  it('(b) 보류 전에 만든 승인 요청은 거절이 막혀 있어도 승인해도 실행되지 않는다', async () => {
    const { convId, draftId } = await seedConversation()
    const { actionId } = await propose(convId, draftId)
    expect(await holdConversation(spaceId, convId, USER_ID, '확인 대기')).toEqual({ ok: true })
    const res = await decideAction(USER_ID, actionId, 'approve', { webReviewed: true })
    expect(res.outcome?.status).toBe('FAILED')
    expect(sendGmail).not.toHaveBeenCalled()
    expect(sendWorkdeck).not.toHaveBeenCalled()
    const conv = await prisma.inquiryConversation.findUniqueOrThrow({ where: { id: convId } })
    expect(conv).toMatchObject({ status: 'ON_HOLD', sendState: 'IDLE' })
  })

  it('(c) 보류 중에도 웹에서 직접 보내면 발송되고 보류 필드가 비워진다', async () => {
    const { convId } = await seedConversation()
    expect(await holdConversation(spaceId, convId, USER_ID, '확인 대기')).toEqual({ ok: true })
    const r = await sendWebReply(spaceId, convId, USER_ID, '직접 쓴 답장입니다.')
    expect(r).toMatchObject({ ok: true, outcome: 'SENT' })
    expect(sendGmail).toHaveBeenCalledTimes(1)
    const conv = await prisma.inquiryConversation.findUniqueOrThrow({ where: { id: convId } })
    expect(conv).toMatchObject({
      status: 'REPLIED',
      sendState: 'SENT',
      holdReason: null,
      heldAt: null,
    })
  })
})
