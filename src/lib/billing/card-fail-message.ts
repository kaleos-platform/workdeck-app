// 토스 카드 등록(빌링 인증·빌링키 발급) 실패 → 사용자 안내 문구.
// 코드 출처(2026-12-23 확인):
// - failUrl(`?code=&message=`): PAY_PROCESS_CANCELED · PAY_PROCESS_ABORTED · REJECT_CARD_COMPANY
//   https://docs.tosspayments.com/sdk/v2/error-codes , https://docs.tosspayments.com/guides/v2/billing/integration
// - 빌링키 발급 API: INVALID_CARD_IDENTITY · INVALID_BIRTH_DAY_FORMAT
//   https://docs.tosspayments.com/reference/error-codes ("카드 자동결제 빌링키 발급 요청")
// failUrl 쿼리는 누구나 조작할 수 있으므로 화면·로그에 쓰기 전에 마스킹·길이 제한을 거친다.

export const CARD_FAIL_CANCELED = '카드 등록을 취소하셨습니다'
export const CARD_FAIL_IDENTITY =
  '카드 명의자 생년월일 6자리 또는 카드가 발급된 사업자번호 10자리를 입력해 주세요. 법인카드는 보통 본점 사업자번호로 발급됩니다(지점 번호로는 실패할 수 있음).'
export const CARD_FAIL_GENERIC = '카드 등록에 실패했습니다. 잠시 후 다시 시도해 주세요.'

const CANCEL_CODES = new Set(['PAY_PROCESS_CANCELED', 'USER_CANCEL'])
const IDENTITY_CODES = new Set(['INVALID_CARD_IDENTITY', 'INVALID_BIRTH_DAY_FORMAT'])
// 실사례: 카드사 인증 실패가 "주민번호 또는 사업자번호 오류" 메시지로 왔다 (코드는 공통 거절 계열)
const IDENTITY_MESSAGE = /주민번호|사업자번호|생년월일/

/** 이메일·6자리 이상 숫자열(카드번호·사업자번호·생년월일·전화번호)을 *** 로 가린다 */
export function maskSensitive(text: string): string {
  return text.replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '***').replace(/\d(?:[\s-]?\d){5,}/g, '***')
}

/** 로그·분기에 쓸 코드: 토스 코드 형식(대문자·숫자·밑줄)만 통과 */
export function safeTossCode(code: string | null | undefined): string {
  return code && /^[A-Z0-9_]{1,64}$/.test(code) ? code : 'UNKNOWN'
}

/** 외부 메시지 정리: 제어문자 → 공백, 민감값 마스킹, 길이 제한 */
export function cleanTossMessage(message: string | null | undefined, max: number): string {
  if (!message) return ''
  return maskSensitive(message.replace(/[\x00-\x1f\x7f]+/g, ' '))
    .trim()
    .slice(0, max)
}

export function cardFailMessage(
  code: string | null | undefined,
  message: string | null | undefined
): string {
  const c = safeTossCode(code)
  if (CANCEL_CODES.has(c)) return CARD_FAIL_CANCELED
  if (IDENTITY_CODES.has(c) || (message && IDENTITY_MESSAGE.test(message))) {
    return CARD_FAIL_IDENTITY
  }
  return cleanTossMessage(message, 100) || CARD_FAIL_GENERIC
}

/** 카드 등록 실패 서버 로그. 카드번호·사업자번호·이메일은 마스킹된 메시지로만 남는다. */
export function logCardFail(
  stage: 'failUrl' | 'issue',
  spaceId: string | null,
  code: string | null | undefined,
  message: string | null | undefined
): void {
  // failUrl 단계 값은 토스 서명 없는 리다이렉트 쿼리다 — 조작될 수 있음을 stage 로 구분한다.
  console.warn('[billing] card registration failed', {
    stage,
    spaceId,
    code: safeTossCode(code),
    message: cleanTossMessage(message, 200),
  })
}
