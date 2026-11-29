/** @jest-environment node */
import {
  CONSECUTIVE_WINDOW_MS,
  MAX_TOKEN_AGE_MS,
  MIN_FILL_MS,
  detectFormSpam,
  ipLimitExceeded,
  isConsecutiveSubmit,
  issueFormToken,
} from '../spam'

const KEY = 'a'.repeat(64)
const FORM = 'form-uuid-1'
const NOW = 1_800_000_000_000

beforeEach(() => {
  process.env.INQUIRY_HMAC_KEY = KEY
})

describe('detectFormSpam', () => {
  const token = (issuedAt: number) => issueFormToken(FORM, issuedAt)

  it('정상 제출(토큰 3초 경과, 함정칸 비어 있음)은 null', () => {
    expect(
      detectFormSpam({ formUuid: FORM, website: '', token: token(NOW - 3_000), now: NOW })
    ).toBeNull()
  })

  it('함정 입력칸이 채워지면 honeypot', () => {
    expect(
      detectFormSpam({
        formUuid: FORM,
        website: 'http://spam',
        token: token(NOW - 5_000),
        now: NOW,
      })
    ).toBe('honeypot')
  })

  it('2초 미만 제출은 too_fast, 정확히 2초는 통과', () => {
    expect(
      detectFormSpam({ formUuid: FORM, token: token(NOW - (MIN_FILL_MS - 1)), now: NOW })
    ).toBe('too_fast')
    expect(detectFormSpam({ formUuid: FORM, token: token(NOW - MIN_FILL_MS), now: NOW })).toBeNull()
  })

  it('24시간 초과 토큰은 token_expired, 정확히 24시간은 통과', () => {
    expect(
      detectFormSpam({ formUuid: FORM, token: token(NOW - MAX_TOKEN_AGE_MS - 1), now: NOW })
    ).toBe('token_expired')
    expect(
      detectFormSpam({ formUuid: FORM, token: token(NOW - MAX_TOKEN_AGE_MS), now: NOW })
    ).toBeNull()
  })

  it('토큰 없음·위조·다른 폼 토큰은 token_invalid', () => {
    expect(detectFormSpam({ formUuid: FORM, now: NOW })).toBe('token_invalid')
    expect(
      detectFormSpam({ formUuid: FORM, token: `${NOW - 5_000}.${'0'.repeat(64)}`, now: NOW })
    ).toBe('token_invalid')
    expect(detectFormSpam({ formUuid: 'other-form', token: token(NOW - 5_000), now: NOW })).toBe(
      'token_invalid'
    )
    expect(detectFormSpam({ formUuid: FORM, token: 'garbage', now: NOW })).toBe('token_invalid')
  })
})

describe('isConsecutiveSubmit', () => {
  it('30초 안의 이전 제출이 있으면 연속 제출', () => {
    expect(isConsecutiveSubmit([new Date(NOW - (CONSECUTIVE_WINDOW_MS - 1))], NOW)).toBe(true)
    expect(isConsecutiveSubmit([new Date(NOW - CONSECUTIVE_WINDOW_MS)], NOW)).toBe(false)
    expect(isConsecutiveSubmit([], NOW)).toBe(false)
  })
})

describe('ipLimitExceeded', () => {
  const ago = (ms: number) => new Date(NOW - ms)
  const MIN = 60_000

  it('10분 안 2건까지는 허용, 3건이면 초과(= 4번째 거부)', () => {
    expect(ipLimitExceeded([ago(1 * MIN), ago(2 * MIN)], NOW)).toBe(false)
    expect(ipLimitExceeded([ago(1 * MIN), ago(2 * MIN), ago(3 * MIN)], NOW)).toBe(true)
  })

  it('10분 경계: 정확히 10분 전 건은 10분 창에서 빠진다', () => {
    expect(ipLimitExceeded([ago(1 * MIN), ago(2 * MIN), ago(10 * MIN)], NOW)).toBe(false)
  })

  it('1시간 9건까지 허용, 10건이면 초과', () => {
    const nine = Array.from({ length: 9 }, (_, i) => ago((11 + i * 5) * MIN))
    expect(ipLimitExceeded(nine, NOW)).toBe(false)
    expect(ipLimitExceeded([...nine, ago(59 * MIN)], NOW)).toBe(true)
  })
})
