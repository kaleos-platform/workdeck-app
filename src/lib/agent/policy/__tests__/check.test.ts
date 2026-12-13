/** @jest-environment node */
import { prisma } from '@/lib/prisma'
import { checkPolicy, evaluatePolicy, parsePolicyRuleInput, type PolicyRuleRow } from '../check'

jest.mock('@/lib/prisma', () => ({ prisma: { agentPolicyRule: { findMany: jest.fn() } } }))

const rule = (
  over: Partial<PolicyRuleRow> & Pick<PolicyRuleRow, 'kind' | 'params'>
): PolicyRuleRow => ({
  id: 'r1',
  effect: 'reject',
  enabled: true,
  ...over,
})
// KST = UTC+9 — 테스트는 UTC 순간으로 KST 시각을 만든다(서버 시간대와 무관해야 한다).
const kst = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 14, h - 9, m))
const meta = (spendKrw: number | null | undefined, params: unknown = {}) => ({
  actionType: 'meta-ads.campaign.update_budget',
  spendKrw,
  params,
})

describe('amount_max_krw', () => {
  const r = rule({ kind: 'amount_max_krw', params: { maxKrw: 100_000 } })
  it('초과 → reject', () => {
    expect(evaluatePolicy([r], meta(100_001), kst(12))).toMatchObject({ verdict: 'reject' })
  })
  it('이하 → pass', () => {
    expect(evaluatePolicy([r], meta(100_000), kst(12))).toEqual({ verdict: 'pass' })
  })
  it('지출 액션이 아니면(null) 무관', () => {
    expect(evaluatePolicy([r], meta(null), kst(12))).toEqual({ verdict: 'pass' })
  })
  it('금액을 해석할 수 없으면(undefined) 위반', () => {
    expect(evaluatePolicy([r], meta(undefined), kst(12))).toMatchObject({ verdict: 'reject' })
  })
})

describe('ads_quiet_hours (KST 21~08)', () => {
  const r = rule({
    kind: 'ads_quiet_hours',
    params: { startHour: 21, endHour: 8, actionTypePrefixes: ['meta-ads.', 'google-marketing.'] },
  })
  it.each([
    ['20:59', kst(20, 59), 'pass'],
    ['21:00', kst(21, 0), 'reject'],
    ['23:30', kst(23, 30), 'reject'],
    ['00:00', kst(0, 0), 'reject'],
    ['07:59', kst(7, 59), 'reject'],
    ['08:00', kst(8, 0), 'pass'],
    ['12:00', kst(12, 0), 'pass'],
  ])('%s → %s', (_n, at, verdict) => {
    expect(evaluatePolicy([r], meta(null), at).verdict).toBe(verdict)
  })
  it('접두어 밖 액션은 야간에도 무관', () => {
    expect(
      evaluatePolicy(
        [r],
        { actionType: 'coupang-ads.analysis.trigger', spendKrw: null, params: {} },
        kst(23)
      )
    ).toEqual({ verdict: 'pass' })
  })
  it('낮 구간(start<end)도 계산한다', () => {
    const day = rule({
      kind: 'ads_quiet_hours',
      params: { startHour: 9, endHour: 18, actionTypePrefixes: ['meta-ads.'] },
    })
    expect(evaluatePolicy([day], meta(null), kst(9)).verdict).toBe('reject')
    expect(evaluatePolicy([day], meta(null), kst(18)).verdict).toBe('pass')
  })
})

describe('banned_words', () => {
  const r = rule({ kind: 'banned_words', params: { words: ['무료증정', '완치'] } })
  it('중첩 객체·배열 안의 문자열 값에서 대소문자 무시로 찾는다', () => {
    const params = { title: '안내', body: 'x', tags: ['좋은', { deep: '이번에 무료증정 행사' }] }
    expect(evaluatePolicy([r], meta(null, params), kst(12))).toMatchObject({ verdict: 'reject' })
    const r2 = rule({ kind: 'banned_words', params: { words: ['FREE'] } })
    expect(evaluatePolicy([r2], meta(null, { a: { b: ['get free now'] } }), kst(12)).verdict).toBe(
      'reject'
    )
  })
  it('없으면 pass, 숫자·불리언 값은 무시', () => {
    expect(evaluatePolicy([r], meta(null, { n: 1, ok: true, t: '정상' }), kst(12))).toEqual({
      verdict: 'pass',
    })
  })
})

describe('evaluatePolicy 공통', () => {
  it('비활성 규칙은 건너뛴다', () => {
    const r = rule({ kind: 'amount_max_krw', params: { maxKrw: 1 }, enabled: false })
    expect(evaluatePolicy([r], meta(999), kst(12))).toEqual({ verdict: 'pass' })
  })
  it('reject 가 require_approval 보다 우선한다', () => {
    const a = rule({
      id: 'a',
      kind: 'amount_max_krw',
      params: { maxKrw: 1 },
      effect: 'require_approval',
    })
    const b = rule({ id: 'b', kind: 'banned_words', params: { words: ['x'] } })
    expect(evaluatePolicy([a, b], meta(999, { t: 'x' }), kst(12))).toMatchObject({
      verdict: 'reject',
    })
    expect(evaluatePolicy([a], meta(999), kst(12))).toMatchObject({ verdict: 'require_approval' })
  })
  it.each([
    ['모르는 kind', rule({ id: 'rk', kind: 'unknown_kind', params: {} })],
    ['깨진 params', rule({ id: 'rk', kind: 'amount_max_krw', params: { maxKrw: 'abc' } })],
    [
      'require_approval 규칙의 깨진 params',
      rule({ id: 'rk', kind: 'banned_words', params: {}, effect: 'require_approval' }),
    ],
  ])('해석할 수 없는 활성 규칙(%s)은 fail closed — reject 하고 로그를 남긴다', (_n, bad) => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
    expect(evaluatePolicy([bad], meta(999), kst(12))).toEqual({
      verdict: 'reject',
      reason: '규칙 해석 불가: rk',
    })
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })
  it('비활성인 해석 불가 규칙은 무시한다', () => {
    const bad = rule({ kind: 'unknown_kind', params: {}, enabled: false })
    expect(evaluatePolicy([bad], meta(999), kst(12))).toEqual({ verdict: 'pass' })
  })
})

describe('parsePolicyRuleInput (저장 때 검증)', () => {
  it('알려진 kind 는 params 를 검증해 돌려준다', () => {
    expect(parsePolicyRuleInput('amount_max_krw', { maxKrw: 5000 })).toEqual({ maxKrw: 5000 })
  })
  it.each([
    ['unknown_kind', {}],
    ['amount_max_krw', { maxKrw: -1 }],
    ['ads_quiet_hours', { startHour: 25, endHour: 8, actionTypePrefixes: ['x'] }],
    ['banned_words', { words: [] }],
  ])('%s 잘못된 입력은 거부', (kind, params) => {
    expect(() => parsePolicyRuleInput(kind, params)).toThrow()
  })
})

describe('checkPolicy', () => {
  const rules = prisma.agentPolicyRule.findMany as jest.Mock
  const z = jest.requireActual('zod') as typeof import('zod')
  const def = {
    actionType: 'x.y',
    paramsSchema: z.z.object({ amount: z.z.number() }),
    spendKrw: (p: { amount: number }) => p.amount,
  } as never
  const plain = { actionType: 'x.y', paramsSchema: z.z.object({}) } as never
  beforeEach(() => {
    jest.clearAllMocks()
    delete process.env.AGENT_POLICY_DISABLED
  })
  afterEach(() => {
    delete process.env.AGENT_POLICY_DISABLED
  })

  it('규칙이 없으면 pass', async () => {
    rules.mockResolvedValue([])
    expect(await checkPolicy('sp1', plain, {}, kst(12))).toEqual({ verdict: 'pass' })
    expect(rules).toHaveBeenCalledWith(
      expect.objectContaining({ where: { spaceId: 'sp1', enabled: true } })
    )
  })
  it('비상 정지면 DB 를 읽지 않고 pass', async () => {
    process.env.AGENT_POLICY_DISABLED = '1'
    expect(await checkPolicy('sp1', def, { amount: 5 }, kst(12))).toEqual({ verdict: 'pass' })
    expect(rules).not.toHaveBeenCalled()
  })
  it('def.spendKrw 로 금액을 계산해 평가한다', async () => {
    rules.mockResolvedValue([rule({ kind: 'amount_max_krw', params: { maxKrw: 100 } })])
    expect(await checkPolicy('sp1', def, { amount: 101 }, kst(12))).toMatchObject({
      verdict: 'reject',
    })
    expect(await checkPolicy('sp1', def, { amount: 100 }, kst(12))).toEqual({ verdict: 'pass' })
  })
  it('params 가 스키마에 맞지 않아 금액을 못 읽으면 위반으로 본다', async () => {
    rules.mockResolvedValue([rule({ kind: 'amount_max_krw', params: { maxKrw: 100 } })])
    expect(await checkPolicy('sp1', def, { amount: 'a' }, kst(12))).toMatchObject({
      verdict: 'reject',
    })
  })
})
