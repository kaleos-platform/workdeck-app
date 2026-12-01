/** @jest-environment node */
import { signFaqTurn, verifyFaqTurn } from '../chat-sign'

const CID = '11111111-1111-4111-8111-111111111111'
const NOW = 1_800_000_000_000
beforeEach(() => {
  process.env.INQUIRY_HMAC_KEY = 'b'.repeat(64)
})
const turn = (sig: string, q = '질문', a = '답') => ({ q, a, sig })

describe('FAQ 턴 서명', () => {
  test('서명 왕복 true', () => {
    const sig = signFaqTurn('u1', CID, '질문', '답', NOW)
    expect(verifyFaqTurn('u1', CID, turn(sig), NOW + 1000)).toBe(true)
  })
  test('답 한 글자 변조 false', () => {
    const sig = signFaqTurn('u1', CID, '질문', '답', NOW)
    expect(verifyFaqTurn('u1', CID, turn(sig, '질문', '답!'), NOW)).toBe(false)
  })
  test('다른 formUuid false', () => {
    const sig = signFaqTurn('u1', CID, '질문', '답', NOW)
    expect(verifyFaqTurn('u2', CID, turn(sig), NOW)).toBe(false)
  })
  test('24시간 지나면 false', () => {
    const sig = signFaqTurn('u1', CID, '질문', '답', NOW)
    expect(verifyFaqTurn('u1', CID, turn(sig), NOW + 24 * 3600_000)).toBe(false)
    expect(verifyFaqTurn('u1', CID, turn(sig), NOW + 2 * 3600_000 + 1)).toBe(false)
  })
  test('형식 깨진 sig false', () => {
    for (const s of ['', 'abc', `${NOW}.zz`, `${NOW}.aa.bb`, '.']) {
      expect(verifyFaqTurn('u1', CID, turn(s), NOW)).toBe(false)
    }
  })
})
