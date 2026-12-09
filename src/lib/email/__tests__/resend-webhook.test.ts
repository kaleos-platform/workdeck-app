/** @jest-environment node */
import { createHmac } from 'node:crypto'
import { verifyResendWebhook } from '../resend-webhook'

const raw = Buffer.from('test-secret-bytes-0123456789').toString('base64')
const secret = `whsec_${raw}`
const body = '{"type":"email.delivered","data":{"email_id":"e1"}}'
const NOW = 1_800_000_000_000
const ts = String(Math.floor(NOW / 1000))
const sign = (id: string, t: string, b: string) =>
  `v1,${createHmac('sha256', Buffer.from(raw, 'base64')).update(`${id}.${t}.${b}`).digest('base64')}`

const verify = (over: Partial<Parameters<typeof verifyResendWebhook>[0]> = {}) =>
  verifyResendWebhook({
    secret,
    id: 'msg_1',
    timestamp: ts,
    signature: sign('msg_1', ts, body),
    body,
    nowMs: NOW,
    ...over,
  })

describe('verifyResendWebhook', () => {
  it('정상 서명', () => expect(verify()).toBe(true))
  it('Svix 공식 예시 서명(whsec_ 접두 포함)', () => {
    // svix 문서 예시 — secret MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw, 고정 메시지
    const s = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'
    const id = 'msg_p5jXN8AQM9LWM0D4loKWxJek'
    const t = '1614265330'
    const b = '{"test": 2432232314}'
    expect(
      verifyResendWebhook({
        secret: s,
        id,
        timestamp: t,
        signature: 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=',
        body: b,
        nowMs: 1614265330_000,
      })
    ).toBe(true)
  })
  it('본문 변조', () => expect(verify({ body: body + ' ' })).toBe(false))
  it('오래된 timestamp', () => {
    const old = String(Math.floor(NOW / 1000) - 301)
    expect(verify({ timestamp: old, signature: sign('msg_1', old, body) })).toBe(false)
  })
  it('미래 timestamp(허용 오차 밖)', () => {
    const fut = String(Math.floor(NOW / 1000) + 301)
    expect(verify({ timestamp: fut, signature: sign('msg_1', fut, body) })).toBe(false)
  })
  it('여러 서명 중 하나 일치', () =>
    expect(verify({ signature: `v1,AAAA ${sign('msg_1', ts, body)}` })).toBe(true))
  it('v1 이 아닌 서명·헤더 없음', () => {
    expect(verify({ signature: sign('msg_1', ts, body).replace('v1,', 'v2,') })).toBe(false)
    expect(verify({ signature: null })).toBe(false)
    expect(verify({ id: null })).toBe(false)
    expect(verify({ timestamp: 'abc' })).toBe(false)
  })
  it('다른 id', () => expect(verify({ id: 'msg_2' })).toBe(false))
})
