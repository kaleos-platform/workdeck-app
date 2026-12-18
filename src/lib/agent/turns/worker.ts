import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { authenticateWorker } from '@/lib/worker-auth'
import { laneFor, type HermesLane } from './lane'

const deny = (status: number, message: string) => NextResponse.json({ message }, { status })

/**
 * Hermes 커넥터 인증. 토큰은 에이전트 하나에 묶여 있어야 하고(agentId), 그 에이전트가
 * 같은 Space 의 ACTIVE hermes 에이전트여야 한다. 레거시 키·Space 공용 토큰은 403.
 */
export async function requireAgentWorker(
  headers: Headers
): Promise<
  { agentId: string; spaceId: string; tokenId: string; lane: HermesLane } | { error: NextResponse }
> {
  const auth = await authenticateWorker(headers, { allowAgentBound: true })
  if ('error' in auth) return { error: auth.error }
  const { scope } = auth
  if (scope.kind !== 'space' || !scope.agentId)
    return { error: deny(403, '에이전트 전용 토큰이 필요합니다') }
  const agent = await prisma.spaceAgent.findFirst({
    where: {
      id: scope.agentId,
      spaceId: scope.spaceId,
      status: 'ACTIVE',
      kind: 'agent',
      executor: 'hermes',
    },
    select: { id: true, hermesLaneMode: true },
  })
  if (!agent) return { error: deny(403, '사용할 수 없는 에이전트입니다') }
  // 분리 모드(split)면 등급 있는 토큰만, 아니면 등급 없는 토큰만. claim 은 에이전트 잠금 아래에서 다시 확인한다.
  const lane = laneFor(agent.hermesLaneMode, scope.turnTrust ?? null)
  if (!lane) return { error: deny(403, '연결기 토큰 등급이 에이전트 설정과 맞지 않습니다') }
  return { agentId: agent.id, spaceId: scope.spaceId, tokenId: scope.tokenId, lane }
}
