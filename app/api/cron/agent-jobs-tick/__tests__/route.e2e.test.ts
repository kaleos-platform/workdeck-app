/**
 * agent-jobs-tick — 실 DB + 가짜 Slack + 가짜 시계(Date.now). 순환 커서·backlog·기한·앞 단계 소진.
 * 시계는 가짜 Slack 호출·테스트 훅이 오프셋을 올려 흉내 낸다(실제로 기다리지 않는다).
 */
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { runJobsTick, BUDGET_MS } from '@/lib/agent/jobs/tick'
import { jobFixture, createJob } from '@/lib/agent/jobs/__tests__/job-fixture'
import { installFakeSlack } from '@/lib/agent/jobs/__tests__/fake-slack'
import { GET } from '../route'

jest.mock('@/lib/slack/token-crypto', () => ({ decryptBotToken: () => 'xoxb-test' }))

const d = process.env.DATABASE_URL ? describe : describe.skip
const fx = jobFixture('tk')
type TickResult = {
  recover: { processed: number; remaining: number }
  cards: { processed: number; remaining: number }
  reconcile: { processed: number }
  elapsedMs: number
}

d('agent-jobs-tick (실 DB)', () => {
  let offset = 0
  const advance = (ms: number) => (offset += ms)
  let slack: ReturnType<typeof installFakeSlack>
  let realNow: () => number
  let seq = 0
  let afterEachRestore = () => {}
  const makeJobs = async (n: number) => {
    const ids: string[] = []
    for (let i = 0; i < n; i++) ids.push((await createJob(fx.turnInput(`${++seq}.0`))).jobId)
    return ids
  }
  const markPosted = (ids: string[]) =>
    prisma.agentJob.updateMany({
      where: { id: { in: ids } },
      data: { cardStatus: 'POSTED', cardTs: '1.1', cardDirtyAt: null, cardRenderedVersion: 1 },
    })

  beforeAll(async () => {
    await fx.seed()
    await prisma.slackInstallation.create({
      data: {
        spaceId: fx.SPACE_ID,
        teamId: 'T-tk',
        botUserId: 'B1',
        botToken: 'enc',
        botTokenIv: 'iv',
        installedBy: fx.USER_ID,
      },
    })
  })
  afterAll(async () => {
    await fx.teardown()
    await prisma.$disconnect()
  })
  beforeEach(() => {
    offset = 0
    realNow = Date.now
    jest.spyOn(Date, 'now').mockImplementation(() => realNow() + offset)
    slack = installFakeSlack({ callMs: 4_000, advance })
  })
  afterEach(async () => {
    afterEachRestore()
    afterEachRestore = () => {}
    slack.restore()
    jest.restoreAllMocks()
    await fx.cleanup()
  })

  it('Job 이 하나도 없으면(플래그를 켠 적 없는 환경) 쿼리 한 번으로 끝난다', async () => {
    const spy = jest.spyOn(prisma.agentJob, 'findFirst').mockResolvedValueOnce(null)
    expect(await runJobsTick()).toEqual({ skipped: 'no jobs' })
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('GET 라우트는 CRON_SECRET 인증 뒤 tick 결과를 돌려준다', async () => {
    const prev = process.env.CRON_SECRET
    process.env.CRON_SECRET = 'cron-test'
    afterEachRestore = () => {
      if (prev === undefined) delete process.env.CRON_SECRET
      else process.env.CRON_SECRET = prev
    }
    await makeJobs(1)
    const res = await GET(
      new NextRequest('http://localhost/api/cron/agent-jobs-tick', {
        headers: { authorization: 'Bearer cron-test' },
      })
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(
      expect.objectContaining({ ranAt: expect.any(String), settle: expect.anything() })
    )
    expect(
      (await prisma.agentJob.findMany({ where: { spaceId: fx.SPACE_ID } }))[0].cardStatus
    ).toBe('POSTED')
  })

  it('50건 초과: 130건이 ⌈N/50⌉ 회 실행 뒤 모두 검사되고, 다음 실행은 가장 오래된 것부터 고른다', async () => {
    const ids = await makeJobs(130)
    await markPosted(ids)
    const total = await prisma.agentJob.count({ where: { cardStatus: 'POSTED' } })
    const runs = Math.ceil(total / 50)
    expect(runs).toBeGreaterThanOrEqual(3)
    for (let i = 0; i < runs; i++) {
      await runJobsTick()
      await new Promise((r) => setTimeout(r, 5))
    }
    const mine = () =>
      prisma.agentJob.findMany({
        where: { id: { in: ids } },
        select: { id: true, cardReconciledAt: true },
        orderBy: [{ cardReconciledAt: 'asc' }, { id: 'asc' }],
      })
    const afterAll = await mine()
    expect(afterAll.every((j) => j.cardReconciledAt !== null)).toBe(true)

    const oldest50 = new Set(afterAll.slice(0, 50).map((j) => j.id))
    const snap = new Map(afterAll.map((j) => [j.id, j.cardReconciledAt!.getTime()]))
    await runJobsTick()
    const touched = (await mine()).filter((j) => j.cardReconciledAt!.getTime() !== snap.get(j.id))
    expect(touched.length).toBeGreaterThan(0)
    expect(touched.every((j) => oldest50.has(j.id))).toBe(true)
  })

  it('backlog: 더러운 카드 200건 + 호출당 4초 → 카드 단계가 몫을 다 써도 reconcile 은 50건을 검사하고 기한 안에 끝난다', async () => {
    const ids = await makeJobs(200)
    const posted = await makeJobs(60)
    await markPosted(posted) // reconcile 대상
    const r = (await runJobsTick()) as unknown as TickResult
    // 카드 단계는 몫(120초 + 앞 단계가 남긴 시간)에서 6초 미만이 남으면 새 항목을 시작하지 않는다.
    expect(r.cards.processed).toBeGreaterThanOrEqual(5)
    expect(r.cards.processed).toBeLessThan(100)
    expect(r.cards.remaining).toBeGreaterThan(0)
    expect(r.reconcile.processed).toBe(50)
    expect(r.elapsedMs).toBeLessThanOrEqual(BUDGET_MS)
    expect(await prisma.agentJob.count({ where: { id: { in: ids }, cardStatus: 'POSTED' } })).toBe(
      r.cards.processed
    )
  })

  it('기한: 각 단계는 자기 마감 6초 전 이후에는 새 항목을 시작하지 않는다(카드 호출 시작 시각 검사)', async () => {
    await makeJobs(100)
    const starts: number[] = []
    const t0 = Date.now()
    slack.restore()
    slack = installFakeSlack({
      callMs: 4_000,
      advance: (ms) => {
        starts.push(Date.now() - t0)
        advance(ms)
      },
    })
    await runJobsTick()
    // 카드 단계 마감 = 시작 + 120초 + 앞 단계가 남긴 시간(40+60초, 둘 다 즉시 끝남) → 전체 끝(280초) 이전
    expect(starts.length).toBeGreaterThan(5)
    expect(Math.max(...starts)).toBeLessThanOrEqual(BUDGET_MS - 6_000)
  })

  it('앞 단계 소진 ①: recover 가 항목마다 20초 걸려도 cards·reconcile 이 최소 처리량을 돌고 300초 안에 끝난다', async () => {
    const orphans = await makeJobs(8)
    // 비종료 Job 인데 턴은 모두 끝난 상태 → recoverJobs 대상
    await prisma.agentTurn.updateMany({
      where: { jobId: { in: orphans } },
      data: { status: 'DONE', finishedAt: new Date() },
    })
    await makeJobs(10) // 더러운 카드
    await markPosted(await makeJobs(5)) // reconcile 대상
    const r = (await runJobsTick({
      afterItem: (p) => p === 'recover' && advance(20_000),
    })) as unknown as TickResult
    expect(r.recover.processed).toBeGreaterThanOrEqual(5)
    expect(r.cards.processed).toBeGreaterThanOrEqual(5)
    expect(r.reconcile.processed).toBeGreaterThanOrEqual(5)
    expect(r.elapsedMs).toBeLessThanOrEqual(300_000)
    // 복구됐다: 턴이 DONE 이었으므로 Job 도 DONE
    expect(await prisma.agentJob.count({ where: { id: { in: orphans }, status: 'DONE' } })).toBe(
      r.recover.processed
    )
  })

  it.each([
    ['270초', 270_000],
    ['283초', 283_000],
  ])(
    '앞 단계 소진 ②: recover 한 건이 %s 를 쓰고 Slack 호출이 5초씩 걸려도 하드 마감 안에 reconcile 까지 돌고 300초 안에 끝난다',
    async (_label, spend) => {
      const orphans = await makeJobs(3)
      await prisma.agentTurn.updateMany({
        where: { jobId: { in: orphans } },
        data: { status: 'DONE', finishedAt: new Date() },
      })
      await makeJobs(10)
      await markPosted(await makeJobs(5))
      slack.restore()
      slack = installFakeSlack({ callMs: 5_000, advance })
      let first = true
      const r = (await runJobsTick({
        afterItem: (p) => {
          if (p === 'recover' && first) {
            first = false
            advance(spend)
          }
        },
      })) as unknown as TickResult
      expect(r.reconcile.processed).toBeGreaterThanOrEqual(5)
      expect(r.elapsedMs).toBeLessThan(300_000)
      // 나머지 단계 몫을 남겨 두므로 recover 는 더 시작하지 않는다
      expect(r.recover.processed).toBe(1)
      if (spend === 283_000) expect(r.cards.processed).toBe(0)
      else expect(r.cards.processed).toBeGreaterThan(0)
    }
  )

  it('backlog: reconcile 은 남은 검사 대상 수를 보고한다', async () => {
    await markPosted(await makeJobs(60))
    const r = (await runJobsTick()) as unknown as TickResult & { reconcile: { remaining: number } }
    expect(r.reconcile.processed).toBe(50)
    expect(r.reconcile.remaining).toBe(10)
  })
})
