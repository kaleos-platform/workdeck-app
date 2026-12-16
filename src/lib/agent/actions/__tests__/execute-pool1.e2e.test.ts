/**
 * 운영 풀(max=1)에서 트랜잭션 안 전역 prisma 사용으로 인한 교착이 없는지 — 실 DB e2e.
 * PRISMA_POOL_MAX=1 이면 트랜잭션이 커넥션을 쥔 채 전역 prisma 쿼리를 기다리는 즉시 교착(트랜잭션 timeout)한다.
 *  ① 작업 자격 바로 실행: 공고 초안 수정(update_draft)·거래 재분류(reclassify)
 *  ② 사람 승인으로 공고 초안 수정
 * 이 파일은 prisma 첫 접근 전에 풀 크기를 1 로 고정한다(지연 초기화).
 */
process.env.PRISMA_POOL_MAX = '1'

import { prisma } from '@/lib/prisma'
import { approveAndExecute } from '../execute'

jest.mock('@/lib/billing/entitlement', () => ({ deckUnavailableReason: async () => null }))

const RUN = Boolean(process.env.DATABASE_URL)
const d = RUN ? describe : describe.skip

const SPACE_ID = 'e2e00000-0000-4000-8000-0000000000b1'
const USER_ID = 'e2e00000-0000-4000-8000-0000000000b2'
const ACCT_ID = 'e2e00000-0000-4000-8000-0000000000b3'
const AGENT_ID = 'e2epool1agent00000b1'

d('풀 max=1 에서 트랜잭션 안 전역 prisma 교착 없음 (실 DB)', () => {
  let postingId: string
  let txnId: string
  let categoryId: string
  let turnId: string
  let credId: string
  let seq = 0

  const cleanup = async () => {
    await prisma.toolAuditLog.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.agentPendingAction.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.agentTurn.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.hiringPosting.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.finTransaction.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.finCategory.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.finAccount.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.deckInstance.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.spaceAgent.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.spaceMember.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.space.deleteMany({ where: { id: SPACE_ID } })
    await prisma.user.deleteMany({ where: { id: USER_ID } })
  }

  beforeAll(async () => {
    await cleanup()
    await prisma.user.create({
      data: { id: USER_ID, email: 'e2e-pool1@throwaway.test', name: 'P' },
    })
    await prisma.space.create({ data: { id: SPACE_ID, name: 'E2E Pool1', type: 'PERSONAL' } })
    await prisma.spaceMember.create({ data: { spaceId: SPACE_ID, userId: USER_ID, role: 'ADMIN' } })
    await prisma.deckApp.upsert({
      where: { id: 'recruiting' },
      update: {},
      create: { id: 'recruiting', name: 'recruiting' },
    })
    await prisma.deckInstance.create({
      data: { spaceId: SPACE_ID, deckAppId: 'recruiting', isActive: true },
    })
    const grant = { userId: USER_ID, at: '2026-12-01T00:00:00Z' }
    await prisma.spaceAgent.create({
      data: {
        id: AGENT_ID,
        spaceId: SPACE_ID,
        name: 'E2E 에이전트',
        kind: 'agent',
        scopes: ['finance:write', 'hiring:write'],
        writeGrants: { 'finance:write': grant, 'hiring:write': grant },
      },
    })
    await prisma.finAccount.create({
      data: { id: ACCT_ID, spaceId: SPACE_ID, name: 'E2E 계좌', kind: 'BANK', institution: '은행' },
    })
  })
  afterAll(async () => {
    await cleanup()
    await prisma.$disconnect()
  })

  beforeEach(async () => {
    const n = ++seq
    postingId = (
      await prisma.hiringPosting.create({
        data: { spaceId: SPACE_ID, title: `원래 제목 ${n}`, status: 'DRAFT' },
      })
    ).id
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
          identityKey: `e2e-pool1-${n}-${Date.now()}`,
          contentHash: 'h',
        },
      })
    ).id
    turnId = (
      await prisma.agentTurn.create({
        data: {
          spaceId: SPACE_ID,
          agentId: AGENT_ID,
          executor: 'workdeck',
          status: 'RUNNING',
          channelId: 'C0E2EPOOL1',
          threadTs: '1.0',
          messageTs: `1.${n}`,
          requesterUserId: USER_ID,
          requesterSlackUserId: 'U0E2EPOOL1',
          workId: `wk_e2e_pool1_${n}`,
          input: {},
          untrustedContext: false,
          deadlineAt: new Date(Date.now() + 10 * 60_000),
        },
      })
    ).id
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
  })
  afterEach(async () => {
    await prisma.toolAuditLog.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.agentPendingAction.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.agentTurn.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.hiringPosting.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.finTransaction.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.finCategory.deleteMany({ where: { spaceId: SPACE_ID } })
  })

  const mkAction = async (actionType: string, deckKey: string, payload: object, turn: boolean) =>
    (
      await prisma.agentPendingAction.create({
        data: {
          spaceId: SPACE_ID,
          deckKey,
          actionType,
          payload,
          summary: actionType,
          source: 'WORKDECK_AGENT',
          actorType: 'agent',
          actorId: AGENT_ID,
          ...(turn ? { actorTokenId: `turn:${credId}` } : {}),
          requesterUserId: USER_ID,
          workId: `wk_e2e_pool1_${seq}`,
          expiresAt: new Date(Date.now() + 60 * 60_000),
          baseVersion: actionType.startsWith('recruiting')
            ? (
                await prisma.hiringPosting.findUniqueOrThrow({
                  where: { id: postingId },
                  select: { updatedAt: true },
                })
              ).updatedAt.toISOString()
            : null,
        },
      })
    ).id

  const gate = (actionId: string, requiredScope: string) =>
    approveAndExecute(actionId, USER_ID, {
      autoGate: { kind: 'agent', agentId: AGENT_ID, tokenId: `turn:${credId}`, requiredScope },
    })

  const withFlag = async (flag: string | undefined, fn: () => Promise<void>) => {
    const orig = process.env.AGENT_ROLE_CEILING
    if (flag === undefined) delete process.env.AGENT_ROLE_CEILING
    else process.env.AGENT_ROLE_CEILING = flag
    try {
      await fn()
    } finally {
      if (orig === undefined) delete process.env.AGENT_ROLE_CEILING
      else process.env.AGENT_ROLE_CEILING = orig
    }
  }

  it.each([
    ['플래그 켬', '1'],
    ['플래그 끔', undefined],
  ])('작업 자격 바로 실행 update_draft 가 교착 없이 끝난다 — %s', async (_n, flag) => {
    await withFlag(flag, async () => {
      const id = await mkAction(
        'recruiting.posting.update_draft',
        'recruiting',
        { postingId, title: '새 제목' },
        true
      )
      const out = await gate(id, 'hiring:write')
      expect(out).toMatchObject({ ok: true, status: 'EXECUTED' })
      expect((await prisma.hiringPosting.findUnique({ where: { id: postingId } }))?.title).toBe(
        '새 제목'
      )
      const audits = await prisma.toolAuditLog.findMany({ where: { actionId: id } })
      expect(audits.map((a) => a.outcome)).toEqual(['ok'])
    })
  })

  it.each([
    ['플래그 켬', '1'],
    ['플래그 끔', undefined],
  ])('작업 자격 바로 실행 reclassify(learn:false)가 교착 없이 끝난다 — %s', async (_n, flag) => {
    await withFlag(flag, async () => {
      const id = await mkAction(
        'finance.transaction.reclassify',
        'finance',
        { transactionId: txnId, categoryId, learn: false },
        true
      )
      const out = await gate(id, 'finance:write')
      expect(out).toMatchObject({ ok: true, status: 'EXECUTED' })
      expect(await prisma.finTransaction.findUnique({ where: { id: txnId } })).toMatchObject({
        categoryId,
        classStatus: 'CLASSIFIED',
      })
    })
  })

  it('게이트가 닫히면(턴 종료) 감사 행이 denied 로 마무리된다', async () => {
    await withFlag('1', async () => {
      const id = await mkAction(
        'recruiting.posting.update_draft',
        'recruiting',
        { postingId, title: '새 제목' },
        true
      )
      await prisma.agentTurn.update({ where: { id: turnId }, data: { status: 'FAILED' } })
      const out = await gate(id, 'hiring:write')
      expect(out).toMatchObject({ ok: false, status: 'BLOCKED' })
      const audits = await prisma.toolAuditLog.findMany({ where: { actionId: id } })
      expect(audits.map((a) => a.outcome)).toEqual(['denied'])
    })
  })

  it('사람 승인으로 update_draft 를 실행해도 교착 없이 끝난다', async () => {
    const id = await mkAction(
      'recruiting.posting.update_draft',
      'recruiting',
      { postingId, title: '사람 승인 제목' },
      false
    )
    const out = await approveAndExecute(id, USER_ID, { webReviewed: true })
    expect(out).toMatchObject({ ok: true, status: 'EXECUTED' })
    expect((await prisma.hiringPosting.findUnique({ where: { id: postingId } }))?.title).toBe(
      '사람 승인 제목'
    )
  })

  // 기준 버전(updatedAt) 전제 — 웹의 직무 저장은 withUnpublishedPosting(updateMany publishedAt:null)을 지나므로 공고 updatedAt 이 올라가야 한다.
  it('웹 직무 저장이 쓰는 잠금 쿼리(updateMany)가 공고 updatedAt 을 올린다', async () => {
    const before = (await prisma.hiringPosting.findUniqueOrThrow({ where: { id: postingId } }))
      .updatedAt
    await new Promise((r) => setTimeout(r, 5))
    await prisma.hiringPosting.updateMany({
      where: { id: postingId, spaceId: SPACE_ID, status: 'DRAFT', publishedAt: null },
      data: { publishedAt: null },
    })
    const after = (await prisma.hiringPosting.findUniqueOrThrow({ where: { id: postingId } }))
      .updatedAt
    expect(after.getTime()).toBeGreaterThan(before.getTime())
  })
})
