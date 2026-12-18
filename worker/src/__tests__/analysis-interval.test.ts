/** @jest-environment node */

import { isAnalysisIntervalDue } from '../analysis-scheduler'

describe('isAnalysisIntervalDue', () => {
  it('직전 분석 09:10 → 7일 뒤 09:05 체크도 도래로 본다 (KST 날짜 단위)', () => {
    const last = '2026-12-11T00:10:00Z' // KST 12-11 09:10
    expect(isAnalysisIntervalDue(last, 7, new Date('2026-12-18T00:05:00Z'))).toBe(true)
  })

  it('6일째는 미도래', () => {
    expect(isAnalysisIntervalDue('2026-12-11T00:10:00Z', 7, new Date('2026-12-17T14:59:00Z'))).toBe(
      false
    )
  })

  it('KST 자정 경계 — UTC 날짜가 아니라 KST 날짜로 센다', () => {
    // KST 12-11 23:30 (UTC 14:30) → KST 12-18 00:10 은 7일
    expect(isAnalysisIntervalDue('2026-12-11T14:30:00Z', 7, new Date('2026-12-17T15:10:00Z'))).toBe(
      true
    )
  })

  it('분석 이력이 없으면 도래', () => {
    expect(isAnalysisIntervalDue(null, 7)).toBe(true)
  })
})
