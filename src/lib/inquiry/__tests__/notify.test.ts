/** @jest-environment node */
import { isNotifyEligible, maskEmail, postInquiryNoDraft } from '../notify'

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
jest.mock('../pii', () => ({
  decryptInquiryContact: () => ({ name: '김', email: 'kim@gmail.com', phone: null }),
}))

const conv = (over = {}) => ({
  id: 'c1',
  spaceId: 's1',
  status: 'NEEDS_REPLY',
  source: 'home',
  category: null,
  notifyAttempts: 0,
  notifiedAt: null,
  slackMessageTs: null,
  form: { name: '문의폼' },
  brand: { name: '미닝랩' },
  messages: [{ bodyText: 'a'.repeat(300) + 'TAIL<!channel>', aiMeta: {} }],
  ...over,
})

beforeEach(() => {
  jest.clearAllMocks()
  p.inquiryConversation.updateMany.mockResolvedValue({ count: 1 })
  p.slackInstallation.findUnique.mockResolvedValue({ botToken: 'x', botTokenIv: 'y' })
  p.spaceSlackChannel.findFirst.mockResolvedValue({ channelId: 'C1' })
  post.mockResolvedValue({ ok: true, ts: '1.2', channel: 'C1' })
  p.inquirySettings.findUnique.mockResolvedValue(null)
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

describe('postInquiryNoDraft', () => {
  it('원문이 파기된 문의는 게시하지 않는다(재게시 차단)', async () => {
    p.inquiryConversation.findUnique.mockResolvedValue(conv({ rawPurgedAt: new Date() }))
    expect(await postInquiryNoDraft('c1')).toEqual({ ok: false, reason: 'purged' })
    expect(post).not.toHaveBeenCalled()
    expect(p.inquiryConversation.updateMany).not.toHaveBeenCalled()
  })

  it('본문 300자까지·이메일 마스킹·좌표 저장', async () => {
    p.inquiryConversation.findUnique.mockResolvedValue(conv())
    expect(await postInquiryNoDraft('c1')).toEqual({ ok: true })
    const body = JSON.stringify(post.mock.calls[0][1].blocks)
    expect(body).not.toContain('TAIL')
    expect(body).toContain('k***@gmail.com')
    expect(body).not.toContain('kim@gmail.com')
    expect(body).toContain('/d/inquiry/c/c1')
    // 좌표 저장은 파기되지 않은 행에만(조건부)
    const save = p.inquiryConversation.updateMany.mock.calls[1][0]
    expect(save.where).toEqual({ id: 'c1', rawPurgedAt: null })
    expect(save.data).toMatchObject({ slackMessageTs: '1.2' })
    expect(p.inquirySlackTombstone.upsert).not.toHaveBeenCalled()
  })
  it('게시하는 사이 파기됐으면 좌표를 tombstone 에 넣고 purged 로 끝낸다', async () => {
    p.inquiryConversation.findUnique.mockResolvedValue(conv())
    p.inquiryConversation.updateMany
      .mockResolvedValueOnce({ count: 1 }) // 시도권
      .mockResolvedValueOnce({ count: 0 }) // 좌표 저장 — 이미 파기됨
    expect(await postInquiryNoDraft('c1')).toEqual({ ok: false, reason: 'purged' })
    expect(p.inquirySlackTombstone.upsert).toHaveBeenCalledWith({
      where: { channelId_ts: { channelId: 'C1', ts: '1.2' } },
      create: { spaceId: 's1', channelId: 'C1', ts: '1.2' },
      update: {},
    })
  })
  it('분류는 key 가 아니라 label, 없으면 미분류', async () => {
    p.inquiryConversation.findUnique.mockResolvedValue(conv({ category: 'sample' }))
    await postInquiryNoDraft('c1')
    expect(JSON.stringify(post.mock.calls[0][1].blocks)).toContain('샘플')
    p.inquiryConversation.findUnique.mockResolvedValue(conv({ category: null }))
    await postInquiryNoDraft('c1')
    expect(JSON.stringify(post.mock.calls[1][1].blocks)).toContain('미분류')
  })
  it('스팸은 게시 안 함', async () => {
    p.inquiryConversation.findUnique.mockResolvedValue(conv({ status: 'SPAM_SUSPECTED' }))
    expect((await postInquiryNoDraft('c1')).ok).toBe(false)
    expect(post).not.toHaveBeenCalled()
  })
  it('시도권을 못 잡으면 게시 안 함', async () => {
    p.inquiryConversation.findUnique.mockResolvedValue(conv())
    p.inquiryConversation.updateMany.mockResolvedValue({ count: 0 })
    expect((await postInquiryNoDraft('c1')).ok).toBe(false)
    expect(post).not.toHaveBeenCalled()
  })
  it('미설치·채널 없음은 reason', async () => {
    p.inquiryConversation.findUnique.mockResolvedValue(conv())
    p.slackInstallation.findUnique.mockResolvedValue(null)
    expect(await postInquiryNoDraft('c1')).toEqual({ ok: false, reason: 'no_installation' })
    p.slackInstallation.findUnique.mockResolvedValue({ botToken: 'x', botTokenIv: 'y' })
    p.spaceSlackChannel.findFirst.mockResolvedValue(null)
    expect(await postInquiryNoDraft('c1')).toEqual({ ok: false, reason: 'no_channel' })
  })
})
