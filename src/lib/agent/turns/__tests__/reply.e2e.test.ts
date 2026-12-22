/** deliverReply 멱등 발신함 e2e — 실 DB, Slack HTTP 는 mock. */
import { prisma } from '@/lib/prisma'
import { slackApi, slackGet } from '@/lib/slack/client'
import { createTurn } from '../queue'
import { deliverReply } from '../reply'

jest.mock('@/lib/slack/client', () => ({
  slackApi: jest.fn(),
  slackGet: jest.fn(),
  getBotId: jest.fn(async () => null),
}))
jest.mock('@/lib/slack/token-crypto', () => ({ decryptBotToken: () => 'xoxb-test' }))
const api = slackApi as jest.Mock
const get = slackGet as jest.Mock

const RUN = Boolean(process.env.DATABASE_URL)
const d = RUN ? describe : describe.skip

const SPACE_ID = 'e2e00000-0000-4000-8000-0000000000ca'
const USER_ID = 'e2e00000-0000-4000-8000-0000000000cb'
const AGENT_ID = 'e2ereplyagent000000ca'
const input = { text: 'hi', history: [], historySource: 'none' as const, files: [], notes: [] }
const dl = () => ({ endsAt: Date.now() + 60_000 })
const abort = () => Object.assign(new Error('aborted'), { name: 'AbortError' })
const meta = (id: string) => ({
  ts: '9.9',
  metadata: { event_type: 'workdeck_agent_reply', event_payload: { turn_id: id } },
})

d('deliverReply (실 DB)', () => {
  let seq = 0
  const mk = async (replyStatus: string, extra: Record<string, unknown> = {}) => {
    const n = ++seq
    const t = await createTurn({
      spaceId: SPACE_ID,
      agentId: AGENT_ID,
      executor: 'workdeck',
      channelId: 'C1',
      threadTs: '1.0',
      messageTs: `1.${String(n).padStart(6, '0')}`,
      requesterUserId: USER_ID,
      requesterSlackUserId: 'U1',
      input,
      untrustedContext: false,
    })
    await prisma.agentTurn.update({
      where: { id: t.id },
      data: { replyStatus, replyText: '답변', ...extra },
    })
    return t.id
  }
  const row = (id: string) => prisma.agentTurn.findUniqueOrThrow({ where: { id } })
  const setScope = (scope: string | null) =>
    prisma.slackInstallation.update({ where: { spaceId: SPACE_ID }, data: { scope } })
  const cleanup = async () => {
    await prisma.agentTurn.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.slackInstallation.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.spaceAgent.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.space.deleteMany({ where: { id: SPACE_ID } })
    await prisma.user.deleteMany({ where: { id: USER_ID } })
  }

  beforeAll(async () => {
    await cleanup()
    await prisma.user.create({
      data: { id: USER_ID, email: 'e2e-reply@throwaway.test', name: 'R' },
    })
    await prisma.space.create({ data: { id: SPACE_ID, name: 'E2E Reply', type: 'PERSONAL' } })
    await prisma.spaceAgent.create({
      data: { id: AGENT_ID, spaceId: SPACE_ID, name: '에밀리', kind: 'agent', scopes: [] },
    })
    await prisma.slackInstallation.create({
      data: {
        spaceId: SPACE_ID,
        teamId: 'T_E2E_REPLY',
        botUserId: 'UBOT',
        botToken: 'x',
        botTokenIv: 'x',
        scope: 'chat:write,chat:write.customize,channels:history',
        installedBy: USER_ID,
      },
    })
  })
  afterAll(async () => {
    await cleanup()
    await prisma.$disconnect()
  })
  beforeEach(async () => {
    api.mockReset()
    get.mockReset()
    await setScope('chat:write,chat:write.customize,channels:history')
  })
  afterEach(() => prisma.agentTurn.deleteMany({ where: { spaceId: SPACE_ID } }))

  it('definite 실패(channel_not_found) → PENDING → 재호출 성공 → POSTED, replyTs 저장', async () => {
    const id = await mk('PENDING')
    api.mockResolvedValueOnce({ ok: false, error: 'channel_not_found' })
    expect(await deliverReply(id, dl())).toBe('retry')
    expect((await row(id)).replyStatus).toBe('PENDING')
    api.mockResolvedValueOnce({ ok: true, ts: '7.7' })
    expect(await deliverReply(id, dl())).toBe('posted')
    const r = await row(id)
    expect(r).toMatchObject({ replyStatus: 'POSTED', replyTs: '7.7', replyAttempts: 2 })
  })

  it('definite 실패가 5회 누적되면 FAILED', async () => {
    const id = await mk('PENDING', { replyAttempts: 4 })
    api.mockResolvedValue({ ok: false, error: 'is_archived' })
    expect(await deliverReply(id, dl())).toBe('failed')
    expect((await row(id)).replyStatus).toBe('FAILED')
  })

  it('게시 후 응답 타임아웃 → UNKNOWN → 재호출 시 검색에서 발견 → postMessage 추가 호출 없이 POSTED', async () => {
    const id = await mk('PENDING')
    api.mockRejectedValueOnce(abort())
    expect(await deliverReply(id, dl())).toBe('unknown')
    expect((await row(id)).replyStatus).toBe('UNKNOWN')
    get.mockResolvedValueOnce({ ok: true, messages: [meta(id)] })
    expect(await deliverReply(id, dl())).toBe('posted')
    expect(api).toHaveBeenCalledTimes(1)
    expect(await row(id)).toMatchObject({ replyStatus: 'POSTED', replyTs: '9.9' })
  })

  it('UNKNOWN + 검색이 끝까지 확인했는데 없음 → 1회 게시', async () => {
    const id = await mk('UNKNOWN')
    get.mockResolvedValueOnce({ ok: true, messages: [{ ts: '1.0' }] })
    api.mockResolvedValueOnce({ ok: true, ts: '8.8' })
    expect(await deliverReply(id, dl())).toBe('posted')
    expect(api).toHaveBeenCalledTimes(1)
  })

  it('UNKNOWN + 검색 불가(missing_scope) → NEEDS_REVIEW, 1회만 재게시, 이후 재호출은 skipped', async () => {
    const id = await mk('UNKNOWN')
    get.mockResolvedValue({ ok: false, error: 'missing_scope' })
    api.mockRejectedValueOnce(abort())
    expect(await deliverReply(id, dl())).toBe('needs_review')
    expect((await row(id)).replyStatus).toBe('NEEDS_REVIEW')
    expect(api).toHaveBeenCalledTimes(1)
    expect(await deliverReply(id, dl())).toBe('skipped')
    expect(api).toHaveBeenCalledTimes(1)
  })

  it('NEEDS_REVIEW 로 둔 뒤 1회 게시가 성공하면 POSTED', async () => {
    const id = await mk('UNKNOWN')
    get.mockResolvedValue({ ok: false, error: 'missing_scope' })
    api.mockResolvedValueOnce({ ok: true, ts: '6.6' })
    expect(await deliverReply(id, dl())).toBe('posted')
    expect((await row(id)).replyStatus).toBe('POSTED')
  })

  it('NEEDS_REVIEW 저장 후 전송 중 중단 → 다음 tick 에 재게시 없음', async () => {
    const id = await mk('UNKNOWN')
    get.mockResolvedValue({ ok: false, error: 'missing_scope' })
    api.mockImplementationOnce(() => new Promise(() => {})) // 응답 없음 = 프로세스 중단과 동등
    void deliverReply(id, dl())
    await new Promise((r) => setTimeout(r, 300))
    expect((await row(id)).replyStatus).toBe('NEEDS_REVIEW')
    expect(await deliverReply(id, dl())).toBe('skipped')
    expect(api).toHaveBeenCalledTimes(1)
  })

  it('POSTING 점유 만료 + 같은 turn_id 메시지 있음 → 재게시 없이 POSTED', async () => {
    const id = await mk('POSTING', { replyLeaseUntil: new Date(Date.now() - 1000) })
    get.mockResolvedValueOnce({ ok: true, messages: [meta(id)] })
    expect(await deliverReply(id, dl())).toBe('posted')
    expect(api).not.toHaveBeenCalled()
  })

  it('점유가 살아 있는 POSTING → skipped', async () => {
    const id = await mk('POSTING', { replyLeaseUntil: new Date(Date.now() + 30_000) })
    expect(await deliverReply(id, dl())).toBe('skipped')
    expect(api).not.toHaveBeenCalled()
  })

  it('이미 POSTED → skipped, postMessage 미호출', async () => {
    const id = await mk('POSTED', { replyTs: '1.1' })
    expect(await deliverReply(id, dl())).toBe('skipped')
    expect(api).not.toHaveBeenCalled()
  })

  it('동시 호출 → 게시는 한 번', async () => {
    const id = await mk('PENDING')
    api.mockResolvedValue({ ok: true, ts: '7.7' })
    const r = await Promise.all([deliverReply(id, dl()), deliverReply(id, dl())])
    expect(r.sort()).toEqual(['posted', 'skipped'])
    expect(api).toHaveBeenCalledTimes(1)
  })

  it('customize scope 없음 → 접두사로 게시; missing_scope 면 customize 빼고 한 번 더', async () => {
    const id = await mk('PENDING')
    api
      .mockResolvedValueOnce({ ok: false, error: 'missing_scope' })
      .mockResolvedValueOnce({ ok: true, ts: '3.3' })
    expect(await deliverReply(id, dl())).toBe('posted')
    expect(api.mock.calls[0][2]).toMatchObject({ username: '에밀리' })
    expect(api.mock.calls[1][2].username).toBeUndefined()
    expect(api.mock.calls[1][2].text).toBe('[에밀리] 답변')
    await setScope('chat:write')
    const id2 = await mk('PENDING')
    api.mockResolvedValueOnce({ ok: true, ts: '3.4' })
    await deliverReply(id2, dl())
    expect(api.mock.calls[2][2].username).toBeUndefined()
  })

  it('마감이 너무 가까우면 호출 없이 retry, 상태 유지', async () => {
    const id = await mk('PENDING')
    expect(await deliverReply(id, { endsAt: Date.now() + 100 })).toBe('retry')
    expect(api).not.toHaveBeenCalled()
    expect(await row(id)).toMatchObject({ replyStatus: 'PENDING', replyAttempts: 0 })
  })

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

  it('검색 중 마감이 가까워지면 deadline → 상태·시도 복원, 게시 없음', async () => {
    const id = await mk('UNKNOWN', { replyAttempts: 1 })
    get.mockImplementation(async () => {
      await sleep(1500)
      return { ok: true, messages: [], response_metadata: { next_cursor: 'more' } }
    })
    expect(await deliverReply(id, { endsAt: Date.now() + 7000 })).toBe('retry')
    expect(await row(id)).toMatchObject({ replyStatus: 'UNKNOWN', replyAttempts: 1 })
    expect(api).not.toHaveBeenCalled()
  })

  it('unsearchable 이어도 마감이 부족하면 NEEDS_REVIEW 로 넘기지 않고 복원', async () => {
    const id = await mk('UNKNOWN')
    get.mockImplementation(async () => {
      await sleep(1500)
      return { ok: false, error: 'missing_scope' }
    })
    expect(await deliverReply(id, { endsAt: Date.now() + 7000 })).toBe('retry')
    expect((await row(id)).replyStatus).toBe('UNKNOWN')
    expect(api).not.toHaveBeenCalled()
  })

  it('점유를 잃은 뒤(다른 점유자) 응답이 와도 덮어쓰지 않는다', async () => {
    const id = await mk('PENDING')
    let resolve!: (v: unknown) => void
    api.mockImplementationOnce(() => new Promise((r) => (resolve = r)))
    const p = deliverReply(id, dl())
    await sleep(300)
    const other = new Date(Date.now() + 120_000)
    await prisma.agentTurn.update({ where: { id }, data: { replyLeaseUntil: other } })
    resolve({ ok: true, ts: '4.4' })
    await p
    expect(await row(id)).toMatchObject({
      replyStatus: 'POSTING',
      replyTs: null,
      replyLeaseUntil: other,
    })
  })

  it('이미 POSTED 이고 마감이 가까워도 skipped', async () => {
    const id = await mk('POSTED', { replyTs: '1.1' })
    expect(await deliverReply(id, { endsAt: Date.now() + 100 })).toBe('skipped')
  })

  it('경계: unsearchable 에서 남은 시간이 게시 여유(+1s)보다 적으면 NEEDS_REVIEW 로 넘기지 않고 복원', async () => {
    const id = await mk('UNKNOWN')
    get.mockResolvedValue({ ok: false, error: 'missing_scope' })
    expect(await deliverReply(id, { endsAt: Date.now() + 6600 })).toBe('retry')
    expect((await row(id)).replyStatus).toBe('UNKNOWN')
    expect(api).not.toHaveBeenCalled()
  })

  it('release: 검색 중 점유를 잃었으면 복원하지 않는다(행 불변)', async () => {
    const id = await mk('UNKNOWN', { replyAttempts: 1 })
    const other = new Date(Date.now() + 120_000)
    get.mockImplementation(async () => {
      await sleep(300)
      await prisma.agentTurn.update({ where: { id }, data: { replyLeaseUntil: other } })
      await sleep(1200)
      return { ok: true, messages: [], response_metadata: { next_cursor: 'more' } }
    })
    expect(await deliverReply(id, { endsAt: Date.now() + 7000 })).toBe('retry')
    expect(await row(id)).toMatchObject({
      replyStatus: 'POSTING',
      replyLeaseUntil: other,
      replyAttempts: 2,
    })
  })

  it('NEEDS_REVIEW 전환: 점유를 잃었으면 count 0 → skipped, 행 불변, 게시 없음', async () => {
    const id = await mk('UNKNOWN')
    const other = new Date(Date.now() + 120_000)
    get.mockImplementation(async () => {
      await prisma.agentTurn.update({ where: { id }, data: { replyLeaseUntil: other } })
      return { ok: false, error: 'missing_scope' }
    })
    expect(await deliverReply(id, dl())).toBe('skipped')
    expect(await row(id)).toMatchObject({ replyStatus: 'POSTING', replyLeaseUntil: other })
    expect(api).not.toHaveBeenCalled()
  })
})
