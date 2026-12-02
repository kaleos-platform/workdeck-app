/** @jest-environment node */
jest.mock('@/lib/prisma', () => ({
  prisma: {
    marketingLead: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      updateMany: jest.fn(),
      aggregate: jest.fn(),
    },
  },
}))
import { prisma } from '@/lib/prisma'
import {
  findSignupLead,
  isInstantSignupEnabled,
  isLeadGateEnabled,
  kstMidnightSec,
  leadSignupUrl,
  signLeadTokenV2,
  leadSignupSource,
  markLeadsConverted,
  signLeadToken,
  verifyLeadToken,
} from '../lead-signup'

const lead = {
  id: 'lead-1',
  email: 'a@example.com',
  status: 'NEW',
  utm: { utm_source: 'google', utm_medium: 'cpc' },
  referrer: 'https://example.com/path',
  createdAt: new Date('2026-01-01'),
}
beforeEach(() => {
  jest.clearAllMocks()
  // 운영과 같게 v0 키 없이 v1 루트만 둔다
  delete process.env.ENCRYPTION_KEY
  process.env.ENCRYPTION_KEY_V1 = 'ab'.repeat(32)
  delete process.env.SIGNUP_REQUIRES_LEAD
})
afterEach(() => {
  delete process.env.ENCRYPTION_KEY
  delete process.env.ENCRYPTION_KEY_V1
  delete process.env.SIGNUP_REQUIRES_LEAD
})
it('종료를 제외하고 대소문자 무시 이메일의 가장 오래된 리드를 찾는다', async () => {
  jest.mocked(prisma.marketingLead.findFirst).mockResolvedValue(null)
  expect(await findSignupLead(' A@EXAMPLE.COM ')).toBeNull()
  expect(prisma.marketingLead.findFirst).toHaveBeenCalledWith({
    where: { email: { equals: 'a@example.com', mode: 'insensitive' }, status: { not: 'DROPPED' } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  })
})
it('utm 없는 리드도 referrer·lead 출처를 보존한다', () => {
  expect(leadSignupSource(lead)).toMatchObject({
    utm_source: 'google',
    landing: 'lead',
    referrer: lead.referrer,
  })
  expect(leadSignupSource({ ...lead, utm: null, referrer: null })).toMatchObject({
    landing: 'lead',
  })
})
it('전환은 NEW·CONTACTED만 조건부 갱신한다', async () => {
  await markLeadsConverted('A@EXAMPLE.COM', prisma)
  expect(prisma.marketingLead.updateMany).toHaveBeenLastCalledWith({
    where: {
      email: { equals: 'a@example.com', mode: 'insensitive' },
      status: { in: ['NEW', 'CONTACTED'] },
    },
    data: { status: 'CONVERTED' },
  })
})
it('서명 링크는 원문 리드만 허용하고 위조·종료·없는 행은 무효다', async () => {
  const token = signLeadToken('lead-1')
  jest.mocked(prisma.marketingLead.findUnique).mockResolvedValue(lead as never)
  expect(await verifyLeadToken(token)).toEqual({ lead, version: 1, expired: false })
  expect(await verifyLeadToken(token.replace('lead-1', 'lead-2'))).toBeNull()
  expect(await verifyLeadToken('lead-1.bad')).toBeNull()
  jest
    .mocked(prisma.marketingLead.findUnique)
    .mockResolvedValue({ ...lead, status: 'DROPPED' } as never)
  expect(await verifyLeadToken(token)).toBeNull()
  jest.mocked(prisma.marketingLead.findUnique).mockResolvedValue(null)
  expect(await verifyLeadToken(token)).toBeNull()
})
it('off만 가입 가드를 해제한다', () => {
  expect(isLeadGateEnabled()).toBe(true)
  process.env.SIGNUP_REQUIRES_LEAD = 'off'
  expect(isLeadGateEnabled()).toBe(false)
})

describe('ensureSignupUser', () => {
  const user = { id: 'u1', email: 'a@example.com', name: null }
  const tx = {
    $executeRaw: jest.fn(),
    user: { findUnique: jest.fn(), update: jest.fn(), create: jest.fn() },
    marketingLead: { findFirst: jest.fn(), updateMany: jest.fn() },
  }
  beforeEach(() => {
    tx.user.findUnique.mockResolvedValue(null)
    tx.marketingLead.findFirst.mockResolvedValue(null)
    tx.user.create.mockResolvedValue({ id: 'u1' })
    tx.user.update.mockResolvedValue({ id: 'u1' })
  })
  it('무리드 신규 가입을 차단하고 초대 callback은 생성을 미룬다', async () => {
    const { ensureSignupUser, SignupNotAllowedError } = await import('../lead-signup')
    await expect(ensureSignupUser(tx as never, user)).rejects.toBeInstanceOf(SignupNotAllowedError)
    expect(await ensureSignupUser(tx as never, user, { deferWithoutLead: true })).toBeNull()
    expect(tx.user.create).not.toHaveBeenCalled()
  })
  it('리드 출처와 전환을 같은 tx에 쓰며 기존 사용자는 우회한다', async () => {
    const { ensureSignupUser } = await import('../lead-signup')
    tx.marketingLead.findFirst.mockResolvedValue(lead)
    await ensureSignupUser(tx as never, user)
    expect(tx.user.create).toHaveBeenCalledWith({
      data: { ...user, signupSource: leadSignupSource(lead) },
      select: { id: true },
    })
    expect(tx.marketingLead.updateMany).toHaveBeenCalled()
    jest.clearAllMocks()
    tx.user.findUnique.mockResolvedValue({ id: 'u1' })
    await ensureSignupUser(tx as never, user)
    expect(tx.marketingLead.findFirst).not.toHaveBeenCalled()
    expect(tx.user.create).not.toHaveBeenCalled()
  })
  it('리드 없는 초대는 invite 출처, off면 일반 가입 출처를 쓴다', async () => {
    const { ensureSignupUser } = await import('../lead-signup')
    await ensureSignupUser(tx as never, user, { invitation: true })
    expect(tx.user.create).toHaveBeenLastCalledWith({
      data: { ...user, signupSource: { utm_source: 'invite' } },
      select: { id: true },
    })
    process.env.SIGNUP_REQUIRES_LEAD = 'off'
    await ensureSignupUser(tx as never, user, { fallbackSource: { utm_source: 'opening' } })
    expect(tx.user.create).toHaveBeenLastCalledWith({
      data: { ...user, signupSource: { utm_source: 'opening' } },
      select: { id: true },
    })
  })
})

it('키 설정이 없으면 서명 링크 검증은 안전하게 무효 처리한다', async () => {
  const token = signLeadToken('lead-1')
  delete process.env.ENCRYPTION_KEY_V1
  expect(await verifyLeadToken(token)).toBeNull()
  expect(prisma.marketingLead.findUnique).not.toHaveBeenCalled()
})

it('v1 키만 있는 운영 설정에서 가입 링크 → 검증이 왕복한다', async () => {
  const lead = { id: 'lead-abc', email: 'a@example.com', status: 'NEW' }
  jest.mocked(prisma.marketingLead.findUnique).mockResolvedValue(lead as never)
  jest
    .mocked(prisma.marketingLead.aggregate)
    .mockResolvedValue({ _max: { invitedAt: null } } as never)
  const url = new URL(leadSignupUrl(lead, '/my-deck'))
  const token = url.searchParams.get('lead')!
  expect(url.searchParams.get('redirectTo')).toBe('/my-deck')
  expect(await verifyLeadToken(token)).toEqual({ lead, version: 2, expired: false, revoked: false })
  expect(prisma.marketingLead.findUnique).toHaveBeenCalledWith({ where: { id: 'lead-abc' } })
})

it('위조 서명(한 글자 변조·다른 리드 서명 재사용)은 거부한다', async () => {
  jest
    .mocked(prisma.marketingLead.findUnique)
    .mockResolvedValue({ id: 'x', status: 'NEW' } as never)
  const token = signLeadToken('lead-abc')
  const [id, sig] = token.split('.')
  const flipped = `${id}.${sig[0] === 'A' ? 'B' : 'A'}${sig.slice(1)}`
  expect(await verifyLeadToken(flipped)).toBeNull()
  expect(await verifyLeadToken(`lead-other.${sig}`)).toBeNull()
  expect(prisma.marketingLead.findUnique).not.toHaveBeenCalled()
})

it('v0 ENCRYPTION_KEY 만 있으면 링크를 만들지 않고 검증도 무효다', async () => {
  const token = signLeadToken('lead-abc')
  delete process.env.ENCRYPTION_KEY_V1
  process.env.ENCRYPTION_KEY = 'ab'.repeat(32)
  expect(() => signLeadToken('lead-abc')).toThrow('ENCRYPTION_KEY_V1')
  expect(await verifyLeadToken(token)).toBeNull()
})

it('v1 키 형식이 틀리면(63자) 링크를 만들지 않는다', () => {
  process.env.ENCRYPTION_KEY_V1 = 'a'.repeat(63)
  expect(() => signLeadToken('lead-abc')).toThrow('ENCRYPTION_KEY_V1')
})

describe('토큰 v2', () => {
  const NOW = new Date('2026-12-02T03:00:00Z') // KST 12:00
  const dbLead = { id: 'lead-abc', email: 'Person@Example.com ', status: 'NEW' }
  const invitedAt = (d: Date | null) =>
    jest
      .mocked(prisma.marketingLead.aggregate)
      .mockResolvedValue({ _max: { invitedAt: d } } as never)
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW)
    jest.mocked(prisma.marketingLead.findUnique).mockResolvedValue(dbLead as never)
    invitedAt(null)
  })
  afterEach(() => jest.useRealTimers())

  it('iat 는 발급일 KST 자정이고 같은 날 발급분은 토큰이 같다', () => {
    const a = signLeadTokenV2(dbLead, NOW)
    const b = signLeadTokenV2(dbLead, new Date('2026-12-02T14:59:00Z')) // KST 23:59
    expect(a).toBe(b)
    expect(a.split('.')[1]).toBe(String(kstMidnightSec(NOW)))
    expect(new Date(kstMidnightSec(NOW) * 1000).toISOString()).toBe('2026-12-01T15:00:00.000Z')
    expect(signLeadTokenV2(dbLead, new Date('2026-12-02T15:00:00Z'))).not.toBe(a)
  })
  it('유효기간 14일 — 만료돼도 서명이 맞으면 expired 로 돌려준다', async () => {
    const token = signLeadTokenV2(dbLead, NOW)
    expect(await verifyLeadToken(token)).toMatchObject({ version: 2, expired: false })
    jest.setSystemTime(new Date(kstMidnightSec(NOW) * 1000 + 14 * 86400_000 - 1000))
    expect(await verifyLeadToken(token)).toMatchObject({ expired: false })
    jest.setSystemTime(new Date(kstMidnightSec(NOW) * 1000 + 14 * 86400_000 + 1000))
    expect(await verifyLeadToken(token)).toMatchObject({ version: 2, expired: true })
  })
  it('리드 이메일이 바뀌면 이전 토큰은 무효다(대소문자·공백은 정규화)', async () => {
    const token = signLeadTokenV2(dbLead, NOW)
    expect(await verifyLeadToken(token)).not.toBeNull()
    jest
      .mocked(prisma.marketingLead.findUnique)
      .mockResolvedValue({ ...dbLead, email: 'other@example.com' } as never)
    expect(await verifyLeadToken(token)).toBeNull()
    jest
      .mocked(prisma.marketingLead.findUnique)
      .mockResolvedValue({ ...dbLead, email: ' person@EXAMPLE.com' } as never)
    expect(await verifyLeadToken(token)).not.toBeNull()
  })
  it('재발송(invitedAt) 이전 날짜에 발급된 토큰은 폐기(expired+revoked)되고 같은 날 토큰은 유지된다', async () => {
    const old = signLeadTokenV2(dbLead, new Date('2026-11-25T03:00:00Z'))
    const same = signLeadTokenV2(dbLead, NOW)
    invitedAt(NOW)
    expect(await verifyLeadToken(old)).toEqual({
      lead: dbLead,
      version: 2,
      expired: true,
      revoked: true,
    })
    expect(await verifyLeadToken(same)).toMatchObject({ expired: false, revoked: false })
    expect(prisma.marketingLead.aggregate).toHaveBeenCalledWith({
      where: {
        email: { equals: 'person@example.com', mode: 'insensitive' },
        status: { not: 'DROPPED' },
      },
      _max: { invitedAt: true },
    })
  })
  it('변조·형식 오류·DROPPED·v1 서명의 v2 재사용은 무효다', async () => {
    const token = signLeadTokenV2(dbLead, NOW)
    const [id, iat, sig] = token.split('.')
    expect(await verifyLeadToken(`${id}.${Number(iat) + 86400}.${sig}`)).toBeNull()
    expect(
      await verifyLeadToken(`${id}.${iat}.${sig[0] === 'A' ? 'B' : 'A'}${sig.slice(1)}`)
    ).toBeNull()
    expect(await verifyLeadToken(`${id}.${iat}1.${sig}`)).toBeNull() // iat 11자리
    expect(await verifyLeadToken(`${id}.${iat.slice(1)}.${sig}`)).toBeNull()
    expect(await verifyLeadToken(`${id}.${iat}.${signLeadToken(id).split('.')[1]}`)).toBeNull()
    jest
      .mocked(prisma.marketingLead.findUnique)
      .mockResolvedValue({ ...dbLead, status: 'DROPPED' } as never)
    expect(await verifyLeadToken(token)).toBeNull()
  })
  it('긴급 차단 스위치는 off 만 끈다', () => {
    expect(isInstantSignupEnabled()).toBe(true)
    process.env.LEAD_INSTANT_SIGNUP = 'off'
    expect(isInstantSignupEnabled()).toBe(false)
    delete process.env.LEAD_INSTANT_SIGNUP
  })
})
