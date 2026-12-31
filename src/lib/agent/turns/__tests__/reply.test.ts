import { getBotId, slackApi, slackGet } from '@/lib/slack/client'
import {
  CALL_NEEDS_MS,
  classifyPostError,
  findPostedMessage,
  findPostedReply,
  hasCustomizeScope,
  buildPostBody,
  UNTRUSTED_REPLY_NOTICE,
} from '../reply'

jest.mock('@/lib/slack/client', () => ({
  slackApi: jest.fn(),
  slackGet: jest.fn(),
  getBotId: jest.fn(),
}))
const get = slackGet as jest.Mock
const botIdOf = getBotId as jest.Mock
void slackApi

beforeEach(() => get.mockReset())
const withMeta = (turnId: string) => ({
  ts: '5.5',
  user: 'UB',
  metadata: { event_type: 'workdeck_agent_reply', event_payload: { turn_id: turnId } },
})

describe('hasCustomizeScope', () => {
  it('chat:write.customize 포함 여부(null·부분 문자열 구분)', () => {
    expect(hasCustomizeScope('chat:write,chat:write.customize')).toBe(true)
    expect(hasCustomizeScope('chat:write')).toBe(false)
    expect(hasCustomizeScope(null)).toBe(false)
  })
})

describe('classifyPostError', () => {
  it('JSON ok:false → definite, 429 → definite', () => {
    expect(classifyPostError({ res: { ok: false, error: 'channel_not_found' } })).toBe('definite')
    expect(classifyPostError({ httpStatus: 429 })).toBe('definite')
  })
  it('예외·5xx·서버측 오류 → ambiguous', () => {
    expect(classifyPostError({ err: new Error('network') })).toBe('ambiguous')
    expect(classifyPostError({ httpStatus: 502 })).toBe('ambiguous')
    expect(classifyPostError({ res: { ok: false, error: 'internal_error' } })).toBe('ambiguous')
  })
})

describe('findPostedReply', () => {
  it('3쪽째(cursor)에 있는 메타데이터도 찾는다', async () => {
    get
      .mockResolvedValueOnce({
        ok: true,
        messages: [{ ts: '1' }],
        response_metadata: { next_cursor: 'a' },
      })
      .mockResolvedValueOnce({
        ok: true,
        messages: [{ ts: '2' }],
        response_metadata: { next_cursor: 'b' },
      })
      .mockResolvedValueOnce({ ok: true, messages: [withMeta('T1')] })
    expect(await findPostedReply('t', 'C', '1.0', 'T1', 'UB')).toEqual({ kind: 'found', ts: '5.5' })
    expect(get.mock.calls[0][2]).toMatchObject({ include_all_metadata: 'true', limit: '200' })
  })
  it('끝까지 봤는데 없음 → not_found; 다른 turn_id 는 무시', async () => {
    get.mockResolvedValue({ ok: true, messages: [withMeta('OTHER')] })
    expect(await findPostedReply('t', 'C', '1.0', 'T1', 'UB')).toEqual({ kind: 'not_found' })
  })
  it('10쪽 초과·ok:false·예외 → unsearchable', async () => {
    get.mockResolvedValue({ ok: true, messages: [], response_metadata: { next_cursor: 'x' } })
    expect(await findPostedReply('t', 'C', '1.0', 'T1', 'UB')).toEqual({ kind: 'unsearchable' })
    expect(get).toHaveBeenCalledTimes(10)
    get.mockReset().mockResolvedValue({ ok: false, error: 'missing_scope' })
    expect(await findPostedReply('t', 'C', '1.0', 'T1', 'UB')).toEqual({ kind: 'unsearchable' })
    get.mockReset().mockRejectedValue(new Error('x'))
    expect(await findPostedReply('t', 'C', '1.0', 'T1', 'UB')).toEqual({ kind: 'unsearchable' })
  })
})

describe('findPostedReply 추가', () => {
  it('next_cursor 없이 has_more true → unsearchable', async () => {
    get.mockResolvedValue({ ok: true, messages: [], has_more: true })
    expect(await findPostedReply('t', 'C', '1.0', 'T1', 'UB')).toEqual({ kind: 'unsearchable' })
  })
  it('마감이 가까우면 호출 없이 deadline', async () => {
    expect(
      await findPostedReply('t', 'C', '1.0', 'T1', 'UB', { endsAt: Date.now() + 100 })
    ).toEqual({
      kind: 'deadline',
    })
    expect(get).not.toHaveBeenCalled()
  })
})

describe('buildPostBody', () => {
  const t = { id: 'T1', channelId: 'C', threadTs: '1.0', replyText: 'hi <!channel> there' }
  it('customize 있으면 username·icon_url·metadata, <!channel> 제거', () => {
    const b = buildPostBody(t, { name: '에밀리', iconUrl: 'https://i/x.png' }, true)
    expect(b).toMatchObject({
      channel: 'C',
      thread_ts: '1.0',
      text: 'hi  there',
      username: '에밀리',
      icon_url: 'https://i/x.png',
      metadata: { event_type: 'workdeck_agent_reply', event_payload: { turn_id: 'T1' } },
    })
  })
  it('customize 없으면 "[에밀리] " 접두사, username 없음; 39,000자 제한', () => {
    const b = buildPostBody(
      { ...t, replyText: 'a'.repeat(50000) },
      { name: '에밀리', iconUrl: null },
      false
    )
    expect(b.text.startsWith('[에밀리] ')).toBe(true)
    expect(b.text.length).toBeLessThanOrEqual(39000)
    expect(b).not.toHaveProperty('username')
    expect(b.metadata).toBeDefined()
  })
})

describe('buildPostBody 신뢰하지 않는 턴 안내', () => {
  const t = { id: 'T1', channelId: 'C', threadTs: '1.0', replyText: '답' }
  it('split 모드 + untrustedContext 면 끝에 안내를 붙인다', () => {
    const b = buildPostBody(
      { ...t, untrustedContext: true },
      { name: '에밀리', iconUrl: null, hermesLaneMode: 'split' },
      true
    )
    expect(b.text).toBe('답' + UNTRUSTED_REPLY_NOTICE)
  })
  it('all 모드거나 신뢰하는 턴이면 붙이지 않는다', () => {
    const a = { name: '에밀리', iconUrl: null }
    expect(
      buildPostBody({ ...t, untrustedContext: true }, { ...a, hermesLaneMode: 'all' }, true).text
    ).toBe('답')
    expect(
      buildPostBody({ ...t, untrustedContext: false }, { ...a, hermesLaneMode: 'split' }, true).text
    ).toBe('답')
  })
  it('잘라도 안내는 남고 39,000자를 넘지 않는다', () => {
    const b = buildPostBody(
      { ...t, replyText: 'a'.repeat(50000), untrustedContext: true },
      { name: '에밀리', iconUrl: null, hermesLaneMode: 'split' },
      true
    )
    expect(b.text.endsWith(UNTRUSTED_REPLY_NOTICE)).toBe(true)
    expect(Array.from(b.text)).toHaveLength(39000)
  })
})

describe('buildPostBody 코드포인트', () => {
  it('39,000 경계에서 서로게이트 쌍을 자르지 않는다', () => {
    const t = { id: 'T', channelId: 'C', threadTs: '1.0', replyText: '😀'.repeat(40000) }
    const b = buildPostBody(t, { name: 'a', iconUrl: null }, true)
    expect(Array.from(b.text)).toHaveLength(39000)
    expect(b.text).not.toMatch(/[\uD800-\uDBFF]$/)
  })
})

describe('findPostedMessage(일반화)', () => {
  const card = (jobId: string) => ({
    ts: '7.7',
    user: 'UB',
    metadata: { event_type: 'workdeck_job_card', event_payload: { job_id: jobId } },
  })
  const match = { eventType: 'workdeck_job_card', key: 'job_id', value: 'J1', botUserId: 'UB' }

  it('(eventType, key, value) 가 모두 맞는 메시지만 찾는다', async () => {
    get.mockResolvedValueOnce({ ok: true, messages: [withMeta('J1'), card('J2'), card('J1')] })
    expect(await findPostedMessage('t', 'C', '1.0', match)).toEqual({ kind: 'found', ts: '7.7' })
  })
  it('같은 key 라도 eventType 이 다르면 찾지 못한다(답글 메타데이터와 섞이지 않는다)', async () => {
    get.mockResolvedValueOnce({ ok: true, messages: [withMeta('J1')] })
    expect(await findPostedMessage('t', 'C', '1.0', match)).toEqual({ kind: 'not_found' })
  })
  it('같은 metadata 라도 봇 계정(user)이 아닌 메시지는 채택하지 않는다', async () => {
    get.mockResolvedValueOnce({ ok: true, messages: [{ ...card('J1'), user: 'UOTHER' }] })
    expect(await findPostedMessage('t', 'C', '1.0', match)).toEqual({ kind: 'not_found' })
  })
})

describe('findPostedMessage username 답글(user 없음)', () => {
  const named = (botId: string) => ({
    ts: '8.8',
    bot_id: botId,
    metadata: { event_type: 'workdeck_job_card', event_payload: { job_id: 'J1' } },
  })
  const match = { eventType: 'workdeck_job_card', key: 'job_id', value: 'J1', botUserId: 'UB' }
  beforeEach(() => botIdOf.mockReset())

  it('bot_id 가 우리 것이면 찾는다', async () => {
    botIdOf.mockResolvedValue('B1')
    get.mockResolvedValueOnce({ ok: true, messages: [named('B1')] })
    expect(await findPostedMessage('t', 'C', '1.0', match)).toEqual({ kind: 'found', ts: '8.8' })
    expect(botIdOf).toHaveBeenCalledWith('t', 'UB')
  })
  it('다른 bot_id 는 무시한다', async () => {
    botIdOf.mockResolvedValue('B1')
    get.mockResolvedValueOnce({ ok: true, messages: [named('B2')] })
    expect(await findPostedMessage('t', 'C', '1.0', match)).toEqual({ kind: 'not_found' })
  })
  it('auth.test 실패 → deadline(재게시하지 않는다)', async () => {
    botIdOf.mockResolvedValue(null)
    get.mockResolvedValueOnce({ ok: true, messages: [named('B1')] })
    expect(await findPostedMessage('t', 'C', '1.0', match)).toEqual({ kind: 'deadline' })
  })
  it('남은 시간이 부족하면 auth.test 를 부르지 않고 deadline', async () => {
    const deadline = { endsAt: Date.now() + CALL_NEEDS_MS + 200 }
    get.mockImplementationOnce(async () => {
      deadline.endsAt = Date.now() + 100 // 목록을 읽는 사이 시간이 줄었다
      return { ok: true, messages: [named('B1')] }
    })
    expect(await findPostedMessage('t', 'C', '1.0', match, deadline)).toEqual({ kind: 'deadline' })
    expect(botIdOf).not.toHaveBeenCalled()
  })
  it('metadata 가 다르면 auth.test 를 부르지 않는다', async () => {
    get.mockResolvedValueOnce({ ok: true, messages: [{ ts: '1', bot_id: 'B1' }] })
    expect(await findPostedMessage('t', 'C', '1.0', match)).toEqual({ kind: 'not_found' })
    expect(botIdOf).not.toHaveBeenCalled()
  })
})
