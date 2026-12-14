// 클라이언트에서도 쓰는 탈퇴 상수 — 서버 모듈(prisma 등)을 import 하지 않는다.
export const WITHDRAWAL_GRACE_DAYS = 30

export const WITHDRAWAL_REASONS = {
  NOT_NEEDED: '필요 없어짐',
  PRICE: '가격 부담',
  OTHER_SERVICE: '다른 서비스 이용',
  HARD_TO_USE: '사용이 어려움',
  OTHER: '기타',
} as const
export type WithdrawalReason = keyof typeof WITHDRAWAL_REASONS
