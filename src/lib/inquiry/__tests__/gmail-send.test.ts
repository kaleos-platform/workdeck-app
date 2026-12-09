/** @jest-environment node */
// Gmail 발송 — MIME 조립(헤더 주입·인코딩 왕복), 오류 분류표, 발송 흐름(락·REAUTH 1회·UNKNOWN 구분).
const db = {
  inquiryMessage: { findFirst: jest.fn() },
  inquiryMailbox: { findFirst: jest.fn(), updateMany: jest.fn() },
  $queryRaw: jest.fn(),
  $transaction: jest.fn(),
}
jest.mock('@/lib/prisma', () => ({
  get prisma() {
    return db
  },
}))
jest.mock('@/lib/crypto/field-crypto', () => ({ decryptField: () => 'refresh-token' }))
const clientForSpace = jest.fn()
jest.mock('@/lib/inquiry/gmail-client', () => ({
  gmailClientForSpace: (...a: unknown[]) => clientForSpace(...a),
}))
jest.mock('@/lib/inquiry/pii', () => ({
  decryptInquiryContact: () => ({ name: '홍길동', email: contactEmail.value, phone: null }),
}))
const noteMock = jest.fn().mockResolvedValue({ ok: true })
jest.mock('@/lib/inquiry/notify', () => ({
  postInquiryChannelNote: (...a: unknown[]) => noteMock(...a),
}))
const refreshMock = jest.fn()
jest.mock('@/lib/agent/integrations/google-marketing', () => {
  class GoogleOAuthError extends Error {
    constructor(
      readonly stage: string,
      readonly code: string
    ) {
      super(`${stage}:${code}`)
    }
  }
  return { GoogleOAuthError, refreshGoogleAccessToken: (...a: unknown[]) => refreshMock(...a) }
})

const contactEmail = { value: 'customer@example.com' as string | null }

import {
  InquirySendPreRequestError,
  buildGmailRaw,
  classifyGmailSendError,
  checkSendAsAddress,
  encodeWords,
  fetchGmailSignature,
  sendInquiryReply,
} from '../gmail-send'
import { GoogleOAuthError } from '@/lib/agent/integrations/google-marketing'

// ── MIME ─────────────────────────────────────────────────────────────

const decodeRaw = (raw: string) => Buffer.from(raw, 'base64url').toString('utf8')
const headerBlock = (msg: string) => msg.split('\r\n\r\n')[0]
const unfold = (h: string) => h.replace(/\r\n /g, ' ')
// encoded-word 들을 평문으로 되돌린다(왕복 검사용)
const decodeWords = (v: string) =>
  v
    .split(/\s+/)
    .map((w) => Buffer.from(w.replace(/^=\?UTF-8\?B\?/, '').replace(/\?=$/, ''), 'base64'))
    .map((b) => b.toString('utf8'))
    .join('')

const build = (over: Partial<Parameters<typeof buildGmailRaw>[0]> = {}) =>
  decodeRaw(
    buildGmailRaw({
      fromName: '미닝랩',
      fromAddress: 'cs@meaninglab.kr',
      to: 'customer@example.com',
      subject: '[미닝랩] 문의하신 내용에 답변드립니다',
      bodyText: '안녕하세요.\n답변드립니다.',
      ...over,
    })
  )

describe('MIME 조립', () => {
  it('표시 이름·제목은 encoded-word 로, 본문은 base64 76자 줄바꿈', () => {
    const msg = build({ bodyText: '가'.repeat(500) })
    const [headers, body] = msg.split('\r\n\r\n')
    const h = unfold(headers)
    expect(h).toMatch(/^From: =\?UTF-8\?B\?[A-Za-z0-9+/=?]+ <cs@meaninglab\.kr>/m)
    expect(h).toContain('To: customer@example.com')
    expect(h).toContain('MIME-Version: 1.0')
    expect(h).toContain('Content-Type: text/plain; charset=UTF-8')
    expect(h).toContain('Content-Transfer-Encoding: base64')
    const lines = body.trimEnd().split('\r\n')
    expect(lines.every((l) => l.length <= 76)).toBe(true)
    expect(lines.length).toBeGreaterThan(1)
  })

  it('왕복 — 이름·제목·본문이 그대로 복원된다(한글·이모지·긴 이름)', () => {
    const name = '미닝랩 고객지원팀 😀 아주 긴 이름 '.repeat(5).trim()
    const subject = `[${name}] 문의하신 내용에 답변드립니다`
    const msg = build({ fromName: name, subject, bodyText: '줄1\n줄2\r\n줄3' })
    const h = unfold(headerBlock(msg))
    const from = h.match(/^From: (.*) <cs@meaninglab\.kr>$/m)![1]
    expect(decodeWords(from)).toBe(name)
    expect(decodeWords(h.match(/^Subject: (.*)$/m)![1])).toBe(subject)
    const body = Buffer.from(msg.split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString()
    expect(body).toBe('줄1\r\n줄2\r\n줄3')
  })

  it('encoded-word 한 단어는 75자 이내이고 문자 중간을 자르지 않는다', () => {
    const enc = encodeWords('😀'.repeat(60) + '가나다라마바사')
    for (const w of enc.split('\r\n ')) expect(w.length).toBeLessThanOrEqual(75)
    expect(decodeWords(enc.replace(/\r\n /g, ' '))).toBe('😀'.repeat(60) + '가나다라마바사')
  })

  const hostile = [
    '"Evil" <evil@x.com>, other@x.com',
    'a\\b"c,d;e',
    '홍길동\r\nBcc: attacker@x.com',
    'x\nSubject: injected',
    '\u0000\u001f이름\u007f',
    'name <a@b.com>',
  ]
  it.each(hostile)('표시 이름 %j — 헤더가 늘지 않고 From 주소는 하나', (name) => {
    const msg = build({ fromName: name })
    const hdr = headerBlock(msg)
    // 접힘(CRLF+공백)을 풀면 정확히 6개 헤더만 있어야 한다
    const unfolded = unfold(hdr).split('\r\n')
    expect(unfolded.map((l) => l.split(':')[0])).toEqual([
      'From',
      'To',
      'Subject',
      'MIME-Version',
      'Content-Type',
      'Content-Transfer-Encoding',
    ])
    const from = unfolded[0]
    expect(from.match(/<[^>]*>/g)).toEqual(['<cs@meaninglab.kr>'])
    // 이름 부분은 encoded-word 만 — 따옴표·쉼표 같은 원문이 그대로 나오지 않는다
    expect(from.replace(/^From: /, '').replace(/ <cs@meaninglab\.kr>$/, '')).toMatch(
      /^(=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?= ?)+$/
    )
  })

  it('제목의 CR·LF·제어문자도 헤더를 늘리지 못한다', () => {
    const msg = build({ subject: '제목\r\nBcc: attacker@x.com' })
    expect(unfold(headerBlock(msg)).split('\r\n')).toHaveLength(6)
    expect(headerBlock(msg)).not.toContain('Bcc')
  })

  it.each([
    'a@b.com, c@d.com',
    '"x y"@b.com',
    'a@b.com\r\nBcc: x@y.com',
    'name <a@b.com>',
    'a b@c.com',
    'no-at-sign',
    '',
  ])('수신자 %j 는 PreRequest', (to) => {
    expect(() =>
      buildGmailRaw({
        fromName: null,
        fromAddress: 'cs@meaninglab.kr',
        to,
        subject: 's',
        bodyText: 'b',
      })
    ).toThrow(InquirySendPreRequestError)
  })

  it('표시 이름이 없으면 주소만', () => {
    expect(unfold(headerBlock(build({ fromName: null }))).split('\r\n')[0]).toBe(
      'From: <cs@meaninglab.kr>'
    )
  })
})

describe('multipart/alternative', () => {
  const html = '<html><body><p>안녕하세요 &lt;b&gt; 😀</p></body></html>'
  const text = '안녕하세요\n두 번째 줄'
  const multi = () => build({ bodyText: text, html })
  const partsOf = (msg: string) => {
    const boundary = msg.match(/boundary="([^"]+)"/)![1]
    const body = msg.split('\r\n\r\n').slice(1).join('\r\n\r\n')
    const chunks = body.split(`--${boundary}`).slice(1)
    expect(chunks[chunks.length - 1]).toBe('--\r\n') // 종결 경계
    return { boundary, parts: chunks.slice(0, -1) }
  }
  const decodePart = (chunk: string) => {
    const [head, ...rest] = chunk.replace(/^\r\n/, '').split('\r\n\r\n')
    return {
      head,
      body: Buffer.from(rest.join('\r\n\r\n').replace(/\r\n/g, ''), 'base64').toString('utf8'),
    }
  }

  it('헤더는 multipart/alternative 이고 text 파트가 먼저, html 파트가 나중이다', () => {
    const msg = multi()
    const h = unfold(headerBlock(msg)).split('\r\n')
    expect(h.map((l) => l.split(':')[0])).toEqual([
      'From',
      'To',
      'Subject',
      'MIME-Version',
      'Content-Type',
    ])
    expect(h[4]).toMatch(/^Content-Type: multipart\/alternative; boundary="wd_[0-9a-f]{32}"$/)
    const { parts } = partsOf(msg)
    expect(parts).toHaveLength(2)
    expect(decodePart(parts[0]).head).toBe(
      'Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64'
    )
    expect(decodePart(parts[1]).head).toBe(
      'Content-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64'
    )
  })

  it('두 파트를 base64 로 되돌리면 원문(CRLF 정규화)과 같다', () => {
    const { parts } = partsOf(multi())
    expect(decodePart(parts[0]).body).toBe('안녕하세요\r\n두 번째 줄')
    expect(decodePart(parts[1]).body).toBe(html)
  })

  it('경계 문자열은 본문에 나타나지 않고 메일마다 다르다', () => {
    const a = multi()
    const b = multi()
    expect(a.match(/boundary="([^"]+)"/)![1]).not.toBe(b.match(/boundary="([^"]+)"/)![1])
    const { boundary, parts } = partsOf(a)
    for (const p of parts) expect(decodePart(p).body).not.toContain(boundary)
  })

  it('html 이 없으면 기존 단일 text/plain 형식 그대로', () => {
    const msg = build()
    expect(msg).toContain('Content-Type: text/plain; charset=UTF-8')
    expect(msg).not.toContain('multipart')
  })
})

// ── 오류 분류 ────────────────────────────────────────────────────────

const err403 = (reason: string) => ({ error: { errors: [{ reason }] } })

describe('classifyGmailSendError', () => {
  const cases: [string, number | null, unknown, string, boolean][] = [
    ['2xx 접수', 200, { id: 'x' }, 'ACCEPTED', false],
    ['400', 400, { error: { message: 'bad' } }, 'PRE_REQUEST', false],
    ['401 → 재인증', 401, null, 'PRE_REQUEST', true],
    ['403 authError → 재인증', 403, err403('authError'), 'PRE_REQUEST', true],
    [
      '403 insufficientPermissions → 재인증',
      403,
      err403('insufficientPermissions'),
      'PRE_REQUEST',
      true,
    ],
    [
      '403 ACCESS_TOKEN_SCOPE_INSUFFICIENT(details) → 재인증',
      403,
      { error: { details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }] } },
      'PRE_REQUEST',
      true,
    ],
    ['403 rateLimitExceeded → 상태 유지', 403, err403('rateLimitExceeded'), 'PRE_REQUEST', false],
    ['403 userRateLimitExceeded', 403, err403('userRateLimitExceeded'), 'PRE_REQUEST', false],
    ['403 dailyLimitExceeded', 403, err403('dailyLimitExceeded'), 'PRE_REQUEST', false],
    ['403 domainPolicy', 403, err403('domainPolicy'), 'PRE_REQUEST', false],
    ['429', 429, null, 'PRE_REQUEST', false],
    ['500', 500, null, 'UNKNOWN', false],
    ['503', 503, null, 'UNKNOWN', false],
    ['타임아웃·네트워크', null, null, 'UNKNOWN', false],
  ]
  it.each(cases)('%s', (_n, status, body, outcome, reauth) => {
    expect(classifyGmailSendError(status, body)).toMatchObject({ outcome, reauth })
  })

  it('lastError 사유는 코드 문자열만 — 임의 문구는 unknown 계열로 낮춘다', () => {
    const r = classifyGmailSendError(403, err403('개인정보가 든 긴 문구 kim@x.com'))
    expect(r.reason).toBe('forbidden')
    expect(classifyGmailSendError(403, err403('domainPolicy')).reason).toBe('domainPolicy')
    // 400·401·403·429 밖의 4xx 는 접수 여부를 알 수 없어 결과 불명
    expect(classifyGmailSendError(408, null).outcome).toBe('UNKNOWN')
    expect(classifyGmailSendError(409, null).outcome).toBe('UNKNOWN')
  })
})

// ── 발송 흐름 ────────────────────────────────────────────────────────

const mailboxRow = (over: Record<string, unknown> = {}) => ({
  id: 'mb1',
  emailAddress: 'cs@meaninglab.kr',
  sendAsAddress: null,
  status: 'ACTIVE',
  lastError: null,
  updatedAt: new Date('2026-11-30T00:00:00Z'),
  refreshTokenEnc: 'e',
  refreshTokenIv: 'i',
  issuedClientId: 'cid',
  ...over,
})
const input = {
  spaceId: 'sp1',
  conversationId: 'c1',
  messageId: 'm1',
  actionId: 'a1',
  mailboxId: 'mb1' as string | null,
}
const fetchMock = jest.fn()
const jsonRes = (status: number, body: unknown) =>
  ({ status, ok: status < 300, json: async () => body }) as unknown as Response

beforeEach(() => {
  jest.clearAllMocks()
  clientForSpace.mockResolvedValue({ clientId: 'cid', clientSecret: 'csecret' })
  contactEmail.value = 'customer@example.com'
  db.inquiryMessage.findFirst.mockResolvedValue({
    bodyText: '답변 본문',
    conversation: { rawPurgedAt: null, brand: { name: '미닝랩' } },
  })
  db.inquiryMailbox.findFirst.mockResolvedValue(mailboxRow())
  db.inquiryMailbox.updateMany.mockResolvedValue({ count: 1 })
  db.$queryRaw.mockResolvedValue([{}])
  db.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(db))
  refreshMock.mockResolvedValue('access-token')
  fetchMock.mockResolvedValue(jsonRes(200, { id: 'gmail-1' }))
  global.fetch = fetchMock as unknown as typeof fetch
})

describe('sendInquiryReply — 메일 틀', () => {
  const mail = {
    identity: {
      name: '워크덱',
      logoUrl: null,
      accentColor: '#2563eb',
      contactEmail: 'cs@workdeck.work',
      contactPhone: null,
      homepageUrl: null,
      address: null,
      businessNumber: null,
      links: [],
    },
    footerNote: '평일 운영',
    show: { logo: true, contact: true, links: true },
  }
  const sentRaw = () =>
    Buffer.from(JSON.parse(fetchMock.mock.calls[0][1].body).raw, 'base64url').toString('utf8')

  it('mail 이 있으면 multipart 로 보내고 From 이름·제목은 mail.identity.name', async () => {
    await sendInquiryReply({ ...input, mail })
    const msg = sentRaw()
    expect(msg).toContain('multipart/alternative')
    expect(msg).toContain('text/html')
    expect(decodeWords(unfold(headerBlock(msg)).match(/^From: (.*) </m)![1])).toBe('워크덱')
    expect(decodeWords(unfold(headerBlock(msg)).match(/^Subject: (.*)$/m)![1])).toBe(
      '[워크덱] 문의하신 내용에 답변드립니다'
    )
  })

  it('mail 이 없으면(구버전 승인) 텍스트 단일 파트·브랜드 이름 그대로', async () => {
    await sendInquiryReply(input)
    const msg = sentRaw()
    expect(msg).toContain('Content-Type: text/plain')
    expect(msg).not.toContain('multipart')
    expect(decodeWords(unfold(headerBlock(msg)).match(/^From: (.*) </m)![1])).toBe('미닝랩')
  })

  it('렌더링이 실패하면 요청 전 실패 — Gmail·트랜잭션 호출 없음', async () => {
    const bad = { ...mail, identity: { ...mail.identity, links: null } } as unknown as typeof mail
    await expect(sendInquiryReply({ ...input, mail: bad })).rejects.toThrow(
      InquirySendPreRequestError
    )
    expect(fetchMock).not.toHaveBeenCalled()
    expect(db.$transaction).not.toHaveBeenCalled()
  })
})

describe('sendInquiryReply', () => {
  it('성공 — shared 락 안에서 메일함을 다시 읽고 토큰 갱신 → 발송, 접수 id 반환', async () => {
    await expect(sendInquiryReply(input)).resolves.toEqual({ sentMessageId: 'gmail-1' })
    expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      timeout: 30_000,
      maxWait: 10_000,
    })
    const sql = (db.$queryRaw.mock.calls[0][0] as string[]).join('?')
    expect(sql).toContain('pg_advisory_xact_lock_shared')
    expect(db.$queryRaw.mock.calls[0][1]).toBe('inquiry-mailbox:mb1')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [, init] = fetchMock.mock.calls[0]
    expect(init.headers.Authorization).toBe('Bearer access-token')
    expect(JSON.parse(init.body).raw).toEqual(expect.any(String))
  })

  it('발신 주소(sendAsAddress)가 있으면 From 으로 쓰고, 없으면 연결 계정 주소', async () => {
    const fromOf = () =>
      decodeRaw(JSON.parse(fetchMock.mock.calls.at(-1)![1].body).raw).match(/^From: .*$/m)![0]
    db.inquiryMailbox.findFirst.mockResolvedValue(
      mailboxRow({ sendAsAddress: 'support@workdeck.work' })
    )
    await sendInquiryReply(input)
    expect(fromOf()).toMatch(/<support@workdeck\.work>$/)
    db.inquiryMailbox.findFirst.mockResolvedValue(mailboxRow())
    await sendInquiryReply(input)
    expect(fromOf()).toMatch(/<cs@meaninglab\.kr>$/)
  })

  it('브랜드 없는(공통) 문의는 작업 공간 이름을 보낸 사람 이름·제목에 쓴다', async () => {
    db.inquiryMessage.findFirst.mockResolvedValue({
      bodyText: '답변 본문',
      conversation: { rawPurgedAt: null, brand: null, space: { name: '워크덱' } },
    })
    await sendInquiryReply(input)
    const raw = decodeRaw(JSON.parse(fetchMock.mock.calls.at(-1)![1].body).raw)
    const from = raw.match(/^From: (.*) <cs@meaninglab\.kr>$/m)![1]
    const b64 = from.match(/^=\?UTF-8\?B\?(.+)\?=$/)![1]
    expect(Buffer.from(b64, 'base64').toString('utf8')).toBe('워크덱')
  })

  it('메일함 없음(삭제됨) → PreRequest, 대체 메일함 조회 없음·발송 없음', async () => {
    db.inquiryMailbox.findFirst.mockResolvedValue(null)
    await expect(sendInquiryReply(input)).rejects.toBeInstanceOf(InquirySendPreRequestError)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(db.inquiryMailbox.findFirst).toHaveBeenCalledTimes(1)
    expect(db.inquiryMailbox.findFirst.mock.calls[0][0].where).toEqual({
      id: 'mb1',
      spaceId: 'sp1',
    })
  })

  it('mailboxId null·REAUTH_REQUIRED·env 없음·수신자 없음 → PreRequest', async () => {
    await expect(sendInquiryReply({ ...input, mailboxId: null })).rejects.toBeInstanceOf(
      InquirySendPreRequestError
    )
    db.inquiryMailbox.findFirst.mockResolvedValue(mailboxRow({ status: 'REAUTH_REQUIRED' }))
    await expect(sendInquiryReply(input)).rejects.toBeInstanceOf(InquirySendPreRequestError)
    contactEmail.value = null
    await expect(sendInquiryReply(input)).rejects.toBeInstanceOf(InquirySendPreRequestError)
    contactEmail.value = 'customer@example.com'
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('Space 에 Google 연동 정보가 없으면 PreRequest(발송·토큰 갱신 없음)', async () => {
    clientForSpace.mockResolvedValue(null)
    await expect(sendInquiryReply(input)).rejects.toBeInstanceOf(InquirySendPreRequestError)
    expect(refreshMock).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('issuedClientId 가 현재 Space clientId 와 다르면 발송·갱신 없이 PreRequest + REAUTH 조건부 전환(client_changed)', async () => {
    db.inquiryMailbox.findFirst.mockResolvedValue(mailboxRow({ issuedClientId: 'old-client' }))
    await expect(sendInquiryReply(input)).rejects.toBeInstanceOf(InquirySendPreRequestError)
    expect(refreshMock).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(db.inquiryMailbox.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'mb1',
        status: 'ACTIVE',
        updatedAt: new Date('2026-11-30T00:00:00Z'),
      },
      data: { status: 'REAUTH_REQUIRED', lastError: 'client_changed' },
    })
    expect(noteMock).toHaveBeenCalledTimes(1)
  })

  it('issuedClientId 가 null(발급 정보 없음)인 옛 행도 차단한다', async () => {
    db.inquiryMailbox.findFirst.mockResolvedValue(mailboxRow({ issuedClientId: null }))
    await expect(sendInquiryReply(input)).rejects.toBeInstanceOf(InquirySendPreRequestError)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(['invalid_client', 'unauthorized_client'])(
    '토큰 갱신 %s → 메일함 상태 유지(REAUTH 전환 없음)·lastError invalid_client·안내 문구',
    async (code) => {
      refreshMock.mockRejectedValueOnce(new GoogleOAuthError('토큰 갱신', code))
      await expect(sendInquiryReply(input)).rejects.toThrow(
        'Google 연동 정보(Client ID·Secret)를 확인해 주세요'
      )
      expect(db.inquiryMailbox.updateMany).toHaveBeenCalledTimes(1)
      expect(db.inquiryMailbox.updateMany).toHaveBeenCalledWith({
        where: { id: 'mb1' },
        data: { lastError: 'invalid_client' },
      })
      expect(noteMock).not.toHaveBeenCalled()
      expect(fetchMock).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['5xx', () => fetchMock.mockResolvedValue(jsonRes(503, null))],
    ['타임아웃', () => fetchMock.mockRejectedValue(new DOMException('t', 'TimeoutError'))],
    ['네트워크', () => fetchMock.mockRejectedValue(new TypeError('fetch failed'))],
    ['응답 해석 실패(2xx 인데 id 없음)', () => fetchMock.mockResolvedValue(jsonRes(200, {}))],
  ])('%s → 일반 Error(UNKNOWN), PreRequest 아님·메일함 상태 불변', async (_n, arrange) => {
    arrange()
    const e = await sendInquiryReply(input).catch((x) => x)
    expect(e).toBeInstanceOf(Error)
    expect(e).not.toBeInstanceOf(InquirySendPreRequestError)
    expect(db.inquiryMailbox.updateMany).not.toHaveBeenCalled()
  })

  it('Gmail 요청 시작 전 DB 오류는 PreRequest, 시작 뒤 오류는 그대로(UNKNOWN)', async () => {
    db.$transaction.mockRejectedValueOnce(new Error('max clients'))
    await expect(sendInquiryReply(input)).rejects.toBeInstanceOf(InquirySendPreRequestError)
    db.$transaction.mockImplementationOnce(async (fn: (tx: unknown) => unknown) => {
      await fn(db)
      throw new Error('commit failed')
    })
    const e = await sendInquiryReply(input).catch((x) => x)
    expect(e).not.toBeInstanceOf(InquirySendPreRequestError)
  })

  it('준비(락·토큰 갱신)가 오래 걸려 남은 시간이 부족하면 Gmail 요청 없이 PreRequest', async () => {
    const now = jest.spyOn(Date, 'now')
    let t = 1_000_000
    now.mockImplementation(() => t)
    refreshMock.mockImplementationOnce(async () => {
      t += 20_000 // 토큰 갱신이 20초 걸림
      return 'access-token'
    })
    await expect(sendInquiryReply(input)).rejects.toBeInstanceOf(InquirySendPreRequestError)
    expect(fetchMock).not.toHaveBeenCalled()
    now.mockRestore()
  })

  it('트랜잭션이 이미 닫혔으면(생존 확인 쿼리 실패) Gmail 요청 없이 PreRequest', async () => {
    db.$queryRaw
      .mockResolvedValueOnce([{}]) // 메일함 락
      .mockRejectedValueOnce(new Error('Transaction already closed'))
    await expect(sendInquiryReply(input)).rejects.toBeInstanceOf(InquirySendPreRequestError)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('4xx → PreRequest(사람 문구), 한도류 403 은 상태 유지 + lastError 사유 코드만', async () => {
    fetchMock.mockResolvedValue(jsonRes(403, err403('rateLimitExceeded')))
    await expect(sendInquiryReply(input)).rejects.toBeInstanceOf(InquirySendPreRequestError)
    expect(db.inquiryMailbox.updateMany).toHaveBeenCalledWith({
      where: { id: 'mb1' },
      data: { lastError: 'rateLimitExceeded' },
    })
    expect(noteMock).not.toHaveBeenCalled()
  })

  it('401 → REAUTH 조건부 전환 1회(status ACTIVE·updatedAt 일치)·Slack 1회', async () => {
    fetchMock.mockResolvedValue(jsonRes(401, null))
    await expect(sendInquiryReply(input)).rejects.toBeInstanceOf(InquirySendPreRequestError)
    expect(db.inquiryMailbox.updateMany).toHaveBeenCalledWith({
      where: { id: 'mb1', status: 'ACTIVE', updatedAt: new Date('2026-11-30T00:00:00Z') },
      data: { status: 'REAUTH_REQUIRED', lastError: 'unauthorized' },
    })
    expect(noteMock).toHaveBeenCalledTimes(1)
    expect(noteMock).toHaveBeenCalledWith('sp1', 'Gmail 다시 연결 필요 — cs@meaninglab.kr')
  })

  it('401 뒤 상태 기록이 DB 오류여도 UNKNOWN 이 아니라 PreRequest(발송 안 됨 확정)', async () => {
    fetchMock.mockResolvedValue(jsonRes(401, null))
    db.inquiryMailbox.updateMany.mockRejectedValueOnce(new Error('db down'))
    await expect(sendInquiryReply(input)).rejects.toBeInstanceOf(InquirySendPreRequestError)
    expect(noteMock).not.toHaveBeenCalled()
  })

  it('동시에 두 번 401 이어도 전환에 진 쪽(count 0)은 Slack 을 보내지 않는다', async () => {
    fetchMock.mockResolvedValue(jsonRes(401, null))
    db.inquiryMailbox.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 })
    await sendInquiryReply(input).catch(() => undefined)
    await sendInquiryReply(input).catch(() => undefined)
    expect(noteMock).toHaveBeenCalledTimes(1)
  })

  it('토큰 갱신 invalid_grant → REAUTH 전환, 그 밖의 갱신 실패는 PreRequest 만(상태 유지·사유만)', async () => {
    refreshMock.mockRejectedValueOnce(new GoogleOAuthError('토큰 갱신', 'invalid_grant'))
    await expect(sendInquiryReply(input)).rejects.toBeInstanceOf(InquirySendPreRequestError)
    expect(db.inquiryMailbox.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'REAUTH_REQUIRED', lastError: 'invalid_grant' } })
    )
    expect(noteMock).toHaveBeenCalledTimes(1)

    db.inquiryMailbox.updateMany.mockClear()
    refreshMock.mockRejectedValueOnce(new GoogleOAuthError('토큰 갱신', 'network'))
    await expect(sendInquiryReply(input)).rejects.toBeInstanceOf(InquirySendPreRequestError)
    expect(db.inquiryMailbox.updateMany).toHaveBeenCalledWith({
      where: { id: 'mb1' },
      data: { lastError: 'network' },
    })
    expect(noteMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('성공 시 남아 있던 lastError 를 지운다', async () => {
    db.inquiryMailbox.findFirst.mockResolvedValue(mailboxRow({ lastError: 'rateLimitExceeded' }))
    await sendInquiryReply(input)
    expect(db.inquiryMailbox.updateMany).toHaveBeenCalledWith({
      where: { id: 'mb1', status: 'ACTIVE' },
      data: { lastError: null },
    })
  })
})

// ── 발신 주소(send-as) 확인 ──────────────────────────────────────────

describe('checkSendAsAddress', () => {
  const mb = { refreshTokenEnc: 'e', refreshTokenIv: 'i', issuedClientId: 'cid' }
  const list = (sendAs: unknown[]) => fetchMock.mockResolvedValue(jsonRes(200, { sendAs }))

  it('인증된(accepted) 별칭 → ok, 대소문자 무시·Bearer 토큰 사용', async () => {
    list([{ sendAsEmail: 'Support@Workdeck.work', verificationStatus: 'accepted' }])
    await expect(checkSendAsAddress('sp1', mb, 'support@workdeck.work')).resolves.toBe('ok')
    expect(fetchMock.mock.calls[0][0]).toContain('/settings/sendAs')
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer access-token')
  })
  it('기본 주소(isPrimary)는 ok', async () => {
    list([{ sendAsEmail: 'cs@meaninglab.kr', isPrimary: true }])
    await expect(checkSendAsAddress('sp1', mb, 'cs@meaninglab.kr')).resolves.toBe('ok')
  })
  it('인증 대기(pending)·목록에 없음 → not_found', async () => {
    list([{ sendAsEmail: 'support@workdeck.work', verificationStatus: 'pending' }])
    await expect(checkSendAsAddress('sp1', mb, 'support@workdeck.work')).resolves.toBe('not_found')
    list([])
    await expect(checkSendAsAddress('sp1', mb, 'support@workdeck.work')).resolves.toBe('not_found')
  })
  it('403 → reconnect, 발급 클라이언트 불일치 → reconnect(요청 없음), 5xx·네트워크 → error', async () => {
    fetchMock.mockResolvedValue(jsonRes(403, {}))
    await expect(checkSendAsAddress('sp1', mb, 'a@b.co')).resolves.toBe('reconnect')
    fetchMock.mockClear()
    await expect(
      checkSendAsAddress('sp1', { ...mb, issuedClientId: 'old' }, 'a@b.co')
    ).resolves.toBe('reconnect')
    expect(fetchMock).not.toHaveBeenCalled()
    fetchMock.mockResolvedValue(jsonRes(500, {}))
    await expect(checkSendAsAddress('sp1', mb, 'a@b.co')).resolves.toBe('error')
    fetchMock.mockRejectedValue(new Error('net'))
    await expect(checkSendAsAddress('sp1', mb, 'a@b.co')).resolves.toBe('error')
  })
  it('토큰 갱신 invalid_grant → reconnect', async () => {
    refreshMock.mockRejectedValue(new GoogleOAuthError('토큰 갱신', 'invalid_grant' as never))
    await expect(checkSendAsAddress('sp1', mb, 'a@b.co')).resolves.toBe('reconnect')
  })
})

describe('fetchGmailSignature', () => {
  const mb = { refreshTokenEnc: 'e', refreshTokenIv: 'i', issuedClientId: 'cid' }
  it('주소가 같은 항목의 서명 HTML 을 돌려준다(대소문자 무시)', async () => {
    fetchMock.mockResolvedValue(
      jsonRes(200, {
        sendAs: [
          { sendAsEmail: 'other@x.kr', signature: '<b>다른</b>' },
          { sendAsEmail: 'CS@Meaninglab.kr', signature: '<div>미닝랩 드림</div>' },
        ],
      })
    )
    await expect(fetchGmailSignature('sp1', mb, 'cs@meaninglab.kr')).resolves.toEqual({
      status: 'ok',
      html: '<div>미닝랩 드림</div>',
    })
  })
  it('서명이 비었거나 주소가 없으면 no_signature, 403 은 reconnect, 5xx 는 error', async () => {
    fetchMock.mockResolvedValue(
      jsonRes(200, { sendAs: [{ sendAsEmail: 'cs@meaninglab.kr', signature: '  ' }] })
    )
    await expect(fetchGmailSignature('sp1', mb, 'cs@meaninglab.kr')).resolves.toEqual({
      status: 'no_signature',
    })
    fetchMock.mockResolvedValue(jsonRes(200, { sendAs: [] }))
    await expect(fetchGmailSignature('sp1', mb, 'cs@meaninglab.kr')).resolves.toEqual({
      status: 'no_signature',
    })
    fetchMock.mockResolvedValue(jsonRes(403, {}))
    await expect(fetchGmailSignature('sp1', mb, 'cs@meaninglab.kr')).resolves.toEqual({
      status: 'reconnect',
    })
    fetchMock.mockResolvedValue(jsonRes(500, {}))
    await expect(fetchGmailSignature('sp1', mb, 'cs@meaninglab.kr')).resolves.toEqual({
      status: 'error',
    })
  })
})
