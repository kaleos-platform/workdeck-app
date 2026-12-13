/** Job 카드 — 실 DB + 가짜 Slack. 첫 게시·애매 결과 복구·버전 갱신·역순 완료·승인 건수 재조정. */
import { prisma } from '@/lib/prisma'
import { deliverJobCard, renderJobCard } from '../card'
import { setJobStatus } from '../state'
import { reconcileJobCards } from '../tick'
import { jobFixture, createJob } from './job-fixture'
import { installFakeSlack } from './fake-slack'

jest.mock('@/lib/slack/token-crypto', () => ({ decryptBotToken: () => 'xoxb-test' }))

const d = process.env.DATABASE_URL ? describe : describe.skip
const fx = jobFixture('c1')
const dl = () => ({ endsAt: Date.now() + 120_000 })
const getJob = (id: string) => prisma.agentJob.findUniqueOrThrow({ where: { id } })

async function newJob(threadTs: string) {
  const { id, jobId } = await createJob(fx.turnInput(threadTs))
  const turn = await prisma.agentTurn.findUniqueOrThrow({ where: { id }, select: { workId: true } })
  return { turnId: id, jobId, workId: turn.workId }
}
const addAction = (workId: string, expiresAt = new Date(Date.now() + 3_600_000)) =>
  prisma.agentPendingAction.create({
    data: {
      spaceId: fx.SPACE_ID,
      deckKey: 'recruiting',
      actionType: 'recruiting.posting.update_draft',
      payload: {},
      summary: 's',
      source: 'WORKDECK_AGENT',
      actorType: 'agent',
      actorId: fx.AGENT_ID,
      workId,
      expiresAt,
    },
  })

/** 그림자 모드로 Job 을 만든 뒤(가격표 없이 예약 기록) 강제 환경값은 호출자가 유지한다 — 예약 월만 채워 둔다. */
async function newJobShadowThenEnforce(threadTs: string) {
  const prev = process.env.AGENT_CREDIT_ENFORCE
  delete process.env.AGENT_CREDIT_ENFORCE
  try {
    return (await newJob(threadTs)).jobId
  } finally {
    if (prev !== undefined) process.env.AGENT_CREDIT_ENFORCE = prev
  }
}

d('Job 카드 (실 DB)', () => {
  let slack: ReturnType<typeof installFakeSlack>
  beforeAll(async () => {
    await fx.seed()
    await prisma.slackInstallation.create({
      data: {
        spaceId: fx.SPACE_ID,
        teamId: 'T-c1',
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
    slack = installFakeSlack()
  })
  afterEach(async () => {
    slack.restore()
    await fx.cleanup()
  })

  it('첫 게시: 메타데이터가 붙은 카드 1건, cardTs·버전 기록, 더러움 해제', async () => {
    const { jobId } = await newJob('1.0')
    expect(await deliverJobCard(jobId, dl())).toBe('posted')
    expect(slack.messages).toHaveLength(1)
    expect(slack.messages[0].metadata).toEqual({
      event_type: 'workdeck_job_card',
      event_payload: { job_id: jobId },
    })
    expect(slack.messages[0].thread_ts).toBe('1.0')
    const j = await getJob(jobId)
    expect(j).toMatchObject({ cardStatus: 'POSTED', cardTs: slack.messages[0].ts })
    expect(j.cardRenderedVersion).toBe(j.stateVersion)
    expect(j.cardDirtyAt).toBeNull()
    expect(j.cardLeaseId).toBeNull()
  })

  it('크레딧 줄: 강제 모드에서 예약된 Job 에만 "사용 중", 그림자(기본)에서는 그리지 않는다', async () => {
    const old = {
      e: process.env.AGENT_CREDIT_ENFORCE,
      q: process.env.AGENT_CREDIT_MONTHLY_QUOTA_MICROUSD,
    }
    try {
      delete process.env.AGENT_CREDIT_ENFORCE
      const a = await newJob('9.1')
      expect(await deliverJobCard(a.jobId, dl())).toBe('posted')
      expect(JSON.stringify(slack.messages[0])).not.toContain('크레딧')
      // 강제 모드: 가격표가 있어야 예약되므로 Job 은 그림자 상태로 만들고 카드만 강제로 그린다
      process.env.AGENT_CREDIT_ENFORCE = '1'
      const b = await newJobShadowThenEnforce('9.2')
      expect(await deliverJobCard(b, dl())).toBe('posted')
      expect(JSON.stringify(slack.messages[1])).toContain('크레딧: 사용 중')
      // 예약 흔적(creditYearMonth)이 없는 Job(전환 경로)은 강제 모드여도 줄이 없다
      await prisma.agentJob.update({
        where: { id: b },
        data: { creditYearMonth: null, stateVersion: { increment: 1 }, cardDirtyAt: new Date() },
      })
      await deliverJobCard(b, dl())
      expect(JSON.stringify(slack.messages[1])).not.toContain('크레딧')
    } finally {
      for (const [k, v] of [
        ['AGENT_CREDIT_ENFORCE', old.e],
        ['AGENT_CREDIT_MONTHLY_QUOTA_MICROUSD', old.q],
      ] as const) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
  })

  it('버전이 오르면 update 1회, 같은 버전이면 Slack 호출 0회', async () => {
    const { jobId } = await newJob('2.0')
    await deliverJobCard(jobId, dl())
    // 더러운데 이미 같은 버전·같은 건수 → 호출 없이 더러움만 해제
    await prisma.agentJob.update({ where: { id: jobId }, data: { cardDirtyAt: new Date() } })
    const before = slack.calls.length
    expect(await deliverJobCard(jobId, dl())).toBe('skipped')
    expect(slack.calls.length).toBe(before)
    expect((await getJob(jobId)).cardDirtyAt).toBeNull()
    // 상태 전이 → update 1회, 본문이 새 상태
    await prisma.$transaction((tx) => setJobStatus(tx, jobId, 'RUNNING'))
    expect(await deliverJobCard(jobId, dl())).toBe('updated')
    expect(slack.count('chat.update')).toBe(1)
    expect(slack.count('chat.postMessage')).toBe(1)
    expect(slack.messages[0].text).toContain('진행')
  })

  it('애매한 게시(응답 유실) → UNKNOWN → 찾기 성공이면 다시 게시하지 않는다', async () => {
    const { jobId } = await newJob('3.0')
    slack.behaviors.push({ kind: 'throwAfterApply' })
    expect(await deliverJobCard(jobId, dl())).toBe('retry')
    let j = await getJob(jobId)
    expect(j).toMatchObject({ cardStatus: 'UNKNOWN', cardTs: null, cardAttempts: 1 })
    expect(j.cardDirtyAt).not.toBeNull()
    expect(slack.messages).toHaveLength(1) // 실제로는 게시됐다

    expect(await deliverJobCard(jobId, dl())).toBe('updated')
    expect(slack.count('chat.postMessage')).toBe(1) // 재게시 없음
    expect(slack.count('conversations.replies')).toBe(1)
    j = await getJob(jobId)
    expect(j).toMatchObject({ cardStatus: 'POSTED', cardTs: slack.messages[0].ts, cardAttempts: 0 })
  })

  it('애매한 게시인데 실제로는 안 올라갔으면 찾기 실패 후 게시한다', async () => {
    const { jobId } = await newJob('4.0')
    await prisma.agentJob.update({ where: { id: jobId }, data: { cardStatus: 'UNKNOWN' } })
    expect(await deliverJobCard(jobId, dl())).toBe('posted')
    expect(slack.count('conversations.replies')).toBe(1)
    expect(slack.count('chat.postMessage')).toBe(1)
  })

  it('게시 직후 완료 기록 전에 프로세스가 죽어도(점유 만료) 다음 전달은 다시 게시하지 않고 찾아 잇는다', async () => {
    const { jobId } = await newJob('3.5')
    // 게시 호출이 도는 동안 DB 에는 점유와 함께 POSTING 이 기록돼 있다.
    let open!: () => void
    slack.behaviors.push({ kind: 'gate', gate: new Promise<void>((r) => (open = r)) })
    const first = deliverJobCard(jobId, dl())
    await slack.waitForCalls(1)
    let j = await getJob(jobId)
    expect(j).toMatchObject({ cardStatus: 'POSTING', cardTs: null })
    expect(j.cardLeaseId).not.toBeNull()
    open()
    await first
    expect(slack.messages).toHaveLength(1)
    // 게시는 됐지만 완료 UPDATE 전에 죽은 상태를 되돌려 만든다(점유 만료).
    await prisma.agentJob.update({
      where: { id: jobId },
      data: {
        cardStatus: 'POSTING',
        cardTs: null,
        cardRenderedVersion: 0,
        cardDirtyAt: new Date(),
        cardLeaseId: 'dead',
      },
    })
    await prisma.agentJob.update({
      where: { id: jobId },
      data: { cardLeaseUntil: new Date(Date.now() - 1_000) },
    })
    expect(await deliverJobCard(jobId, dl())).toBe('updated')
    expect(slack.count('chat.postMessage')).toBe(1) // 재게시 없음
    expect(slack.count('conversations.replies')).toBe(1)
    expect(await getJob(jobId)).toMatchObject({
      cardStatus: 'POSTED',
      cardTs: slack.messages[0].ts,
    })
  })

  it('스레드를 검색할 수 없으면 한 번 미룬 뒤 그대로 게시한다(중복 가능성 감수, FAILED 로 가지 않음)', async () => {
    const { jobId } = await newJob('4.5')
    await prisma.agentJob.update({ where: { id: jobId }, data: { cardStatus: 'UNKNOWN' } })
    slack.behaviors.push({ kind: 'reject', error: 'ratelimited' })
    expect(await deliverJobCard(jobId, dl())).toBe('retry')
    expect(slack.count('chat.postMessage')).toBe(0)
    expect((await getJob(jobId)).cardAttempts).toBe(1)
    slack.behaviors.push({ kind: 'reject', error: 'ratelimited' })
    expect(await deliverJobCard(jobId, dl())).toBe('posted')
    expect(slack.count('chat.postMessage')).toBe(1)
    expect(await getJob(jobId)).toMatchObject({ cardStatus: 'POSTED', cardAttempts: 0 })
  })

  it('거부가 5회 쌓이면 FAILED 로 빠지고 더는 점유하지 않는다', async () => {
    const { jobId } = await newJob('5.0')
    for (let i = 0; i < 5; i++) {
      slack.behaviors.push({ kind: 'reject', error: 'channel_not_found' })
      await deliverJobCard(jobId, dl())
    }
    expect((await getJob(jobId)).cardStatus).toBe('FAILED')
    const before = slack.calls.length
    expect(await deliverJobCard(jobId, dl())).toBe('skipped')
    expect(slack.calls.length).toBe(before)
  })

  it('역순 완료: 늦게 끝난 오래된 갱신이 최신 카드를 덮어도 다음 tick 이 최신으로 다시 덮는다', async () => {
    const { jobId } = await newJob('6.0')
    await deliverJobCard(jobId, dl()) // v1 게시
    await prisma.$transaction((tx) => setJobStatus(tx, jobId, 'RUNNING')) // v2

    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    slack.behaviors.push({ kind: 'gate', gate })
    const callsBefore = slack.calls.length
    const a = deliverJobCard(jobId, dl()) // 작업자 A: v2 로 점유, 응답 지연
    await slack.waitForCalls(callsBefore + 1)

    // A 의 점유 만료 + 상태가 v3(완료)로 바뀜 → 작업자 B 가 점유해 먼저 끝낸다
    await prisma.agentJob.update({
      where: { id: jobId },
      data: { cardLeaseUntil: new Date(Date.now() - 1000) },
    })
    await prisma.$transaction((tx) => setJobStatus(tx, jobId, 'DONE'))
    expect(await deliverJobCard(jobId, dl())).toBe('updated')
    const afterB = await getJob(jobId)
    expect(afterB.cardRenderedVersion).toBe(afterB.stateVersion)
    expect(slack.messages[0].text).toContain('완료')

    release() // A 가 마지막에 완료 — Slack 에는 오래된 본문이 적용된다
    expect(await a).toBe('retry')
    expect(slack.messages[0].text).toContain('진행') // 덮어씌워졌다
    const afterA = await getJob(jobId)
    expect(afterA.cardRenderedVersion).toBe(0)
    expect(afterA.cardDirtyAt).not.toBeNull()

    // 다음 tick 의 갱신은 최신(v3) 상태를 보낸다
    expect(await deliverJobCard(jobId, dl())).toBe('updated')
    expect(slack.messages[0].text).toContain('완료')
    const last = await getJob(jobId)
    expect(last.cardRenderedVersion).toBe(last.stateVersion)
    expect(last.cardDirtyAt).toBeNull()
  })

  it('승인 건수 재조정: 좌표 없는 제안·만료·취소 뒤 제안이 reconcile 한 번 뒤 카드에 반영된다', async () => {
    const { jobId, workId } = await newJob('7.0')
    await deliverJobCard(jobId, dl())
    const rendered = async () => {
      expect(await deliverJobCard(jobId, dl())).toBe('updated')
      return slack.messages[0].text
    }
    const v0 = (await getJob(jobId)).stateVersion

    // ① Slack 좌표 없는 제안(createPendingAction 의 즉시 신호 없이 만든 경우)
    const a = await addAction(workId)
    await reconcileJobCards()
    let j = await getJob(jobId)
    expect(j.stateVersion).toBe(v0 + 1)
    expect(await rendered()).toContain('승인 대기 1건')
    expect((await getJob(jobId)).cardApprovalCount).toBe(1)

    // ② 만료(상태는 PENDING 인 채 expiresAt 이 지남)
    await prisma.agentPendingAction.update({
      where: { id: a.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    })
    await reconcileJobCards()
    expect(await rendered()).not.toContain('승인 대기')
    expect((await getJob(jobId)).cardApprovalCount).toBe(0)

    // ③ 취소 뒤 생긴 제안
    await prisma.$transaction((tx) => setJobStatus(tx, jobId, 'CANCELED'))
    await deliverJobCard(jobId, dl())
    await addAction(workId)
    await reconcileJobCards()
    expect(await rendered()).toContain('승인 대기 1건')
    j = await getJob(jobId)
    expect(j.cardApprovalCount).toBe(1)
    // 종료 상태 카드에는 취소 버튼이 없다
    expect(JSON.stringify(slack.messages[0].blocks)).not.toContain('job_cancel')
    expect(renderJobCard(j, 'x', 0, null).blocks).toHaveLength(1)
  })
})
