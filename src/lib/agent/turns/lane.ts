import { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { withTxRetry } from '@/lib/concurrency'

/**
 * Hermes 실행 칸(lane). 인스턴스 하나에 run 하나 — 키는 (agentId, lane), 토큰이 아니라 칸에 묶는다.
 * 칸은 연결기가 "run 종료 확인"을 알릴 때만 비고(releaseLane), runId 를 잃으면 uncertain 으로 막혀
 * 관리자(scripts/agent-lane.ts)가 풀 때까지 어떤 연결기도 claim 하지 못한다(fail-closed).
 * 잠금 순서: 에이전트 advisory → 칸 행 → 스레드 advisory → Job → 턴 → 자격. 에이전트 잠금은 claim·관리자 해제·모드·등급 변경이 공유한다.
 */
export type HermesLane = 'all' | 'trusted' | 'untrusted'
export type HermesLaneMode = 'all' | 'split'

/** 토큰 등급이 에이전트 분리 모드와 맞지 않음 — 라우트가 403 으로 바꾼다. */
export class LaneForbiddenError extends Error {
  constructor() {
    super('연결기 토큰 등급이 에이전트 설정과 맞지 않습니다')
    this.name = 'LaneForbiddenError'
  }
}

/** split 이면 등급 있는 토큰만(등급이 칸), 아니면 등급 없는 토큰만 'all'. 맞지 않으면 null. */
export function laneFor(mode: string, turnTrust: string | null): HermesLane | null {
  if (mode === 'split')
    return turnTrust === 'trusted' || turnTrust === 'untrusted' ? turnTrust : null
  return turnTrust === null ? 'all' : null
}

/** 에이전트별 advisory 잠금과 존재 확인. 스레드 잠금 안의 runGate 행 UPDATE 와 교착하지 않도록 행은 잠그지 않는다. */
async function lockAgent(tx: Prisma.TransactionClient, agentId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`agent-hermes-lane:${agentId}`}))`
  return tx.spaceAgent.findUnique({ where: { id: agentId }, select: { id: true } })
}

/** 현재 에이전트 모드·토큰 등급으로 칸을 정한다. 폐기·만료·다른 에이전트 토큰이거나 맞지 않으면 LaneForbiddenError. */
export async function resolveLane(
  db: Prisma.TransactionClient,
  agentId: string,
  tokenId: string
): Promise<HermesLane> {
  const agent = await db.spaceAgent.findUnique({
    where: { id: agentId },
    select: { hermesLaneMode: true },
  })
  const token = await db.workerToken.findUnique({
    where: { id: tokenId },
    select: { agentId: true, turnTrust: true, revokedAt: true, expiresAt: true },
  })
  if (
    !agent ||
    !token ||
    token.agentId !== agentId ||
    token.revokedAt ||
    token.expiresAt.getTime() <= Date.now()
  )
    throw new LaneForbiddenError()
  const lane = laneFor(agent.hermesLaneMode, token.turnTrust)
  if (!lane) throw new LaneForbiddenError()
  return lane
}

/** 칸이 비어 있는가(막힘 없음) — 잠금 없는 사전 확인용. 행이 없으면 비어 있다. */
export async function laneIsFree(agentId: string, lane: HermesLane): Promise<boolean> {
  const row = await prisma.agentExecutorLane.findUnique({
    where: { agentId_lane: { agentId, lane } },
    select: { busyTurnId: true, uncertainAt: true },
  })
  return !row || (!row.busyTurnId && !row.uncertainAt)
}

/**
 * claim 트랜잭션 맨 앞: 에이전트 잠금 → 모드·토큰 등급 다시 읽기(인증 시점 값은 안 씀) → 칸 행 만들고 잠금.
 * 기대한 칸과 다르면 LaneForbiddenError. 칸이 busy·uncertain 이면 false.
 */
export async function enterLane(
  tx: Prisma.TransactionClient,
  c: { agentId: string; tokenId: string; lane: HermesLane }
): Promise<boolean> {
  if (!(await lockAgent(tx, c.agentId))) throw new LaneForbiddenError()
  if ((await resolveLane(tx, c.agentId, c.tokenId)) !== c.lane) throw new LaneForbiddenError()
  await tx.$executeRaw`
    INSERT INTO "AgentExecutorLane" ("agentId", "lane", "updatedAt")
    VALUES (${c.agentId}, ${c.lane}, now()) ON CONFLICT DO NOTHING`
  const [row] = await tx.$queryRaw<Array<{ busyTurnId: string | null; uncertainAt: Date | null }>>`
    SELECT "busyTurnId", "uncertainAt" FROM "AgentExecutorLane"
    WHERE "agentId" = ${c.agentId} AND "lane" = ${c.lane} FOR UPDATE`
  return !row.busyTurnId && !row.uncertainAt
}

export const markLaneBusy = (
  tx: Prisma.TransactionClient,
  c: { agentId: string; lane: HermesLane },
  turnId: string
) =>
  tx.agentExecutorLane.update({
    where: { agentId_lane: { agentId: c.agentId, lane: c.lane } },
    data: { busyTurnId: turnId },
  })

/**
 * 연결기의 "run 종료 확인" — busyTurnId 가 이 턴일 때만 처리하는 멱등 연산.
 * uncertainAt 이 있는 칸은 건드리지 않는다(해제는 감사되는 관리자 스크립트만).
 * uncertain 이면 busy 를 유지한 채 uncertain 으로 표시, 아니면 칸을 비운다.
 */
export async function releaseLane(
  agentId: string,
  turnId: string,
  uncertain: boolean,
  /** 호출자 칸. 주면 그 칸만 처리한다(다른 신뢰 등급 토큰이 남의 칸을 건드리지 못하게). 서버 내부 해제는 생략. */
  lane?: HermesLane
): Promise<void> {
  await withTxRetry(() =>
    prisma.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<Array<{ lane: string; uncertainAt: Date | null }>>`
        SELECT "lane", "uncertainAt" FROM "AgentExecutorLane"
        WHERE "agentId" = ${agentId} AND "busyTurnId" = ${turnId}
          AND (${lane ?? null}::text IS NULL OR "lane" = ${lane ?? null}) FOR UPDATE`
      if (!row || row.uncertainAt) return
      await tx.agentExecutorLane.update({
        where: { agentId_lane: { agentId, lane: row.lane } },
        data: uncertain
          ? { uncertainAt: new Date(), uncertainTurnId: turnId }
          : { busyTurnId: null },
      })
    })
  )
}

/** 30분 넘게 막힌 칸 — busy 인데 턴이 끝났거나(연결기가 종료 확인을 안 알림) uncertain 인 칸. 크론 알림용. */
export const STUCK_LANE_MS = 30 * 60_000
export async function stuckLanes(now: Date) {
  const cutoff = new Date(now.getTime() - STUCK_LANE_MS)
  return prisma.$queryRaw<
    Array<{ agentId: string; lane: string; busyTurnId: string | null; uncertainAt: Date | null }>
  >`
    SELECT l."agentId", l."lane", l."busyTurnId", l."uncertainAt" FROM "AgentExecutorLane" l
    WHERE l."updatedAt" < ${cutoff} AND (
      l."uncertainAt" IS NOT NULL OR (l."busyTurnId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "AgentTurn" t WHERE t.id = l."busyTurnId" AND t.status = 'RUNNING')))`
}

export async function listLanes(agentId?: string) {
  return prisma.agentExecutorLane.findMany({
    where: agentId ? { agentId } : {},
    orderBy: [{ agentId: 'asc' }, { lane: 'asc' }],
  })
}

/**
 * 칸 해제(사유·행위자 필수, 감사 기록). 에이전트 advisory → 칸 순으로 잠근다.
 * 기본은 uncertain 칸만. forceBusy 는 uncertain 아닌 busy 칸의 턴이 RUNNING 이 아니고 updatedAt 이후 30분 이상일 때만 허용한다.
 * 두 해제 경로 모두 관리자가 Hermes run 종료를 먼저 확인해야 한다. uncertain 관리자 해제에는 턴 상태·경과 시간 조건을 적용하지 않는다.
 */
export async function clearLane(
  agentId: string,
  lane: string,
  actor: string,
  reason: string,
  opts: { forceBusy?: boolean } = {}
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!reason.trim() || !actor.trim()) return { ok: false, error: '사유와 행위자가 필요합니다' }
  return prisma.$transaction(async (tx) => {
    if (!(await lockAgent(tx, agentId))) return { ok: false as const, error: '에이전트 없음' }
    const [row] = await tx.$queryRaw<
      Array<{
        busyTurnId: string | null
        uncertainAt: Date | null
        uncertainTurnId: string | null
        updatedAt: Date
      }>
    >`SELECT "busyTurnId", "uncertainAt", "uncertainTurnId", "updatedAt" FROM "AgentExecutorLane"
      WHERE "agentId" = ${agentId} AND "lane" = ${lane} FOR UPDATE`
    if (!row) return { ok: false as const, error: '칸 없음' }
    if (!row.uncertainAt) {
      if (!row.busyTurnId) return { ok: false as const, error: '이미 비어 있습니다' }
      if (!opts.forceBusy)
        return { ok: false as const, error: 'busy 칸입니다(uncertain 아님) — --force-busy 필요' }
      const turn = await tx.agentTurn.findUnique({
        where: { id: row.busyTurnId },
        select: { status: true },
      })
      if (turn?.status === 'RUNNING')
        return { ok: false as const, error: '턴이 아직 RUNNING 이라 풀 수 없습니다' }
      if (Date.now() - row.updatedAt.getTime() < STUCK_LANE_MS)
        return { ok: false as const, error: '칸 갱신 후 30분이 지나지 않아 풀 수 없습니다' }
    }
    await tx.agentExecutorLane.update({
      where: { agentId_lane: { agentId, lane } },
      data: { busyTurnId: null, uncertainAt: null, uncertainTurnId: null },
    })
    await tx.adminAuditLog.create({
      data: {
        actorUserId: actor,
        action: row.uncertainAt ? 'agent-lane.clear-uncertain' : 'agent-lane.clear-busy',
        targetType: 'AgentExecutorLane',
        targetId: `${agentId}:${lane}`,
        meta: {
          reason,
          busyTurnId: row.busyTurnId,
          uncertainTurnId: row.uncertainTurnId,
          uncertainAt: row.uncertainAt?.toISOString() ?? null,
        },
      },
    })
    return { ok: true as const }
  })
}

/**
 * 에이전트 전용 토큰의 신뢰 등급(turnTrust) 설정(사유·행위자 필수, 감사 기록). 사용 이력이 있거나 칸이 busy·uncertain 이면 거부한다.
 * 에이전트 advisory → 칸 순으로 잠가 claim 과 직렬이다.
 */
export async function setTokenTrust(
  tokenId: string,
  trust: 'trusted' | 'untrusted' | null,
  actor: string,
  reason: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!reason.trim() || !actor.trim()) return { ok: false, error: '사유와 행위자가 필요합니다' }
  const head = await prisma.workerToken.findUnique({
    where: { id: tokenId },
    select: { agentId: true },
  })
  if (!head?.agentId) return { ok: false, error: '에이전트 전용 토큰이 아닙니다' }
  const agentId = head.agentId
  return prisma.$transaction(async (tx) => {
    if (!(await lockAgent(tx, agentId))) return { ok: false as const, error: '에이전트 없음' }
    const lanes = await tx.$queryRaw<
      Array<{ lane: string; busyTurnId: string | null; uncertainAt: Date | null }>
    >`
      SELECT "lane", "busyTurnId", "uncertainAt" FROM "AgentExecutorLane"
      WHERE "agentId" = ${agentId} FOR UPDATE`
    const busy = lanes.filter((l) => l.busyTurnId || l.uncertainAt)
    if (busy.length > 0)
      return {
        ok: false as const,
        error: `막힌 칸이 있어 바꿀 수 없습니다: ${busy.map((l) => l.lane).join(', ')}`,
      }
    const token = await tx.workerToken.findUnique({
      where: { id: tokenId },
      select: { turnTrust: true, lastUsedAt: true },
    })
    if (!token) return { ok: false as const, error: '토큰 없음' }
    if (token.lastUsedAt)
      return {
        ok: false as const,
        error: '이미 사용한 토큰은 등급을 바꿀 수 없습니다. 폐기 후 새로 발급하세요',
      }
    await tx.workerToken.update({ where: { id: tokenId }, data: { turnTrust: trust } })
    await tx.adminAuditLog.create({
      data: {
        actorUserId: actor,
        action: 'agent-lane.token-trust',
        targetType: 'WorkerToken',
        targetId: tokenId,
        meta: { agentId, from: token.turnTrust, to: trust, reason },
      },
    })
    return { ok: true as const }
  })
}

/**
 * 분리 모드 전환 — 에이전트 advisory 잠금 아래 칸 행을 모두 잠가 확인한다(모두 idle·uncertain 없음).
 * claim 도 같은 에이전트 잠금 아래에서 모드를 다시 읽으므로 전환과 겹쳐도 불일치 claim 이 없다.
 * 쓸 수 없으면 이유를 돌려준다.
 */
export async function switchLaneMode(
  agentId: string,
  mode: HermesLaneMode,
  actor: string,
  reason: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (mode !== 'all' && mode !== 'split') return { ok: false, error: '모드는 all|split' }
  if (!reason.trim() || !actor.trim()) return { ok: false, error: '사유와 행위자가 필요합니다' }
  return prisma.$transaction(async (tx) => {
    if (!(await lockAgent(tx, agentId))) return { ok: false as const, error: '에이전트 없음' }
    const agent = await tx.spaceAgent.findUnique({
      where: { id: agentId },
      select: { hermesLaneMode: true, executor: true },
    })
    if (!agent || agent.executor !== 'hermes')
      return { ok: false as const, error: 'hermes 에이전트가 아닙니다' }
    const lanes = await tx.$queryRaw<
      Array<{ lane: string; busyTurnId: string | null; uncertainAt: Date | null }>
    >`SELECT "lane", "busyTurnId", "uncertainAt" FROM "AgentExecutorLane"
      WHERE "agentId" = ${agentId} FOR UPDATE`
    const busy = lanes.filter((l) => l.busyTurnId || l.uncertainAt)
    if (busy.length > 0)
      return {
        ok: false as const,
        error: `막힌 칸이 있어 전환할 수 없습니다: ${busy.map((l) => l.lane).join(', ')}`,
      }
    if (agent.hermesLaneMode === mode) return { ok: true as const }
    await tx.spaceAgent.update({ where: { id: agentId }, data: { hermesLaneMode: mode } })
    await tx.adminAuditLog.create({
      data: {
        actorUserId: actor,
        action: 'agent-lane.switch-mode',
        targetType: 'SpaceAgent',
        targetId: agentId,
        meta: { from: agent.hermesLaneMode, to: mode, reason },
      },
    })
    return { ok: true as const }
  })
}
