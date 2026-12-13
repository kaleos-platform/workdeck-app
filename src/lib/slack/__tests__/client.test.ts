/** @jest-environment node */
import { slackApi, slackGet, postResponseUrl } from '../client'

describe('slack client 타임아웃은 본문 읽기까지 덮는다', () => {
  afterEach(() => jest.restoreAllMocks())

  // 헤더는 바로 오지만 본문이 멈춘 응답 — 중단 신호가 오면 json() 이 거부된다.
  const stalledBody = () =>
    jest.spyOn(global, 'fetch').mockImplementation(async (_u, init) => {
      const signal = init?.signal as AbortSignal
      return {
        ok: true,
        json: () =>
          new Promise((_, reject) =>
            signal.addEventListener('abort', () => reject(new Error('aborted')))
          ),
      } as unknown as Response
    })

  it('slackApi: 본문이 멈추면 타임아웃 뒤 거부된다', async () => {
    stalledBody()
    jest.useFakeTimers()
    const p = slackApi('t', 'chat.postMessage', {})
    const settled = expect(p).rejects.toThrow('aborted')
    await jest.advanceTimersByTimeAsync(5_001)
    await settled
    jest.useRealTimers()
  })

  it('slackGet: 지정한 타임아웃에서 본문 읽기도 중단된다', async () => {
    stalledBody()
    jest.useFakeTimers()
    const p = slackGet('t', 'users.info', { user: 'U1' }, 1_000)
    const settled = expect(p).rejects.toThrow('aborted')
    await jest.advanceTimersByTimeAsync(1_001)
    await settled
    jest.useRealTimers()
  })

  it('정상 응답은 그대로 JSON 을 돌려주고, response_url 은 상태만 본다', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValue({ ok: true, json: async () => ({ ok: true, ts: '1' }) } as Response)
    expect(await slackApi('t', 'chat.postMessage', {})).toEqual({ ok: true, ts: '1' })
    await expect(postResponseUrl('https://x', {})).resolves.toBeUndefined()
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValue({ ok: false, status: 500, json: async () => ({}) } as Response)
    await expect(postResponseUrl('https://x', {})).rejects.toThrow('500')
  })
})
