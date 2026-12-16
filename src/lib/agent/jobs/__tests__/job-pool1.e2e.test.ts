/**
 * 운영 풀(max=1)에서 Job 트랜잭션 경로가 교착하지 않는지 — 실 DB e2e.
 * 트랜잭션이 커넥션을 쥔 채 전역 prisma 쿼리를 기다리면 즉시 교착(트랜잭션 timeout)한다.
 * 이 파일은 prisma 첫 접근 전에 풀 크기를 1 로 고정한다(지연 초기화).
 */
process.env.PRISMA_POOL_MAX = '1'

import { prisma } from '@/lib/prisma'
import { approveAndExecute } from '@/lib/agent/actions/execute'
import { revalidateTurnScopes } from '@/lib/agent/identity/turn-scopes'
import { cancelJob } from '../job'
import { finishTurn, startTurn } from '@/lib/agent/turns/queue'
import { jobFixture, createJob } from './job-fixture'

jest.mock('@/lib/billing/entitlement', () => ({ deckUnavailableReason: async () => null }))

const d = process.env.DATABASE_URL ? describe : describe.skip
const fx = jobFixture('p1')

d('풀 max=1 에서 Job 트랜잭션 교착 없음 (실 DB)', () => {
  beforeAll(fx.seed)
  afterAll(async () => {
    await fx.teardown()
    await prisma.$disconnect()
  })
  afterEach(fx.cleanup)
  let errSpy: jest.SpyInstance
  beforeEach(() => {
    errSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    expect(errSpy).not.toHaveBeenCalled() // claim 오류가 삼켜지지 않았다
    errSpy.mockRestore()
  })

  it('생성 → claim → (작업 자격 바로 실행) → finish', async () => {
    const { id, jobId } = await createJob(fx.turnInput('1.0'))
    const s = (await startTurn(id))!
    expect(s.jobId).toBe(jobId)
    expect(await revalidateTurnScopes(id)).not.toBeNull()
    const { actionId } = await fx.makeDraftAction(s.credentialId, s.workId, '새 제목')
    const out = await approveAndExecute(actionId, fx.USER_ID, {
      autoGate: {
        kind: 'agent',
        agentId: fx.AGENT_ID,
        tokenId: `turn:${s.credentialId}`,
        requiredScope: 'hiring:write',
      },
    })
    expect(out).toMatchObject({ ok: true, status: 'EXECUTED' })
    expect(await finishTurn(id, { ok: true, text: 'ok' }, 'ok')).toBe(true)
    expect((await prisma.agentJob.findUniqueOrThrow({ where: { id: jobId } })).status).toBe('DONE')
  })

  it('cancelJob → 이후 재검증·claim 거부', async () => {
    const { id, jobId } = await createJob(fx.turnInput('2.0'))
    expect(await startTurn(id)).not.toBeNull()
    expect(await cancelJob(jobId, fx.USER_ID)).toBeTruthy()
    expect(await revalidateTurnScopes(id)).toBeNull()
    const q = await createJob(fx.turnInput('3.0'))
    expect(await cancelJob(q.jobId, fx.USER_ID)).toBeTruthy()
    expect(await startTurn(q.id)).toBeNull()
  })

  it('Job 턴의 executeInTx 없는 내부 액션은 플래그 꺼짐에서도 바로 실행되지 않는다(BLOCKED·PENDING)', async () => {
    const { id } = await createJob(fx.turnInput('5.0'))
    const s = (await startTurn(id))!
    const { actionId } = await fx.makeDraftAction(s.credentialId, s.workId, '막혀야 함')
    await prisma.agentPendingAction.update({
      where: { id: actionId },
      data: { actionType: 'seller-hub.keywords.update', deckKey: 'seller-hub' },
    })
    const prev = process.env.AGENT_ROLE_CEILING
    delete process.env.AGENT_ROLE_CEILING
    try {
      const out = await approveAndExecute(actionId, fx.USER_ID, {
        autoGate: {
          kind: 'agent',
          agentId: fx.AGENT_ID,
          tokenId: `turn:${s.credentialId}`,
          requiredScope: 'hiring:write',
        },
      })
      expect(out).toMatchObject({ ok: false, status: 'BLOCKED' })
    } finally {
      if (prev !== undefined) process.env.AGENT_ROLE_CEILING = prev
    }
    expect(
      (await prisma.agentPendingAction.findUniqueOrThrow({ where: { id: actionId } })).status
    ).toBe('PENDING')
  })

  it('reapExpired(expireOne)가 Job 을 FAILED 로 닫는다', async () => {
    const { id, jobId } = await createJob(fx.turnInput('4.0'))
    expect(await startTurn(id)).not.toBeNull()
    await prisma.agentTurn.update({ where: { id }, data: { deadlineAt: new Date(Date.now() - 1) } })
    expect(await fx.reapThread('4.0')).toEqual([id])
    expect((await prisma.agentJob.findUniqueOrThrow({ where: { id: jobId } })).status).toBe(
      'FAILED'
    )
  })
})
