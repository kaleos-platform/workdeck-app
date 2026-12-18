/** @jest-environment node */
import type { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { authenticateWorker } from '@/lib/worker-auth'
import { claimHermesTurn, drainThread, finishTurn } from '@/lib/agent/turns/queue'
import { deliverReply } from '@/lib/agent/turns/reply'
import { deliverJobCard } from '@/lib/agent/jobs/card'
import { downloadSlackImage } from '@/lib/agent/turns/context'
import { requireAgentWorker } from '@/lib/agent/turns/worker'
import { loadMessengerAgents, requesterStillAllowed } from '@/lib/agent/turns/gate'
import { NOT_ALLOWED, replyTextFor } from '@/lib/agent/turns/types'
import { GET as claim } from '../claim/route'
import { GET as getFile } from '../[turnId]/files/[fileId]/route'
import { POST as postResult } from '../[turnId]/result/route'

const afterMock = jest.fn()
jest.mock('next/server', () => {
  class Res {
    status: number
    headers: Map<string, string>
    constructor(
      public body: unknown,
      init?: { status?: number; headers?: Record<string, string> }
    ) {
      this.status = init?.status ?? 200
      this.headers = new Map(Object.entries(init?.headers ?? {}))
    }
    async json() {
      return this.body
    }
    static json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
      return new Res(body, init)
    }
  }
  return { after: (fn: () => unknown) => afterMock(fn), NextResponse: Res }
})
jest.mock('@/lib/prisma', () => ({
  prisma: {
    spaceAgent: { findFirst: jest.fn() },
    agentTurn: { findFirst: jest.fn(), findUnique: jest.fn() },
    slackInstallation: { findUnique: jest.fn() },
    user: { findUnique: jest.fn() },
  },
}))
jest.mock('@/lib/worker-auth', () => ({ authenticateWorker: jest.fn() }))
jest.mock('@/lib/agent/turns/queue', () => ({
  claimHermesTurn: jest.fn(),
  finishTurn: jest.fn(),
  drainThread: jest.fn(),
}))
jest.mock('@/lib/agent/turns/lane', () => ({
  ...jest.requireActual('@/lib/agent/turns/lane'),
  releaseLane: jest.fn(),
}))
jest.mock('@/lib/agent/turns/gate', () => ({
  loadMessengerAgents: jest.fn(),
  requesterStillAllowed: jest.fn(),
}))
jest.mock('@/lib/agent/turns/reply', () => ({ deliverReply: jest.fn() }))
jest.mock('@/lib/agent/jobs/card', () => ({ deliverJobCard: jest.fn() }))
jest.mock('@/lib/agent/turns/workdeck-executor', () => ({ runAndFinishTurn: jest.fn() }))
jest.mock('@/lib/agent/turns/context', () => ({
  ...jest.requireActual('@/lib/agent/turns/context'),
  downloadSlackImage: jest.fn(),
}))
jest.mock('@/lib/slack/token-crypto', () => ({ decryptBotToken: () => 'xoxb-test' }))

const auth = authenticateWorker as jest.Mock
const findAgent = prisma.spaceAgent.findFirst as jest.Mock
const findTurn = prisma.agentTurn.findFirst as jest.Mock
const claimMock = claimHermesTurn as jest.Mock
const finish = finishTurn as jest.Mock
const deliver = deliverReply as jest.Mock
const drain = drainThread as jest.Mock
const download = downloadSlackImage as jest.Mock

const space = { kind: 'space', tokenId: 'wt1', spaceId: 'sp1', workspaceId: null, agentId: 'ag1' }
const req = (url = 'http://x/api/agent-turns/claim?workerId=w1', body?: unknown) =>
  ({
    headers: new Headers({ 'x-worker-api-key': 'wdw_x' }),
    nextUrl: new URL(url),
    json: async () => {
      if (body === undefined) throw new Error('no body')
      return body
    },
  }) as unknown as NextRequest

beforeEach(() => {
  jest.resetAllMocks()
  auth.mockResolvedValue({ scope: space })
  findAgent.mockResolvedValue({ id: 'ag1', hermesLaneMode: 'all' })
  ;(loadMessengerAgents as jest.Mock).mockResolvedValue([{ id: 'ag1' }])
  ;(requesterStillAllowed as jest.Mock).mockResolvedValue(true)
  ;(prisma.user.findUnique as jest.Mock).mockResolvedValue({ name: '상원' })
})

describe('requireAgentWorker', () => {
  it('레거시 키 → 403', async () => {
    auth.mockResolvedValue({ scope: { kind: 'legacy' } })
    const r = await requireAgentWorker(new Headers())
    expect('error' in r && r.error.status).toBe(403)
  })
  it('에이전트 미바인딩 토큰 → 403', async () => {
    auth.mockResolvedValue({ scope: { ...space, agentId: null } })
    const r = await requireAgentWorker(new Headers())
    expect('error' in r && r.error.status).toBe(403)
  })
  it('executor=workdeck·비활성·다른 Space 에이전트 → 403 (조회 조건에 모두 포함)', async () => {
    findAgent.mockResolvedValue(null)
    const r = await requireAgentWorker(new Headers())
    expect('error' in r && r.error.status).toBe(403)
    expect(findAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'ag1',
          spaceId: 'sp1',
          status: 'ACTIVE',
          executor: 'hermes',
        }),
      })
    )
  })
  it('분리 모드(split)면 등급 없는 토큰 403, all 이면 등급 있는 토큰 403', async () => {
    findAgent.mockResolvedValue({ id: 'ag1', hermesLaneMode: 'split' })
    const r = await requireAgentWorker(new Headers())
    expect('error' in r && r.error.status).toBe(403)
    auth.mockResolvedValue({ scope: { ...space, turnTrust: 'trusted' } })
    expect('error' in (await requireAgentWorker(new Headers()))).toBe(false)
    findAgent.mockResolvedValue({ id: 'ag1', hermesLaneMode: 'all' })
    const r2 = await requireAgentWorker(new Headers())
    expect('error' in r2 && r2.error.status).toBe(403)
  })
  it.each([
    ['all', null, 'all'],
    ['split', 'trusted', 'trusted'],
    ['split', 'untrusted', 'untrusted'],
  ])('모드 %s·등급 %s → 계산한 lane %s 반환', async (mode, turnTrust, lane) => {
    findAgent.mockResolvedValue({ id: 'ag1', hermesLaneMode: mode })
    auth.mockResolvedValue({ scope: { ...space, turnTrust } })
    expect(await requireAgentWorker(new Headers())).toEqual({
      agentId: 'ag1',
      spaceId: 'sp1',
      tokenId: 'wt1',
      lane,
    })
  })
  it('인증은 allowAgentBound 로 한다', async () => {
    await requireAgentWorker(new Headers())
    expect(auth).toHaveBeenCalledWith(expect.anything(), { allowAgentBound: true })
  })
})

describe('GET claim', () => {
  it('claim 중 칸 등급 불일치(LaneForbiddenError) → 403', async () => {
    const { LaneForbiddenError } = jest.requireActual('@/lib/agent/turns/lane')
    claimMock.mockRejectedValue(new LaneForbiddenError())
    const res = await claim(req())
    expect(res.status).toBe(403)
  })
  it('작업 없음 → { turn: null }', async () => {
    claimMock.mockResolvedValue(null)
    const res = await claim(req())
    expect(await res.json()).toEqual({ turn: null })
    expect(res.headers.get('Cache-Control')).toBe('no-store')
  })
  it('credential 은 wdk_turn_, requesterUserId·url 없음', async () => {
    claimMock.mockResolvedValue({
      id: 't1',
      workId: 'wk1',
      spaceId: 'sp1',
      untrustedContext: false,
      agentId: 'ag1',
      channelId: 'C1',
      threadTs: '1.1',
      jobId: 'job1',
      requesterUserId: 'u-secret',
      credential: 'wdk_turn_abc',
      deadlineAt: new Date('2026-12-08T00:00:00Z'),
      input: {
        text: 'hi',
        history: [],
        historySource: 'none',
        files: [
          {
            id: 'F1',
            name: 'a.png',
            mimetype: 'image/png',
            size: 3,
            url: 'https://files.slack.com/x',
          },
        ],
        notes: [],
      },
    })
    const res = await claim(req())
    const body = (await res.json()) as { turn: Record<string, unknown> }
    expect(claimMock).toHaveBeenCalledWith('ag1', 'w1', 'wt1')
    expect(body.turn.credential).toBe('wdk_turn_abc')
    expect(body.turn.jobId).toBe('job1')
    expect(body.turn.sessionKey).toBe('wd:ag1:C1:1.1:t')
    expect(body.turn.untrustedContext).toBe(false)
    expect(body.turn.files).toEqual([{ id: 'F1', name: 'a.png', mimetype: 'image/png', size: 3 }])
    expect(JSON.stringify(body)).not.toMatch(/u-secret|requesterUserId|files\.slack\.com/)
    expect(body.turn.prompt).toContain('이 요청을 보낸 사람: 상원')
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: 'u-secret' },
      select: { name: true },
    })
    expect(res.headers.get('Cache-Control')).toBe('no-store')
  })
  it('jobId 가 있으면 응답 뒤 Job 카드를 갱신한다(실패해도 응답 유지)', async () => {
    const err = jest.spyOn(console, 'error').mockImplementation(() => {})
    ;(deliverJobCard as jest.Mock).mockRejectedValue(new Error('slack down'))
    claimMock.mockResolvedValue({
      id: 't1',
      workId: 'wk1',
      spaceId: 'sp1',
      untrustedContext: false,
      agentId: 'ag1',
      channelId: 'C1',
      threadTs: '1.1',
      jobId: 'job1',
      requesterUserId: 'u1',
      credential: 'wdk_turn_abc',
      deadlineAt: new Date('2026-12-08T00:00:00Z'),
      input: { text: 'hi', history: [], historySource: 'none', files: [], notes: [] },
    })
    const res = await claim(req())
    expect(res.status).toBe(200)
    expect(afterMock).toHaveBeenCalledTimes(1)
    await afterMock.mock.calls[0][0]()
    expect(deliverJobCard).toHaveBeenCalledWith('job1', { endsAt: expect.any(Number) })
    err.mockRestore()
  })
  it('jobId 가 없으면 Job 카드를 갱신하지 않는다', async () => {
    claimMock.mockResolvedValue({
      id: 't1',
      workId: 'wk1',
      spaceId: 'sp1',
      untrustedContext: false,
      agentId: 'ag1',
      channelId: 'C1',
      threadTs: '1.1',
      jobId: null,
      requesterUserId: 'u1',
      credential: 'wdk_turn_abc',
      deadlineAt: new Date('2026-12-08T00:00:00Z'),
      input: { text: 'hi', history: [], historySource: 'none', files: [], notes: [] },
    })
    await claim(req())
    for (const [fn] of afterMock.mock.calls) await fn()
    expect(deliverJobCard).not.toHaveBeenCalled()
  })
  it('I1: untrusted 작업은 untrustedContext=true, sessionKey 접미사 u', async () => {
    claimMock.mockResolvedValue({
      id: 't1',
      workId: 'wk1',
      spaceId: 'sp1',
      untrustedContext: true,
      agentId: 'ag1',
      channelId: 'C1',
      threadTs: '1.1',
      requesterUserId: 'u1',
      credential: 'wdk_turn_abc',
      deadlineAt: new Date('2026-12-08T00:00:00Z'),
      input: { text: 'hi', history: [], historySource: 'none', files: [], notes: [] },
    })
    const body = (await (await claim(req())).json()) as { turn: Record<string, unknown> }
    expect(body.turn.untrustedContext).toBe(true)
    expect(body.turn.sessionKey).toBe('wd:ag1:C1:1.1:u')
  })
  it('M3: claim 직후 요청자가 허용 목록·구성원에서 빠졌으면 FAILED 처리하고 { turn: null }', async () => {
    claimMock.mockResolvedValue({
      id: 't1',
      spaceId: 'sp1',
      agentId: 'ag1',
      requesterUserId: 'u1',
      input: { text: 'hi', history: [], historySource: 'none', files: [], notes: [] },
    })
    ;(requesterStillAllowed as jest.Mock).mockResolvedValue(false)
    const res = await claim(req())
    expect(await res.json()).toEqual({ turn: null })
    expect(finish).toHaveBeenCalledWith(
      't1',
      expect.objectContaining({ ok: false }),
      expect.any(String)
    )
  })
  describe('claim 뒤 재확인', () => {
    const t = {
      id: 't1',
      spaceId: 'sp1',
      agentId: 'ag1',
      executor: 'hermes',
      requesterUserId: 'u1',
      input: { text: 'hi', history: [], historySource: 'none', files: [], notes: [] },
    }
    const GENERIC = replyTextFor({ ok: false, error: 'x' })
    beforeEach(() =>
      (loadMessengerAgents as jest.Mock).mockResolvedValue([{ id: 'ag1', executor: 'hermes' }])
    )
    it('요청자 불허 → 권한 없음 안내(NOT_ALLOWED)로 FAILED', async () => {
      claimMock.mockResolvedValue(t)
      ;(requesterStillAllowed as jest.Mock).mockResolvedValue(false)
      await claim(req())
      expect(finish).toHaveBeenCalledWith('t1', expect.objectContaining({ ok: false }), NOT_ALLOWED)
    })
    it('재확인이 예외를 던지면 FAILED 처리하고 { turn: null }(500 아님)', async () => {
      claimMock.mockResolvedValue(t)
      ;(loadMessengerAgents as jest.Mock).mockRejectedValue(new Error('db down'))
      const res = await claim(req())
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ turn: null })
      expect(finish).toHaveBeenCalledWith('t1', expect.objectContaining({ ok: false }), GENERIC)
    })
    it('에이전트 executor 가 hermes 가 아니면 FAILED 처리하고 { turn: null }', async () => {
      claimMock.mockResolvedValue(t)
      ;(loadMessengerAgents as jest.Mock).mockResolvedValue([{ id: 'ag1', executor: 'workdeck' }])
      const res = await claim(req())
      expect(await res.json()).toEqual({ turn: null })
      expect(finish).toHaveBeenCalledWith('t1', expect.objectContaining({ ok: false }), GENERIC)
    })
    it('formatTurnPrompt 가 던져도 FAILED 처리하고 { turn: null }', async () => {
      claimMock.mockResolvedValue({ ...t, input: undefined, deadlineAt: new Date() })
      const res = await claim(req())
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ turn: null })
      expect(finish).toHaveBeenCalledWith('t1', expect.objectContaining({ ok: false }), GENERIC)
    })
    it('FAILED 처리(finishTurn)까지 실패해도 500 이 아니라 { turn: null }', async () => {
      claimMock.mockResolvedValue(t)
      ;(loadMessengerAgents as jest.Mock).mockRejectedValue(new Error('db down'))
      finish.mockRejectedValue(new Error('db down too'))
      const res = await claim(req())
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ turn: null })
    })
    it('에이전트가 없거나 비활성이면 권한 없음이 아니라 일반 실패 문구', async () => {
      claimMock.mockResolvedValue(t)
      ;(loadMessengerAgents as jest.Mock).mockResolvedValue([])
      await claim(req())
      expect(finish).toHaveBeenCalledWith('t1', expect.objectContaining({ ok: false }), GENERIC)
    })
  })
  it('workerId 없음 → 400', async () => {
    const res = await claim(req('http://x/api/agent-turns/claim'))
    expect(res.status).toBe(400)
  })
})

describe('GET files', () => {
  const p = (turnId: string, fileId: string) => ({ params: Promise.resolve({ turnId, fileId }) })
  it('다른 에이전트·RUNNING 아님 작업 → 404 (조회 조건에 agentId·RUNNING)', async () => {
    findTurn.mockResolvedValue(null)
    const res = await getFile(req(), p('t1', 'F1'))
    expect(res.status).toBe(404)
    expect(findTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ agentId: 'ag1', spaceId: 'sp1', status: 'RUNNING' }),
      })
    )
  })
  it.each(['trusted', 'untrusted'])('split %s 토큰 → 같은 등급 첨부만 조회', async (turnTrust) => {
    findAgent.mockResolvedValue({ id: 'ag1', hermesLaneMode: 'split' })
    auth.mockResolvedValue({ scope: { ...space, turnTrust } })
    findTurn.mockResolvedValue({ input: { files: [{ id: 'F1' }] } })
    ;(prisma.slackInstallation.findUnique as jest.Mock).mockResolvedValue({
      botToken: 'b',
      botTokenIv: 'i',
    })
    download.mockResolvedValue({ mediaType: 'image/png', bytes: Buffer.from([1]) })
    expect((await getFile(req(), p('t1', 'F1'))).status).toBe(200)
    expect(findTurn).toHaveBeenCalledWith({
      where: {
        id: 't1',
        agentId: 'ag1',
        spaceId: 'sp1',
        executor: 'hermes',
        status: 'RUNNING',
        untrustedContext: turnTrust === 'untrusted',
      },
      select: { input: true },
    })
    expect(download).toHaveBeenCalledTimes(1)
  })
  it.each(['trusted', 'untrusted'])(
    'split %s 토큰의 상대 등급 첨부 → 404, 다운로드 없음',
    async (turnTrust) => {
      findAgent.mockResolvedValue({ id: 'ag1', hermesLaneMode: 'split' })
      auth.mockResolvedValue({ scope: { ...space, turnTrust } })
      findTurn.mockResolvedValue(null)
      expect((await getFile(req(), p('t1', 'F1'))).status).toBe(404)
      expect(prisma.slackInstallation.findUnique).not.toHaveBeenCalled()
      expect(download).not.toHaveBeenCalled()
    }
  )
  it('input.files 에 없는 파일 → 404', async () => {
    findTurn.mockResolvedValue({ input: { files: [{ id: 'F1' }] } })
    expect((await getFile(req(), p('t1', 'F9'))).status).toBe(404)
    expect(download).not.toHaveBeenCalled()
  })
  it('정상 → 원본 바이트 + image content-type', async () => {
    findTurn.mockResolvedValue({ input: { files: [{ id: 'F1' }] } })
    ;(prisma.slackInstallation.findUnique as jest.Mock).mockResolvedValue({
      botToken: 'b',
      botTokenIv: 'i',
    })
    download.mockResolvedValue({ mediaType: 'image/png', bytes: Buffer.from([1, 2, 3]) })
    const res = await getFile(req(), p('t1', 'F1'))
    expect(res.status).toBe(200)
    expect(findTurn.mock.calls[0][0].where).not.toHaveProperty('untrustedContext')
    expect(res.headers.get('Content-Type')).toBe('image/png')
    expect(Array.from((res as unknown as { body: Uint8Array }).body)).toEqual([1, 2, 3])
  })
  it('복호화·다운로드 예외 → 404, 로그에 토큰 없음', async () => {
    const err = jest.spyOn(console, 'error').mockImplementation(() => {})
    findTurn.mockResolvedValue({ input: { files: [{ id: 'F1' }] } })
    ;(prisma.slackInstallation.findUnique as jest.Mock).mockResolvedValue({
      botToken: 'b',
      botTokenIv: 'i',
    })
    download.mockRejectedValue(new Error('boom'))
    expect((await getFile(req(), p('t1', 'F1'))).status).toBe(404)
    expect(JSON.stringify(err.mock.calls)).not.toContain('xoxb')
    err.mockRestore()
  })
  it('다운로드 실패(크기 초과 등) → 404', async () => {
    findTurn.mockResolvedValue({ input: { files: [{ id: 'F1' }] } })
    ;(prisma.slackInstallation.findUnique as jest.Mock).mockResolvedValue({
      botToken: 'b',
      botTokenIv: 'i',
    })
    download.mockResolvedValue(null)
    expect((await getFile(req(), p('t1', 'F1'))).status).toBe(404)
  })
})

describe('POST result', () => {
  const p = { params: Promise.resolve({ turnId: 't1' }) }
  const turn = { id: 't1', spaceId: 'sp1', channelId: 'C1', threadTs: '1.1' }
  beforeEach(() => {
    findTurn.mockResolvedValue(turn)
    deliver.mockResolvedValue('posted')
  })

  it('첫 제출 → 답글 예약, 두 번째 제출 → {duplicate:true} 이고 예약 1회뿐', async () => {
    finish.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    const ok = await postResult(
      req('http://x', { ok: true, text: '답', requesterUserId: 'evil', workId: 'x' }),
      p
    )
    expect(ok.status).toBe(200)
    expect(findTurn.mock.calls[0][0].where).not.toHaveProperty('untrustedContext')
    expect(finish).toHaveBeenLastCalledWith('t1', { ok: true, text: '답' }, '답')
    const dup = await postResult(req('http://x', { ok: true, text: '다른 답' }), p)
    expect(await dup.json()).toEqual({ duplicate: true })
    expect(afterMock).toHaveBeenCalledTimes(1)
    await afterMock.mock.calls[0][0]()
    expect(deliver).toHaveBeenCalledTimes(1)
    expect(drain).toHaveBeenCalledTimes(1)
  })
  it.each(['trusted', 'untrusted'])('split %s 토큰 → 같은 등급 결과만 제출', async (turnTrust) => {
    findAgent.mockResolvedValue({ id: 'ag1', hermesLaneMode: 'split' })
    auth.mockResolvedValue({ scope: { ...space, turnTrust } })
    finish.mockResolvedValue(true)
    const res = await postResult(req('http://x', { ok: true, text: '답' }), p)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(findTurn).toHaveBeenCalledWith({
      where: {
        id: 't1',
        agentId: 'ag1',
        spaceId: 'sp1',
        executor: 'hermes',
        untrustedContext: turnTrust === 'untrusted',
      },
      select: { id: true, spaceId: true, channelId: true, threadTs: true, jobId: true },
    })
    expect(finish).toHaveBeenCalledWith('t1', { ok: true, text: '답' }, '답')
  })
  it.each(['trusted', 'untrusted'])(
    'split %s 토큰의 상대 등급 결과 → 404, 턴 종료 없음',
    async (turnTrust) => {
      findAgent.mockResolvedValue({ id: 'ag1', hermesLaneMode: 'split' })
      auth.mockResolvedValue({ scope: { ...space, turnTrust } })
      findTurn.mockResolvedValue(null)
      expect((await postResult(req('http://x', { ok: true, text: '위조' }), p)).status).toBe(404)
      expect(finish).not.toHaveBeenCalled()
      expect(afterMock).not.toHaveBeenCalled()
    }
  )
  it('jobId 가 있으면 답글 뒤 Job 카드를 갱신한다', async () => {
    findTurn.mockResolvedValue({ ...turn, jobId: 'job1' })
    finish.mockResolvedValue(true)
    drain.mockResolvedValue(undefined)
    await postResult(req('http://x', { ok: true, text: '답' }), p)
    await afterMock.mock.calls[0][0]()
    expect(deliverJobCard).toHaveBeenCalledWith('job1', { endsAt: expect.any(Number) })
  })
  it('jobId 가 없으면 Job 카드를 갱신하지 않는다', async () => {
    findTurn.mockResolvedValue({ ...turn, jobId: null })
    finish.mockResolvedValue(true)
    drain.mockResolvedValue(undefined)
    await postResult(req('http://x', { ok: true, text: '답' }), p)
    await afterMock.mock.calls[0][0]()
    expect(deliverJobCard).not.toHaveBeenCalled()
  })
  it('늦은 제출(이미 FAILED)은 {duplicate, status} 와 경고, 정상 중복(DONE)은 경고 없음', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const status = prisma.agentTurn.findUnique as jest.Mock
    finish.mockResolvedValue(false)
    status.mockResolvedValueOnce({ status: 'FAILED' })
    const late = await postResult(req('http://x', { ok: true, text: 'a' }), p)
    expect(await late.json()).toEqual({ duplicate: true, status: 'FAILED' })
    expect(warn).toHaveBeenCalledTimes(1)
    status.mockResolvedValueOnce({ status: 'DONE' })
    const dup = await postResult(req('http://x', { ok: true, text: 'a' }), p)
    expect(await dup.json()).toEqual({ duplicate: true, status: 'DONE' })
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })
  it('실패 제출은 사용자에게 내부 오류를 노출하지 않는 문구로 답한다', async () => {
    finish.mockResolvedValue(true)
    await postResult(req('http://x', { ok: false, error: 'boom' }), p)
    expect(finish).toHaveBeenCalledWith(
      't1',
      { ok: false, error: 'boom' },
      expect.not.stringContaining('boom')
    )
  })
  it.each([
    [{}],
    [{ ok: 'true', text: 'a' }],
    [{ ok: true }],
    [{ ok: true, text: '  ' }],
    [{ ok: true, text: 'a'.repeat(40_001) }],
    [{ ok: true, text: 5 }],
    [{ ok: false }],
    [{ ok: false, error: 'e'.repeat(2_001) }],
    [null],
  ])('잘못된 본문 %j → 400, 기록 없음', async (body) => {
    const res = await postResult(req('http://x', body), p)
    expect(res.status).toBe(400)
    expect(finish).not.toHaveBeenCalled()
  })
  it('다른 에이전트 작업 → 404', async () => {
    findTurn.mockResolvedValue(null)
    const res = await postResult(req('http://x', { ok: true, text: 'a' }), p)
    expect(res.status).toBe(404)
    expect(finish).not.toHaveBeenCalled()
  })
})
