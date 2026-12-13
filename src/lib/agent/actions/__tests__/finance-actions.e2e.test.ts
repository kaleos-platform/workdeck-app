/**
 * Phase 4 finance 액션 실행 e2e — 실 dev DB.
 * create → approveAndExecute 전 경로로 실제 DB 변경이 일어나는지 검증한다
 * (서브에이전트가 추출한 execute 로직의 회귀 확인 — DB 테스트는 메인 세션 전용).
 */
import { prisma } from '@/lib/prisma'
import { learnRule } from '@/lib/finance/classify'
import { createPendingAction } from '../create'
import { approveAndExecute } from '../execute'

// 실제 구현을 그대로 쓰되, 한 테스트에서만 실패·후속 실패를 흉내 낼 수 있게 감싼다.
jest.mock('@/lib/finance/classify', () => {
  const actual = jest.requireActual('@/lib/finance/classify')
  return { ...actual, learnRule: jest.fn(actual.learnRule) }
})

const RUN = Boolean(process.env.DATABASE_URL)
const d = RUN ? describe : describe.skip

const SPACE_ID = 'e2e00000-0000-4000-8000-0000000000b1'
const USER_ID = 'e2e00000-0000-4000-8000-0000000000b2'
const ACCT_ID = 'e2e00000-0000-4000-8000-0000000000b3'

d('finance 액션 실행', () => {
  let categoryId: string
  let txnId: string

  beforeAll(async () => {
    await prisma.user.upsert({
      where: { id: USER_ID },
      update: {},
      create: { id: USER_ID, email: 'e2e-finact@throwaway.test', name: 'E2E FinAct' },
    })
    await prisma.space.upsert({
      where: { id: SPACE_ID },
      update: {},
      create: { id: SPACE_ID, name: 'E2E FinAct Throwaway', type: 'PERSONAL' },
    })
    await prisma.spaceMember.upsert({
      where: { spaceId_userId: { spaceId: SPACE_ID, userId: USER_ID } },
      update: {},
      create: { spaceId: SPACE_ID, userId: USER_ID, role: 'OWNER' },
    })
    await prisma.finAccount.upsert({
      where: { id: ACCT_ID },
      update: {},
      create: {
        id: ACCT_ID,
        spaceId: SPACE_ID,
        name: 'E2E 계좌',
        kind: 'BANK',
        institution: '테스트은행',
      },
    })
  })

  beforeEach(async () => {
    const cat = await prisma.finCategory.create({
      data: { spaceId: SPACE_ID, name: '식비', type: 'EXPENSE' },
    })
    categoryId = cat.id
    const txn = await prisma.finTransaction.create({
      data: {
        spaceId: SPACE_ID,
        accountId: ACCT_ID,
        txnDate: new Date('2026-06-01T00:00:00'),
        direction: 'OUT',
        amount: 12000,
        classStatus: 'UNCLASSIFIED',
        description: '스타벅스',
        counterparty: '스타벅스코리아',
        identityKey: `e2e-${Date.now()}-${Math.random()}`,
        contentHash: 'e2ehash',
      },
    })
    txnId = txn.id
  })

  afterEach(async () => {
    await prisma.agentPendingAction.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.finTransaction.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.finClassRule.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.finCategory.deleteMany({ where: { spaceId: SPACE_ID } })
  })

  afterAll(async () => {
    await prisma.finAccount.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.spaceMember.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.space.deleteMany({ where: { id: SPACE_ID } })
    await prisma.user.deleteMany({ where: { id: USER_ID } })
    await prisma.$disconnect()
  })

  test('reclassify: 승인 실행 → 거래 CLASSIFIED + categoryId 반영', async () => {
    const created = await createPendingAction({
      spaceId: SPACE_ID,
      actionType: 'finance.transaction.reclassify',
      params: { transactionId: txnId, categoryId, learn: false },
      summary: '스타벅스 → 식비',
      source: 'MCP',
      actor: { type: 'user', id: USER_ID },
    })
    const out = await approveAndExecute(created.actionId, USER_ID)
    expect(out.status).toBe('EXECUTED')
    const txn = await prisma.finTransaction.findUnique({ where: { id: txnId } })
    expect(txn?.categoryId).toBe(categoryId)
    expect(txn?.classStatus).toBe('CLASSIFIED')
  })

  test('reclassify: beforeState 스냅샷이 실행 전 상태를 캡처', async () => {
    const created = await createPendingAction({
      spaceId: SPACE_ID,
      actionType: 'finance.transaction.reclassify',
      params: { transactionId: txnId, categoryId, learn: false },
      summary: 's',
      source: 'MCP',
      actor: { type: 'user', id: USER_ID },
    })
    const row = await prisma.agentPendingAction.findUnique({ where: { id: created.actionId } })
    // 실행 전 = UNCLASSIFIED, categoryId null
    expect((row?.beforeState as { classStatus?: string } | null)?.classStatus).toBe('UNCLASSIFIED')
  })

  test('classrule.create: 승인 실행 → 규칙 생성(memo 포함)', async () => {
    const created = await createPendingAction({
      spaceId: SPACE_ID,
      actionType: 'finance.classrule.create',
      params: { matchKey: '스타벅스', categoryId, matchType: 'KEYWORD', memo: '  카페 지출  ' },
      summary: '규칙: 스타벅스 → 식비',
      source: 'MCP',
      actor: { type: 'user', id: USER_ID },
    })
    const out = await approveAndExecute(created.actionId, USER_ID)
    expect(out.status).toBe('EXECUTED')
    const rules = await prisma.finClassRule.findMany({ where: { spaceId: SPACE_ID, categoryId } })
    expect(rules.length).toBe(1)
    expect(rules[0].matchType).toBe('KEYWORD')
    expect(rules[0].learnedFrom).toBe('USER')
    // memo는 정규화(trim)되어 저장된다.
    expect(rules[0].memo).toBe('카페 지출')
  })

  test('classrule.create: memo 없으면 null', async () => {
    const created = await createPendingAction({
      spaceId: SPACE_ID,
      actionType: 'finance.classrule.create',
      params: { matchKey: '이마트', categoryId, matchType: 'EXACT' },
      summary: '규칙',
      source: 'MCP',
      actor: { type: 'user', id: USER_ID },
    })
    await approveAndExecute(created.actionId, USER_ID)
    const rule = await prisma.finClassRule.findFirst({
      where: { spaceId: SPACE_ID, matchType: 'EXACT' },
    })
    expect(rule?.memo).toBeNull()
  })

  test('reclassify: 존재하지 않는 거래 → FAILED', async () => {
    const created = await createPendingAction({
      spaceId: SPACE_ID,
      actionType: 'finance.transaction.reclassify',
      params: { transactionId: 'nonexistent', categoryId, learn: false },
      summary: 's',
      source: 'MCP',
      actor: { type: 'user', id: USER_ID },
    })
    const out = await approveAndExecute(created.actionId, USER_ID)
    expect(out.status).toBe('FAILED')
    const row = await prisma.agentPendingAction.findUnique({ where: { id: created.actionId } })
    expect(row?.status).toBe('FAILED')
    expect(row?.error).toContain('거래')
  })
  // ── 기준 버전(Stale) · 한 트랜잭션 ──────────────────────────────────────────
  const propose = (over: Record<string, unknown> = {}, categoryOverride?: string) =>
    createPendingAction({
      spaceId: SPACE_ID,
      actionType: 'finance.transaction.reclassify',
      params: { transactionId: txnId, categoryId: categoryOverride ?? categoryId, ...over },
      summary: '스타벅스 재분류',
      source: 'MCP',
      actor: { type: 'user', id: USER_ID },
    })

  test('baseVersion: 제안 시점의 4칸 버전이 저장된다', async () => {
    const created = await propose({ learn: false })
    const row = await prisma.agentPendingAction.findUnique({ where: { id: created.actionId } })
    expect(JSON.parse(row!.baseVersion!)).toEqual({
      categoryId: null,
      classStatus: 'UNCLASSIFIED',
      isTransfer: false,
      matchedRuleId: null,
    })
  })

  test('제안 뒤 분류가 바뀌면 FAILED·Stale, 규칙은 생기지 않고, 다시 제안할 수 있다', async () => {
    const other = await prisma.finCategory.create({
      data: { spaceId: SPACE_ID, name: '교통비', type: 'EXPENSE' },
    })
    const created = await createPendingAction({
      spaceId: SPACE_ID,
      actionType: 'finance.transaction.reclassify',
      params: { transactionId: txnId, categoryId },
      summary: 's',
      source: 'MCP',
      actor: { type: 'user', id: USER_ID },
      idempotencyKey: `e2e-stale-${txnId}`,
    })
    // 제안 뒤 다른 곳에서 분류가 바뀐다
    await prisma.finTransaction.update({
      where: { id: txnId },
      data: { categoryId: other.id, classStatus: 'CLASSIFIED' },
    })
    const out = await approveAndExecute(created.actionId, USER_ID)
    expect(out).toMatchObject({ ok: false, status: 'FAILED' })
    expect((out as { error: string }).error).toContain('다시 확인 필요')
    expect(await prisma.finClassRule.count({ where: { spaceId: SPACE_ID } })).toBe(0)
    expect((await prisma.finTransaction.findUnique({ where: { id: txnId } }))?.categoryId).toBe(
      other.id
    )
    const row = await prisma.agentPendingAction.findUnique({ where: { id: created.actionId } })
    expect(row).toMatchObject({ status: 'FAILED', idempotencyKey: null })
    // 같은 멱등 키로 새 제안이 만들어진다
    const again = await createPendingAction({
      spaceId: SPACE_ID,
      actionType: 'finance.transaction.reclassify',
      params: { transactionId: txnId, categoryId },
      summary: 's',
      source: 'MCP',
      actor: { type: 'user', id: USER_ID },
      idempotencyKey: `e2e-stale-${txnId}`,
    })
    expect(again.actionId).not.toBe(created.actionId)
    expect(again.status).toBe('pending_approval')
  })

  test.each([
    ['isTransfer', { isTransfer: true }],
    ['matchedRuleId', { matchedRuleId: 'some-rule' }],
  ])('%s 만 바뀌어도 Stale', async (_n, change) => {
    const created = await propose({ learn: false })
    await prisma.finTransaction.update({ where: { id: txnId }, data: change })
    const out = await approveAndExecute(created.actionId, USER_ID)
    expect(out).toMatchObject({ ok: false, status: 'FAILED' })
    expect((out as { error: string }).error).toContain('다시 확인 필요')
    expect((await prisma.finTransaction.findUnique({ where: { id: txnId } }))?.classStatus).toBe(
      'UNCLASSIFIED'
    )
  })

  test('baseVersion 이 없는 기존 제안은 버전 확인을 건너뛴다', async () => {
    const created = await propose({ learn: false })
    await prisma.agentPendingAction.update({
      where: { id: created.actionId },
      data: { baseVersion: null },
    })
    await prisma.finTransaction.update({ where: { id: txnId }, data: { isTransfer: true } })
    const out = await approveAndExecute(created.actionId, USER_ID)
    expect(out.status).toBe('EXECUTED')
  })

  test('학습 단계가 실패하면 규칙도 거래 변경도 남지 않는다(한 트랜잭션)', async () => {
    const created = await propose({ learn: true })
    // 실제 학습(같은 tx 에 규칙 upsert)을 한 뒤 던진다 — 롤백되면 규칙이 남지 않아야 한다.
    ;(learnRule as jest.Mock).mockImplementationOnce(async (...a: unknown[]) => {
      const actual = jest.requireActual('@/lib/finance/classify')
      await actual.learnRule(...a)
      throw new Error('학습 실패')
    })
    const out = await approveAndExecute(created.actionId, USER_ID)
    expect(out).toMatchObject({ ok: false, status: 'FAILED' })
    expect(await prisma.finClassRule.count({ where: { spaceId: SPACE_ID } })).toBe(0)
    expect(await prisma.finTransaction.findUnique({ where: { id: txnId } })).toMatchObject({
      categoryId: null,
      classStatus: 'UNCLASSIFIED',
      matchedRuleId: null,
    })
  })

  test('learn 재분류가 정상이면 규칙과 matchedRuleId 가 함께 반영된다', async () => {
    const created = await propose({ learn: true })
    const out = await approveAndExecute(created.actionId, USER_ID)
    expect(out.status).toBe('EXECUTED')
    const rule = await prisma.finClassRule.findFirst({ where: { spaceId: SPACE_ID } })
    const txn = await prisma.finTransaction.findUnique({ where: { id: txnId } })
    expect(rule?.categoryId).toBe(categoryId)
    expect(txn?.matchedRuleId).toBe(rule?.id)
  })

  test('같은 거래의 두 재분류를 동시에 승인하면 하나만 성공하고 나머지는 Stale', async () => {
    const other = await prisma.finCategory.create({
      data: { spaceId: SPACE_ID, name: '교통비', type: 'EXPENSE' },
    })
    const a = await propose({ learn: true }, categoryId)
    const b = await propose({ learn: true }, other.id)
    const [ra, rb] = await Promise.all([
      approveAndExecute(a.actionId, USER_ID),
      approveAndExecute(b.actionId, USER_ID),
    ])
    const outcomes = [ra.status, rb.status].sort()
    expect(outcomes).toEqual(['EXECUTED', 'FAILED'])
    const loser = ra.status === 'FAILED' ? ra : rb
    expect((loser as { error: string }).error).toContain('다시 확인 필요')
    const winnerCategory = ra.status === 'EXECUTED' ? categoryId : other.id
    const rules = await prisma.finClassRule.findMany({ where: { spaceId: SPACE_ID } })
    expect(rules).toHaveLength(1)
    expect(rules[0].categoryId).toBe(winnerCategory)
    const txn = await prisma.finTransaction.findUnique({ where: { id: txnId } })
    expect(txn).toMatchObject({ categoryId: winnerCategory, matchedRuleId: rules[0].id })
  })
})
