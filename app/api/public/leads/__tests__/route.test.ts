/** @jest-environment node */
import { NextRequest } from 'next/server'
import { POST } from '../route'
import { prisma } from '@/lib/prisma'
import { getReleasedDeckIds, listReleasedDeckIdsStrict } from '@/lib/billing/deck-release'
import {
  notifyApplicant,
  notifyEmail,
  notifyRegisteredApplicant,
  notifySlack,
} from '@/lib/marketing/lead-notify'
import { checkRateLimit } from '@/lib/hiring/applications'

jest.mock('@/lib/prisma', () => ({
  prisma: {
    marketingLead: { findFirst: jest.fn(), create: jest.fn(), count: jest.fn() },
    user: { findFirst: jest.fn() },
  },
}))
jest.mock('@/lib/marketing/lead-signup', () => ({
  findSignupLead: jest.fn(async () => ({ id: 'first-lead' })),
  leadSignupUrl: (lead: { id: string }) => `https://app.test/signup?lead=${lead.id}.signed`,
}))
jest.mock('@/lib/hiring/applications', () => ({ checkRateLimit: jest.fn(() => true) }))
// after() 콜백을 모아 두었다가 post() 가 응답 뒤에 실행한다
const afterTasks: Array<() => Promise<void>> = []
jest.mock('next/server', () => ({
  ...jest.requireActual('next/server'),
  after: (fn: () => Promise<void>) => afterTasks.push(fn),
}))
jest.mock('@/lib/hiring/public-request', () => ({ publicRequestKey: () => 'k' }))
jest.mock('@/lib/del/encryption', () => ({
  encryptPii: () => ({ encrypted: 'ENC', iv: 'v1' }),
}))
jest.mock('@/lib/marketing/lead-notify', () => ({
  notifySlack: jest.fn(async () => undefined),
  notifyEmail: jest.fn(async () => undefined),
  notifyApplicant: jest.fn(async () => undefined),
  notifyRegisteredApplicant: jest.fn(async () => undefined),
}))
jest.mock('@/lib/billing/deck-release', () => ({
  getReleasedDeckIds: jest.fn(async () => ['recruiting']),
  listReleasedDeckIdsStrict: jest.fn(async () => ['recruiting']),
}))

const valid = {
  deck: 'recruiting',
  name: '테스트',
  phone: '01012345678',
  email: 'lead-test@example.com',
  companyName: '테스트회사',
  position: '대표',
  employeeCount: '5-9',
  consent: true,
}
let seq = 0
const uniq = () => ({ ...valid, email: `u${seq++}@example.com` })
const post = async (body: unknown) => {
  const res = await POST(
    new NextRequest('http://localhost/api/public/leads', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  )
  // 응답을 받은 뒤 after() 작업을 실행한다
  for (const task of afterTasks.splice(0)) await task()
  return res
}
const create = prisma.marketingLead.create as jest.Mock
const findFirst = prisma.marketingLead.findFirst as jest.Mock
const userFindFirst = prisma.user.findFirst as jest.Mock
const strict = listReleasedDeckIdsStrict as jest.Mock

beforeEach(() => {
  jest.clearAllMocks()
  afterTasks.length = 0
  ;(checkRateLimit as jest.Mock).mockReturnValue(true)
  jest.spyOn(console, 'info').mockImplementation(() => undefined)
  findFirst.mockResolvedValue(null)
  userFindFirst.mockResolvedValue(null)
  strict.mockResolvedValue(['recruiting'])
  ;(getReleasedDeckIds as jest.Mock).mockResolvedValue(['recruiting'])
  create.mockResolvedValue({ id: 'new-lead' })
  ;(prisma.marketingLead.count as jest.Mock).mockResolvedValue(0)
})

it('허니팟이 채워지면 저장·알림 없이 200', async () => {
  const res = await post({ ...valid, hp_extra: 'http://spam' })
  expect(res.status).toBe(200)
  expect(create).not.toHaveBeenCalled()
  expect(notifySlack).not.toHaveBeenCalled()
  expect(notifyApplicant).not.toHaveBeenCalled()
})

it('검증 실패는 400', async () => {
  const res = await post({ ...valid, phone: '123' })
  expect(res.status).toBe(400)
  expect(create).not.toHaveBeenCalled()
})

it('10분 내 같은 이메일은 저장·알림 없이 duplicate', async () => {
  findFirst.mockResolvedValue({ id: 'x' })
  const res = await post(valid)
  expect(res.status).toBe(201)
  expect(create).not.toHaveBeenCalled()
  expect(notifyEmail).not.toHaveBeenCalled()
})

it('연락처는 암호문으로 저장하고, 알림이 실패해도 201', async () => {
  ;(notifySlack as jest.Mock).mockRejectedValueOnce(new Error('boom'))
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  const res = await post(valid)
  expect(res.status).toBe(201)
  const data = create.mock.calls[0][0].data
  expect(data.phoneEnc).toBe('ENC')
  expect(JSON.stringify(data)).not.toContain('01012345678')
  expect(notifySlack).toHaveBeenCalledWith(expect.anything(), { canResend: expect.any(Boolean) })
})

it('JSON 이 아니면 415', async () => {
  const res = await POST(
    new NextRequest('http://localhost/api/public/leads', { method: 'POST', body: 'x' })
  )
  expect(res.status).toBe(415)
})

it('최근 1시간 접수가 30건을 넘으면 저장은 하고 알림은 생략', async () => {
  ;(prisma.marketingLead.count as jest.Mock).mockResolvedValue(31)
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  const res = await post(valid)
  expect(res.status).toBe(201)
  expect(create).toHaveBeenCalled()
  expect(notifySlack).not.toHaveBeenCalled()
})

it('정상 접수: 운영 알림과 함께 신청자 확인 메일(공개 여부 서버 판정)', async () => {
  const res = await post(valid)
  expect(res.status).toBe(201)
  expect(notifyApplicant).toHaveBeenCalledTimes(1)
  const [arg, opts] = (notifyApplicant as jest.Mock).mock.calls[0]
  expect(arg.email).toBe('lead-test@example.com')
  expect(opts).toEqual({
    released: true,
    signupUrl: 'https://app.test/signup?lead=new-lead.signed',
    runningDecks: ['모집 관리'],
  })
})

it('신청자 메일이 실패해도 접수는 201', async () => {
  ;(notifyApplicant as jest.Mock).mockRejectedValueOnce(new Error('resend 500'))
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  const res = await post(valid)
  expect(res.status).toBe(201)
  expect(create).toHaveBeenCalled()
})

it('중복·시간당 초과면 신청자 메일도 보내지 않는다', async () => {
  findFirst.mockResolvedValue({ id: 'x' })
  await post(valid)
  expect(notifyApplicant).not.toHaveBeenCalled()
  findFirst.mockResolvedValue(null)
  ;(prisma.marketingLead.count as jest.Mock).mockResolvedValue(31)
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  await post(valid)
  expect(notifyApplicant).not.toHaveBeenCalled()
})

it('중복·과다 접수 응답도 { ok: true } 뿐이다', async () => {
  findFirst.mockResolvedValue({ id: 'existing-lead' })
  expect(await (await post(valid)).json()).toEqual({ ok: true })
  findFirst.mockResolvedValue(null)
  ;(prisma.marketingLead.count as jest.Mock).mockResolvedValue(31)
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  expect(await (await post(valid)).json()).toEqual({ ok: true })
})
it.each(['https://workdeck.work/a', 'https://app.workdeck.work/signup'])(
  '자기 도메인 referrer %s는 null로 저장한다',
  async (referrer) => {
    await post({ ...valid, referrer })
    expect(create.mock.calls[0][0].data.referrer).toBeNull()
  }
)
it('외부 referrer는 보존한다', async () => {
  await post({ ...valid, referrer: 'https://google.com/search' })
  expect(create.mock.calls[0][0].data.referrer).toBe('https://google.com/search')
})

it('10분 안에 다시 문의해도 종료 리드는 중복으로 쓰지 않고 새 문의를 만든다', async () => {
  findFirst.mockImplementation(async ({ where }: { where: { status?: { not?: string } } }) =>
    where.status?.not === 'DROPPED' ? null : { id: 'dropped-lead' }
  )
  const res = await post(valid)
  expect(create).toHaveBeenCalledTimes(1)
  expect(await res.json()).toEqual({ ok: true })
})

describe('가입 여부 x 업무 공개 여부', () => {
  const cases = [
    { name: '공개+미가입', running: ['recruiting'], joined: false },
    { name: '공개+가입', running: ['recruiting'], joined: true },
    { name: '준비중+미가입', running: ['finance'], joined: false },
    { name: '준비중+가입', running: ['finance'], joined: true },
  ]
  it('응답 JSON 은 네 경우 모두 완전히 같고 signupUrl 키가 없다', async () => {
    const bodies: unknown[] = []
    for (const c of cases) {
      strict.mockResolvedValue(c.running)
      userFindFirst.mockResolvedValue(c.joined ? { id: 'u' } : null)
      const res = await post(uniq())
      expect(res.status).toBe(201)
      bodies.push(await res.json())
    }
    for (const b of bodies) expect(b).toEqual({ ok: true })
    expect(Object.keys(bodies[0] as object)).toEqual(['ok'])
    expect(new Set(bodies.map((b) => JSON.stringify(b))).size).toBe(1)
  })
  it('메일 링크 — 공개는 이번 리드, 준비중은 미가입에만 첫 활성 리드, 가입자는 없음', async () => {
    const link = async (c: (typeof cases)[number]) => {
      jest.clearAllMocks()
      strict.mockResolvedValue(c.running)
      userFindFirst.mockResolvedValue(c.joined ? { id: 'u' } : null)
      create.mockResolvedValue({ id: 'new-lead' })
      ;(prisma.marketingLead.count as jest.Mock).mockResolvedValue(0)
      findFirst.mockResolvedValue(null)
      await post(valid)
      return (notifyApplicant as jest.Mock).mock.calls[0][1]
    }
    expect((await link(cases[0])).signupUrl).toBe('https://app.test/signup?lead=new-lead.signed')
    const unjoined = await link(cases[2])
    expect(unjoined).toEqual({
      released: false,
      signupUrl: 'https://app.test/signup?lead=first-lead.signed',
      runningDecks: ['재무 관리'],
    })
    expect((await link(cases[3])).signupUrl).toBeUndefined()
    expect((notifySlack as jest.Mock).mock.calls[0][1]).toEqual({ canResend: false })
  })
  it('준비중+미가입이면 Slack 재발송 버튼 힌트를 준다', async () => {
    strict.mockResolvedValue(['finance'])
    await post(valid)
    expect((notifySlack as jest.Mock).mock.calls[0][1]).toEqual({ canResend: true })
  })
  it('운영 중 업무 조회가 실패하면 링크를 만들지 않고 폴백으로 공개 여부만 정한다', async () => {
    strict.mockRejectedValue(new Error('db'))
    const res = await post(valid)
    expect(await res.json()).toEqual({ ok: true })
    expect((notifyApplicant as jest.Mock).mock.calls[0][1]).toEqual({
      released: true,
      signupUrl: undefined,
      runningDecks: [],
    })
    expect((notifySlack as jest.Mock).mock.calls[0][1]).toEqual({ canResend: true })
  })
  it('폴백 조회도 실패하면 준비중으로 닫고 링크 없음', async () => {
    strict.mockRejectedValue(new Error('db'))
    ;(getReleasedDeckIds as jest.Mock).mockRejectedValue(new Error('db'))
    await post(valid)
    expect((notifyApplicant as jest.Mock).mock.calls[0][1]).toEqual({
      released: false,
      signupUrl: undefined,
      runningDecks: [],
    })
  })
})
it('해석할 수 없는 referrer 는 null 로 저장한다', async () => {
  await post({ ...valid, referrer: 'not a url' })
  expect(create.mock.calls[0][0].data.referrer).toBeNull()
})

describe('가입자 + 공개 업무 신청', () => {
  const joinedReleased = () => userFindFirst.mockResolvedValue({ id: 'u' })
  it('리드를 만들지 않고 로그인 안내 메일만 보낸다(Slack·운영 메일 없음), 응답은 다른 칸과 동일', async () => {
    joinedReleased()
    const v = uniq()
    const res = await post(v)
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ ok: true })
    expect(create).not.toHaveBeenCalled()
    expect(notifyRegisteredApplicant).toHaveBeenCalledWith({
      deck: 'recruiting',
      deckName: '모집 관리',
      email: v.email,
    })
    expect(notifySlack).not.toHaveBeenCalled()
    expect(notifyEmail).not.toHaveBeenCalled()
    expect(notifyApplicant).not.toHaveBeenCalled()
  })
  it('시간당 리드 한도 초과면 메일 생략', async () => {
    joinedReleased()
    ;(prisma.marketingLead.count as jest.Mock).mockResolvedValue(31)
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    expect(await (await post(uniq())).json()).toEqual({ ok: true })
    expect(notifyRegisteredApplicant).not.toHaveBeenCalled()
  })
  it('전역 레이트리밋 초과면 메일 생략', async () => {
    joinedReleased()
    ;(checkRateLimit as jest.Mock).mockImplementation((k: string) => k !== 'lead-registered:global')
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    expect(await (await post(uniq())).json()).toEqual({ ok: true })
    expect(notifyRegisteredApplicant).not.toHaveBeenCalled()
  })
  it('strict 조회 실패면 기존 경로(리드 생성)로 간다', async () => {
    joinedReleased()
    strict.mockRejectedValue(new Error('db'))
    await post(uniq())
    expect(create).toHaveBeenCalledTimes(1)
    expect(notifyRegisteredApplicant).not.toHaveBeenCalled()
  })
  it('가입자 + 준비중 업무는 리드를 만들고 링크 없이 접수 메일', async () => {
    joinedReleased()
    strict.mockResolvedValue(['finance'])
    await post(uniq())
    expect(create).toHaveBeenCalledTimes(1)
    expect(notifyRegisteredApplicant).not.toHaveBeenCalled()
    expect((notifyApplicant as jest.Mock).mock.calls[0][1].signupUrl).toBeUndefined()
  })
})

it('중복 경로에서도 strict·가입 여부 조회를 똑같이 수행한다', async () => {
  findFirst.mockResolvedValue({ id: 'x' })
  await post(valid)
  expect(strict).toHaveBeenCalledTimes(1)
  expect(userFindFirst).toHaveBeenCalledTimes(1)
})

describe('제어문자 입력', () => {
  it.each([false, true])('NUL 은 가입 여부(%s)와 무관하게 같은 400', async (joined) => {
    userFindFirst.mockResolvedValue(joined ? { id: 'u' } : null)
    const res = await post({ ...valid, name: 'a\u0000' })
    expect(res.status).toBe(400)
    expect(create).not.toHaveBeenCalled()
  })
  it('utm·referrer 의 제어문자도 400', async () => {
    expect((await post({ ...valid, referrer: 'https://a.com/\u0000' })).status).toBe(400)
    expect((await post({ ...valid, utm: { utm_source: 'x\u001f' } })).status).toBe(400)
  })
})

it('가입자·공개 10분 안 재신청은 중복 경로처럼 메일 없이 201', async () => {
  userFindFirst.mockResolvedValue({ id: 'u' })
  const v = uniq()
  await post(v)
  await post(v)
  expect(notifyRegisteredApplicant).toHaveBeenCalledTimes(1)
  expect((await post(v)).status).toBe(201)
})

it('링크 계산이 실패해도 링크 없이 메일을 보낸다', async () => {
  strict.mockResolvedValue(['finance'])
  const { findSignupLead } = jest.requireMock('@/lib/marketing/lead-signup')
  findSignupLead.mockRejectedValueOnce(new Error('db'))
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  await post(uniq())
  expect((notifyApplicant as jest.Mock).mock.calls[0][1].signupUrl).toBeUndefined()
})
