import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import type { ActionDefinition } from '@/lib/agent/actions/types'

/**
 * 규칙 기반 정책 검사기(LLM 아님). Space 별 규칙 행을 읽어 제안 생성과 승인 실행 두 곳에서 같은 평가를 한다.
 *  - reject: 제안을 만들지 않거나(생성) 승인해도 실행하지 않는다(실행 시점 재검사 — 승인이 최대 72시간 뒤에 올 수 있다).
 *  - require_approval: 바로 실행만 막고 승인 대기로 올린다. 검사기는 승인으로 올리기만 하고 내리지 않는다.
 * AGENT_POLICY_DISABLED=1 이면 검사하지 않는다(비상 정지). 규칙 행이 없으면 아무것도 하지 않는다.
 */

const amountMax = z.object({ maxKrw: z.number().int().min(0) })
const quietHours = z.object({
  startHour: z.number().int().min(0).max(23),
  endHour: z.number().int().min(0).max(23),
  actionTypePrefixes: z.array(z.string().min(1)).min(1),
})
const bannedWords = z.object({ words: z.array(z.string().min(1)).min(1) })

const KIND_SCHEMAS = {
  amount_max_krw: amountMax,
  ads_quiet_hours: quietHours,
  banned_words: bannedWords,
} as const
export type PolicyKind = keyof typeof KIND_SCHEMAS
export const POLICY_KINDS = Object.keys(KIND_SCHEMAS) as PolicyKind[]

/** 저장 때 검증 — 모르는 kind 와 잘못된 params 는 거부한다(throw). 검증된 params 를 돌려준다. */
export function parsePolicyRuleInput(kind: string, params: unknown): unknown {
  const schema = KIND_SCHEMAS[kind as PolicyKind]
  if (!schema) throw new Error(`알 수 없는 규칙 종류: ${kind} (${POLICY_KINDS.join(', ')})`)
  return schema.parse(params)
}

export interface PolicyRuleRow {
  id: string
  kind: string
  params: unknown
  effect: string // 'reject' | 'require_approval'
  enabled: boolean
}

export interface PolicyInput {
  actionType: string
  /** 지출 금액(원). null = 지출 액션이 아님, undefined = 지출 액션인데 금액을 해석할 수 없음. */
  spendKrw: number | null | undefined
  params: unknown
}

export type PolicyVerdict =
  | { verdict: 'pass' }
  | { verdict: 'reject' | 'require_approval'; reason: string }

/** 객체·배열을 깊이 탐색해 모든 문자열 값을 모은다. */
function collectStrings(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v)
  else if (Array.isArray(v)) for (const x of v) collectStrings(x, out)
  else if (v && typeof v === 'object') for (const x of Object.values(v)) collectStrings(x, out)
  return out
}

/** 규칙 하나를 평가한다. 위반이면 사유, 아니면 null. */
function violation(
  kind: PolicyKind,
  params: unknown,
  input: PolicyInput,
  now: Date
): string | null {
  if (kind === 'amount_max_krw') {
    const { maxKrw } = amountMax.parse(params)
    if (input.spendKrw === null) return null
    if (input.spendKrw === undefined) return '지출 금액을 확인할 수 없습니다'
    return input.spendKrw > maxKrw
      ? `지출 금액 ${input.spendKrw}원이 상한 ${maxKrw}원을 넘습니다`
      : null
  }
  if (kind === 'ads_quiet_hours') {
    const { startHour, endHour, actionTypePrefixes } = quietHours.parse(params)
    if (!actionTypePrefixes.some((p) => input.actionType.startsWith(p))) return null
    const hour = (now.getUTCHours() + 9) % 24 // KST (서버 시간대와 무관)
    const inside =
      startHour > endHour
        ? hour >= startHour || hour < endHour
        : hour >= startHour && hour < endHour
    return inside ? `광고 변경 금지 시간대입니다(KST ${startHour}시~${endHour}시)` : null
  }
  const { words } = bannedWords.parse(params)
  const text = collectStrings(input.params).join('\n').toLowerCase()
  const hit = words.find((w) => text.includes(w.toLowerCase()))
  return hit ? `금지어가 포함돼 있습니다: ${hit}` : null
}

/** 순수 평가. reject 가 require_approval 보다 우선한다. 해석할 수 없는 활성 규칙은 fail closed(reject)로 처리하고 로그를 남긴다. */
export function evaluatePolicy(
  rules: PolicyRuleRow[],
  input: PolicyInput,
  now: Date
): PolicyVerdict {
  let approval: PolicyVerdict = { verdict: 'pass' }
  for (const r of rules) {
    if (!r.enabled) continue
    if (!(r.kind in KIND_SCHEMAS)) {
      console.error(`[policy] 알 수 없는 규칙 종류 — 거부합니다 (id=${r.id}, kind=${r.kind})`)
      return { verdict: 'reject', reason: `규칙 해석 불가: ${r.id}` }
    }
    let reason: string | null
    try {
      reason = violation(r.kind as PolicyKind, r.params, input, now)
    } catch {
      console.error(`[policy] 규칙 params 가 올바르지 않아 — 거부합니다 (id=${r.id})`)
      return { verdict: 'reject', reason: `규칙 해석 불가: ${r.id}` }
    }
    if (reason === null) continue
    if (r.effect === 'require_approval') {
      if (approval.verdict === 'pass') approval = { verdict: 'require_approval', reason }
      continue
    }
    return { verdict: 'reject', reason }
  }
  return approval
}

/** Space 의 활성 규칙을 읽어 평가한다. params 는 제안(파싱된 값) 또는 저장된 payload 모두 받는다. */
export async function checkPolicy(
  spaceId: string,
  def: Pick<ActionDefinition, 'actionType' | 'paramsSchema' | 'spendKrw'>,
  params: unknown,
  now: Date = new Date()
): Promise<PolicyVerdict> {
  if (process.env.AGENT_POLICY_DISABLED === '1') return { verdict: 'pass' }
  const rules = await prisma.agentPolicyRule.findMany({
    where: { spaceId, enabled: true },
    select: { id: true, kind: true, params: true, effect: true, enabled: true },
  })
  if (rules.length === 0) return { verdict: 'pass' }
  const parsed = def.paramsSchema.safeParse(params)
  const spendKrw = def.spendKrw ? (parsed.success ? def.spendKrw(parsed.data) : undefined) : null
  return evaluatePolicy(rules, { actionType: def.actionType, spendKrw, params }, now)
}
