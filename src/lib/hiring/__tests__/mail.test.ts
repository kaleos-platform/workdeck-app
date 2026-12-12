/** @jest-environment node */
import { prisma } from '@/lib/prisma'
import { sendEmail } from '@/lib/email/send'
import { getSenderIdentity } from '@/lib/company/profile'
import {
  buildDigestEmail,
  buildReceiptEmail,
  kstPreviousDay,
  runDailyDigest,
  sendApplicantReceipt,
} from '../mail'
import { dailyDigestPostingWhere } from '../mail-settings'

jest.mock('server-only', () => ({}))
jest.mock('@/lib/prisma', () => ({
  prisma: {
    hiringApplication: { findFirst: jest.fn(), groupBy: jest.fn() },
    hiringPosting: { findMany: jest.fn() },
    spaceMember: { findMany: jest.fn() },
    hiringDailyDigestLog: {
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      updateMany: jest.fn(),
      findUnique: jest.fn(),
    },
  },
}))
const decrypted = { value: 'applicant@example.com' }
jest.mock('@/lib/del/encryption', () => ({ decryptPii: () => decrypted.value }))
jest.mock('@/lib/company/profile', () => ({ getSenderIdentity: jest.fn() }))
jest.mock('@/lib/email/send', () => {
  const actual = jest.requireActual('@/lib/email/send')
  return { ...actual, sendEmail: jest.fn(async () => true) }
})

const p = prisma as unknown as {
  hiringApplication: { findFirst: jest.Mock; groupBy: jest.Mock }
  hiringPosting: { findMany: jest.Mock }
  spaceMember: { findMany: jest.Mock }
  hiringDailyDigestLog: {
    create: jest.Mock
    update: jest.Mock
    delete: jest.Mock
    updateMany: jest.Mock
    findUnique: jest.Mock
  }
}
const send = sendEmail as jest.Mock
const senderIdentity = getSenderIdentity as jest.Mock
const company = (over: Record<string, unknown> = {}) => ({
  name: '카페 "오렌지"',
  logoUrl: null,
  accentColor: null,
  contactEmail: 'hr@orange.kr',
  contactPhone: null,
  homepageUrl: null,
  address: null,
  businessNumber: null,
  ...over,
})

beforeEach(() => {
  jest.clearAllMocks()
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
})

const author = { userId: 'u1', role: 'MEMBER', user: { email: 'manager@brand.kr' } }

function application(overrides: Record<string, unknown> = {}) {
  return {
    id: 'app1',
    createdAt: new Date('2026-11-13T05:05:00Z'),
    emailEnc: 'enc',
    emailIv: 'iv',
    posting: {
      title: '주말 홀 매니저',
      spaceId: 's1',
      authorUserId: 'u1',
      mailSetting: null,
      space: { name: '카페 "오렌지"' },
    },
    ...overrides,
  }
}

const receiptIdentity = (over: Record<string, unknown> = {}) => ({
  name: '카페 <오렌지>',
  logoUrl: 'https://cdn.example/logo.png',
  accentColor: '#ff6600',
  contactEmail: 'hr@orange.kr',
  contactPhone: '02-123-4567',
  homepageUrl: 'https://orange.kr',
  address: '서울 "중구"',
  businessNumber: null,
  links: [],
  ...over,
})

const receipt = (over: Record<string, unknown> = {}, hasReplyTo = true) =>
  buildReceiptEmail({
    identity: receiptIdentity(over),
    postingTitle: '홀 매니저',
    submittedAt: new Date('2026-11-13T05:05:00Z'),
    hasReplyTo,
  })

describe('buildReceiptEmail', () => {
  it('공고명·접수 시각(KST)·문의 안내만 담는다', () => {
    const mail = buildReceiptEmail({
      identity: receiptIdentity(),
      postingTitle: '<b>홀</b> 매니저',
      submittedAt: new Date('2026-11-13T05:05:00Z'),
      hasReplyTo: true,
    })
    expect(mail.subject).toContain('<b>홀</b> 매니저')
    expect(mail.html).toContain('&lt;b&gt;홀&lt;/b&gt;')
    expect(mail.html).not.toContain('<b>홀')
    expect(mail.text).toContain('2026년 11월 13일 14:05')
    expect(mail.text).toContain('Workdeck으로 발송')
  })

  it('회사 로고·강조색 머리글과 회사 연락처 하단', () => {
    const mail = receipt()
    expect(mail.html).toContain('src="https://cdn.example/logo.png"')
    expect(mail.html).toContain('#ff6600')
    expect(mail.html).toContain('href="https://orange.kr"')
    expect(mail.html).toContain('서울 &quot;중구&quot;')
    expect(mail.html).not.toContain('<오렌지>')
    expect(mail.text).toContain('02-123-4567')
    expect(mail.text).toContain('홈페이지: https://orange.kr')
  })

  it('http 로고는 이미지 대신 이름', () => {
    const mail = receipt({ logoUrl: 'http://x/l.png' })
    expect(mail.html).not.toContain('<img')
    expect(mail.html).toContain('카페 &lt;오렌지&gt;')
  })

  it('회신 주소 있을 때 회사명 담당자 안내', () => {
    expect(receipt().text).toContain('카페 <오렌지> 채용 담당자에게 전달됩니다')
  })

  it('회신 주소 없으면 공고 연락처 안내', () => {
    expect(receipt({}, false).text).toContain('채용 공고에 안내된 연락처')
  })

  it('회사 정보가 없으면 하단 연락처 줄 없음', () => {
    const mail = receipt({
      name: '카페',
      logoUrl: null,
      accentColor: null,
      contactEmail: null,
      contactPhone: null,
      homepageUrl: null,
      address: null,
    }, false)
    expect(mail.html).not.toContain('카페 · ')
    expect(mail.text).not.toContain('카페 · ')
    expect(mail.html).not.toContain('<img')
    expect(mail.html).not.toContain('class="lk"')
    expect(mail.text).toContain('카페 채용 공고에 지원하신 분께 발송된 메일입니다.')
    expect(mail.text).toContain('Workdeck으로 발송')
  })
})

describe('sendApplicantReceipt', () => {
  beforeEach(() => senderIdentity.mockResolvedValue(company()))

  it('회사명 via Workdeck 발신, Reply-To 는 회사 대표 이메일', async () => {
    p.hiringApplication.findFirst.mockResolvedValue(application())
    await sendApplicantReceipt('app1')
    expect(send).toHaveBeenCalledTimes(1)
    const arg = send.mock.calls[0][0]
    expect(arg.from).toBe('"카페 오렌지 via Workdeck" <noreply@workdeck.work>')
    expect(arg.to).toBe('applicant@example.com')
    expect(arg.replyTo).toEqual(['hr@orange.kr'])
    expect(arg.idempotencyKey).toBe('hiring-receipt/app1')
    expect(senderIdentity).toHaveBeenCalledWith('s1', null)
    expect(p.spaceMember.findMany).not.toHaveBeenCalled()
  })

  it('대표 이메일이 없으면 공고 담당자에게 회신이 간다', async () => {
    p.hiringApplication.findFirst.mockResolvedValue(application())
    p.spaceMember.findMany.mockResolvedValue([author])
    senderIdentity.mockResolvedValue(company({ contactEmail: null }))
    await sendApplicantReceipt('app1')
    const arg = send.mock.calls[0][0]
    expect(arg.replyTo).toEqual(['manager@brand.kr'])
    expect(arg.text).toContain('카페 "오렌지" 채용 담당자에게 전달됩니다')
    // 담당자 개인 주소는 하단 연락처에 싣지 않는다
    expect(arg.html).not.toContain('manager@brand.kr')
  })

  it('작성자가 멤버가 아니면 관리자에게 회신이 간다', async () => {
    p.hiringApplication.findFirst.mockResolvedValue(application())
    p.spaceMember.findMany.mockResolvedValue([
      { userId: 'owner', role: 'OWNER', user: { email: 'owner@brand.kr' } },
      { userId: 'm2', role: 'MEMBER', user: { email: 'member@brand.kr' } },
    ])
    senderIdentity.mockResolvedValue(company({ contactEmail: null }))
    await sendApplicantReceipt('app1')
    expect(send.mock.calls[0][0].replyTo).toEqual(['owner@brand.kr'])
  })

  it('대표 이메일도 담당자도 없으면 Reply-To 없이 보낸다', async () => {
    p.hiringApplication.findFirst.mockResolvedValue(application())
    p.spaceMember.findMany.mockResolvedValue([])
    senderIdentity.mockResolvedValue(company({ contactEmail: null }))
    await sendApplicantReceipt('app1')
    const arg = send.mock.calls[0][0]
    expect('replyTo' in arg).toBe(false)
    expect(arg.text).toContain('채용 공고에 안내된 연락처')
  })

  it('대표 이메일 형식이 잘못되면 담당자로 회신, 하단엔 안 보인다', async () => {
    p.hiringApplication.findFirst.mockResolvedValue(application())
    p.spaceMember.findMany.mockResolvedValue([author])
    senderIdentity.mockResolvedValue(company({ contactEmail: 'a@x.com, b@y.com' }))
    await sendApplicantReceipt('app1')
    const arg = send.mock.calls[0][0]
    expect(arg.replyTo).toEqual(['manager@brand.kr'])
    expect(arg.html).not.toContain('a@x.com')
    expect(arg.text).not.toContain('a@x.com')
  })

  it('앞뒤 공백 있는 대표 이메일은 담당자로 회신, 하단엔 안 보인다', async () => {
    p.hiringApplication.findFirst.mockResolvedValue(application())
    p.spaceMember.findMany.mockResolvedValue([author])
    senderIdentity.mockResolvedValue(company({ contactEmail: ' hr@orange.kr ' }))
    await sendApplicantReceipt('app1')
    const arg = send.mock.calls[0][0]
    expect(arg.replyTo).toEqual(['manager@brand.kr'])
    expect(arg.text).not.toContain('hr@orange.kr')
  })

  it('회사 정보 조회 실패는 throw 하지 않고 주소를 로그에 남기지 않는다', async () => {
    p.hiringApplication.findFirst.mockResolvedValue(application())
    senderIdentity.mockRejectedValue(new Error('hr@orange.kr applicant@example.com'))
    await expect(sendApplicantReceipt('app1')).resolves.toBeUndefined()
    expect(send).not.toHaveBeenCalled()
    const logged = JSON.stringify((console.error as jest.Mock).mock.calls)
    expect(logged).not.toContain('@')
    expect(logged).toContain('identity')
  })

  it('이메일 형식이 아니거나 여러 주소면 보내지 않는다', async () => {
    p.hiringApplication.findFirst.mockResolvedValue(application())
    decrypted.value = 'a@x.com, b@y.com'
    await sendApplicantReceipt('app1')
    decrypted.value = 'applicant@example.com'
    expect(send).not.toHaveBeenCalled()
  })

  it('지원자 이메일이 없으면 보내지 않는다', async () => {
    p.hiringApplication.findFirst.mockResolvedValue(application({ emailEnc: null, emailIv: null }))
    await sendApplicantReceipt('app1')
    expect(send).not.toHaveBeenCalled()
  })

  it('공고 토글이 꺼져 있으면 보내지 않는다', async () => {
    const app = application()
    ;(app.posting as Record<string, unknown>).mailSetting = { applicantReceiptEmail: false }
    p.hiringApplication.findFirst.mockResolvedValue(app)
    await sendApplicantReceipt('app1')
    expect(send).not.toHaveBeenCalled()
  })

  it('발송 실패는 throw 하지 않고 개인정보 없이 로깅한다', async () => {
    p.hiringApplication.findFirst.mockResolvedValue(application())
    send.mockRejectedValueOnce(new Error('resend 500 to applicant@example.com'))
    await expect(sendApplicantReceipt('app1')).resolves.toBeUndefined()
    const logged = JSON.stringify((console.error as jest.Mock).mock.calls)
    expect(logged).not.toContain('applicant@')
    expect(logged).toContain('send')
  })
})

describe('kstPreviousDay', () => {
  it('KST 09시 실행 → 전날 KST 0~24시', () => {
    const r = kstPreviousDay(new Date('2026-11-13T00:00:00Z'))
    expect(r.date).toBe('2026-11-12')
    expect(r.start.toISOString()).toBe('2026-11-11T15:00:00.000Z')
    expect(r.end.toISOString()).toBe('2026-11-12T15:00:00.000Z')
  })
})

describe('buildDigestEmail', () => {
  it('공고별 건수와 링크만 담는다', () => {
    const mail = buildDigestEmail('2026-11-12', [
      { title: 'A 공고', count: 3, url: 'https://app/x?posting=p1' },
      { title: 'B 공고', count: 1, url: 'https://app/x?posting=p2' },
    ])
    expect(mail.subject).toBe('[워크덱 모집 관리] 11월 12일 신규 지원자 4명')
    expect(mail.html).toContain('11월 12일 신규 지원자 4명')
    expect(mail.text.split('\n')[0]).toBe('11월 12일 신규 지원자가 4명 있습니다.')
    expect(mail.text).toContain('A 공고: 3명')
    expect(mail.html).toContain('https://app/x?posting=p1')
  })

  it('공고명은 escape 하고 text 파트에 링크·안내를 남긴다', () => {
    const mail = buildDigestEmail('2026-11-12', [
      { title: '<script>x</script>', count: 2, url: 'https://app/x?posting=p1&a=1' },
    ])
    expect(mail.html).not.toContain('<script>')
    expect(mail.html).toContain('&lt;script&gt;')
    expect(mail.html).toContain('href="https://app/x?posting=p1&amp;a=1"')
    expect(mail.text).toContain('https://app/x?posting=p1&a=1')
    expect(mail.text).toContain('새 지원자 일일 요약 메일')
  })
})

describe('runDailyDigest', () => {
  const now = new Date('2026-11-13T00:00:00Z')

  beforeEach(() => {
    p.hiringApplication.groupBy.mockResolvedValue([
      { postingId: 'p1', _count: { _all: 2 } },
      { postingId: 'p2', _count: { _all: 1 } },
    ])
    p.hiringPosting.findMany.mockResolvedValue([
      { id: 'p1', title: 'A 공고', spaceId: 's1', authorUserId: 'u1' },
      { id: 'p2', title: 'B 공고', spaceId: 's1', authorUserId: 'u1' },
    ])
    p.spaceMember.findMany.mockResolvedValue([author])
    p.hiringDailyDigestLog.create.mockResolvedValue({ id: 'log1' })
    p.hiringDailyDigestLog.delete.mockResolvedValue({})
  })

  it('알림 켠 공고의 전날 지원만 집계해 담당자당 1통', async () => {
    const result = await runDailyDigest(now)
    const where = p.hiringApplication.groupBy.mock.calls[0][0].where
    expect(where.posting).toBe(dailyDigestPostingWhere)
    expect(where.deletedAt).toBeNull()
    expect(where.createdAt.gte.toISOString()).toBe('2026-11-11T15:00:00.000Z')
    expect(send).toHaveBeenCalledTimes(1)
    const arg = send.mock.calls[0][0]
    expect(arg.to).toBe('manager@brand.kr')
    expect(arg.idempotencyKey).toBe('hiring-digest/u1/2026-11-12')
    expect(p.hiringDailyDigestLog.update).toHaveBeenCalled()
    expect(result).toMatchObject({ date: '2026-11-12', sent: 1, skipped: 0, failed: 0 })
  })

  it('전날 새 지원자가 없으면 아무에게도 보내지 않는다', async () => {
    p.hiringApplication.groupBy.mockResolvedValue([])
    const result = await runDailyDigest(now)
    expect(p.hiringPosting.findMany).not.toHaveBeenCalled()
    expect(p.hiringDailyDigestLog.create).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    expect(result).toMatchObject({ recipients: 0, sent: 0 })
  })

  it('새 지원자가 있는 공고의 담당자에게만 보낸다(0명 공고 담당자 제외)', async () => {
    // 집계(groupBy)에는 지원이 있는 공고 p1 만 나온다 — p2(담당자 u2)는 0명
    p.hiringApplication.groupBy.mockResolvedValue([{ postingId: 'p1', _count: { _all: 1 } }])
    p.hiringPosting.findMany.mockResolvedValue([
      { id: 'p1', title: 'A 공고', spaceId: 's1', authorUserId: 'u1' },
    ])
    await runDailyDigest(now)
    expect(p.hiringPosting.findMany.mock.calls[0][0].where).toEqual({ id: { in: ['p1'] } })
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][0].to).toBe('manager@brand.kr')
    expect(send.mock.calls[0][0].text).not.toContain('0명')
  })

  it('이미 발송 기록이 있으면 건너뛴다', async () => {
    p.hiringDailyDigestLog.create.mockRejectedValue({ code: 'P2002' })
    p.hiringDailyDigestLog.updateMany.mockResolvedValue({ count: 0 })
    const result = await runDailyDigest(now)
    expect(send).not.toHaveBeenCalled()
    expect(result).toMatchObject({ sent: 0, skipped: 1 })
  })

  it('30분 넘게 발송 중으로 남은 선점은 다시 가져가 보낸다', async () => {
    p.hiringDailyDigestLog.create.mockRejectedValue({ code: 'P2002' })
    p.hiringDailyDigestLog.updateMany.mockResolvedValue({ count: 1 })
    p.hiringDailyDigestLog.findUnique.mockResolvedValue({ id: 'old' })
    const result = await runDailyDigest(now)
    const where = p.hiringDailyDigestLog.updateMany.mock.calls[0][0].where
    expect(where.sentAt).toBeNull()
    expect(where.createdAt.lt.toISOString()).toBe('2026-11-12T23:30:00.000Z')
    expect(p.hiringDailyDigestLog.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'old' } })
    )
    expect(result).toMatchObject({ sent: 1 })
  })

  it('메일 키가 없어 못 보냈으면 실패로 남기고 기록을 지운다', async () => {
    send.mockResolvedValueOnce(false)
    const result = await runDailyDigest(now)
    expect(p.hiringDailyDigestLog.update).not.toHaveBeenCalled()
    expect(p.hiringDailyDigestLog.delete).toHaveBeenCalled()
    expect(result).toMatchObject({ sent: 0, failed: 1 })
  })

  it('발송 실패 시 기록을 지워 재시도할 수 있게 한다', async () => {
    send.mockRejectedValueOnce(new Error('resend 500'))
    const result = await runDailyDigest(now)
    expect(p.hiringDailyDigestLog.delete).toHaveBeenCalledWith({ where: { id: 'log1' } })
    expect(result).toMatchObject({ sent: 0, failed: 1 })
  })

  it('지원자 개인정보 컬럼을 조회하지 않는다', async () => {
    await runDailyDigest(now)
    const args = JSON.stringify(p.hiringApplication.groupBy.mock.calls)
    expect(args).not.toMatch(/name|phone|email|address|Enc/)
  })
})

describe('queueApplicantReceipt', () => {
  it('요청 범위 밖이라 after 가 실패해도 throw 하지 않는다', async () => {
    const { queueApplicantReceipt } = await import('../mail')
    expect(() => queueApplicantReceipt('app1')).not.toThrow()
  })
})

describe('formatFrom', () => {
  it('제어문자 제거·코드포인트 단위 절단', async () => {
    const { formatFrom } = jest.requireActual('@/lib/email/send')
    expect(formatFrom('A\u0000B\r\nC')).toBe('"A B C" <noreply@workdeck.work>')
    const long = formatFrom('😀'.repeat(100))
    expect(long).toBe(`"${'😀'.repeat(80)}" <noreply@workdeck.work>`)
  })
})
