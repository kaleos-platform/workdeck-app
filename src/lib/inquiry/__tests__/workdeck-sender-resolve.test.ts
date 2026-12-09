/** @jest-environment node */
// 발신 경로 결정 — 명시 opt-in(replyVia), Gmail 메일함 삭제(SetNull)는 기본 발송이 아니라 none, 칸 단위 대체.
import fs from 'node:fs'
import path from 'node:path'

const rows: { brandId: string | null; mailboxId: string | null; replyVia: string | null }[] = []
jest.mock('@/lib/prisma', () => ({
  prisma: { inquiryBrandSetting: { findMany: jest.fn(async () => rows) } },
}))
jest.mock('@/lib/company/profile', () => ({ getSenderIdentity: jest.fn() }))

import { resolveReplySender, resolveReplyMailboxId } from '../brand-setting'
import { replyToHash, workdeckFromAddress, workdeckResendApiKey } from '../workdeck-config'

const set = (...r: (typeof rows)[number][]) => {
  rows.length = 0
  rows.push(...r)
}

describe('resolveReplySender', () => {
  it('설정 행이 없으면 none(기본 발송으로 가지 않는다)', async () => {
    set()
    await expect(resolveReplySender('sp1', null)).resolves.toEqual({ kind: 'none' })
  })
  it('replyVia=workdeck 를 명시 선택해야 기본 발송', async () => {
    set({ brandId: null, mailboxId: null, replyVia: 'workdeck' })
    await expect(resolveReplySender('sp1', null)).resolves.toEqual({ kind: 'workdeck' })
    expect(await resolveReplyMailboxId('sp1', null)).toBeNull()
  })
  it('Gmail 메일함 삭제(SetNull)로 mailboxId 가 null 이 돼도 none — 기본 발송으로 바뀌지 않는다', async () => {
    set({ brandId: null, mailboxId: null, replyVia: null })
    await expect(resolveReplySender('sp1', null)).resolves.toEqual({ kind: 'none' })
  })
  it('Gmail 메일함이 있으면 gmail', async () => {
    set({ brandId: null, mailboxId: 'mb1', replyVia: null })
    await expect(resolveReplySender('sp1', null)).resolves.toEqual({
      kind: 'gmail',
      mailboxId: 'mb1',
    })
  })
  it('칸 단위 대체 — 브랜드가 기본 발송, 공통이 Gmail 인 조합', async () => {
    set(
      { brandId: 'b1', mailboxId: null, replyVia: 'workdeck' },
      { brandId: null, mailboxId: 'mb1', replyVia: null }
    )
    await expect(resolveReplySender('sp1', 'b1')).resolves.toEqual({ kind: 'workdeck' })
    await expect(resolveReplySender('sp1', null)).resolves.toEqual({
      kind: 'gmail',
      mailboxId: 'mb1',
    })
  })
  it('브랜드 행이 둘 다 비면 공통을 본다', async () => {
    set(
      { brandId: 'b1', mailboxId: null, replyVia: null },
      { brandId: null, mailboxId: null, replyVia: 'workdeck' }
    )
    await expect(resolveReplySender('sp1', 'b1')).resolves.toEqual({ kind: 'workdeck' })
  })
})

describe('workdeckFromAddress(allowlist)', () => {
  const save = { ...process.env }
  afterEach(() => {
    process.env = { ...save }
  })
  it('env 3종이 모두 있고 허용 목록에 있는 Space 만', () => {
    process.env.INQUIRY_REPLY_FROM_ADDRESS = 'reply@reply.workdeck.work'
    process.env.RESEND_API_KEY = 're_x'
    process.env.INQUIRY_WORKDECK_SEND_SPACES = 'a, b'
    expect(workdeckFromAddress('a')).toBe('reply@reply.workdeck.work')
    expect(workdeckFromAddress('b')).toBe('reply@reply.workdeck.work')
    expect(workdeckFromAddress('c')).toBeNull()
  })
  it('env 가 하나라도 없으면 꺼짐', () => {
    process.env.INQUIRY_REPLY_FROM_ADDRESS = 'reply@reply.workdeck.work'
    process.env.INQUIRY_WORKDECK_SEND_SPACES = '*'
    delete process.env.RESEND_API_KEY
    expect(workdeckFromAddress('a')).toBeNull()
    process.env.RESEND_API_KEY = 're_x'
    delete process.env.INQUIRY_REPLY_FROM_ADDRESS
    expect(workdeckFromAddress('a')).toBeNull()
    process.env.INQUIRY_REPLY_FROM_ADDRESS = 'r@x.y'
    delete process.env.INQUIRY_WORKDECK_SEND_SPACES
    expect(workdeckFromAddress('a')).toBeNull()
  })
})

describe('회신 주소 해시', () => {
  it('대소문자·공백만 다른 주소는 같다', () => {
    expect(replyToHash(' CS@Meaning.KR ')).toBe(replyToHash('cs@meaning.kr'))
    expect(replyToHash('a@b.c')).not.toBe(replyToHash('x@b.c'))
  })
})

describe('원장은 메시지 수명과 분리', () => {
  it('InquiryReplyDelivery.messageId 는 nullable + onDelete SetNull, 키는 idempotencyKey unique', () => {
    const schema = fs.readFileSync(path.join(process.cwd(), 'prisma/schema.prisma'), 'utf8')
    const model = schema.slice(schema.indexOf('model InquiryReplyDelivery'))
    const block = model.slice(0, model.indexOf('\n}\n'))
    expect(block).toMatch(/messageId\s+String\?/)
    expect(block).toMatch(/message\s+InquiryMessage\?\s+@relation\([^)]*onDelete: SetNull/)
    expect(block).toMatch(/idempotencyKey\s+String\s+@unique/)
  })
})

describe('workdeckResendApiKey', () => {
  const save = { ...process.env }
  afterEach(() => {
    process.env = { ...save }
  })
  it('발신 하위 도메인 전용 키를 먼저 쓰고, 없으면 공용 키', () => {
    process.env.RESEND_API_KEY = 're_common'
    delete process.env.INQUIRY_REPLY_RESEND_API_KEY
    expect(workdeckResendApiKey()).toBe('re_common')
    process.env.INQUIRY_REPLY_RESEND_API_KEY = 're_reply'
    expect(workdeckResendApiKey()).toBe('re_reply')
  })
  it('전용 키만 있어도 켜진다', () => {
    delete process.env.RESEND_API_KEY
    process.env.INQUIRY_REPLY_RESEND_API_KEY = 're_reply'
    process.env.INQUIRY_REPLY_FROM_ADDRESS = 'reply@reply.workdeck.work'
    process.env.INQUIRY_WORKDECK_SEND_SPACES = 'a'
    expect(workdeckFromAddress('a')).toBe('reply@reply.workdeck.work')
  })
})
