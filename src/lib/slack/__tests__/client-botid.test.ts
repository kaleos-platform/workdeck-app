/** @jest-environment node */
import { __resetBotIdCache, getBotId } from '../client'

describe('getBotId', () => {
  const ok = (body: object) => ({ ok: true, json: async () => body }) as unknown as Response
  afterEach(() => {
    jest.restoreAllMocks()
    __resetBotIdCache()
  })

  it('성공은 캐시한다(botUserId 키)', async () => {
    const spy = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(ok({ ok: true, user_id: 'UB', bot_id: 'B1' }))
    expect(await getBotId('t', 'UB')).toBe('B1')
    expect(await getBotId('t', 'UB')).toBe('B1')
    expect(spy).toHaveBeenCalledTimes(1)
    expect(String(spy.mock.calls[0][0])).toContain('auth.test')
    spy.mockResolvedValue(ok({ ok: true, user_id: 'UC', bot_id: 'B2' }))
    expect(await getBotId('t', 'UC')).toBe('B2')
  })
  it('실패(ok:false·bot_id 없음·예외·user_id 불일치)는 null 이고 캐시하지 않는다', async () => {
    const spy = jest.spyOn(global, 'fetch').mockResolvedValue(ok({ ok: false, error: 'x' }))
    expect(await getBotId('t', 'UB')).toBeNull()
    spy.mockResolvedValueOnce(ok({ ok: true }))
    expect(await getBotId('t', 'UB')).toBeNull()
    spy.mockRejectedValueOnce(new Error('net'))
    expect(await getBotId('t', 'UB')).toBeNull()
    // 토큰의 봇 user 가 설치 행의 botUserId 와 다르면 믿지 않는다
    spy.mockResolvedValueOnce(ok({ ok: true, user_id: 'UX', bot_id: 'B9' }))
    expect(await getBotId('t', 'UB')).toBeNull()
    spy.mockResolvedValue(ok({ ok: true, user_id: 'UB', bot_id: 'B1' }))
    expect(await getBotId('t', 'UB')).toBe('B1')
  })
})
