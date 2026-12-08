import { slackApi, slackGet } from '@/lib/slack/client'
import { classifyPostError, findPostedReply, hasCustomizeScope, buildPostBody } from '../reply'

jest.mock('@/lib/slack/client', () => ({ slackApi: jest.fn(), slackGet: jest.fn() }))
const get = slackGet as jest.Mock
void slackApi

beforeEach(() => get.mockReset())
const withMeta = (turnId: string) => ({
  ts: '5.5',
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
    expect(await findPostedReply('t', 'C', '1.0', 'T1')).toEqual({ kind: 'found', ts: '5.5' })
    expect(get.mock.calls[0][2]).toMatchObject({ include_all_metadata: 'true', limit: '200' })
  })
  it('끝까지 봤는데 없음 → not_found; 다른 turn_id 는 무시', async () => {
    get.mockResolvedValue({ ok: true, messages: [withMeta('OTHER')] })
    expect(await findPostedReply('t', 'C', '1.0', 'T1')).toEqual({ kind: 'not_found' })
  })
  it('10쪽 초과·ok:false·예외 → unsearchable', async () => {
    get.mockResolvedValue({ ok: true, messages: [], response_metadata: { next_cursor: 'x' } })
    expect(await findPostedReply('t', 'C', '1.0', 'T1')).toEqual({ kind: 'unsearchable' })
    expect(get).toHaveBeenCalledTimes(10)
    get.mockReset().mockResolvedValue({ ok: false, error: 'missing_scope' })
    expect(await findPostedReply('t', 'C', '1.0', 'T1')).toEqual({ kind: 'unsearchable' })
    get.mockReset().mockRejectedValue(new Error('x'))
    expect(await findPostedReply('t', 'C', '1.0', 'T1')).toEqual({ kind: 'unsearchable' })
  })
})

describe('findPostedReply 추가', () => {
  it('next_cursor 없이 has_more true → unsearchable', async () => {
    get.mockResolvedValue({ ok: true, messages: [], has_more: true })
    expect(await findPostedReply('t', 'C', '1.0', 'T1')).toEqual({ kind: 'unsearchable' })
  })
  it('마감이 가까우면 호출 없이 deadline', async () => {
    expect(await findPostedReply('t', 'C', '1.0', 'T1', { endsAt: Date.now() + 100 })).toEqual({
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

describe('buildPostBody 코드포인트', () => {
  it('39,000 경계에서 서로게이트 쌍을 자르지 않는다', () => {
    const t = { id: 'T', channelId: 'C', threadTs: '1.0', replyText: '😀'.repeat(40000) }
    const b = buildPostBody(t, { name: 'a', iconUrl: null }, true)
    expect(Array.from(b.text)).toHaveLength(39000)
    expect(b.text).not.toMatch(/[\uD800-\uDBFF]$/)
  })
})
