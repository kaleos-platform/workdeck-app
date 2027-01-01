/** @jest-environment node */
import { inquiryThreadOf, isNotifyEligible, maskEmail, postInquiryNew } from '../notify'

const p = {
  inquiryConversation: { findUnique: jest.fn(), updateMany: jest.fn(), update: jest.fn() },
  slackInstallation: { findUnique: jest.fn() },
  spaceSlackChannel: { findFirst: jest.fn() },
  inquirySettings: { findUnique: jest.fn() },
  inquirySlackTombstone: { upsert: jest.fn() },
}
jest.mock('@/lib/prisma', () => ({
  get prisma() {
    return p
  },
}))
const post = jest.fn()
jest.mock('@/lib/slack/client', () => ({ postMessage: (...a: unknown[]) => post(...a) }))
jest.mock('@/lib/slack/token-crypto', () => ({ decryptBotToken: () => 'tok' }))
const customer = jest.fn()
jest.mock('../pii', () => ({
  decryptInquiryCustomerContext: (...a: unknown[]) => customer(...a),
  decryptInquiryContact: () => ({ name: '김', email: 'kim@gmail.com', phone: null }),
}))

const conv = (over = {}) => ({
  id: 'c1',
  spaceId: 's1',
  status: 'NEEDS_REPLY',
  category: null,
  notifyAttempts: 0,
  notifiedAt: null,
  slackMessageTs: null,
  form: { name: '문의폼' },
  brand: { name: '미닝랩' },
  messages: [{ bodyText: '가'.repeat(1500) + 'TAIL<!channel>', aiMeta: {} }],
  ...over,
})

beforeEach(() => {
  jest.clearAllMocks()
  p.inquiryConversation.updateMany.mockResolvedValue({ count: 1 })
  p.slackInstallation.findUnique.mockResolvedValue({ botToken: 'x', botTokenIv: 'y' })
  p.spaceSlackChannel.findFirst.mockResolvedValue({ channelId: 'C1' })
  post.mockResolvedValue({ ok: true, ts: '1.2', channel: 'C1' })
  p.inquirySettings.findUnique.mockResolvedValue(null)
  customer.mockReturnValue(null)
})

describe('적격성', () => {
  it('스팸·form_hourly_cap 제외, 쿼터 초과는 게시', () => {
    expect(isNotifyEligible({ status: 'SPAM_SUSPECTED' }, {})).toBe(false)
    expect(isNotifyEligible({ status: 'NEEDS_REPLY' }, { aiSkipped: 'form_hourly_cap' })).toBe(
      false
    )
    expect(isNotifyEligible({ status: 'NEEDS_REPLY' }, { aiSkipped: 'quota' })).toBe(true)
    expect(isNotifyEligible({ status: 'NEEDS_REPLY' }, null)).toBe(true)
  })
  it('이메일 마스킹', () => expect(maskEmail('kim@gmail.com')).toBe('k***@gmail.com'))
})

describe('postInquiryNew final:true', () => {
  const send = () => postInquiryNew('c1', { final: true })
  it('원문이 파기된 문의는 게시하지 않는다(재게시 차단)', async () => {
    p.inquiryConversation.findUnique.mockResolvedValue(conv({ rawPurgedAt: new Date() }))
    expect(await send()).toEqual({ ok: false, reason: 'purged' })
    expect(post).not.toHaveBeenCalled()
    expect(p.inquiryConversation.updateMany).not.toHaveBeenCalled()
  })

  it('본문 1,500자까지·이메일 마스킹·좌표 저장', async () => {
    p.inquiryConversation.findUnique.mockResolvedValue(conv())
    expect(await send()).toEqual({ ok: true })
    const body = JSON.stringify(post.mock.calls[0][1].blocks)
    expect(body).not.toContain('TAIL')
    expect(body).toContain('k***@gmail.com')
    expect(body).not.toContain('kim@gmail.com')
    expect(body).toContain('/d/inquiry/c/c1')
    // 좌표 저장은 파기되지 않은 행에만(조건부)
    const save = p.inquiryConversation.updateMany.mock.calls[1][0]
    expect(save.where).toEqual({ id: 'c1', rawPurgedAt: null, slackMessageTs: null })
    expect(save.data).toMatchObject({ slackMessageTs: '1.2', notifiedAt: expect.any(Date) })
    expect(p.inquirySlackTombstone.upsert).not.toHaveBeenCalled()
  })
  it('게시하는 사이 파기됐으면 좌표를 tombstone 에 넣고 purged 로 끝낸다', async () => {
    p.inquiryConversation.findUnique
      .mockResolvedValueOnce(conv())
      .mockResolvedValueOnce({ rawPurgedAt: new Date() })
    p.inquiryConversation.updateMany
      .mockResolvedValueOnce({ count: 1 }) // 시도권
      .mockResolvedValueOnce({ count: 0 }) // 좌표 저장 — 이미 파기됨
    expect(await send()).toEqual({ ok: false, reason: 'purged' })
    expect(p.inquirySlackTombstone.upsert).toHaveBeenCalledWith({
      where: { channelId_ts: { channelId: 'C1', ts: '1.2' } },
      create: { spaceId: 's1', channelId: 'C1', ts: '1.2' },
      update: {},
    })
  })
  it('분류는 key 가 아니라 label, 없으면 미분류', async () => {
    p.inquiryConversation.findUnique.mockResolvedValue(conv({ category: 'sample' }))
    await send()
    expect(JSON.stringify(post.mock.calls[0][1].blocks)).toContain('샘플')
    p.inquiryConversation.findUnique.mockResolvedValue(conv({ category: null }))
    await send()
    expect(JSON.stringify(post.mock.calls[1][1].blocks)).toContain('미분류')
  })
  it('스팸은 게시 안 함', async () => {
    p.inquiryConversation.findUnique.mockResolvedValue(conv({ status: 'SPAM_SUSPECTED' }))
    expect((await send()).ok).toBe(false)
    expect(post).not.toHaveBeenCalled()
  })
  it('시도권을 못 잡으면 게시 안 함', async () => {
    p.inquiryConversation.findUnique.mockResolvedValue(conv())
    p.inquiryConversation.updateMany.mockResolvedValue({ count: 0 })
    expect((await send()).ok).toBe(false)
    expect(post).not.toHaveBeenCalled()
  })
  it('미설치·채널 없음은 reason', async () => {
    p.inquiryConversation.findUnique.mockResolvedValue(conv())
    p.slackInstallation.findUnique.mockResolvedValue(null)
    expect(await send()).toEqual({ ok: false, reason: 'no_installation' })
    p.slackInstallation.findUnique.mockResolvedValue({ botToken: 'x', botTokenIv: 'y' })
    p.spaceSlackChannel.findFirst.mockResolvedValue(null)
    expect(await send()).toEqual({ ok: false, reason: 'no_channel' })
  })
})

const blocksText = () => JSON.stringify(post.mock.calls[0][1].blocks)
const bodyBlock = () => post.mock.calls[0][1].blocks[3].text.text as string

describe('루트 블록', () => {
  const send = () => postInquiryNew('c1', { final: true })

  it('계정·화면 줄은 있을 때만, accountId·uid 는 내보내지 않는다', async () => {
    p.inquiryConversation.findUnique.mockResolvedValue(conv())
    await send()
    expect(blocksText()).not.toContain('*계정*')
    expect(blocksText()).not.toContain('*화면*')
    post.mockClear()
    customer.mockReturnValue({
      account: '워크덱 테스트 (작업 공간: 의식주의)',
      accountId: 'ACCOUNT-ID',
      uid: 'UID-VALUE',
      page: '/d/inquiry',
    })
    await send()
    expect(blocksText()).toContain('워크덱 테스트 (작업 공간: 의식주의)')
    expect(blocksText()).toContain('/d/inquiry')
    expect(blocksText()).not.toContain('ACCOUNT-ID')
    expect(blocksText()).not.toContain('UID-VALUE')
  })

  it('본문·계정명의 이메일·전화번호는 가린다', async () => {
    p.inquiryConversation.findUnique.mockResolvedValue(
      conv({ messages: [{ bodyText: '연락 lee@corp.co 010-1234-5678', aiMeta: {} }] })
    )
    customer.mockReturnValue({ account: 'park@corp.co', page: null })
    await send()
    expect(blocksText()).not.toMatch(/lee@|park@|1234/)
    expect(bodyBlock()).toBe('연락 *** ***')
  })

  it('1,500자 이하는 말줄임 없음, 이스케이프로 늘어나도 3000자 안', async () => {
    p.inquiryConversation.findUnique.mockResolvedValue(
      conv({ messages: [{ bodyText: '가'.repeat(1500), aiMeta: {} }] })
    )
    await send()
    expect(bodyBlock()).toBe('가'.repeat(1500))
    post.mockClear()
    p.inquiryConversation.findUnique.mockResolvedValue(
      conv({ messages: [{ bodyText: '<'.repeat(1500), aiMeta: {} }] })
    )
    await send()
    expect(bodyBlock().length).toBeLessThanOrEqual(3000)
    expect(bodyBlock().endsWith('&lt;…')).toBe(true)
  })
})

describe('루트 상태 규칙', () => {
  it('final:false 는 시도권·notifiedAt 을 건드리지 않고 시도 3회를 써도 게시', async () => {
    p.inquiryConversation.findUnique.mockResolvedValue(conv({ notifyAttempts: 3 }))
    expect(await postInquiryNew('c1', { final: false })).toEqual({ ok: true })
    expect(p.inquiryConversation.updateMany.mock.calls).toEqual([
      [
        {
          where: { id: 'c1', rawPurgedAt: null, slackMessageTs: null },
          data: { slackChannelId: 'C1', slackMessageTs: '1.2' },
        },
      ],
    ])
  })

  it('루트가 이미 있으면 재게시 없음 — final:true 만 notifiedAt 을 채운다', async () => {
    p.inquiryConversation.findUnique.mockResolvedValue(conv({ slackMessageTs: '9.9' }))
    expect((await postInquiryNew('c1', { final: false })).ok).toBe(false)
    expect(p.inquiryConversation.updateMany).not.toHaveBeenCalled()
    expect(await postInquiryNew('c1', { final: true })).toEqual({ ok: true })
    expect(p.inquiryConversation.updateMany).toHaveBeenCalledWith({
      where: { id: 'c1', notifiedAt: null },
      data: { notifiedAt: expect.any(Date) },
    })
    expect(post).not.toHaveBeenCalled()
  })

  it('카드가 이미 알렸으면(notifiedAt) 늦은 루트를 올리지 않는다', async () => {
    p.inquiryConversation.findUnique.mockResolvedValue(conv({ notifiedAt: new Date() }))
    expect((await postInquiryNew('c1', { final: false })).ok).toBe(false)
    expect(post).not.toHaveBeenCalled()
  })

  it('좌표 저장 경합(0건)은 방금 메시지를 tombstone 에 넣는다', async () => {
    p.inquiryConversation.findUnique
      .mockResolvedValueOnce(conv())
      .mockResolvedValueOnce({ rawPurgedAt: null })
    p.inquiryConversation.updateMany.mockResolvedValue({ count: 0 })
    expect(await postInquiryNew('c1', { final: false })).toEqual({
      ok: false,
      reason: 'duplicate',
    })
    expect(p.inquirySlackTombstone.upsert).toHaveBeenCalledTimes(1)
  })
})

describe('inquiryThreadOf', () => {
  const row = { spaceId: 's1', rawPurgedAt: null, slackChannelId: 'C1', slackMessageTs: '1.2' }
  it.each([
    ['정상', row, { channelId: 'C1', ts: '1.2' }],
    ['다른 Space', { ...row, spaceId: 's2' }, null],
    ['파기', { ...row, rawPurgedAt: new Date() }, null],
    ['루트 없음', { ...row, slackMessageTs: null }, null],
    ['대화 없음', null, null],
  ])('%s', async (_n, found, expected) => {
    p.inquiryConversation.findUnique.mockResolvedValue(found)
    expect(await inquiryThreadOf('c1', 's1')).toEqual(expected)
  })
})
