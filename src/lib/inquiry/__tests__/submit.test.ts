/** @jest-environment node */
import crypto from 'node:crypto'
import {
  identityColumns,
  inquiryIpHash,
  normalizeIp,
  submitInquiry,
  submitTrustedInquiry,
} from '../submit'
import { prisma } from '@/lib/prisma'
import { issueFormToken } from '../spam'
import { decryptInquiryContact, inquiryHmac } from '../pii'
import { signInquiryIdentity } from '../identity'
import { encryptField } from '@/lib/crypto/field-crypto'
import { decryptPii } from '@/lib/del/encryption'
import type { IdentityClaims } from '../identity-claims'
import { signFaqTurn } from '../chat-sign'
import { publicInquirySubmissionSchema } from '@/lib/validations/inquiry'
import type { PublicInquirySubmission } from '@/lib/validations/inquiry'

const incrementStat = jest.fn()
let mockOwnerWithdrawing = false
jest.mock('@/lib/account/withdrawn', () => ({
  isSpaceOwnerWithdrawing: async () => mockOwnerWithdrawing,
}))
jest.mock('../chat-stats', () => ({
  incrementChatStat: (...a: unknown[]) => incrementStat(...a),
}))

type Row = Record<string, unknown> & { id: string; createdAt: Date; formId: string; ipHash: string }
type Msg = Record<string, unknown>

const mockState: {
  rows: Row[]
  messages: Msg[]
  form: Record<string, unknown> | null
  writeBlocked: string | null
  deckActive: boolean
  categories?: { key: string; label: string; active: boolean }[]
  settingsThrow?: boolean
} = { rows: [], messages: [], form: null, writeBlocked: null, deckActive: true }

jest.mock('@/lib/billing/entitlement', () => ({
  assertDeckWritable: async () => mockState.writeBlocked,
}))

jest.mock('@/lib/prisma', () => {
  type W = {
    formId?: string
    ipHash?: string
    createdAt?: { gte: Date }
    status?: string | { not: string }
  }
  const match = (r: Row, w: W) =>
    (!w.formId || r.formId === w.formId) &&
    (!w.ipHash || r.ipHash === w.ipHash) &&
    (!w.createdAt || r.createdAt >= w.createdAt.gte) &&
    (w.status === undefined ||
      (typeof w.status === 'string' ? r.status === w.status : r.status !== w.status.not))
  const tx = {
    inquiryForm: { findUnique: async () => mockState.form },
    deckInstance: { findUnique: async () => ({ isActive: mockState.deckActive }) },
    inquirySettings: { findUnique: async () => ({ categories: mockState.categories ?? [] }) },
    $queryRaw: async () => [],
    inquiryMessage: {
      findFirst: async ({
        where,
      }: {
        where: { createdAt: { gte: Date }; aiMeta: { equals: string } }
      }) =>
        mockState.messages.find(
          (m) =>
            (m.aiMeta as { chatId?: string }).chatId === where.aiMeta.equals &&
            (m.createdAt as Date) >= where.createdAt.gte
        ) ?? null,
    },
    inquiryConversation: {
      findMany: async ({ where }: { where: W }) =>
        mockState.rows.filter((r) => match(r, where)).map((r) => ({ createdAt: r.createdAt })),
      count: async ({ where }: { where: W }) =>
        mockState.rows.filter((r) => match(r, where)).length,
      create: async ({
        data,
      }: {
        data: Record<string, unknown> & { messages: { create: Msg } }
      }) => {
        const { messages, ...row } = data
        const created = { id: `c${mockState.rows.length + 1}`, ...row } as unknown as Row
        mockState.rows.push(created)
        mockState.messages.push({ conversationId: created.id, ...messages.create })
        return { id: created.id, status: created.status }
      },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        Object.assign(mockState.rows.find((r) => r.id === where.id)!, data)
        return {}
      },
    },
  }
  return {
    prisma: {
      inquiryForm: { findUnique: async () => mockState.form },
      inquiryBrandSetting: {
        findMany: async () => [
          {
            brandId: 'brand-1',
            requiredInfo: [
              { id: 'ri_a', kind: 'quantity', label: '수량', publicQuestion: '수량은요?' },
            ],
          },
        ],
      },
      inquirySettings: {
        findUnique: async () => {
          if (mockState.settingsThrow) throw new Error('db')
          return { categories: [], aiEnabled: true }
        },
      },
      deckInstance: { findUnique: async () => ({ isActive: mockState.deckActive }) },
      $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
    },
  }
})

const FORM_UUID = 'form-uuid-1'
const FORM_ID = 'form-1'
const NOW = new Date('2026-11-30T03:00:00.000Z')
const DEFAULT_FIELDS = {
  phone: { enabled: true, required: false },
  company: { enabled: true, required: false },
  questions: [],
}

const headers = (h: Record<string, string> = {}) =>
  new Headers({ 'x-vercel-forwarded-for': '203.0.113.7', 'user-agent': 'jest', ...h })

/** 폼 렌더 후 5초 지난 정상 제출 */
const input = (over: Partial<PublicInquirySubmission> = {}): PublicInquirySubmission => ({
  name: '홍길동',
  email: 'Hong@Example.com',
  body: '견적 문의드립니다.',
  consent: true,
  token: issueFormToken(FORM_UUID, NOW.getTime() - 5_000),
  ...over,
})

const submit = (over: Partial<PublicInquirySubmission> = {}, h = headers(), now = NOW) =>
  submitInquiry({ formUuid: FORM_UUID, input: input(over), headers: h, now })

const at = (ms: number) => new Date(NOW.getTime() + ms)
/** 같은 IP 의 이전 제출과 30초 이상 떨어뜨려 연속 제출 판정을 피한다 */
const later = (i: number) => at(i * 60_000)
const tokenFor = (now: Date) => issueFormToken(FORM_UUID, now.getTime() - 5_000)

beforeEach(() => {
  incrementStat.mockReset()
  process.env.INQUIRY_HMAC_KEY = 'b'.repeat(64)
  process.env.ENCRYPTION_KEY_V1 = 'c'.repeat(64)
  mockState.rows = []
  mockState.messages = []
  mockState.writeBlocked = null
  mockState.deckActive = true
  mockState.categories = []
  mockState.settingsThrow = false
  delete process.env.VERCEL
  mockState.form = {
    id: FORM_ID,
    spaceId: 'space-1',
    brandId: 'brand-1',
    isActive: true,
    identityRequired: false,
    fields: DEFAULT_FIELDS,
  }
})

describe('사진 업로드 허가 발급', () => {
  const SECRET = 'form-identity-test-secret'
  const signed = () =>
    signInquiryIdentity(
      { v: 1, uid: 'member-1', iat: NOW.getTime() / 1000 - 10, exp: NOW.getTime() / 1000 + 600 },
      SECRET
    )
  const saved = { ...process.env }
  beforeEach(() => {
    const enc = encryptField('space-secret', SECRET)
    Object.assign(mockState.form!, { identitySecretEnc: enc.encrypted, identitySecretIv: enc.iv })
    process.env.WORKDECK_INQUIRY_SPACE_ID = 'space-1'
    delete process.env.INQUIRY_STORAGE_CAP_MB
  })
  afterAll(() => {
    process.env = saved
  })

  it('서명 + 허용 Space → attachUpload, DB엔 해시만, conversationId와 무관한 모양', async () => {
    const r = await submit({ identity: signed() })
    expect(r).toMatchObject({ ok: true, attachUpload: { token: expect.any(String) } })
    const { token, expiresAt } = (r as { attachUpload: { token: string; expiresAt: string } })
      .attachUpload
    const row = mockState.rows[0]!
    expect(row.attachGrantHash).toBe(crypto.createHash('sha256').update(token).digest('hex'))
    expect(row.attachGrantExpiresAt).toEqual(new Date(NOW.getTime() + 600_000))
    expect(expiresAt).toBe(new Date(NOW.getTime() + 600_000).toISOString())
    expect(JSON.stringify(row)).not.toContain(token)
  })

  it('SPAM 판정 건도 동일하게 발급', async () => {
    const r = await submit({ identity: signed(), website: 'spam' })
    expect(mockState.rows[0]!.status).toBe('SPAM_SUSPECTED')
    expect(r).toMatchObject({ ok: true, attachUpload: { token: expect.any(String) } })
  })

  it.each([
    ['서명 없음', () => submit({}), undefined, undefined],
    ['다른 Space', () => submit({ identity: signed() }), 'other-space', undefined],
    ['상한 0', () => submit({ identity: signed() }), 'space-1', '0'],
  ])('%s → 발급 없음', async (_n, run, spaceEnv, cap) => {
    if (spaceEnv) process.env.WORKDECK_INQUIRY_SPACE_ID = spaceEnv
    if (cap) process.env.INQUIRY_STORAGE_CAP_MB = cap
    const r = await run()
    expect(r).toMatchObject({ ok: true })
    expect(r).not.toHaveProperty('attachUpload')
    expect(mockState.rows[0]!.attachGrantHash ?? null).toBeNull()
  })
})

describe('로그인 고객 확인', () => {
  const SECRET = 'form-identity-test-secret'
  const claims = (over: Partial<IdentityClaims> = {}): IdentityClaims => ({
    v: 1,
    uid: 'member-1',
    iat: NOW.getTime() / 1000 - 10,
    exp: NOW.getTime() / 1000 + 600,
    ...over,
  })
  const signed = (over: Partial<IdentityClaims> = {}, secret = SECRET) =>
    signInquiryIdentity(claims(over), secret)
  const enable = (required = false) => {
    const enc = encryptField('space-secret', SECRET)
    Object.assign(mockState.form!, {
      identityRequired: required,
      identitySecretEnc: enc.encrypted,
      identitySecretIv: enc.iv,
    })
  }
  const expectUnverified = () => {
    const row = mockState.rows[0]!
    expect(row.identityVerifiedAt ?? null).toBeNull()
    expect(row.customerContextEnc ?? null).toBeNull()
    expect(row.customerContextIv ?? null).toBeNull()
    expect(row.customerKeyHash ?? null).toBeNull()
  }

  it('유효한 서명 연락처가 클라이언트 값을 덮어쓰고 고객 문맥은 암호화한다', async () => {
    enable()
    expect(
      await submit({
        identity: signed({
          name: '확인된 고객',
          email: 'Verified@Example.com',
          account: '조직',
          accountId: 'a-1',
          page: '/orders',
        }),
        name: '위조 이름',
        email: 'evil@example.com',
      })
    ).toMatchObject({ ok: true })
    const row = mockState.rows[0]!
    expect(decryptInquiryContact(row as never)).toEqual({
      name: '확인된 고객',
      email: 'verified@example.com',
      phone: null,
    })
    expect(row.identityVerifiedAt).toEqual(NOW)
    expect(row.customerKeyHash).toBe(inquiryHmac('space-1:signed:member-1'))
    expect(
      JSON.parse(decryptPii(row.customerContextEnc as string, row.customerContextIv as string))
    ).toEqual({
      uid: 'member-1',
      account: '조직',
      accountId: 'a-1',
      page: '/orders',
    })
    expect(JSON.stringify(row)).not.toContain('member-1')
    expect(JSON.stringify(row)).not.toContain('evil@example.com')
  })

  it.each(['', '  '])(
    '서명 이름이 %p이면 입력 이름을 유지하고 고객 확인은 기록한다',
    async (name) => {
      enable()
      expect(await submit({ identity: signed({ name }), name: '직접 입력 고객' })).toMatchObject({
        ok: true,
      })
      const row = mockState.rows[0]!
      expect(decryptInquiryContact(row as never).name).toBe('직접 입력 고객')
      expect(row.identityVerifiedAt).toEqual(NOW)
      expect(row.customerKeyHash).toBe(inquiryHmac('space-1:signed:member-1'))
    }
  )

  it('claims에 이름·이메일이 없으면 입력 연락처를 사용하고 선택 문맥은 null이다', async () => {
    enable()
    await submit({ identity: signed() })
    const row = mockState.rows[0]!
    expect(decryptInquiryContact(row as never)).toEqual({
      name: '홍길동',
      email: 'hong@example.com',
      phone: null,
    })
    expect(row.customerContextEnc).toEqual(expect.any(String))
    expect(
      JSON.parse(decryptPii(row.customerContextEnc as string, row.customerContextIv as string))
    ).toEqual({
      uid: 'member-1',
      account: null,
      accountId: null,
      page: null,
    })
  })

  it.each(['다른 폼 키', '만료'])(
    '선택 확인 폼도 %s 서명값은 IDENTITY_INVALID이고 행을 저장하지 않는다',
    async (kind) => {
      enable()
      const identity =
        kind === '만료'
          ? signed({ iat: NOW.getTime() / 1000 - 700, exp: NOW.getTime() / 1000 - 61 })
          : signed({}, 'other-form-secret')
      expect(await submit({ identity })).toEqual({ ok: false, reason: 'IDENTITY_INVALID' })
      expect(mockState.rows).toHaveLength(0)
      expect(mockState.messages).toHaveLength(0)
    }
  )

  it.each([undefined, 'invalid'])(
    '필수 폼의 서명값 %p은 다른 쓰기 판정보다 먼저 IDENTITY_REQUIRED로 거부한다',
    async (identity) => {
      enable(true)
      mockState.writeBlocked = 'blocked'
      expect(await submit({ identity, website: 'spam' })).toEqual({
        ok: false,
        reason: 'IDENTITY_REQUIRED',
      })
      expect(mockState.rows).toHaveLength(0)
      expect(mockState.messages).toHaveLength(0)
    }
  )

  it('필수 폼은 키가 없으면 서명값이 있어도 저장하지 않는다', async () => {
    mockState.form!.identityRequired = true
    expect(await submit({ identity: signed() })).toEqual({ ok: false, reason: 'IDENTITY_REQUIRED' })
    expect(mockState.rows).toHaveLength(0)
    expect(mockState.messages).toHaveLength(0)
  })

  it('서명값 없는 선택 폼은 확인되지 않은 일반 문의로 저장한다', async () => {
    enable()
    expect(await submit()).toMatchObject({ ok: true })
    expectUnverified()
  })

  it('키 없는 선택 폼은 받은 서명값을 무시하고 일반 문의로 저장한다', async () => {
    expect(await submit({ identity: signed({ email: 'verified@example.com' }) })).toMatchObject({
      ok: true,
    })
    expectUnverified()
    expect(decryptInquiryContact(mockState.rows[0] as never).email).toBe('hong@example.com')
  })

  it('공개 source=agent는 예약값이므로 null로 저장한다', async () => {
    await submit({ source: 'agent' })
    expect(mockState.rows[0]!.source).toBeNull()
  })

  it('고객 해시는 같은 Space·uid에서 같고 다른 Space에서는 다르다', () => {
    expect(identityColumns).toEqual(expect.any(Function))
    const first = identityColumns('space-1', claims(), NOW)
    expect(first.customerKeyHash).toBe(
      identityColumns('space-1', claims({ email: 'new@example.com' }), NOW).customerKeyHash
    )
    expect(first.customerKeyHash).not.toBe(
      identityColumns('space-2', claims(), NOW).customerKeyHash
    )
  })

  describe('동의 생략', () => {
    const ENV = 'NEXT_PUBLIC_APP_INQUIRY_FORM_ID'
    const invalid = { ok: false, reason: 'INVALID' }
    const noConsent = (over: Partial<PublicInquirySubmission> = {}) =>
      submit({ consent: undefined, identity: signed(), ...over })
    afterEach(() => {
      delete process.env[ENV]
    })

    it('전용 폼 + 확인된 회원이면 접수하고 근거를 남긴다', async () => {
      enable()
      process.env[ENV] = FORM_UUID
      expect(await noConsent()).toMatchObject({ ok: true })
      expect(mockState.rows[0]!.consentAt).toEqual(NOW)
      expect(mockState.messages[0]!.aiMeta).toMatchObject({ consentBasis: 'member' })
    })

    it('전용 폼이라도 identity 가 없으면 거부한다', async () => {
      enable()
      process.env[ENV] = FORM_UUID
      expect(await noConsent({ identity: undefined })).toMatchObject(invalid)
      expect(mockState.rows).toHaveLength(0)
    })

    it.each(['other-form', undefined])(
      '전용 폼이 %s 이면 확인된 회원도 동의가 필요하다',
      async (id) => {
        enable()
        if (id) process.env[ENV] = id
        expect(await noConsent()).toMatchObject(invalid)
        expect(mockState.rows).toHaveLength(0)
      }
    )

    it('전용 폼의 검증 실패 토큰은 IDENTITY_INVALID', async () => {
      enable()
      process.env[ENV] = FORM_UUID
      expect(await noConsent({ identity: 'bad.token' })).toEqual({
        ok: false,
        reason: 'IDENTITY_INVALID',
      })
    })

    it('연달아 남겨도 consecutive 스팸이 아니다(동의한 접수는 그대로 판정)', async () => {
      enable()
      process.env[ENV] = FORM_UUID
      await noConsent()
      expect(await noConsent()).toMatchObject({ ok: true, status: 'NEEDS_REPLY' })
      expect(await submit({ identity: signed() })).toMatchObject({ status: 'SPAM_SUSPECTED' })
    })

    it('동의한 접수에는 consentBasis 를 남기지 않는다', async () => {
      await submit()
      expect(mockState.messages[0]!.aiMeta).not.toHaveProperty('consentBasis')
    })
  })

  it('공개 입력은 identity를 보존하고 2,048자 초과 및 동의 거부를 거부한다', () => {
    const identity = signed()
    expect(publicInquirySubmissionSchema.parse(input({ identity })).identity).toBe(identity)
    expect(
      publicInquirySubmissionSchema.safeParse(input({ identity: 'a'.repeat(2049) })).success
    ).toBe(false)
    expect(
      publicInquirySubmissionSchema.safeParse({ ...input({ identity }), consent: false }).success
    ).toBe(false)
  })

  it('선택 확인 폼에 빈 서명값을 명시하면 잘못된 확인으로 거부한다', async () => {
    enable()
    expect(await submit({ identity: '' })).toEqual({ ok: false, reason: 'IDENTITY_INVALID' })
    expect(mockState.rows).toHaveLength(0)
  })

  it('서명이 유효해도 필수 폼 답변 검증은 생략하지 않는다', async () => {
    enable(true)
    mockState.form!.fields = { ...DEFAULT_FIELDS, phone: { enabled: true, required: true } }
    expect(await submit({ identity: signed() })).toMatchObject({ ok: false, reason: 'INVALID' })
    expect(mockState.rows).toHaveLength(0)
  })

  it('확인된 고객의 제출도 스팸 정책을 적용한다', async () => {
    enable(true)
    expect(await submit({ identity: signed(), website: 'spam' })).toMatchObject({
      ok: true,
      status: 'SPAM_SUSPECTED',
    })
    expect(mockState.rows[0]!.identityVerifiedAt).toEqual(NOW)
    expect(mockState.rows[0]!.consentAt).toEqual(NOW)
  })
})

describe('저장 결정', () => {
  it('정상 제출: NEEDS_REPLY, 폼에서 정한 spaceId·brandId, 연락처는 암호화', async () => {
    const res = await submit({ phone: '010-1234-5678', company: 'ACME' })
    expect(res).toMatchObject({ ok: true, status: 'NEEDS_REPLY' })
    const row = mockState.rows[0]
    expect(row).toMatchObject({
      spaceId: 'space-1',
      brandId: 'brand-1',
      formId: FORM_ID,
      triageState: 'PENDING',
      spamReason: null,
    })
    expect(JSON.stringify(row)).not.toContain('Hong@Example.com')
    expect(JSON.stringify(row)).not.toContain('010-1234-5678')
    expect(decryptInquiryContact(row as never)).toEqual({
      name: '홍길동',
      email: 'hong@example.com',
      phone: '010-1234-5678',
    })
    expect(row.contactEmailHash).toMatch(/^[0-9a-f]{64}$/)
    expect(mockState.messages[0]).toMatchObject({
      direction: 'INBOUND',
      bodyText: '견적 문의드립니다.',
    })
  })

  it('보충 질문 답 — 알 수 없는 id·중복·빈 답은 버리고 aiMeta.followup 에 저장', async () => {
    await submit({
      followup: [
        { id: 'ri_a', answer: '500개' },
        { id: 'ri_a', answer: '중복' },
        { id: 'evil', answer: 'x' },
      ],
    })
    expect((mockState.messages[0]!.aiMeta as { followup?: unknown }).followup).toEqual([
      { id: 'ri_a', label: '수량', question: '수량은요?', answer: '500개' },
    ])
  })

  it('스팸 의심 건은 보충 질문 답을 저장하지 않는다', async () => {
    await submit({ website: 'x', followup: [{ id: 'ri_a', answer: '500개' }] })
    expect(mockState.messages[0]!.aiMeta).toEqual({})
  })

  it('클라이언트가 보낸 spaceId·brandId 는 무시한다', async () => {
    await submit({ spaceId: 'evil-space', brandId: 'evil-brand' } as never)
    expect(mockState.rows[0]).toMatchObject({ spaceId: 'space-1', brandId: 'brand-1' })
  })

  it('없는·비활성 폼은 NOT_FOUND, 구독 만료는 WRITE_BLOCKED(저장 없음)', async () => {
    mockState.form = null
    expect(await submit()).toEqual({ ok: false, reason: 'NOT_FOUND' })
    mockState.form = {
      id: FORM_ID,
      spaceId: 's',
      brandId: null,
      isActive: false,
      fields: DEFAULT_FIELDS,
    }
    expect(await submit()).toEqual({ ok: false, reason: 'NOT_FOUND' })
    mockState.form = {
      id: FORM_ID,
      spaceId: 's',
      brandId: null,
      isActive: true,
      fields: DEFAULT_FIELDS,
    }
    mockState.writeBlocked = '구독이 만료되어 조회만 가능합니다'
    expect(await submit()).toEqual({ ok: false, reason: 'WRITE_BLOCKED' })
    expect(mockState.rows).toHaveLength(0)
  })

  it('필수 연락처 누락·알 수 없는 질문·select 값 오류는 INVALID', async () => {
    mockState.form = {
      id: FORM_ID,
      spaceId: 's',
      brandId: null,
      isActive: true,
      fields: {
        phone: { enabled: true, required: true },
        company: { enabled: false, required: false },
        questions: [
          { id: 'kind', type: 'select', label: '유형', required: true, options: ['A', 'B'] },
        ],
      },
    }
    expect(await submit({ answers: { kind: 'A' } })).toMatchObject({ ok: false, reason: 'INVALID' })
    expect(await submit({ phone: '010', answers: { kind: 'Z' } })).toMatchObject({
      reason: 'INVALID',
    })
    expect(await submit({ phone: '010', answers: { kind: 'A', other: 'x' } })).toMatchObject({
      reason: 'INVALID',
    })
    expect(await submit({ phone: '010', answers: { kind: 'A' } })).toMatchObject({ ok: true })
    expect(mockState.messages[0]).toMatchObject({
      aiMeta: { answers: [{ id: 'kind', label: '유형', value: 'A' }] },
    })
  })
})

describe('스팸 의심 3종 — SPAM_SUSPECTED 저장, AI 대상 아님', () => {
  it('함정 입력칸', async () => {
    const res = await submit({ website: 'http://spam.example' })
    expect(res).toMatchObject({ ok: true, status: 'SPAM_SUSPECTED' })
    expect(mockState.rows[0]).toMatchObject({ spamReason: 'honeypot', triageState: 'DONE' })
  })

  it('즉시 제출(토큰 발급 1초 후)', async () => {
    const res = await submit({ token: issueFormToken(FORM_UUID, NOW.getTime() - 1_000) })
    expect(res).toMatchObject({ ok: true, status: 'SPAM_SUSPECTED' })
    expect(mockState.rows[0]).toMatchObject({ spamReason: 'too_fast', triageState: 'DONE' })
  })

  it('연속 제출(같은 IP 30초 안 재제출): 첫 건은 정상, 두 번째는 의심', async () => {
    expect(
      await submitInquiry({
        formUuid: FORM_UUID,
        input: input({ token: tokenFor(at(0)) }),
        headers: headers(),
        now: at(0),
      })
    ).toMatchObject({ status: 'NEEDS_REPLY' })
    const second = await submitInquiry({
      formUuid: FORM_UUID,
      input: input({ token: tokenFor(at(10_000)) }),
      headers: headers(),
      now: at(10_000),
    })
    expect(second).toMatchObject({ ok: true, status: 'SPAM_SUSPECTED' })
    expect(mockState.rows[1]).toMatchObject({ spamReason: 'consecutive' })
  })

  it('의심 건 본문은 1,000자로 잘라 저장한다', async () => {
    await submit({ website: 'x', body: 'a'.repeat(5000) })
    expect((mockState.messages[0].bodyText as string).length).toBe(1000)
  })
})

describe('IP 제한', () => {
  const submitAt = (i: number, h = headers()) =>
    submitInquiry({
      formUuid: FORM_UUID,
      input: input({ token: tokenFor(later(i)) }),
      headers: h,
      now: later(i),
    })

  it('10분 3건까지 저장, 4번째는 RATE_LIMITED 이고 저장하지 않는다', async () => {
    // 1분 간격 → 연속 제출(30초) 판정은 피하고 10분 창 안에 모은다
    for (let i = 0; i < 3; i++) expect(await submitAt(i)).toMatchObject({ ok: true })
    expect(await submitAt(3)).toEqual({ ok: false, reason: 'RATE_LIMITED' })
    expect(mockState.rows).toHaveLength(3)
    expect(mockState.messages).toHaveLength(3)
  })

  it('다른 IP 는 영향받지 않는다', async () => {
    for (let i = 0; i < 3; i++) await submitAt(i)
    const other = headers({ 'x-vercel-forwarded-for': '198.51.100.9' })
    expect(await submitAt(3, other)).toMatchObject({ ok: true })
  })

  it('1시간 10건까지 저장, 11번째는 거부된다', async () => {
    for (let i = 0; i < 10; i++) {
      const t = at(i * 5.5 * 60_000) // 10분 창에는 2건 이하, 1시간 안에는 10건
      expect(
        await submitInquiry({
          formUuid: FORM_UUID,
          input: input({ token: tokenFor(t) }),
          headers: headers(),
          now: t,
        })
      ).toMatchObject({ ok: true })
    }
    const t = at(55 * 60_000)
    expect(
      await submitInquiry({
        formUuid: FORM_UUID,
        input: input({ token: tokenFor(t) }),
        headers: headers(),
        now: t,
      })
    ).toEqual({ ok: false, reason: 'RATE_LIMITED' })
    expect(mockState.rows).toHaveLength(10)
  })

  it('x-forwarded-for·x-real-ip 위조로 우회할 수 없다(x-vercel-forwarded-for 만 신뢰)', async () => {
    for (let i = 0; i < 3; i++) {
      await submitAt(i, headers({ 'x-forwarded-for': `10.0.0.${i}`, 'x-real-ip': `10.1.1.${i}` }))
    }
    const spoofed = headers({ 'x-forwarded-for': '1.2.3.4', 'x-real-ip': '5.6.7.8' })
    expect(await submitAt(3, spoofed)).toEqual({ ok: false, reason: 'RATE_LIMITED' })
    expect(new Set(mockState.rows.map((r) => r.ipHash)).size).toBe(1)
  })
})

describe('inquiryIpHash', () => {
  it('x-vercel-forwarded-for 가 있으면 첫 값만 쓰고 다른 헤더는 무시', () => {
    const base = inquiryIpHash(new Headers({ 'x-vercel-forwarded-for': '203.0.113.7, 10.0.0.1' }))
    expect(base).not.toBe('unknown')
    expect(
      inquiryIpHash(
        new Headers({
          'x-vercel-forwarded-for': '203.0.113.7',
          'x-forwarded-for': '9.9.9.9',
          'x-real-ip': '8.8.8.8',
        })
      )
    ).toBe(base)
  })

  it('x-forwarded-for 만 있으면 unknown 버킷, x-real-ip 는 로컬 폴백으로 쓴다', () => {
    expect(inquiryIpHash(new Headers({ 'x-forwarded-for': '9.9.9.9' }))).toBe('unknown')
    expect(inquiryIpHash(new Headers())).toBe('unknown')
    expect(inquiryIpHash(new Headers({ 'x-real-ip': '8.8.8.8' }))).not.toBe('unknown')
  })
})

describe('폼 전체 상한', () => {
  const seed = (n: number, ageMs: number, status = 'NEEDS_REPLY') => {
    for (let i = 0; i < n; i++) {
      mockState.rows.push({
        id: `seed${i}-${ageMs}`,
        formId: FORM_ID,
        status,
        ipHash: `other-${i}`,
        createdAt: new Date(NOW.getTime() - ageMs),
      })
    }
  }

  it('시간당 60건 초과분도 NEEDS_REPLY 로 저장되고 AI 만 생략(triageState DONE)', async () => {
    seed(60, 30 * 60_000)
    const res = await submit()
    expect(res).toMatchObject({ ok: true, status: 'NEEDS_REPLY' })
    const row = mockState.rows.at(-1)!
    expect(row).toMatchObject({ status: 'NEEDS_REPLY', triageState: 'DONE', spamReason: null })
    expect(mockState.messages.at(-1)).toMatchObject({ aiMeta: { aiSkipped: 'form_hourly_cap' } })
  })

  it('59건이면 평소대로 AI 대상(PENDING)', async () => {
    seed(59, 30 * 60_000)
    await submit()
    expect(mockState.rows.at(-1)).toMatchObject({ triageState: 'PENDING' })
  })

  it('하루 500건 초과는 저장 거부(DAILY_CAP)', async () => {
    seed(500, 5 * 60 * 60_000)
    expect(await submit()).toEqual({ ok: false, reason: 'DAILY_CAP' })
    expect(mockState.rows).toHaveLength(500)
  })
})

describe('스팸 행은 정상 문의 상한을 소진하지 않는다', () => {
  const seedSpam = (n: number, ageMs: number) => {
    for (let i = 0; i < n; i++) {
      mockState.rows.push({
        id: `spam${i}-${ageMs}`,
        formId: FORM_ID,
        status: 'SPAM_SUSPECTED',
        ipHash: `spam-ip-${i}`,
        createdAt: new Date(NOW.getTime() - ageMs),
      })
    }
  }

  it('스팸 500건이 쌓여도 정상 제출은 저장된다', async () => {
    seedSpam(500, 5 * 60 * 60_000)
    expect(await submit()).toMatchObject({ ok: true, status: 'NEEDS_REPLY' })
  })

  it('시간당 상한(60)은 스팸 행을 세지 않아 AI 대상(PENDING)으로 남는다', async () => {
    seedSpam(60, 30 * 60_000)
    await submit()
    expect(mockState.rows.at(-1)).toMatchObject({ triageState: 'PENDING' })
  })

  it('스팸 하루 1,000건 초과는 저장 거부(DAILY_CAP), 999건이면 저장', async () => {
    seedSpam(999, 5 * 60 * 60_000)
    expect(await submit({ website: 'x' })).toMatchObject({ ok: true, status: 'SPAM_SUSPECTED' })
    expect(
      await submit({ website: 'x' }, headers({ 'x-vercel-forwarded-for': '198.51.100.1' }))
    ).toEqual({
      ok: false,
      reason: 'DAILY_CAP',
    })
  })
})

describe('보완 규칙', () => {
  it('덱 인스턴스가 비활성이면 NOT_FOUND', async () => {
    mockState.deckActive = false
    expect(await submit()).toEqual({ ok: false, reason: 'NOT_FOUND' })
    expect(mockState.rows).toHaveLength(0)
  })

  it('소유자 전원이 탈퇴 신청한 공간이면 NOT_FOUND(저장 없음)', async () => {
    mockOwnerWithdrawing = true
    try {
      expect(await submit()).toEqual({ ok: false, reason: 'NOT_FOUND' })
      expect(mockState.rows).toHaveLength(0)
    } finally {
      mockOwnerWithdrawing = false
    }
  })

  it('폼에서 꺼진 phone·company 는 값이 와도 저장하지 않는다', async () => {
    mockState.form = {
      id: FORM_ID,
      spaceId: 's',
      brandId: null,
      isActive: true,
      fields: {
        ...DEFAULT_FIELDS,
        phone: { enabled: false, required: false },
        company: { enabled: false, required: false },
      },
    }
    await submit({ phone: '010-9999-9999', company: 'ACME' })
    const row = mockState.rows[0]
    expect(row.contactPhoneEnc).toBeNull()
    expect(mockState.messages[0]).toMatchObject({ aiMeta: { company: null } })
  })

  it('스팸 의심 건은 추가 답·회사명을 저장하지 않고 본문은 코드포인트 1,000자로 자른다', async () => {
    await submit({ website: 'x', company: 'ACME', body: '😀'.repeat(1500) })
    expect(mockState.messages[0].aiMeta).toEqual({})
    expect(Array.from(mockState.messages[0].bodyText as string)).toHaveLength(1000)
  })

  it('answers 의 prototype 키(__proto__ 등)는 알 수 없는 질문으로 거부', async () => {
    const answers = JSON.parse('{"__proto__": "x"}')
    expect(await submit({ answers })).toMatchObject({ ok: false, reason: 'INVALID' })
  })
})

describe('IPv6 /64 정규화', () => {
  it('같은 /64 는 같은 버킷, 다른 /64 는 다른 버킷', () => {
    const h = (ip: string) => inquiryIpHash(new Headers({ 'x-vercel-forwarded-for': ip }))
    expect(h('2001:db8:1:2::1')).toBe(h('2001:0db8:0001:0002:ffff:ffff:ffff:ffff'))
    expect(h('2001:db8:1:2::1')).not.toBe(h('2001:db8:1:3::1'))
  })

  it('압축 표기 펼치기와 IPv4-mapped 처리', () => {
    expect(normalizeIp('::1')).toBe('0000:0000:0000:0000::/64')
    expect(normalizeIp('2001:db8::')).toBe('2001:0db8:0000:0000::/64')
    expect(normalizeIp('::ffff:203.0.113.7')).toBe('203.0.113.7')
    expect(normalizeIp('::ffff:cb00:7107')).toBe('203.0.113.7')
    expect(normalizeIp('203.0.113.7')).toBe('203.0.113.7')
  })

  it('Vercel 환경에서는 x-real-ip 폴백을 쓰지 않는다', () => {
    process.env.VERCEL = '1'
    expect(inquiryIpHash(new Headers({ 'x-real-ip': '8.8.8.8' }))).toBe('unknown')
  })
})

describe('채팅 위젯 확장(유형·FAQ 기록·건수)', () => {
  const CHAT_ID = '6f1c2b0e-3a4d-4c5e-8f60-123456789abc'
  const turn = (
    q = '배송은 얼마나 걸려요?',
    a = '2~3일 걸려요',
    over: Partial<{ chatId: string; form: string; at: number }> = {}
  ) => ({
    q,
    a,
    sig: signFaqTurn(
      over.form ?? FORM_UUID,
      over.chatId ?? CHAT_ID,
      q,
      a,
      over.at ?? NOW.getTime() - 60_000
    ),
  })
  const aiMetaOf = (i = 0) => mockState.messages[i]!.aiMeta as Record<string, unknown>

  it('활성 categoryKey → conversation.category 와 aiMeta.customerCategory 저장', async () => {
    await submit({ categoryKey: 'delivery' })
    expect(mockState.rows[0]!.category).toBe('delivery')
    expect(aiMetaOf().customerCategory).toBe('delivery')
  })

  it('설정 조회가 실패해도 접수 ok·category 없음', async () => {
    mockState.settingsThrow = true
    const res = await submit({ categoryKey: 'delivery' })
    expect(res.ok).toBe(true)
    expect(mockState.rows[0]!.category).toBeUndefined()
  })

  it('없는 categoryKey → category 미설정·접수 성공', async () => {
    const res = await submit({ categoryKey: 'nope' })
    expect(res.ok).toBe(true)
    expect(mockState.rows[0]!.category).toBeUndefined()
    expect(aiMetaOf().customerCategory).toBeUndefined()
  })

  it('서명 맞는 faqTurns 만 aiMeta 에 {q,a} 로 저장하고 chatId 도 남긴다', async () => {
    const good = turn()
    await submit({ chat: { chatId: CHAT_ID, faqTurns: [good] } })
    expect(aiMetaOf().faqTurns).toEqual([{ q: good.q, a: good.a }])
    expect(aiMetaOf().chatId).toBe(CHAT_ID)
  })

  it('위조 faqTurns(서명 없음·변조·다른 폼·다른 chatId·만료) → 버리고 접수 ok', async () => {
    const good = turn()
    const forged = [
      { q: 'q', a: 'a', sig: '' },
      { ...good, a: '무료 배송이에요' },
      turn(undefined, undefined, { form: 'other-form' }),
      turn(undefined, undefined, { chatId: '11111111-1111-4111-8111-111111111111' }),
      turn(undefined, undefined, { at: NOW.getTime() - 3 * 60 * 60 * 1000 }),
    ]
    for (const [i, t] of forged.entries()) {
      const res = await submit(
        { chat: { chatId: CHAT_ID, faqTurns: [t] } },
        headers({ 'x-vercel-forwarded-for': `203.0.113.${i + 10}` }),
        later(i)
      )
      expect(res.ok).toBe(true)
      expect(aiMetaOf(i).faqTurns).toBeUndefined()
    }
  })

  it('chat 형식이 깨져도(문자열·배열·잘못된 chatId) 접수 ok', async () => {
    for (const [i, chat] of [
      'x',
      [1],
      { chatId: 'nope', faqTurns: [] },
      { chatId: CHAT_ID, faqTurns: 5 },
    ].entries()) {
      const res = await submit(
        { chat },
        headers({ 'x-vercel-forwarded-for': `203.0.113.${i + 10}` }),
        later(i)
      )
      expect(res.ok).toBe(true)
      expect(aiMetaOf(i).faqTurns).toBeUndefined()
    }
  })

  it('route 스키마는 깨진 chat 을 막지 않는다', () => {
    const base = { ...input(), chat: undefined }
    for (const chat of ['x', [1], 5, { chatId: 1 }, undefined]) {
      expect(publicInquirySubmissionSchema.safeParse({ ...base, chat }).success).toBe(true)
    }
  })

  it('같은 chatId 두 번째 접수 → faqTurns 버림', async () => {
    const t = turn()
    await submit({ chat: { chatId: CHAT_ID, faqTurns: [t] } })
    const res = await submit({ chat: { chatId: CHAT_ID, faqTurns: [t] } }, headers(), later(1))
    expect(res.ok).toBe(true)
    expect(aiMetaOf(0).faqTurns).toHaveLength(1)
    expect(aiMetaOf(1).faqTurns).toBeUndefined()
  })

  it('faqTurns 없어도 chatId·허용 intakeReason 저장, knowledgeGapAt=now', async () => {
    await submit({ chat: { chatId: CHAT_ID, faqTurns: [], intakeReason: 'unknown' } })
    expect(aiMetaOf()).toMatchObject({ chatId: CHAT_ID, intakeReason: 'unknown' })
    expect(aiMetaOf().faqTurns).toBeUndefined()
    expect(mockState.rows[0]!.knowledgeGapAt).toBeInstanceOf(Date)
  })

  it.each(['pii', 'x', 'policy', 5])('허용 밖 intakeReason(%p)은 버리고 접수는 계속', async (r) => {
    const res = await submit({ chat: { chatId: CHAT_ID, faqTurns: [], intakeReason: r } })
    expect(res.ok).toBe(true)
    expect(aiMetaOf().intakeReason).toBeUndefined()
    expect(aiMetaOf().chatId).toBe(CHAT_ID)
    expect(mockState.rows[0]!.knowledgeGapAt).toBeUndefined()
  })

  it('스팸이면 intakeReason·chatId·knowledgeGapAt 없음', async () => {
    await submit({
      website: 'http://spam',
      chat: { chatId: CHAT_ID, faqTurns: [], intakeReason: 'unknown' },
    })
    expect(aiMetaOf()).toEqual({})
    expect(mockState.rows[0]!.knowledgeGapAt).toBeUndefined()
  })

  it('통계 증가가 throw 해도 접수 결과는 ok·대화 1건', async () => {
    incrementStat.mockRejectedValue(new Error('db down'))
    const res = await submit()
    expect(res.ok).toBe(true)
    expect(mockState.rows).toHaveLength(1)
  })

  it('submitted 건수 +1(스팸이면 안 올림)', async () => {
    await submit()
    expect(incrementStat).toHaveBeenCalledWith(
      expect.objectContaining({ formId: FORM_ID, spaceId: 'space-1', field: 'submitted' })
    )
    incrementStat.mockClear()
    await submit({ website: 'http://spam' }, headers(), later(1))
    expect(incrementStat).not.toHaveBeenCalled()
  })

  it('스팸이면 faqTurns·customerCategory 저장 안 함', async () => {
    await submit({
      website: 'http://spam',
      categoryKey: 'delivery',
      chat: { chatId: CHAT_ID, faqTurns: [turn()] },
    })
    expect(mockState.rows[0]!.category).toBeUndefined()
    expect(aiMetaOf()).toEqual({})
  })

  it('body 5000자 정확히 → ok', async () => {
    expect((await submit({ body: 'ㄱ'.repeat(5000) })).ok).toBe(true)
    expect(
      publicInquirySubmissionSchema.safeParse({ ...input(), body: 'ㄱ'.repeat(5000) }).success
    ).toBe(true)
  })
})

describe('submitTrustedInquiry', () => {
  const args = () => ({
    formUuid: FORM_UUID,
    expectedSpaceId: 'space-1',
    name: '소유자',
    email: 'Owner@Example.com',
    body: '[에이전트 에밀리 제보]\n기능: 주문 목록',
    category: 'BUG',
    context: { account: '의식주', accountId: 'requester-1' },
    requesterSpaceId: 'requester-1',
    now: NOW,
  })
  const trusted = async (over: Partial<ReturnType<typeof args>> = {}) => {
    const tx = await prisma.$transaction(async (tx) => tx)
    return submitTrustedInquiry(tx, { ...args(), ...over })
  }
  it('검증된 에이전트 연락처·문맥·해시와 INBOUND 메시지를 저장한다', async () => {
    Object.assign(mockState.form!, { identityRequired: true, fields: { broken: true } })
    expect(await trusted()).toMatchObject({ ok: true, status: 'NEEDS_REPLY' })
    const row = mockState.rows[0]!
    expect(row).toMatchObject({
      source: 'agent',
      requesterSpaceId: 'requester-1',
      ipHash: 'agent',
      identityVerifiedAt: NOW,
      consentAt: NOW,
      triageState: 'PENDING',
      category: null,
    })
    expect(row.customerKeyHash).toBe(inquiryHmac('space-1:agent:requester-1'))
    expect(decryptInquiryContact(row as never)).toEqual({
      name: '소유자',
      email: 'owner@example.com',
      phone: null,
    })
    expect(
      JSON.parse(decryptPii(row.customerContextEnc as string, row.customerContextIv as string))
    ).toEqual({ uid: null, account: '의식주', accountId: 'requester-1', page: null })
    expect(mockState.messages[0]).toMatchObject({
      direction: 'INBOUND',
      channel: 'WEB_FORM',
      bodyText: args().body,
      bodySha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    })
  })
  it('전달받은 tx만 사용하고 새 transaction을 열지 않는다', async () => {
    const tx = await prisma.$transaction(async (tx) => tx)
    const transaction = jest.spyOn(prisma, '$transaction')
    try {
      await submitTrustedInquiry(tx, args())
      expect(transaction).not.toHaveBeenCalled()
    } finally {
      transaction.mockRestore()
    }
  })
  it('대상이 다른 Space 폼이면 행을 만들지 않는다', async () => {
    expect(await trusted({ expectedSpaceId: 'other' })).toEqual({ ok: false, reason: 'NOT_FOUND' })
    expect(mockState.rows).toHaveLength(0)
    expect(mockState.messages).toHaveLength(0)
  })
  it.each(['', 'x'.repeat(5001)])('본문 길이 검증 (%#. case)', async (body) => {
    expect(await trusted({ body })).toMatchObject({ ok: false, reason: 'INVALID' })
    expect(mockState.rows).toHaveLength(0)
  })
  it('5000자까지 허용한다', async () => {
    expect(await trusted({ body: 'x'.repeat(5000) })).toMatchObject({ ok: true })
  })
  it('없는·비활성 폼, 비활성 덱과 쓰기 차단을 거부한다', async () => {
    const form = mockState.form
    mockState.form = null
    expect(await trusted()).toMatchObject({ reason: 'NOT_FOUND' })
    mockState.form = { ...form, isActive: false }
    expect(await trusted()).toMatchObject({ reason: 'NOT_FOUND' })
    mockState.form = form
    mockState.deckActive = false
    expect(await trusted()).toMatchObject({ reason: 'NOT_FOUND' })
    mockState.deckActive = true
    mockState.writeBlocked = 'blocked'
    expect(await trusted()).toMatchObject({ reason: 'WRITE_BLOCKED' })
    expect(mockState.rows).toHaveLength(0)
  })
  it.each([
    [{ key: 'BUG', label: '오류', active: true }, 'BUG'],
    [{ key: 'BUG', label: '오류', active: false }, null],
    [{ key: 'bug', label: 'BUG', active: true }, null],
  ])('활성 설정의 정확한 key만 유형으로 인정한다 (%#)', async (category, expected) => {
    mockState.categories = [category as { key: string; label: string; active: boolean }]
    await trusted()
    expect(mockState.rows[0]!.category).toBe(expected)
    // 후속 triage는 메시지의 고객 선택 유형을 AI 출력보다 우선한다.
    expect((mockState.messages[0]!.aiMeta as Record<string, unknown>)?.customerCategory).toBe(
      expected ?? undefined
    )
  })
})
