/** Hermes 큐 API e2e — 실 DB, 실제 라우트 핸들러·실제 워커 토큰 인증. Slack HTTP 는 mock. */
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { generateWorkerToken } from '@/lib/worker-auth'
import { createTurn, purgeableTurnIds } from '@/lib/agent/turns/queue'
import { verifyTurnCredential } from '@/lib/agent/identity/turn-credential'
import { GET as claim } from '../claim/route'
import { GET as getFile } from '../[turnId]/files/[fileId]/route'
import { POST as postResult } from '../[turnId]/result/route'
import { POST as browserClaim } from '../../browser/write-jobs/claim/route'
import { GET as sweep } from '../../cron/agent-conversations-sweep/route'

const afterMock = jest.fn()
jest.mock('next/server', () => ({
  ...jest.requireActual('next/server'),
  after: (fn: () => unknown) => afterMock(fn),
}))
jest.mock('@/lib/slack/client', () => ({ slackApi: jest.fn(), slackGet: jest.fn() }))
jest.mock('@/lib/slack/token-crypto', () => ({ decryptBotToken: () => 'xoxb-test' }))

const RUN = Boolean(process.env.DATABASE_URL)
const d = RUN ? describe : describe.skip

const SPACE_ID = 'e2e00000-0000-4000-8000-0000000000cc'
const USER_ID = 'e2e00000-0000-4000-8000-0000000000cd'
const HERMES_A = 'e2equeueapia0000000cc1'
const HERMES_B = 'e2equeueapib0000000cc2'
const WORKDECK = 'e2equeueapiw0000000cc3'
const DAY = 24 * 3600_000
const png = {
  id: 'F1',
  name: 'a.png',
  mimetype: 'image/png',
  size: 3,
  url: 'https://files.slack.com/f1',
}

d('Hermes 큐 API (실 DB)', () => {
  const tokens: Record<string, string> = {}
  let seq = 0
  const mk = async (agentId: string, executor: 'hermes' | 'workdeck', files: unknown[] = []) => {
    const n = ++seq
    return (
      await createTurn({
        spaceId: SPACE_ID,
        agentId,
        executor,
        channelId: 'C1',
        threadTs: `${n}.0`,
        messageTs: `${n}.000001`,
        requesterUserId: USER_ID,
        requesterSlackUserId: 'U1',
        input: { text: 'hi', history: [], historySource: 'none', files: files as never, notes: [] },
        untrustedContext: false,
      })
    ).id
  }
  const get = (url: string, key: string) =>
    new NextRequest(url, { headers: { 'x-worker-api-key': key } })
  const post = (url: string, key: string, body: unknown) =>
    new NextRequest(url, {
      method: 'POST',
      headers: { 'x-worker-api-key': key, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const claimAs = (key: string) => claim(get('http://x/api/agent-turns/claim?workerId=w1', key))
  const row = (id: string) => prisma.agentTurn.findUniqueOrThrow({ where: { id } })
  const cleanup = async () => {
    await prisma.agentPendingAction.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.slackEventInbox.deleteMany({ where: { teamId: 'T_E2E_API' } })
    await prisma.agentTurn.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.workerToken.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.slackInstallation.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.spaceAgent.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.spaceMember.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.space.deleteMany({ where: { id: SPACE_ID } })
    await prisma.user.deleteMany({ where: { id: USER_ID } })
  }

  beforeAll(async () => {
    await cleanup()
    await prisma.user.create({ data: { id: USER_ID, email: 'e2e-api@throwaway.test', name: 'A' } })
    await prisma.space.create({ data: { id: SPACE_ID, name: 'E2E API', type: 'PERSONAL' } })
    await prisma.spaceMember.create({
      data: { spaceId: SPACE_ID, userId: USER_ID, role: 'MEMBER' },
    })
    for (const [id, executor] of [
      [HERMES_A, 'hermes'],
      [HERMES_B, 'hermes'],
      [WORKDECK, 'workdeck'],
    ])
      await prisma.spaceAgent.create({
        data: { id, spaceId: SPACE_ID, name: id, kind: 'agent', scopes: [], executor },
      })
    await prisma.slackInstallation.create({
      data: {
        spaceId: SPACE_ID,
        teamId: 'T_E2E_API',
        botUserId: 'UBOT',
        botToken: 'x',
        botTokenIv: 'x',
        scope: 'chat:write',
        installedBy: USER_ID,
      },
    })
    for (const [name, agentId] of [
      ['a', HERMES_A],
      ['b', HERMES_B],
      ['w', WORKDECK],
      ['space', null],
    ] as const) {
      const { token, tokenHash } = generateWorkerToken()
      tokens[name] = token
      await prisma.workerToken.create({
        data: {
          spaceId: SPACE_ID,
          name,
          tokenHash,
          agentId,
          expiresAt: new Date(Date.now() + DAY),
        },
      })
    }
  })
  afterAll(async () => {
    await cleanup()
    await prisma.$disconnect()
  })
  beforeEach(() => afterMock.mockReset())
  afterEach(async () => {
    await prisma.agentPendingAction.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.agentTurn.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.agentExecutorLane.deleteMany({ where: { agentId: { in: [HERMES_A, HERMES_B] } } })
  })

  it('Space 공용 토큰·executor=workdeck 에이전트 토큰 → claim 403', async () => {
    expect((await claimAs(tokens.space)).status).toBe(403)
    expect((await claimAs(tokens.w)).status).toBe(403)
  })

  it('에이전트 전용 토큰으로 기존 워커 라우트 호출 → 403', async () => {
    const res = await browserClaim(post('http://x/api/browser/write-jobs/claim', tokens.a, {}))
    expect(res.status).toBe(403)
  })

  it('claim→result: 작업 자격 발급·제출 후 폐기, 두 번째 제출은 duplicate 이고 답장 불변', async () => {
    const id = await mk(HERMES_A, 'hermes')
    const res = await claimAs(tokens.a)
    const { turn } = await res.json()
    expect(turn.id).toBe(id)
    expect(turn.credential).toMatch(/^wdk_turn_/)
    expect(JSON.stringify(turn)).not.toContain(USER_ID)
    expect(await verifyTurnCredential(turn.credential)).not.toBeNull()

    const url = `http://x/api/agent-turns/${id}/result`
    const p = { params: Promise.resolve({ turnId: id }) }
    // 다른 에이전트는 이 작업을 제출할 수 없다.
    expect((await postResult(post(url, tokens.b, { ok: true, text: '남의 것' }), p)).status).toBe(
      404
    )
    const first = await postResult(post(url, tokens.a, { ok: true, text: '첫 답' }), p)
    expect(first.status).toBe(200)
    const dup = await postResult(post(url, tokens.a, { ok: true, text: '두 번째' }), p)
    expect(await dup.json()).toEqual({ duplicate: true, status: 'DONE' })
    const after = await row(id)
    expect(after).toMatchObject({ status: 'DONE', replyStatus: 'PENDING', replyText: '첫 답' })
    expect(afterMock).toHaveBeenCalledTimes(1)
    expect(await verifyTurnCredential(turn.credential)).toBeNull()
  })

  it('M3: claim 시점에 요청자가 구성원이 아니면 turn:null, 작업은 FAILED·답장 PENDING', async () => {
    const id = await mk(HERMES_A, 'hermes')
    await prisma.spaceMember.deleteMany({ where: { spaceId: SPACE_ID } })
    try {
      expect(await (await claimAs(tokens.a)).json()).toEqual({ turn: null })
    } finally {
      await prisma.spaceMember.create({
        data: { spaceId: SPACE_ID, userId: USER_ID, role: 'MEMBER' },
      })
    }
    expect(await row(id)).toMatchObject({ status: 'FAILED', replyStatus: 'PENDING' })
    // FAILED 로 끝낸 작업의 자격도 폐기돼 있어야 한다.
    const creds = await prisma.agentTurnCredential.findMany({ where: { turnId: id } })
    expect(creds.length).toBeGreaterThan(0)
    expect(creds.every((c) => c.revokedAt !== null)).toBe(true)
  })

  it('files: 다른 에이전트 작업 404, 정상은 원본 바이트·image content-type', async () => {
    const id = await mk(HERMES_A, 'hermes', [png])
    const { turn } = await (await claimAs(tokens.a)).json()
    expect(turn.id).toBe(id)
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(
        new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } })
      )
    try {
      const p = { params: Promise.resolve({ turnId: id, fileId: 'F1' }) }
      const url = `http://x/api/agent-turns/${id}/files/F1`
      expect((await getFile(get(url, tokens.b), p)).status).toBe(404)
      const ok = await getFile(get(url, tokens.a), p)
      expect(ok.status).toBe(200)
      expect(ok.headers.get('content-type')).toBe('image/png')
      expect(Array.from(new Uint8Array(await ok.arrayBuffer()))).toEqual([1, 2, 3])
      const missing = { params: Promise.resolve({ turnId: id, fileId: 'F9' }) }
      expect((await getFile(get(url, tokens.a), missing)).status).toBe(404)
    } finally {
      fetchMock.mockRestore()
    }
  })

  describe('purgeableTurnIds', () => {
    const now = new Date()
    const oldDone = async (agentId = HERMES_A) => {
      const id = await mk(agentId, 'hermes')
      await prisma.agentTurn.update({
        where: { id },
        data: { status: 'DONE', finishedAt: new Date(now.getTime() - 31 * DAY) },
      })
      const cred = await prisma.agentTurnCredential.create({
        data: { turnId: id, agentId, secretHash: 'x', expiresAt: now, revokedAt: now },
      })
      return { id, credId: cred.id }
    }
    const action = (credId: string, status: 'PENDING' | 'APPROVED', expiresAt: Date) =>
      prisma.agentPendingAction.create({
        data: {
          spaceId: SPACE_ID,
          deckKey: 'finance',
          actionType: 'e2e.test',
          payload: {},
          summary: 's',
          source: 'WORKDECK_AGENT',
          actorId: HERMES_A,
          actorTokenId: `turn:${credId}`,
          status,
          expiresAt,
        },
      })
    const ids = async () => (await purgeableTurnIds(now)).filter((i) => i)

    it('제안 없는 31일 지난 작업은 포함, 30일 안 된 작업은 제외', async () => {
      const old = await oldDone()
      const fresh = await mk(HERMES_A, 'hermes')
      await prisma.agentTurn.update({
        where: { id: fresh },
        data: { status: 'DONE', finishedAt: new Date(now.getTime() - 29 * DAY) },
      })
      const got = await ids()
      expect(got).toContain(old.id)
      expect(got).not.toContain(fresh)
    })
    it('replyStatus NEEDS_REVIEW 작업은 제외(사람 확인 기록 보존)', async () => {
      const a = await oldDone()
      expect(await ids()).toContain(a.id)
      await prisma.agentTurn.update({ where: { id: a.id }, data: { replyStatus: 'NEEDS_REVIEW' } })
      expect(await ids()).not.toContain(a.id)
    })
    it('PENDING 제안이 expiresAt=now+1s 면 제외, now-1s 면 포함, APPROVED 면 제외', async () => {
      const a = await oldDone()
      await action(a.credId, 'PENDING', new Date(now.getTime() + 1000))
      expect(await ids()).not.toContain(a.id)
      await prisma.agentPendingAction.deleteMany({ where: { spaceId: SPACE_ID } })
      await action(a.credId, 'PENDING', new Date(now.getTime() - 1000))
      expect(await ids()).toContain(a.id)
      await prisma.agentPendingAction.deleteMany({ where: { spaceId: SPACE_ID } })
      await action(a.credId, 'APPROVED', new Date(now.getTime() - 1000))
      expect(await ids()).not.toContain(a.id)
    })
  })

  it('sweep: 수신함 DONE·IGNORED(7일 초과)만 삭제, FAILED 는 유지, 종료 작업 정리', async () => {
    const old = new Date(Date.now() - 8 * DAY)
    const mkInbox = (eventId: string, status: string, createdAt: Date) =>
      prisma.slackEventInbox.create({
        data: { eventId, teamId: 'T_E2E_API', kind: 'message', event: {}, status, createdAt },
      })
    await mkInbox('e2e-api-done', 'DONE', old)
    await mkInbox('e2e-api-ign', 'IGNORED', old)
    await mkInbox('e2e-api-failed', 'FAILED', old)
    await mkInbox('e2e-api-recent', 'DONE', new Date())
    const turnId = await mk(HERMES_A, 'hermes')
    await prisma.agentTurn.update({
      where: { id: turnId },
      data: { status: 'FAILED', finishedAt: new Date(Date.now() - 31 * DAY) },
    })
    process.env.CRON_SECRET = 'e2e-secret'
    const res = await sweep(
      new NextRequest('http://x/api/cron/agent-conversations-sweep', {
        headers: { authorization: 'Bearer e2e-secret' },
      })
    )
    expect(res.status).toBe(200)
    const left = await prisma.slackEventInbox.findMany({
      where: { teamId: 'T_E2E_API' },
      select: { eventId: true },
    })
    expect(left.map((r) => r.eventId).sort()).toEqual(['e2e-api-failed', 'e2e-api-recent'])
    expect(await prisma.agentTurn.findUnique({ where: { id: turnId } })).toBeNull()
  })
})
