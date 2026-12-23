import {
  CARD_FAIL_CANCELED,
  CARD_FAIL_GENERIC,
  CARD_FAIL_IDENTITY,
  cardFailMessage,
  maskSensitive,
  safeTossCode,
} from '../card-fail-message'

describe('cardFailMessage', () => {
  it('사용자 취소(PAY_PROCESS_CANCELED·USER_CANCEL)는 취소 안내', () => {
    expect(cardFailMessage('PAY_PROCESS_CANCELED', '사용자에 의해 결제가 취소되었습니다.')).toBe(
      CARD_FAIL_CANCELED
    )
    expect(cardFailMessage('USER_CANCEL', null)).toBe(CARD_FAIL_CANCELED)
  })

  it('본인 확인 코드는 생년월일·사업자번호 안내', () => {
    expect(cardFailMessage('INVALID_CARD_IDENTITY', null)).toBe(CARD_FAIL_IDENTITY)
    expect(cardFailMessage('INVALID_BIRTH_DAY_FORMAT', 'x')).toBe(CARD_FAIL_IDENTITY)
  })

  it('다른 코드라도 메시지가 주민번호·사업자번호·생년월일 오류면 같은 안내 (실사례)', () => {
    expect(cardFailMessage('REJECT_CARD_COMPANY', '주민번호 또는 사업자번호 오류')).toBe(
      CARD_FAIL_IDENTITY
    )
    expect(cardFailMessage('PAY_PROCESS_ABORTED', '[카드사] 생년월일 불일치')).toBe(
      CARD_FAIL_IDENTITY
    )
  })

  it('그 밖에는 토스 메시지를 그대로, 없으면 일반 문구', () => {
    expect(cardFailMessage('REJECT_CARD_COMPANY', '결제 승인이 거절되었습니다.')).toBe(
      '결제 승인이 거절되었습니다.'
    )
    expect(cardFailMessage('PAY_PROCESS_ABORTED', '   ')).toBe(CARD_FAIL_GENERIC)
    expect(cardFailMessage(null, null)).toBe(CARD_FAIL_GENERIC)
  })

  it('토스 메시지는 100자로 자르고 제어문자·민감값을 지운다', () => {
    const long = '가'.repeat(150)
    expect(cardFailMessage('X', long)).toHaveLength(100)
    expect(cardFailMessage('X', '오류\n\t발생')).toBe('오류 발생')
    expect(cardFailMessage('X', '카드 1234-5678-9012-3456 거절, a@b.com')).toBe(
      '카드 *** 거절, ***'
    )
  })
})

describe('maskSensitive', () => {
  it('6자리 이상 숫자열(하이픈·공백 포함)과 이메일을 가린다', () => {
    expect(maskSensitive('사업자 123-45-67890 실패')).toBe('사업자 *** 실패')
    expect(maskSensitive('생년 900101 오류')).toBe('생년 *** 오류')
    expect(maskSensitive('주문 12345 오류')).toBe('주문 12345 오류')
    expect(maskSensitive('연락 eddy.test+1@example.co.kr 확인')).toBe('연락 *** 확인')
  })
})

describe('safeTossCode', () => {
  it('대문자·숫자·밑줄 코드만 허용, 아니면 UNKNOWN', () => {
    expect(safeTossCode('PAY_PROCESS_CANCELED')).toBe('PAY_PROCESS_CANCELED')
    expect(safeTossCode('<script>')).toBe('UNKNOWN')
    expect(safeTossCode('A'.repeat(65))).toBe('UNKNOWN')
    expect(safeTossCode(null)).toBe('UNKNOWN')
  })
})
