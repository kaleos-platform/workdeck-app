import { hasAutoExecGrant } from '@/lib/agent/identity/auto-exec-scopes'
export { hasAutoExecGrant }
/**
 * 승인 결정에 필요한 역할 — 웹 승인(PATCH)과 Slack 승인 버튼이 같이 쓴다.
 *  - 기본: 액션 정의의 requiredRole(없으면 ADMIN)
 *  - 지출 제안(spendKrw > Space.approvalLimitKrw, null=0): 승인은 OWNER(회사 대표 계정)
 *  - 거부는 기본 역할로 충분하다(돈이 나가지 않는다).
 */
import { prisma } from '@/lib/prisma'
import { hasRole, type Role } from '@/lib/auth/roles'
import { getActionDefinition } from './registry'
import type { ActionDefinition } from './types'

export async function requiredDecisionRole(
  action: { spaceId: string; actionType: string; payload: unknown },
  decision: 'approve' | 'reject',
  /** 이미 조회한 Space 승인 한도(목록에서 행마다 재조회하지 않도록). 생략하면 여기서 조회한다. */
  approvalLimitKrw?: number | null
): Promise<Role> {
  const def = getActionDefinition(action.actionType)
  const base: Role = def?.requiredRole ?? 'ADMIN'
  if (decision === 'reject' || !def?.spendKrw) return base

  const amount = spendKrwOf(action)
  if (amount === undefined) return 'OWNER' // 금액을 해석할 수 없는 지출 액션은 보수적으로
  if (amount === null) return base

  const limit =
    approvalLimitKrw !== undefined
      ? approvalLimitKrw
      : (
          await prisma.space.findUnique({
            where: { id: action.spaceId },
            select: { approvalLimitKrw: true },
          })
        )?.approvalLimitKrw
  return amount > (limit ?? 0) ? 'OWNER' : base
}

/** 지출 금액(원) — 지출 액션이 아니거나 금액이 없으면 null, 파라미터를 해석할 수 없으면 undefined. */
export function spendKrwOf(action: {
  actionType: string
  payload: unknown
}): number | null | undefined {
  const def = getActionDefinition(action.actionType)
  if (!def?.spendKrw) return null
  const parsed = def.paramsSchema.safeParse(action.payload)
  return parsed.success ? def.spendKrw(parsed.data) : undefined
}

/** 신뢰 계정(user·integration) 바로 실행의 결정자별 하루 한도. env AGENT_TRUSTED_DAILY_LIMIT, 기본 50. */
export function trustedDailyLimit(): number {
  const raw = process.env.AGENT_TRUSTED_DAILY_LIMIT
  const n = raw ? Number(raw) : NaN
  return Number.isInteger(n) && n >= 0 ? n : 50
}

/** 오늘 0시(KST)의 UTC 시각 — 하루 한도의 집계 시작점. */
export function startOfTodayKst(now: Date): Date {
  const KST = 9 * 3600_000
  const DAY = 24 * 3600_000
  return new Date(Math.floor((now.getTime() + KST) / DAY) * DAY - KST)
}

/**
 * 결정자 검사 — 승인의 행위자는 항상 Space 구성원이다(에이전트·워커·레거시 'slack:U…' 문자열은 거부).
 * 통과면 null, 거부면 사람에게 보여줄 사유.
 */
export async function deciderDenial(
  action: { spaceId: string; actionType: string; payload: unknown },
  deciderId: string,
  decision: 'approve' | 'reject',
  /** 바로 실행(신뢰 계정) 경로에서만 넘긴다 — 이 scope 의 grant 가 있으면 ADMIN 요구를 대신한다. 사람 승인 경로는 넘기지 않는다. */
  trustedScope?: string
): Promise<string | null> {
  const member = await prisma.spaceMember.findUnique({
    where: { spaceId_userId: { spaceId: action.spaceId, userId: deciderId } },
    select: { role: true, autoExecGrants: true },
  })
  if (!member) return '이 공간의 구성원만 결정할 수 있습니다.'
  const required = await requiredDecisionRole(action, decision)
  if (hasRole(member.role as Role, required)) return null
  if (trustedScope && required === 'ADMIN' && hasAutoExecGrant(member.autoExecGrants, trustedScope))
    return null
  if (required !== 'OWNER') return '승인 권한이 없습니다(ADMIN 이상 필요).'
  return getActionDefinition(action.actionType)?.spendKrw
    ? '지출 제안은 OWNER(회사 대표 계정)만 승인할 수 있습니다. 워크덱 승인 화면에서 승인하세요.'
    : '이 요청은 OWNER(회사 대표 계정)만 승인할 수 있습니다. 워크덱 승인 화면에서 승인하세요.'
}

export const WEB_REVIEW_REQUIRED = '전문 확인이 필요한 액션입니다. 웹 승인 화면에서 승인해 주세요'

/** 승인 전 전문 확인이 필요한지. 정의가 없거나 판단이 실패하면 안전하게 웹 확인으로 보낸다. */
export function needsWebReview(action: { actionType: string; payload: unknown }): boolean {
  const check = getActionDefinition(action.actionType)?.requiresWebReview
  if (!check) return false
  try {
    return check(action.payload as Record<string, unknown>)
  } catch {
    return true
  }
}

/** 액션이 외부 반영(승인 필수)인지 — 정의가 없거나 파라미터를 해석할 수 없으면 안전하게 외부로 본다. */
export function isExternalAction(action: { actionType: string; payload: unknown }): boolean {
  const def = getActionDefinition(action.actionType)
  if (!def) return true
  const parsed = def.paramsSchema.safeParse(action.payload)
  return parsed.success ? isExternalParams(def, parsed.data) : true
}

/** 이미 검증된 파라미터로 외부 반영 여부를 판단한다. */
export function isExternalParams(
  def: Pick<ActionDefinition, 'external'>,
  params: unknown
): boolean {
  const e = def.external
  if (typeof e === 'function') {
    try {
      return e(params as Record<string, unknown>)
    } catch {
      return true
    }
  }
  return e === true
}

/** Slack 알림 힌트 — 정의의 slackChannelKind·reviewUrl. 정의가 없거나 reviewUrl 이 실패하면 기본 알림(null). */
export function slackNotifyHints(action: {
  spaceId: string
  actionType: string
  payload: unknown
}): { channelKind: string | null; reviewPath: string | null } {
  const def = getActionDefinition(action.actionType)
  if (!def) return { channelKind: null, reviewPath: null }
  let reviewPath: string | null = null
  if (def.reviewUrl) {
    try {
      const parsed = def.paramsSchema.safeParse(action.payload)
      if (parsed.success) reviewPath = def.reviewUrl(parsed.data, { spaceId: action.spaceId })
    } catch {
      reviewPath = null
    }
  }
  return { channelKind: def.slackChannelKind ?? null, reviewPath }
}

/**
 * 웹의 전용 화면(reviewUrl)에서만 확인·승인해야 하는 액션인지 — 전문 확인이 필요하고(needsWebReview) 확인 화면이 있을 때.
 * /approvals 승인 상세는 전문을 다 보여주지 못하므로 이런 액션은 승인 버튼 대신 reviewPath 링크를 보여 준다.
 */
export function reviewOnlyPath(action: {
  spaceId: string
  actionType: string
  payload: unknown
}): string | null {
  if (!needsWebReview(action)) return null
  return slackNotifyHints(action).reviewPath
}

/** Slack 알림의 상세 블록(정의의 slackDetailBlocks) — 없거나 null·예외면 null(기본 "요청 파라미터" 블록). */
export async function slackDetailBlocksOf(action: {
  spaceId: string
  actionType: string
  payload: unknown
}): Promise<unknown[] | null> {
  const def = getActionDefinition(action.actionType)
  if (!def?.slackDetailBlocks) return null
  try {
    const parsed = def.paramsSchema.safeParse(action.payload)
    if (!parsed.success) return null
    const blocks = await def.slackDetailBlocks(parsed.data, { spaceId: action.spaceId })
    return blocks && blocks.length > 0 ? blocks : null
  } catch {
    return null
  }
}

/** Slack 알림이 달릴 스레드 좌표(정의의 slackThread) — 없거나 예외면 null. */
export async function slackThreadOf(action: {
  spaceId: string
  actionType: string
  payload: unknown
}): Promise<{ channelId: string; ts: string } | null> {
  const def = getActionDefinition(action.actionType)
  if (!def?.slackThread) return null
  try {
    const parsed = def.paramsSchema.safeParse(action.payload)
    if (!parsed.success) return null
    return await def.slackThread(parsed.data, { spaceId: action.spaceId })
  } catch {
    return null
  }
}
