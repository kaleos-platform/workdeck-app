/** @jest-environment node */
import { sendEmail } from '@/lib/email/send'
import { notifyApplicant, notifyEmail, notifyRegisteredApplicant } from '../lead-notify'

jest.mock('server-only', () => ({}))
jest.mock('@/lib/email/send', () => ({ sendEmail: jest.fn(async () => true) }))

it('도입 신청 알림 — 입력값 escape, text 파트, 휴대폰 마스킹', async () => {
  await notifyEmail({
    leadId: 'cabcdefghijklmnopqrstuvwx',
    deck: 'recruiting',
    deckName: '모집 관리',
    name: '<b>홍</b>',
    phone: '01012345678',
    email: 'ceo@brand.kr',
    companyName: '의식주의',
    position: '대표',
    employeeCount: '10~49명',
  })
  const arg = (sendEmail as jest.Mock).mock.calls[0][0]
  expect(arg.html).not.toContain('<b>홍')
  expect(arg.html).toContain('&lt;b&gt;홍')
  expect(arg.text).toContain('이름: <b>홍</b>')
  expect(arg.text).toContain('010-****-5678')
  expect(arg.html).not.toContain('01012345678')
})

const lead = {
  deck: 'recruiting',
  deckName: '모집 관리',
  name: '<b>홍</b>',
  phone: '01012345678',
  email: 'ceo@brand.kr',
  companyName: '의식주의 evil.example 확인',
  position: '대표',
  employeeCount: '10~49명',
}

describe('신청자 접수 확인 메일', () => {
  beforeEach(() => (sendEmail as jest.Mock).mockClear())

  it('공개 업무: 도입 신청 접수 제목·기한 없는 안내·바로 시작 버튼, 신청자에게 회신은 운영 주소로', async () => {
    await notifyApplicant(lead, {
      released: true,
      signupUrl: 'https://app.test/signup?lead=id.signature',
      now: new Date('2026-11-16T03:00:00Z'),
    })
    const arg = (sendEmail as jest.Mock).mock.calls[0][0]
    expect(arg.to).toBe('ceo@brand.kr')
    expect(arg.subject).toContain('모집 관리 도입 신청이 접수됐습니다')
    expect(arg.replyTo).toBe('hello@workdeck.work')
    expect(arg.html).toContain('담당자가 확인한 뒤 이 메일 주소로 이용 방법을 안내드립니다.')
    expect(arg.html).not.toContain('24시간')
    expect(arg.html).toContain('바로 시작하기')
    expect(arg.html).toContain('https://app.test/signup?lead=id.signature')
    expect(arg.html).toContain('신청한 이메일로 가입해 주세요')
    expect(arg.text).not.toContain('24시간')
  })

  it('준비중 업무: 출시 알림 접수 문구, 바로 시작 버튼 없음', async () => {
    await notifyApplicant({ ...lead, deck: 'finance', deckName: '재무 관리' }, { released: false })
    const arg = (sendEmail as jest.Mock).mock.calls[0][0]
    expect(arg.subject).toContain('재무 관리 출시 알림 신청이 접수됐습니다')
    expect(arg.html).toContain('출시되면')
    expect(arg.html).not.toContain('바로 시작하기')
  })

  it('준비중 업무 본문: 링크+운영 중 업무면 가입 안내, 링크 없음·운영 업무 없음은 기존 본문, 공개는 바로 시작', async () => {
    const finance = { ...lead, deck: 'finance', deckName: '재무 관리' }
    const url = 'https://app.test/signup?lead=id.signature'
    const send = async (l: typeof lead, opts: Parameters<typeof notifyApplicant>[1]) => {
      ;(sendEmail as jest.Mock).mockClear()
      await notifyApplicant(l, opts)
      return (sendEmail as jest.Mock).mock.calls[0][0]
    }
    const noInput = (part: string) => {
      for (const bad of ['홍', 'evil.example', '의식주의', '01012345678', 'ceo@brand.kr'])
        expect(part).not.toContain(bad)
    }
    const invite = await send(finance, {
      released: false,
      signupUrl: url,
      runningDecks: ['모집 관리'],
    })
    expect(invite.subject).toContain('재무 관리 출시 알림 신청이 접수됐습니다')
    for (const part of [invite.html, invite.text]) {
      expect(part).toContain(url)
      expect(part).toContain('운영 중인 업무(모집 관리)')
      expect(part).toContain('이용할 수 있게 되면')
      expect(part).toContain('신청한 이 이메일로 가입해 주세요.')
      noInput(part)
    }
    expect(invite.html).toContain('가입하기')
    const multi = await send(finance, {
      released: false,
      signupUrl: url,
      runningDecks: ['모집 관리', '문의 관리'],
    })
    expect(multi.html).toContain('(모집 관리·문의 관리)')
    for (const opts of [
      { released: false, runningDecks: ['모집 관리'] }, // 링크 없음(가입자·조회 실패)
      { released: false, signupUrl: url, runningDecks: [] }, // 운영 중 업무 없음
    ]) {
      const arg = await send(finance, opts)
      for (const part of [arg.html, arg.text]) {
        expect(part).toContain('업무가 출시되면 이 메일 주소로 가장 먼저 알려드립니다.')
        expect(part).not.toContain('운영 중인 업무')
        expect(part).not.toContain(url)
        noInput(part)
      }
      expect(arg.html).not.toContain('가입하기')
    }
    const open = await send(lead, { released: true, signupUrl: url, runningDecks: ['모집 관리'] })
    for (const part of [open.html, open.text]) {
      expect(part).toContain(url)
      expect(part).not.toContain('운영 중인 업무')
      expect(part).not.toContain('이용할 수 있게 되면')
      noInput(part)
    }
    expect(open.html).toContain('바로 시작하기')
  })

  it('가입자 로그인 안내: 제목·본문·로그인 버튼·접수 메일과 같은 멱등 키·입력값 미포함', async () => {
    await notifyRegisteredApplicant(lead, { now: new Date('2026-11-16T03:00:00Z') })
    const arg = (sendEmail as jest.Mock).mock.calls[0][0]
    expect(arg.subject).toContain('모집 관리 도입 신청을 확인했습니다')
    expect(arg.to).toBe('ceo@brand.kr')
    expect(arg.replyTo).toBe('hello@workdeck.work')
    expect(arg.idempotencyKey).toBe('lead-confirm:recruiting:ceo@brand.kr:2026-11-16')
    for (const part of [arg.html, arg.text]) {
      expect(part).toContain('이미 워크덱에 가입돼 있어요')
      expect(part).toContain('로그인하기')
      expect(part).toContain('/login?redirectTo=%2Fmy-deck')
      expect(part).not.toContain('가입하기')
      expect(part).not.toContain('홍')
      expect(part).not.toContain('evil.example')
      expect(part).not.toContain('의식주의')
      expect(part).not.toContain('01012345678')
    }
  })

  it('resend: 만료 링크 재발송을 누른 가입자에게는 가입 링크 대신 로그인 안내(별도 멱등 키)', async () => {
    await notifyRegisteredApplicant(lead, {
      now: new Date('2026-11-16T03:00:00Z'),
      resend: true,
    })
    const arg = (sendEmail as jest.Mock).mock.calls[0][0]
    expect(arg.subject).toContain('워크덱에 이미 가입한 이메일입니다')
    expect(arg.idempotencyKey).toBe('lead-login:ceo@brand.kr:2026-11-16')
    for (const part of [arg.html, arg.text]) {
      expect(part).toContain('새 가입 링크를 요청하셨는데')
      expect(part).toContain('/login?redirectTo=%2Fmy-deck')
      expect(part).not.toContain('가입하기')
      expect(part).not.toContain('signup')
    }
  })

  it('신청자가 입력한 글(이름·회사명·연락처·이메일)은 본문에 한 글자도 넣지 않는다', async () => {
    await notifyApplicant(lead, {
      released: true,
      signupUrl: 'https://app.test/signup?lead=id.signature',
    })
    const arg = (sendEmail as jest.Mock).mock.calls[0][0]
    for (const part of [arg.html, arg.text, arg.subject]) {
      expect(part).not.toContain('홍')
      expect(part).not.toContain('evil.example')
      expect(part).not.toContain('의식주의')
      expect(part).not.toContain('01012345678')
      expect(part).not.toContain('ceo@brand.kr')
    }
  })

  it('같은 주소·업무는 KST 하루 1통 (멱등 키)', async () => {
    await notifyApplicant(lead, {
      released: true,
      signupUrl: 'https://app.test/signup?lead=id.signature',
      now: new Date('2026-11-16T14:59:00Z'),
    })
    await notifyApplicant(lead, {
      released: true,
      signupUrl: 'https://app.test/signup?lead=id.signature',
      now: new Date('2026-11-16T15:01:00Z'),
    })
    const [a, b] = (sendEmail as jest.Mock).mock.calls.map((c) => c[0].idempotencyKey)
    expect(a).toBe('lead-confirm:recruiting:ceo@brand.kr:2026-11-16')
    expect(b).toBe('lead-confirm:recruiting:ceo@brand.kr:2026-11-17')
  })
})

describe('notifySlack 버튼 알림', () => {
  const OLD = { ...process.env }
  const fetchMock = jest.fn()
  beforeEach(() => {
    jest.resetModules()
    fetchMock.mockReset().mockResolvedValue({ ok: true })
    global.fetch = fetchMock as unknown as typeof fetch
    process.env.LEAD_SLACK_WEBHOOK_URL = 'https://hooks.test/w'
    process.env.LEAD_SLACK_CHANNEL_ID = 'CLEAD'
    process.env.VERCEL_ENV = 'production'
  })
  afterAll(() => {
    process.env = OLD
  })

  async function load(opts: { install?: unknown; post?: jest.Mock } = {}) {
    const findUnique = jest
      .fn()
      .mockResolvedValue('install' in opts ? opts.install : { botToken: 'enc', botTokenIv: 'iv' })
    const postMessage = opts.post ?? jest.fn().mockResolvedValue({ ok: true })
    jest.doMock('server-only', () => ({}))
    jest.doMock('@/lib/email/send', () => ({ sendEmail: jest.fn() }))
    jest.doMock('@/lib/prisma', () => ({ prisma: { slackInstallation: { findUnique } } }))
    jest.doMock('@/lib/slack/client', () => ({ postMessage }))
    jest.doMock('@/lib/slack/token-crypto', () => ({ decryptBotToken: () => 'xoxb' }))
    jest.doMock('@/lib/slack/send-notification', () => ({ OPS_SPACE_ID: 'ops' }))
    const mod = await import('../lead-notify')
    return { notifySlack: mod.notifySlack, postMessage, findUnique }
  }
  const input = { ...lead, leadId: 'cabcdefghijklmnopqrstuvwx' }

  it('운영 + 채널 + 설치 → 봇이 버튼 블록으로 발송, 웹훅 없음', async () => {
    const { notifySlack, postMessage, findUnique } = await load()
    await notifySlack(input, { canResend: true })
    expect(findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { spaceId: 'ops' } }))
    const [token, args] = postMessage.mock.calls[0]
    expect(token).toBe('xoxb')
    expect(args.channel).toBe('CLEAD')
    expect(args.blocks[0]).toMatchObject({ block_id: 'lead_info' })
    expect(args.blocks[0].text.text).toContain('&lt;b&gt;홍')
    expect(args.blocks[1]).toMatchObject({ block_id: 'lead_actions' })
    expect(args.blocks[1].elements[0]).toMatchObject({
      action_id: 'lead_invite_send',
      value: input.leadId,
      style: 'primary',
      text: { text: '가입 링크 재발송' },
      confirm: { title: { text: '가입 링크 재발송' }, confirm: { text: '재발송' } },
    })
    expect(args.blocks[1].elements[0].confirm.text.text).toContain('신청 상태는 바뀌지 않습니다')
    expect(JSON.stringify(args.blocks[1])).not.toContain('의식주의')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('준비중 업무 신청 알림은 버튼 없이 웹훅 텍스트로만 보낸다', async () => {
    const { notifySlack, postMessage, findUnique } = await load()
    await notifySlack(input, { canResend: false })
    expect(postMessage).not.toHaveBeenCalled()
    expect(findUnique).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][1].body).not.toContain('lead_invite_send')
  })

  it('채널 env 없음 → 웹훅 폴백', async () => {
    delete process.env.LEAD_SLACK_CHANNEL_ID
    const { notifySlack, postMessage } = await load()
    await notifySlack(input, { canResend: true })
    expect(postMessage).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('운영이 아니면 → 웹훅 폴백', async () => {
    process.env.VERCEL_ENV = 'preview'
    const { notifySlack, postMessage } = await load()
    await notifySlack(input, { canResend: true })
    expect(postMessage).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('봇 실패(ok false·예외)·설치 없음 → 웹훅 폴백', async () => {
    for (const opts of [
      { post: jest.fn().mockResolvedValue({ ok: false }) },
      { post: jest.fn().mockRejectedValue(new Error('x')) },
      { install: null },
    ]) {
      fetchMock.mockClear()
      jest.resetModules()
      const { notifySlack } = await load(opts)
      await notifySlack(input, { canResend: true })
      expect(fetchMock).toHaveBeenCalledTimes(1)
    }
  })
})
