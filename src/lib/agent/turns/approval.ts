// Hermes 명령 승인 요청(AgentTurn.pendingApproval) — 라우트·카드·Slack 버튼이 공유하는 모양과 규칙.
export const APPROVAL_KEY_RE = /^[a-f0-9]{16,64}$/
export const APPROVAL_MAX_COMMAND = 2_500
export const APPROVAL_MAX_DESCRIPTION = 300
export const APPROVAL_OUTCOMES = ['applied', 'not_pending', 'expired', 'unknown'] as const
export type ApprovalOutcome = (typeof APPROVAL_OUTCOMES)[number]
export type ApprovalChoice = 'once' | 'deny'

export interface PendingApproval {
  key: string
  description: string
  command: string
  requestedAt: string
  decision?: ApprovalChoice
  decidedByUserId?: string
  decidedAt?: string
  outcome?: ApprovalOutcome
}

/** DB Json 을 모양 검사해 읽는다. 맞지 않으면 null. */
export function readPendingApproval(v: unknown): PendingApproval | null {
  if (typeof v !== 'object' || v === null) return null
  const a = v as Record<string, unknown>
  if (typeof a.key !== 'string' || typeof a.command !== 'string') return null
  return {
    key: a.key,
    description: typeof a.description === 'string' ? a.description : '',
    command: a.command,
    requestedAt: typeof a.requestedAt === 'string' ? a.requestedAt : '',
    decision: a.decision === 'once' || a.decision === 'deny' ? a.decision : undefined,
    decidedByUserId: typeof a.decidedByUserId === 'string' ? a.decidedByUserId : undefined,
    decidedAt: typeof a.decidedAt === 'string' ? a.decidedAt : undefined,
    outcome: (APPROVAL_OUTCOMES as readonly unknown[]).includes(a.outcome)
      ? (a.outcome as ApprovalOutcome)
      : undefined,
  }
}

/** 결정·결과가 있는 승인의 카드 문구. 버튼이 필요한 상태(결정·결과 없음)면 null. */
export function approvalStatusLabel(a: PendingApproval): string | null {
  if (a.outcome === 'applied') return a.decision === 'once' ? '승인됨' : '거부됨'
  if (a.outcome === 'not_pending' || a.outcome === 'expired') return '시간 초과로 거부됨'
  if (a.outcome === 'unknown') return '승인 결과 확인 안 됨'
  if (a.decision === 'once') return '승인 전달 중…'
  if (a.decision === 'deny') return '거부 전달 중…'
  return null
}
