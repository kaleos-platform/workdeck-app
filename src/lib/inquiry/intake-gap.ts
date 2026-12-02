/** 접수 사유 중 「답 못한 질문」으로 저장하는 값 — 클라이언트(chat-machine)도 쓰므로 서버 의존 없음 */
export const KNOWLEDGE_GAP_INTAKE_REASONS = ['unknown', 'low_confidence', 'unavailable'] as const
export type IntakeGapReason = (typeof KNOWLEDGE_GAP_INTAKE_REASONS)[number]
export const asGapReason = (v: unknown): IntakeGapReason | null =>
  KNOWLEDGE_GAP_INTAKE_REASONS.find((r) => r === v) ?? null
