/**
 * 작업 자격 바로 실행 — 게이트와 쓰기를 한 트랜잭션에서 하는지 확인한다(실 DB, 실제 동시 실행).
 * 게이트 통과 직후 쓰기 직전에 멈추는 지점은 도메인 행(FinTransaction)을 다른 커넥션이 잠가서 만든다 —
 * 잠금 순서(턴 → 자격 → 에이전트 → 구성원 → 도메인 행)상 게이트 트랜잭션은 도메인 행 앞에서 기다린다.
 * 그 사이 시작한 "취소"(턴 FAILED + 자격 폐기)는 턴 행 잠금을 기다리므로 직렬 순서가 강제된다.
 */
import { prisma } from '@/lib/prisma'
import { createPendingAction } from '../create'
import { approveAndExecute } from '../execute'

const RUN = Boolean(process.env.DATABASE_URL)
const d = RUN ? describe : describe.skip

const SPACE_ID = 'e2e00000-0000-4000-8000-0000000000a1'
const USER_ID = 'e2e00000-0000-4000-8000-0000000000a2'
const ACCT_ID = 'e2e00000-0000-4000-8000-0000000000a3'
const AGENT_ID = 'e2eautotxagent00000a1'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** 다른 커넥션의 잠금 대기가 생길 때까지 기다린다(쿼리 문자열 일부로 식별). */
async function waitForLockWait(queryLike: string, timeoutMs = 8000) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    const rows = await prisma.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*)::bigint AS n FROM pg_stat_activity
      WHERE wait_event_type = 'Lock' AND query LIKE ${queryLike} AND pid <> pg_backend_pid()`
    if (Number(rows[0].n) > 0) return
    await sleep(25)
  }
  throw new Error(`잠금 대기가 생기지 않았습니다: ${queryLike}`)
}

d('작업 자격 바로 실행 — 게이트·쓰기 한 트랜잭션 (실 DB)', () => {
  let categoryId: string
  let txnId: string
  let turnId: string
  let credId: string
  let actionId: string
  let seq = 0
  let originalCeiling: string | undefined

  const cleanup = async () => {
    await prisma.toolAuditLog.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.agentPendingAction.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.agentTurn.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.finTransaction.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.finClassRule.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.finCategory.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.finAccount.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.spaceAgent.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.spaceMember.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.space.deleteMany({ where: { id: SPACE_ID } })
    await prisma.user.deleteMany({ where: { id: USER_ID } })
  }

  beforeAll(async () => {
    await cleanup()
    originalCeiling = process.env.AGENT_ROLE_CEILING
    process.env.AGENT_ROLE_CEILING = '1'
    await prisma.user.create({
      data: { id: USER_ID, email: 'e2e-autotx@throwaway.test', name: 'A' },
    })
    await prisma.space.create({ data: { id: SPACE_ID, name: 'E2E AutoTx', type: 'PERSONAL' } })
    await prisma.spaceMember.create({ data: { spaceId: SPACE_ID, userId: USER_ID, role: 'ADMIN' } })
    await prisma.spaceAgent.create({
      data: {
        id: AGENT_ID,
        spaceId: SPACE_ID,
        name: 'E2E 에이전트',
        kind: 'agent',
        scopes: ['finance:write'],
        writeGrants: { 'finance:write': { userId: USER_ID, at: '2026-12-01T00:00:00Z' } },
      },
    })
    await prisma.finAccount.create({
      data: {
        id: ACCT_ID,
        spaceId: SPACE_ID,
        name: 'E2E 계좌',
        kind: 'BANK',
        institution: '테스트은행',
      },
    })
  })
  afterAll(async () => {
    if (originalCeiling === undefined) delete process.env.AGENT_ROLE_CEILING
    else process.env.AGENT_ROLE_CEILING = originalCeiling
    await cleanup()
    await prisma.$disconnect()
  })

  beforeEach(async () => {
    process.env.AGENT_ROLE_CEILING = '1'
    const n = ++seq
    categoryId = (
      await prisma.finCategory.create({
        data: { spaceId: SPACE_ID, name: `식비${n}`, type: 'EXPENSE' },
      })
    ).id
    txnId = (
      await prisma.finTransaction.create({
        data: {
          spaceId: SPACE_ID,
          accountId: ACCT_ID,
          txnDate: new Date('2026-06-01T00:00:00'),
          direction: 'OUT',
          amount: 12000,
          classStatus: 'UNCLASSIFIED',
          description: '스타벅스',
          counterparty: '스타벅스코리아',
          identityKey: `e2e-autotx-${n}-${Date.now()}`,
          contentHash: 'h',
        },
      })
    ).id
    const turn = await prisma.agentTurn.create({
      data: {
        spaceId: SPACE_ID,
        agentId: AGENT_ID,
        executor: 'workdeck',
        status: 'RUNNING',
        channelId: 'C0E2EAUTOTX',
        threadTs: '1.0',
        messageTs: `1.${n}`,
        requesterUserId: USER_ID,
        requesterSlackUserId: 'U0E2EAUTOTX',
        workId: `wk_e2e_autotx_${n}`,
        input: {},
        untrustedContext: false,
        deadlineAt: new Date(Date.now() + 10 * 60_000),
      },
    })
    turnId = turn.id
    credId = (
      await prisma.agentTurnCredential.create({
        data: {
          turnId,
          agentId: AGENT_ID,
          secretHash: 'h',
          expiresAt: new Date(Date.now() + 10 * 60_000),
        },
      })
    ).id
    actionId = (
      await prisma.agentPendingAction.create({
        data: {
          spaceId: SPACE_ID,
          deckKey: 'finance',
          actionType: 'finance.transaction.reclassify',
          payload: { transactionId: txnId, categoryId, learn: false },
          summary: '스타벅스 → 식비',
          source: 'WORKDECK_AGENT',
          actorType: 'agent',
          actorId: AGENT_ID,
          actorTokenId: `turn:${credId}`,
          requesterUserId: USER_ID,
          workId: `wk_e2e_autotx_${n}`,
          expiresAt: new Date(Date.now() + 60 * 60_000),
        },
      })
    ).id
  })
  afterEach(async () => {
    await prisma.toolAuditLog.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.agentPendingAction.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.agentTurn.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.finTransaction.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.finCategory.deleteMany({ where: { spaceId: SPACE_ID } })
  })

  const gate = () =>
    approveAndExecute(actionId, USER_ID, {
      autoGate: {
        kind: 'agent',
        agentId: AGENT_ID,
        tokenId: `turn:${credId}`,
        requiredScope: 'finance:write',
      },
    })

  /** 취소 흉내: 잠금 순서(턴 → 자격)대로 턴을 FAILED 로 바꾸고 자격을 폐기한다(1b 뒤에는 cancelJob). */
  const cancel = () =>
    prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "AgentTurn" WHERE "id" = ${turnId} FOR UPDATE`
      await tx.agentTurn.update({ where: { id: turnId }, data: { status: 'FAILED' } })
      await tx.agentTurnCredential.updateMany({
        where: { turnId, revokedAt: null },
        data: { revokedAt: new Date() },
      })
    })

  it.each([
    ['역할 상한 플래그 켬', '1'],
    ['역할 상한 플래그 끔(기본 배포)', undefined],
  ])(
    '쓰기 직전에 멈춘 게이트와 동시에 시작한 취소: 쓰기가 먼저 커밋된 뒤 취소가 성공한다 — %s',
    async (_name, flag) => {
      if (flag === undefined) delete process.env.AGENT_ROLE_CEILING
      else process.env.AGENT_ROLE_CEILING = flag
      let release!: () => void
      const released = new Promise<void>((r) => (release = r))
      let locked!: () => void
      const lockedP = new Promise<void>((r) => (locked = r))
      // 다른 커넥션이 거래 행을 잠가 executeInTx 를 막는다.
      const holder = prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM "FinTransaction" WHERE "id" = ${txnId} FOR UPDATE`
          locked()
          await released
        },
        { timeout: 30_000 }
      )
      await lockedP

      const order: string[] = []
      const gateP = gate().then((r) => {
        order.push('gate')
        return r
      })
      // 게이트 트랜잭션이 APPROVED 전이를 하고 거래 행 잠금에서 기다리는 지점
      await waitForLockWait('%FinTransaction%FOR UPDATE%')
      const cancelP = cancel().then(() => {
        order.push('cancel')
      })
      // 취소는 게이트가 쥔 턴 행 잠금을 기다린다
      await waitForLockWait('%AgentTurn%FOR UPDATE%')
      expect(order).toEqual([])

      release()
      await holder
      const out = await gateP
      await cancelP

      expect(out).toMatchObject({ ok: true, status: 'EXECUTED' })
      expect(order).toEqual(['gate', 'cancel'])
      const txn = await prisma.finTransaction.findUnique({ where: { id: txnId } })
      expect(txn).toMatchObject({ categoryId, classStatus: 'CLASSIFIED' })
      expect(
        (await prisma.agentPendingAction.findUnique({ where: { id: actionId } }))?.status
      ).toBe('EXECUTED')
      expect((await prisma.agentTurn.findUnique({ where: { id: turnId } }))?.status).toBe('FAILED')
    }
  )

  it('취소가 먼저 커밋되면 게이트가 열리지 않는다(PENDING 유지, 거래 그대로)', async () => {
    await cancel()
    const out = await gate()
    expect(out).toMatchObject({ ok: false, status: 'BLOCKED' })
    expect((await prisma.agentPendingAction.findUnique({ where: { id: actionId } }))?.status).toBe(
      'PENDING'
    )
    const txn = await prisma.finTransaction.findUnique({ where: { id: txnId } })
    expect(txn).toMatchObject({ categoryId: null, classStatus: 'UNCLASSIFIED' })
  })

  it('executeInTx 가 없는 내부 액션은 작업 자격으로 바로 실행되지 않고 PENDING 으로 남는다', async () => {
    await prisma.agentPendingAction.update({
      where: { id: actionId },
      data: { actionType: 'seller-hub.keywords.update', deckKey: 'seller-hub' },
    })
    const out = await gate()
    expect(out).toMatchObject({ ok: false, status: 'BLOCKED' })
    expect((await prisma.agentPendingAction.findUnique({ where: { id: actionId } }))?.status).toBe(
      'PENDING'
    )
  })

  it('요청자가 MEMBER 로 강등되면 ADMIN 필요 액션은 열리지 않는다', async () => {
    await prisma.spaceMember.updateMany({
      where: { spaceId: SPACE_ID, userId: USER_ID },
      data: { role: 'MEMBER' },
    })
    try {
      // 결정자(부여 관리자)도 같은 사용자라 역할 부족으로 닫힌다 — 어느 쪽이든 PENDING 유지.
      const out = await gate()
      expect(out.ok).toBe(false)
      expect(
        (await prisma.agentPendingAction.findUnique({ where: { id: actionId } }))?.status
      ).toBe('PENDING')
    } finally {
      await prisma.spaceMember.updateMany({
        where: { spaceId: SPACE_ID, userId: USER_ID },
        data: { role: 'ADMIN' },
      })
    }
  })

  it('실행 중 오류(존재하지 않는 카테고리)면 제안이 FAILED 로 닫히고 거래는 그대로다', async () => {
    await prisma.agentPendingAction.update({
      where: { id: actionId },
      data: {
        payload: { transactionId: txnId, categoryId: 'nonexistent', learn: false },
        idempotencyKey: `e2e-autotx-generic-${actionId}`,
      },
    })
    const out = await gate()
    expect(out).toMatchObject({ ok: false, status: 'FAILED' })
    const row = await prisma.agentPendingAction.findUnique({ where: { id: actionId } })
    // 일반 오류는 FAILED 이고 멱등 키는 유지된다
    expect(row).toMatchObject({
      status: 'FAILED',
      idempotencyKey: `e2e-autotx-generic-${actionId}`,
    })
    const txn = await prisma.finTransaction.findUnique({ where: { id: txnId } })
    expect(txn).toMatchObject({ categoryId: null, classStatus: 'UNCLASSIFIED' })
    const audits = await prisma.toolAuditLog.findMany({
      where: { spaceId: SPACE_ID, tool: 'action:finance.transaction.reclassify' },
    })
    expect(audits.map((a) => a.outcome)).toEqual(['error'])
  })
  it('기준 버전 불일치(Stale) → 제안 FAILED·멱등 키 해제, 같은 파라미터로 다시 제안하면 새 PENDING', async () => {
    const key = `e2e-autotx-stale-${actionId}`
    // 제안 뒤 거래의 isTransfer 가 바뀌었다고 가정 — 저장된 버전은 옛 값이다.
    await prisma.agentPendingAction.update({
      where: { id: actionId },
      data: {
        idempotencyKey: key,
        baseVersion: JSON.stringify({
          categoryId: null,
          classStatus: 'UNCLASSIFIED',
          isTransfer: true,
          matchedRuleId: null,
        }),
      },
    })
    const out = await gate()
    expect(out).toMatchObject({ ok: false, status: 'FAILED' })
    expect((out as { error: string }).error).toContain('다시 확인 필요')
    const row = await prisma.agentPendingAction.findUnique({ where: { id: actionId } })
    expect(row).toMatchObject({ status: 'FAILED', idempotencyKey: null })
    expect(await prisma.finTransaction.findUnique({ where: { id: txnId } })).toMatchObject({
      categoryId: null,
      classStatus: 'UNCLASSIFIED',
    })
    // 같은 키·같은 파라미터로 다시 제안 → 새 PENDING(승인 대기)
    const again = await createPendingAction({
      spaceId: SPACE_ID,
      actionType: 'finance.transaction.reclassify',
      params: { transactionId: txnId, categoryId, learn: false },
      summary: '다시 제안',
      source: 'WORKDECK_AGENT',
      actor: { type: 'agent', id: AGENT_ID },
      requesterUserId: USER_ID,
      idempotencyKey: key,
    })
    expect(again.actionId).not.toBe(actionId)
    expect(again.status).toBe('pending_approval')
  })
})
