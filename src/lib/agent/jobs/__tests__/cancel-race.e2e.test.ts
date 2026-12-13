/** claimTurn 과 cancelJob 경합(I1) — 실 DB, 실제 동시 실행. */
import { prisma } from '@/lib/prisma'
import { cancelJob } from '../job'
import { issueTurnCredential } from '@/lib/agent/identity/turn-credential'
import { startTurn } from '@/lib/agent/turns/queue'
import { jobFixture, createJob } from './job-fixture'

// 발급 직전 훅을 끼우기 위해 기본은 원본을 그대로 부르는 래퍼로 바꾼다.
jest.mock('@/lib/agent/identity/turn-credential', () => {
  const actual = jest.requireActual('@/lib/agent/identity/turn-credential')
  return { ...actual, issueTurnCredential: jest.fn(actual.issueTurnCredential) }
})

const d = process.env.DATABASE_URL ? describe : describe.skip
const fx = jobFixture('c1')

d('claim ↔ cancel 경합 (실 DB)', () => {
  beforeAll(fx.seed)
  afterAll(async () => {
    await fx.teardown()
    await prisma.$disconnect()
  })
  afterEach(fx.cleanup)
  // claim 이 오류를 삼키면 console.error 가 불린다 — 경합 결과가 정상이면 한 번도 불리면 안 된다.
  let errSpy: jest.SpyInstance
  beforeEach(() => {
    errSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    expect(errSpy).not.toHaveBeenCalled()
    errSpy.mockRestore()
  })

  it('50회: 취소가 이긴 Job 은 자격이 없거나 폐기돼 있고 턴은 FAILED', async () => {
    let claimedFirst = 0
    let canceledFirst = 0
    for (let n = 0; n < 50; n++) {
      const { id, jobId } = await createJob(fx.turnInput(`${n + 1}.0`))
      const [started, canceled] = await Promise.all([startTurn(id), cancelJob(jobId, fx.USER_ID)])
      expect(canceled).toBeTruthy()
      const job = await prisma.agentJob.findUniqueOrThrow({ where: { id: jobId } })
      expect(job.status).toBe('CANCELED')
      const turn = await prisma.agentTurn.findUniqueOrThrow({ where: { id } })
      expect(turn.status).toBe('FAILED')
      const cred = await prisma.agentTurnCredential.findUnique({ where: { turnId: id } })
      if (cred) expect(cred.revokedAt).toBeInstanceOf(Date)
      // claim 이 이겼으면 RUNNING 시작 결과가 있고, 취소가 이겼으면 null 이다.
      if (started) {
        expect(started.id).toBe(id)
        claimedFirst++
      } else canceledFirst++
    }
    // 두 직렬 순서가 모두 관찰되는지는 보장하지 않는다 — 어느 쪽이든 불변식만 본다.
    expect(claimedFirst + canceledFirst).toBe(50)
  })

  it('claim 트랜잭션 안 자격 발급 직전에 취소를 시도하면, 취소는 잠금을 기다렸다가 발급된 자격을 폐기한다', async () => {
    const { id, jobId } = await createJob(fx.turnInput('100.0'))
    const orig = jest.requireActual('@/lib/agent/identity/turn-credential').issueTurnCredential
    let cancelPromise: Promise<string[] | false> | null = null
    let cancelDone = false
    jest.mocked(issueTurnCredential).mockImplementationOnce(async (turn, tx) => {
      cancelPromise = cancelJob(jobId, fx.USER_ID).then((r) => {
        cancelDone = true
        return r
      })
      await new Promise((r) => setTimeout(r, 300)) // 취소가 스레드 잠금에서 기다리는 시간
      expect(cancelDone).toBe(false)
      return orig(turn, tx)
    })
    expect(await startTurn(id)).not.toBeNull()
    expect(await cancelPromise).toBeTruthy()
    const cred = await prisma.agentTurnCredential.findUniqueOrThrow({ where: { turnId: id } })
    expect(cred.revokedAt).toBeInstanceOf(Date)
    expect((await prisma.agentTurn.findUniqueOrThrow({ where: { id } })).status).toBe('FAILED')
  })
})
