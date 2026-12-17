/** Hermes 실행 칸(lane)·run-ended·턴 상태 API e2e — 실 DB, 실제 병렬 연결. */
import { Client } from 'pg'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { generateWorkerToken } from '@/lib/worker-auth'
import { downloadSlackImage } from '@/lib/agent/turns/context'
import { claimHermesTurn, createTurn, finishTurn, reapExpired } from '@/lib/agent/turns/queue'
import {
  LaneForbiddenError,
  STUCK_LANE_MS,
  clearLane,
  enterLane,
  setTokenTrust,
  releaseLane,
  stuckLanes,
  switchLaneMode,
} from '@/lib/agent/turns/lane'
import { GET as claim } from '../claim/route'
import { GET as turnStatus } from '../[turnId]/route'
import { POST as runEnded } from '../[turnId]/run-ended/route'
import { POST as postResult } from '../[turnId]/result/route'
import { GET as getFile } from '../[turnId]/files/[fileId]/route'

jest.mock('next/server', () => ({
  ...jest.requireActual('next/server'),
  after: jest.fn(),
}))
jest.mock('@/lib/agent/turns/workdeck-executor', () => ({ runAndFinishTurn: jest.fn() }))
jest.mock('@/lib/agent/turns/context', () => ({
  ...jest.requireActual('@/lib/agent/turns/context'),
  downloadSlackImage: jest.fn(),
}))
jest.mock('@/lib/slack/client', () => ({ slackApi: jest.fn(), slackGet: jest.fn() }))
jest.mock('@/lib/slack/token-crypto', () => ({ decryptBotToken: () => 'xoxb-test' }))

const RUN = Boolean(process.env.DATABASE_URL)
const d = RUN ? describe : describe.skip

const SPACE_ID = 'e2e00000-0000-4000-8000-0000000000e1'
const USER_ID = 'e2e00000-0000-4000-8000-0000000000e2'
const AGENT = 'e2elaneagent00000000e1'
const OTHER = 'e2elaneagent00000000e2'
const DAY = 24 * 3600_000

d('Hermes 실행 칸 (실 DB)', () => {
  const keys: Record<string, string> = {}
  const ids: Record<string, string> = {}
  let seq = 0
  const mk = async (untrustedContext = false, agentId = AGENT) => {
    const n = ++seq
    return (
      await createTurn({
        spaceId: SPACE_ID,
        agentId,
        executor: 'hermes',
        channelId: 'C1',
        threadTs: `${n}.0`,
        messageTs: `${n}.000001`,
        requesterUserId: USER_ID,
        requesterSlackUserId: 'U1',
        input: { text: 'hi', history: [], historySource: 'none', files: [], notes: [] },
        untrustedContext,
      })
    ).id
  }
  const mkToken = async (name: string, agentId: string, turnTrust: string | null) => {
    const { token, tokenHash } = generateWorkerToken()
    keys[name] = token
    ids[name] = (
      await prisma.workerToken.create({
        data: {
          spaceId: SPACE_ID,
          name,
          tokenHash,
          agentId,
          turnTrust,
          expiresAt: new Date(Date.now() + DAY),
        },
      })
    ).id
  }
  const req = (url: string, key: string, body?: unknown) =>
    new NextRequest(url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'x-worker-api-key': key, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  const claimAs = (name: string) =>
    claim(req('http://x/api/agent-turns/claim?workerId=w1', keys[name]))
  const ended = (turnId: string, name: string, body?: unknown) =>
    runEnded(req(`http://x/api/agent-turns/${turnId}/run-ended`, keys[name], body ?? {}), {
      params: Promise.resolve({ turnId }),
    })
  const lane = (l: string, agentId = AGENT) =>
    prisma.agentExecutorLane.findUnique({ where: { agentId_lane: { agentId, lane: l } } })
  const setMode = (mode: string, agentId = AGENT) =>
    prisma.spaceAgent.update({ where: { id: agentId }, data: { hermesLaneMode: mode } })
  const claimLib = (name: string) => claimHermesTurn(AGENT, 'w', ids[name])

  const cleanup = async () => {
    await prisma.agentTurn.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.workerToken.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.spaceAgent.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.spaceMember.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.space.deleteMany({ where: { id: SPACE_ID } })
    await prisma.user.deleteMany({ where: { id: USER_ID } })
  }

  beforeAll(async () => {
    await cleanup()
    await prisma.user.create({ data: { id: USER_ID, email: 'e2e-lane@throwaway.test', name: 'L' } })
    await prisma.space.create({ data: { id: SPACE_ID, name: 'E2E Lane', type: 'PERSONAL' } })
    await prisma.spaceMember.create({
      data: { spaceId: SPACE_ID, userId: USER_ID, role: 'MEMBER' },
    })
    for (const id of [AGENT, OTHER])
      await prisma.spaceAgent.create({
        data: { id, spaceId: SPACE_ID, name: id, kind: 'agent', scopes: [], executor: 'hermes' },
      })
    await mkToken('plain', AGENT, null)
    await mkToken('plain2', AGENT, null)
    await mkToken('trusted', AGENT, 'trusted')
    await mkToken('untrusted', AGENT, 'untrusted')
    await mkToken('other', OTHER, null)
  })
  afterAll(async () => {
    await cleanup()
    await prisma.$disconnect()
  })
  afterEach(async () => {
    await prisma.agentTurn.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.agentExecutorLane.deleteMany({ where: { agentId: { in: [AGENT, OTHER] } } })
    await prisma.adminAuditLog.deleteMany({
      where: { action: { startsWith: 'agent-lane.' } },
    })
    await prisma.workerToken.updateMany({ where: { spaceId: SPACE_ID }, data: { revokedAt: null } })
    await setMode('all')
    jest.restoreAllMocks()
  })

  it('같은 칸 claim 동시(서로 다른 스레드, 토큰 달라도) → RUNNING 하나', async () => {
    await mk()
    await mk()
    const rs = await Promise.all([claimLib('plain'), claimLib('plain2'), claimLib('plain')])
    expect(rs.filter(Boolean)).toHaveLength(1)
    expect(await prisma.agentTurn.count({ where: { spaceId: SPACE_ID, status: 'RUNNING' } })).toBe(
      1
    )
    expect((await lane('all'))?.busyTurnId).toBe(rs.find(Boolean)!.id)
  })

  it('칸 busy 인 채 기한 만료·취소 → 칸 그대로 busy, 다음 claim null, run-ended 뒤 claim 가능', async () => {
    const a = await mk()
    expect((await claimLib('plain'))?.id).toBe(a)
    await prisma.agentTurn.update({
      where: { id: a },
      data: { deadlineAt: new Date(Date.now() - 1000) },
    })
    await reapExpired({ endsAt: Date.now() + 60_000 })
    expect((await prisma.agentTurn.findUniqueOrThrow({ where: { id: a } })).status).toBe('FAILED')
    const b = await mk()
    expect(await claimLib('plain')).toBeNull()
    expect((await lane('all'))?.busyTurnId).toBe(a)
    // 취소(finishTurn 실패 종료)도 칸을 비우지 않는다
    expect(await finishTurn(a, { ok: false, error: 'x' }, 'x')).toBe(false)
    expect((await ended(a, 'plain')).status).toBe(200)
    expect((await lane('all'))?.busyTurnId).toBeNull()
    expect((await claimLib('plain'))?.id).toBe(b)
  })

  it('run-ended {uncertain} → 같은 칸은 어떤 토큰으로도 claim null, 다른 lane 은 가능, 스크립트 해제 뒤 가능', async () => {
    await setMode('split')
    const t1 = await mk(false)
    const u1 = await mk(true)
    expect((await claimLib('trusted'))?.id).toBe(t1)
    expect((await ended(t1, 'trusted', { uncertain: true })).status).toBe(200)
    expect(await lane('trusted')).toMatchObject({ busyTurnId: t1, uncertainTurnId: t1 })
    const t2 = await mk(false)
    expect(await claimLib('trusted')).toBeNull()
    await mkToken('trusted2', AGENT, 'trusted')
    expect(await claimLib('trusted2')).toBeNull()
    expect((await claimLib('untrusted'))?.id).toBe(u1)
    // 해제는 사유 필수 + 감사 기록
    expect(await clearLane(AGENT, 'trusted', 'tester', ' ')).toMatchObject({ ok: false })
    expect(await clearLane(AGENT, 'trusted', 'tester', 'runId 유실 확인 후 해제')).toEqual({
      ok: true,
    })
    expect(
      await prisma.adminAuditLog.count({ where: { action: 'agent-lane.clear-uncertain' } })
    ).toBe(1)
    expect((await claimLib('trusted2'))?.id).toBe(t2)
  })

  it('uncertain 처리 뒤 같은 턴의 일반 run-ended 재전송 → 칸 그대로 막힘', async () => {
    const a = await mk()
    await claimLib('plain')
    await ended(a, 'plain', { uncertain: true })
    await ended(a, 'plain', { uncertain: false })
    await ended(a, 'plain')
    expect(await lane('all')).toMatchObject({ busyTurnId: a, uncertainTurnId: a })
    expect((await lane('all'))?.uncertainAt).not.toBeNull()
    await mk()
    expect(await claimLib('plain')).toBeNull()
  })

  it('run-ended 에 다른 턴 id → 무시(200, 칸 그대로), 다른 에이전트 턴 404', async () => {
    const a = await mk()
    const other = await mk(false, OTHER)
    await claimLib('plain')
    const stray = await mk()
    expect((await ended(stray, 'plain')).status).toBe(200)
    expect((await lane('all'))?.busyTurnId).toBe(a)
    expect((await ended(other, 'plain')).status).toBe(404)
    expect((await lane('all'))?.busyTurnId).toBe(a)
  })

  it('분리 모드: trusted 토큰은 untrustedContext=false 만, untrusted 토큰은 true 만, 등급 없는 토큰 403', async () => {
    await setMode('split')
    const u = await mk(true)
    expect(await claimLib('trusted')).toBeNull()
    const t = await mk(false)
    expect((await claimLib('trusted'))?.id).toBe(t)
    expect((await claimLib('untrusted'))?.id).toBe(u)
    expect((await claimAs('plain')).status).toBe(403)
    await expect(claimLib('plain')).rejects.toBeInstanceOf(LaneForbiddenError)
    // 마지막 등급 토큰을 폐기해도 모드는 유지된다
    await prisma.workerToken.updateMany({
      where: { spaceId: SPACE_ID, turnTrust: { not: null } },
      data: { revokedAt: new Date() },
    })
    expect(
      (await prisma.spaceAgent.findUniqueOrThrow({ where: { id: AGENT } })).hermesLaneMode
    ).toBe('split')
    expect((await claimAs('plain')).status).toBe(403)
  })

  it('all 모드에서 등급 있는 토큰 → 403', async () => {
    await mk()
    expect((await claimAs('trusted')).status).toBe(403)
    await expect(claimLib('trusted')).rejects.toBeInstanceOf(LaneForbiddenError)
    expect((await claimAs('plain')).status).toBe(200)
  })

  it('모드 전환: 칸 busy·uncertain 이면 거부, 모두 idle 이면 전환(감사 기록)', async () => {
    const a = await mk()
    await claimLib('plain')
    expect(await switchLaneMode(AGENT, 'split', 'tester', 'x')).toMatchObject({ ok: false })
    await ended(a, 'plain', { uncertain: true })
    expect(await switchLaneMode(AGENT, 'split', 'tester', 'x')).toMatchObject({ ok: false })
    await clearLane(AGENT, 'all', 'tester', 'x')
    expect(await switchLaneMode(AGENT, 'split', 'tester', 'x')).toEqual({ ok: true })
    expect(
      (await prisma.spaceAgent.findUniqueOrThrow({ where: { id: AGENT } })).hermesLaneMode
    ).toBe('split')
    expect(await prisma.adminAuditLog.count({ where: { action: 'agent-lane.switch-mode' } })).toBe(
      1
    )
    await prisma.adminAuditLog.deleteMany({ where: { action: 'agent-lane.switch-mode' } })
  })

  it('전환과 claim 동시 실행 → 불일치 claim 없음(전환 성공이면 all 토큰 claim 은 403, 아니면 claim 성공·전환 거부)', async () => {
    for (let i = 0; i < 8; i++) {
      await prisma.agentExecutorLane.deleteMany({ where: { agentId: AGENT } })
      await prisma.agentTurn.deleteMany({ where: { spaceId: SPACE_ID } })
      await setMode('all')
      const u = await mk(true) // 칸 행이 아직 없는 상태
      const [sw, cl] = await Promise.allSettled([
        switchLaneMode(AGENT, 'split', 'tester', 'race'),
        claimLib('plain'),
      ])
      const switched = sw.status === 'fulfilled' && sw.value.ok
      const claimed = cl.status === 'fulfilled' && cl.value !== null
      expect(switched && claimed).toBe(false)
      if (switched) {
        expect(cl.status).toBe('rejected')
        expect((await prisma.agentTurn.findUniqueOrThrow({ where: { id: u } })).status).toBe(
          'QUEUED'
        )
      } else {
        expect(claimed).toBe(true)
      }
    }
    await prisma.adminAuditLog.deleteMany({ where: { action: 'agent-lane.switch-mode' } })
  })

  it('all 토큰 인증 직후 split 전환이 먼저 커밋되면 그 claim 은 거부, 비신뢰 턴 미배정', async () => {
    const u = await mk(true)
    // 인증은 통과한 뒤(요청 시점 값) 전환이 커밋된 상황을 라이브러리 호출로 재현한다.
    await setMode('split')
    await expect(claimLib('plain')).rejects.toBeInstanceOf(LaneForbiddenError)
    expect((await prisma.agentTurn.findUniqueOrThrow({ where: { id: u } })).status).toBe('QUEUED')
  })

  it('claim 뒤 요청자 허용 재확인 실패 → 턴 FAILED, 칸 해제, 다음 claim 가능', async () => {
    const a = await mk()
    await prisma.spaceMember.deleteMany({ where: { spaceId: SPACE_ID } })
    try {
      expect(await (await claimAs('plain')).json()).toEqual({ turn: null })
    } finally {
      await prisma.spaceMember.create({
        data: { spaceId: SPACE_ID, userId: USER_ID, role: 'MEMBER' },
      })
    }
    expect((await prisma.agentTurn.findUniqueOrThrow({ where: { id: a } })).status).toBe('FAILED')
    expect((await lane('all'))?.busyTurnId).toBeNull()
    const b = await mk()
    expect((await (await claimAs('plain')).json()).turn.id).toBe(b)
  })

  it('claim 재확인 중 예외 → 턴 FAILED, 칸 해제', async () => {
    const a = await mk()
    jest.spyOn(prisma.user, 'findUnique').mockRejectedValueOnce(new Error('boom'))
    jest.spyOn(console, 'error').mockImplementation(() => {})
    expect(await (await claimAs('plain')).json()).toEqual({ turn: null })
    expect((await prisma.agentTurn.findUniqueOrThrow({ where: { id: a } })).status).toBe('FAILED')
    expect((await lane('all'))?.busyTurnId).toBeNull()
  })

  it('claim 거부 해제는 uncertain 칸을 건드리지 않는다(releaseLane)', async () => {
    const a = await mk()
    await claimLib('plain')
    await releaseLane(AGENT, a, true)
    await releaseLane(AGENT, a, false)
    expect((await lane('all'))?.uncertainAt).not.toBeNull()
    expect((await lane('all'))?.busyTurnId).toBe(a)
  })

  it('턴 상태 API: 정상 {status}, 다른 에이전트 턴 404, 인증 없음 401', async () => {
    const a = await mk()
    const other = await mk(false, OTHER)
    const call = (id: string, key?: string) =>
      turnStatus(
        new NextRequest(`http://x/api/agent-turns/${id}`, {
          headers: key ? { 'x-worker-api-key': key } : {},
        }),
        { params: Promise.resolve({ turnId: id }) }
      )
    const ok = await call(a, keys.plain)
    expect(await ok.json()).toEqual({ status: 'QUEUED' })
    expect(ok.headers.get('Cache-Control')).toBe('no-store')
    expect((await call(other, keys.plain)).status).toBe(404)
    expect((await call(a)).status).toBe(401)
    expect((await ended(a, 'plain')).status).toBe(200)
    expect(
      (
        await runEnded(
          new NextRequest(`http://x/api/agent-turns/${a}/run-ended`, { method: 'POST' }),
          {
            params: Promise.resolve({ turnId: a }),
          }
        )
      ).status
    ).toBe(401)
  })

  it('stuckLanes: 30분 넘게 turn 이 끝난 채 busy 거나 uncertain 인 칸만', async () => {
    const a = await mk()
    await claimLib('plain')
    // 같은 DB 의 다른 e2e 파일 칸이 섞이지 않게 이 에이전트 것만 본다.
    const stuck = async (at: Date) => (await stuckLanes(at)).filter((l) => l.agentId === AGENT)
    const now = new Date(Date.now() + 31 * 60_000)
    expect(await stuck(now)).toHaveLength(0) // 턴이 RUNNING
    await finishTurn(a, { ok: true, text: 'x' }, 'x')
    expect(await stuck(new Date())).toHaveLength(0) // 30분 전
    expect(await stuck(now)).toHaveLength(1)
  })

  it('S3: 사전 판정은 통과했지만 에이전트 잠금 대기 중 split 전환이 커밋되면 enterLane 재확인이 거부한다', async () => {
    const u = await mk(true)
    // 풀 연결을 쓰지 않도록 별도 pg 연결이 같은 에이전트 advisory 잠금을 쥔다.
    const holder = new Client({ connectionString: process.env.DATABASE_URL })
    let claimP: Promise<{ v: unknown } | { e: unknown }> | undefined
    try {
      await holder.connect()
      await holder.query('BEGIN')
      await holder.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `agent-hermes-lane:${AGENT}`,
      ])
      const {
        rows: [{ pid }],
      } = await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      claimP = claimLib('plain').then(
        (v) => ({ v }),
        (e) => ({ e })
      )
      // 단순 쿼리 문자열이 아니라 이 holder 의 advisory 잠금을 실제 기다리는 연결을 확인한다.
      let waited = false
      for (let i = 0; i < 100 && !waited; i++) {
        const [{ n }] = await prisma.$queryRaw<Array<{ n: bigint }>>`
          SELECT count(*) AS n FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND wait_event = 'advisory'
            AND ${pid}::int = ANY(pg_blocking_pids(pid))`
        waited = Number(n) > 0
        if (!waited) await new Promise((r) => setTimeout(r, 20))
      }
      expect(waited).toBe(true)
      // claim 이 사전 판정(all)을 통과해 잠금에서 막혀 있는 동안 split 으로 바꿔 커밋한다.
      await holder.query(
        `UPDATE "SpaceAgentIdentity" SET "hermesLaneMode" = 'split' WHERE id = $1`,
        [AGENT]
      )
      await holder.query('COMMIT')
      const r = await claimP
      expect('e' in r && r.e).toBeInstanceOf(LaneForbiddenError)
      expect((await prisma.agentTurn.findUniqueOrThrow({ where: { id: u } })).status).toBe('QUEUED')
    } finally {
      // 실패 시에도 연결 종료로 트랜잭션·잠금을 해제한 뒤 진행 중 claim 을 회수한다.
      try {
        await holder.end()
      } finally {
        await claimP
      }
    }
  })

  it('S2: untrusted 토큰은 trusted 칸을 풀거나 uncertain 표시할 수 없고 그 턴 상태도 못 본다', async () => {
    await setMode('split')
    const t = await mk(false)
    expect((await claimLib('trusted'))?.id).toBe(t)
    expect((await ended(t, 'untrusted', { uncertain: true })).status).toBe(404)
    expect((await ended(t, 'untrusted')).status).toBe(404)
    expect(await lane('trusted')).toMatchObject({ busyTurnId: t, uncertainAt: null })
    await releaseLane(AGENT, t, false, 'untrusted') // 라이브러리 수준에서도 칸이 다르면 무시
    expect((await lane('trusted'))?.busyTurnId).toBe(t)
    const status = (name: string) =>
      turnStatus(
        new NextRequest(`http://x/api/agent-turns/${t}`, {
          headers: { 'x-worker-api-key': keys[name] },
        }),
        { params: Promise.resolve({ turnId: t }) }
      )
    expect((await status('untrusted')).status).toBe(404)
    expect((await status('trusted')).status).toBe(200)
    expect((await ended(t, 'trusted')).status).toBe(200)
    expect((await lane('trusted'))?.busyTurnId).toBeNull()
  })

  it('P1: split 양쪽 RUNNING 턴에 상대 등급 결과·첨부 요청 → 404, 턴 종료·다운로드 없음', async () => {
    await setMode('split')
    const trusted = await mk(false)
    const untrusted = await mk(true)
    expect((await claimLib('trusted'))?.id).toBe(trusted)
    expect((await claimLib('untrusted'))?.id).toBe(untrusted)
    const download = downloadSlackImage as jest.Mock
    download.mockClear()
    // 실제 첨부가 있어도 칸 경계에서 먼저 거부되어 Slack 자격·다운로드에 도달하지 않는다.
    for (const [turnId, opposite] of [
      [trusted, 'untrusted'],
      [untrusted, 'trusted'],
    ]) {
      await prisma.agentTurn.update({
        where: { id: turnId },
        data: {
          input: {
            text: 'hi',
            history: [],
            historySource: 'none',
            notes: [],
            files: [
              {
                id: 'F1',
                name: 'a.png',
                mimetype: 'image/png',
                size: 1,
                url: 'https://files.slack.com/test',
              },
            ],
          },
        },
      })
      const result = await postResult(
        req(`http://x/api/agent-turns/${turnId}/result`, keys[opposite], {
          ok: true,
          text: '위조 결과',
        }),
        { params: Promise.resolve({ turnId }) }
      )
      expect(result.status).toBe(404)
      expect(
        (
          await getFile(req(`http://x/api/agent-turns/${turnId}/files/F1`, keys[opposite]), {
            params: Promise.resolve({ turnId, fileId: 'F1' }),
          })
        ).status
      ).toBe(404)
      expect(await prisma.agentTurn.findUniqueOrThrow({ where: { id: turnId } })).toMatchObject({
        status: 'RUNNING',
        finishedAt: null,
      })
    }
    expect(download).not.toHaveBeenCalled()
    expect(await lane('trusted')).toMatchObject({ busyTurnId: trusted, uncertainAt: null })
    expect(await lane('untrusted')).toMatchObject({ busyTurnId: untrusted, uncertainAt: null })
  })

  it('S1: busy 칸 해제 — --force-busy + 턴 종료 + 칸 갱신 후 30분 이상일 때만(감사 기록)', async () => {
    const a = await mk()
    await claimLib('plain')
    await prisma.agentExecutorLane.update({
      where: { agentId_lane: { agentId: AGENT, lane: 'all' } },
      data: { updatedAt: new Date(Date.now() - STUCK_LANE_MS) },
    })
    // 30분이 지나도 턴이 RUNNING 이면 force 여도 거부한다.
    expect(await clearLane(AGENT, 'all', 'tester', '확인', { forceBusy: true })).toMatchObject({
      ok: false,
    })
    await finishTurn(a, { ok: false, error: 'x' }, 'x') // 연결기가 run-ended 를 못 보낸 채 턴만 끝남
    await prisma.agentExecutorLane.update({
      where: { agentId_lane: { agentId: AGENT, lane: 'all' } },
      data: { updatedAt: new Date() },
    })
    expect(await clearLane(AGENT, 'all', 'tester', '최근 종료', { forceBusy: true })).toEqual({
      ok: false,
      error: '칸 갱신 후 30분이 지나지 않아 풀 수 없습니다',
    })
    expect((await lane('all'))?.busyTurnId).toBe(a)
    expect(await prisma.adminAuditLog.count({ where: { action: 'agent-lane.clear-busy' } })).toBe(0)
    await prisma.agentExecutorLane.update({
      where: { agentId_lane: { agentId: AGENT, lane: 'all' } },
      data: { updatedAt: new Date(Date.now() - STUCK_LANE_MS) },
    })
    // 플래그 없이는 거부
    expect(await clearLane(AGENT, 'all', 'tester', '확인')).toMatchObject({ ok: false })
    expect(await clearLane(AGENT, 'all', 'tester', ' ', { forceBusy: true })).toMatchObject({
      ok: false,
    })
    expect(
      await clearLane(AGENT, 'all', 'tester', '옛 연결기 미전송', { forceBusy: true })
    ).toEqual({ ok: true })
    expect(await prisma.adminAuditLog.count({ where: { action: 'agent-lane.clear-busy' } })).toBe(1)
    await mk()
    expect(await claimLib('plain')).not.toBeNull()
  })

  it.each([
    { from: null, to: 'trusted' },
    { from: 'trusted', to: 'untrusted' },
    { from: 'untrusted', to: null },
  ] as const)('S3: lastUsedAt 있는 토큰은 $from → $to 등급 변경 거부', async ({ from, to }) => {
    await mkToken('used', AGENT, from)
    await prisma.workerToken.update({
      where: { id: ids.used },
      data: { lastUsedAt: new Date() },
    })
    expect(await setTokenTrust(ids.used, to, 'tester', '등급 변경')).toEqual({
      ok: false,
      error: '이미 사용한 토큰은 등급을 바꿀 수 없습니다. 폐기 후 새로 발급하세요',
    })
    expect(
      (await prisma.workerToken.findUniqueOrThrow({ where: { id: ids.used } })).turnTrust
    ).toBe(from)
    expect(await prisma.adminAuditLog.count({ where: { action: 'agent-lane.token-trust' } })).toBe(
      0
    )
    await prisma.workerToken.delete({ where: { id: ids.used } })
  })

  it('N1: 없는 에이전트 clear·mode 는 에이전트 없음, claim 은 LaneForbiddenError', async () => {
    const missing = `${AGENT}-missing`
    expect(await clearLane(missing, 'all', 'tester', '확인')).toEqual({
      ok: false,
      error: '에이전트 없음',
    })
    expect(await switchLaneMode(missing, 'split', 'tester', '확인')).toEqual({
      ok: false,
      error: '에이전트 없음',
    })
    await expect(claimHermesTurn(missing, 'w', ids.plain)).rejects.toBeInstanceOf(
      LaneForbiddenError
    )
    await expect(
      prisma.$transaction((tx) =>
        enterLane(tx, { agentId: missing, tokenId: ids.plain, lane: 'all' })
      )
    ).rejects.toBeInstanceOf(LaneForbiddenError)
  })

  it('S4: 토큰 등급 변경 — 칸이 busy·uncertain 이면 거부, idle 이면 변경(감사 기록)', async () => {
    await mkToken('tmp', AGENT, null)
    const a = await mk()
    await claimLib('plain')
    expect(await setTokenTrust(ids.tmp, 'trusted', 'tester', '사유')).toMatchObject({ ok: false })
    await ended(a, 'plain', { uncertain: true })
    expect(await setTokenTrust(ids.tmp, 'trusted', 'tester', '사유')).toMatchObject({ ok: false })
    await clearLane(AGENT, 'all', 'tester', '해제')
    expect(await setTokenTrust(ids.tmp, 'trusted', 'tester', ' ')).toMatchObject({ ok: false })
    expect(await setTokenTrust(ids.tmp, 'trusted', 'tester', '사유')).toEqual({ ok: true })
    expect((await prisma.workerToken.findUniqueOrThrow({ where: { id: ids.tmp } })).turnTrust).toBe(
      'trusted'
    )
    expect(await setTokenTrust(ids.tmp, null, 'tester', '되돌림')).toEqual({ ok: true })
    expect(await prisma.adminAuditLog.count({ where: { action: 'agent-lane.token-trust' } })).toBe(
      2
    )
    await prisma.adminAuditLog.deleteMany({ where: { action: 'agent-lane.token-trust' } })
    await prisma.workerToken.delete({ where: { id: ids.tmp } })
  })
})
