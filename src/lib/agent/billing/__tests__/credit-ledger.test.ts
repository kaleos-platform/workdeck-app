/** @jest-environment node */
import { costMicroUsd, moveOf, reserveAmountMicroUsd, stepAmountMicroUsd } from '../credit-ledger'

describe('costMicroUsd', () => {
  const price = {
    inputMicroUsdPerMTok: BigInt(15_000_000),
    outputMicroUsdPerMTok: BigInt(75_000_000),
  }
  it('백만 토큰당 가격으로 계산하고 올림한다', () => {
    expect(costMicroUsd(price, 1_000_000, 0)).toBe(BigInt(15_000_000))
    expect(costMicroUsd(price, 1, 0)).toBe(BigInt(15)) // 15 micro
    expect(
      costMicroUsd({ inputMicroUsdPerMTok: BigInt(1), outputMicroUsdPerMTok: BigInt(1) }, 1, 0)
    ).toBe(BigInt(1)) // 0.000001 → 올림 1
    expect(costMicroUsd(price, 0, 0)).toBe(BigInt(0))
  })
  it('가격이 없으면 null(priced=false)', () => {
    expect(costMicroUsd(null, 100, 100)).toBeNull()
  })
})

describe('moveOf', () => {
  it('예약에서 사용으로 옮길 양 = min(비용, 남은 예약)', () => {
    expect(moveOf(BigInt(100), BigInt(300))).toBe(BigInt(100))
    expect(moveOf(BigInt(500), BigInt(300))).toBe(BigInt(300))
    expect(moveOf(BigInt(100), BigInt(0))).toBe(BigInt(0))
  })
})

describe('env 금액', () => {
  const OLD = { ...process.env }
  afterEach(() => {
    process.env = { ...OLD }
  })
  it('미설정·잘못된 값은 0 (값을 지어내지 않는다)', () => {
    delete process.env.AGENT_CREDIT_RESERVE_MICROUSD
    delete process.env.AGENT_CREDIT_STEP_MICROUSD
    expect(reserveAmountMicroUsd()).toBe(BigInt(0))
    expect(stepAmountMicroUsd()).toBe(BigInt(0))
    process.env.AGENT_CREDIT_RESERVE_MICROUSD = 'abc'
    process.env.AGENT_CREDIT_STEP_MICROUSD = '-5'
    expect(reserveAmountMicroUsd()).toBe(BigInt(0))
    expect(stepAmountMicroUsd()).toBe(BigInt(0))
  })
  it('정수면 그대로', () => {
    process.env.AGENT_CREDIT_RESERVE_MICROUSD = '2000000'
    expect(reserveAmountMicroUsd()).toBe(BigInt(2_000_000))
  })
})
