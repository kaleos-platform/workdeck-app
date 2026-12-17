import { prisma } from '@/lib/prisma'
import { parseStoredScopes } from '@/lib/agent/identity/principal'
import { AGENT_CHANNEL_KIND } from '@/lib/slack/tenant'
import type { ExecutorKind, MessengerAgent } from './types'
import { isUserWithdrawn } from '@/lib/account/withdrawn'

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** 호출어가 앞쪽 경계(시작·공백·구두점)에서 나온 가장 앞 위치의 에이전트 id. 같은 위치면 긴 호출어. */
export function matchCallWord(
  text: string,
  agents: { id: string; callWord: string | null }[]
): string | null {
  const t = text
    .replace(/<[^>]*>/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .toLowerCase()
  let best: { id: string; pos: number; len: number } | null = null
  for (const a of agents) {
    const w = a.callWord?.trim().toLowerCase()
    if (!w) continue
    const m = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(w)}`, 'u').exec(t)
    if (!m) continue
    if (!best || m.index < best.pos || (m.index === best.pos && w.length > best.len)) {
      best = { id: a.id, pos: m.index, len: w.length }
    }
  }
  return best?.id ?? null
}

/** 우선순위: 호출어 > (멘션) 채널 기본 > (멘션) 내장 봇 > 무시. */
export function selectAgent(i: {
  text: string
  isMention: boolean
  defaultAgentId: string | null
  agents: MessengerAgent[]
}): { kind: 'agent'; agent: MessengerAgent } | { kind: 'builtin' } | { kind: 'ignore' } {
  const called = matchCallWord(i.text, i.agents)
  const byCall = called && i.agents.find((a) => a.id === called)
  if (byCall) return { kind: 'agent', agent: byCall }
  if (!i.isMention) return { kind: 'ignore' }
  const byDefault = i.defaultAgentId && i.agents.find((a) => a.id === i.defaultAgentId)
  if (byDefault) return { kind: 'agent', agent: byDefault }
  return { kind: 'builtin' }
}

/** restrictMembers=true 이고 목록이 비면 아무도 못 쓴다(전체 허용 아님). */
export function canUseAgent(
  a: Pick<MessengerAgent, 'restrictMembers' | 'allowedUserIds'>,
  userId: string
): boolean {
  return !a.restrictMembers || a.allowedUserIds.includes(userId)
}

/** 실행 직전 재확인: 허용 목록에 있고 아직 그 Space 구성원인가. */
export async function requesterStillAllowed(
  a: Pick<MessengerAgent, 'restrictMembers' | 'allowedUserIds'>,
  spaceId: string,
  userId: string
): Promise<boolean> {
  if (!canUseAgent(a, userId)) return false
  const m = await prisma.spaceMember.findUnique({
    where: { spaceId_userId: { spaceId, userId } },
    select: { id: true },
  })
  // 대기 중이던 턴도 요청자가 그사이 탈퇴 신청했으면 실행하지 않는다.
  return m !== null && !(await isUserWithdrawn(userId))
}

export async function loadMessengerAgents(spaceId: string): Promise<MessengerAgent[]> {
  const rows = await prisma.spaceAgent.findMany({
    where: { spaceId, status: 'ACTIVE', kind: 'agent' },
    select: {
      id: true,
      name: true,
      callWord: true,
      executor: true,
      persona: true,
      model: true,
      iconUrl: true,
      restrictMembers: true,
      allowedUserIds: true,
      scopes: true,
    },
  })
  const agents: MessengerAgent[] = []
  for (const r of rows) {
    // fail closed: 알 수 없는 executor 는 프로세스 안에서 돌리지 않고 제외한다.
    if (r.executor !== 'workdeck' && r.executor !== 'hermes') {
      console.error(`[messenger] 알 수 없는 executor 라 에이전트 제외: ${r.id}`)
      continue
    }
    try {
      agents.push({
        ...r,
        executor: r.executor as ExecutorKind,
        scopes: parseStoredScopes(r.scopes),
      })
    } catch {
      console.error(`[messenger] 저장된 scope 가 올바르지 않아 에이전트 제외: ${r.id}`)
    }
  }
  return agents
}

export async function loadChannelDefaultAgentId(
  spaceId: string,
  channelId: string
): Promise<string | null> {
  const row = await prisma.spaceSlackChannel.findFirst({
    where: { spaceId, channelId, kind: AGENT_CHANNEL_KIND },
    select: { defaultAgentId: true },
  })
  return row?.defaultAgentId ?? null
}

/** 동기 경로용 1쿼리: 그 team 설치 Space 들의 활성 호출어 중 text 에 걸리는 게 있는지. */
export async function hasCallWordCandidate(teamId: string, text: string): Promise<boolean> {
  const rows = await prisma.spaceAgent.findMany({
    where: {
      status: 'ACTIVE',
      kind: 'agent',
      callWord: { not: null },
      space: { slackInstallation: { teamId } },
    },
    select: { id: true, callWord: true },
  })
  return matchCallWord(text, rows) !== null
}
