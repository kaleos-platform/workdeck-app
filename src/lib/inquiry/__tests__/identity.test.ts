import crypto from 'node:crypto'
import { decodeIdentityClaims, type IdentityClaims } from '@/lib/inquiry/identity-claims'
import {
  generateIdentitySecret,
  signInquiryIdentity,
  verifyInquiryIdentity,
} from '@/lib/inquiry/identity'

const NOW = 1_800_000_000_000
const sec = NOW / 1000
const SECRET = 'test-secret'
const base = (o: Record<string, unknown> = {}) =>
  ({ v: 1, uid: 'u1', iat: sec, exp: sec + 600, ...o }) as IdentityClaims
const sign = (o: Record<string, unknown> = {}, secret = SECRET) =>
  signInquiryIdentity(base(o), secret)
const reason = (t: string) => {
  const r = verifyInquiryIdentity(t, SECRET, NOW)
  return r.ok ? 'ok' : r.reason
}
// 서명이 유효한 임의 payload 토큰
const rawToken = (payload: string) => {
  const p = Buffer.from(payload).toString('base64url')
  return `${p}.${crypto.createHmac('sha256', SECRET).update(p).digest('base64url')}`
}

describe('inquiry identity', () => {
  it('sign→verify 왕복이면 ok와 claims를 돌려준다', () => {
    const r = verifyInquiryIdentity(sign({ email: 'a@b.co', name: '홍길동' }), SECRET, NOW)
    expect(r).toEqual({ ok: true, claims: base({ email: 'a@b.co', name: '홍길동' }) })
  })
  it('서명 한 글자를 바꾸면 signature', () => {
    const t = sign()
    const flipped = t.slice(0, -1) + (t.endsWith('A') ? 'B' : 'A')
    expect(reason(flipped)).toBe('signature')
  })
  it('다른 secret이면 signature', () => {
    expect(reason(sign({}, 'other'))).toBe('signature')
  })
  it('exp 오차 60초', () => {
    expect(reason(sign({ iat: sec - 700, exp: sec - 61 }))).toBe('expired')
    expect(reason(sign({ iat: sec - 700, exp: sec - 59 }))).toBe('ok')
  })
  it('iat가 now+61초면 not_yet_valid', () => {
    expect(reason(sign({ iat: sec + 61, exp: sec + 600 }))).toBe('not_yet_valid')
  })
  it('exp-iat=3601이면 lifetime', () => {
    expect(reason(sign({ iat: sec, exp: sec + 3601 }))).toBe('lifetime')
  })
  it('형식 오류는 format', () => {
    expect(reason('a'.repeat(2049))).toBe('format')
    expect(reason('nodot')).toBe('format')
    expect(reason('a.b.c')).toBe('format')
    expect(reason(rawToken('not json'))).toBe('format')
  })
  it('claims 오류', () => {
    expect(reason(rawToken(JSON.stringify({ v: 1, iat: sec, exp: sec + 60 })))).toBe('claims')
    expect(reason(sign({ email: 'not-an-email' }))).toBe('claims')
  })
  it('page는 쿼리·해시 없는 경로만 허용', () => {
    expect(reason(sign({ page: '/a?token=x' }))).toBe('claims')
    expect(reason(sign({ page: '/a#x' }))).toBe('claims')
    expect(reason(sign({ page: '/dashboard/x' }))).toBe('ok')
  })
  it('이메일을 정규화한다', () => {
    const r = verifyInquiryIdentity(sign({ email: ' A@B.CO ' }), SECRET, NOW)
    expect(r.ok && r.claims.email).toBe('a@b.co')
  })
  it('decodeIdentityClaims는 서명이 틀려도 payload를 돌려주고 깨지면 null', () => {
    expect(decodeIdentityClaims(sign({ name: 'x' }, 'other'))?.name).toBe('x')
    expect(decodeIdentityClaims('garbage')).toBeNull()
    expect(decodeIdentityClaims(rawToken('not json'))).toBeNull()
  })
  it('generateIdentitySecret은 32바이트 base64url', () => {
    const s = generateIdentitySecret()
    expect(Buffer.from(s, 'base64url')).toHaveLength(32)
    expect(s).not.toBe(generateIdentitySecret())
  })
})
