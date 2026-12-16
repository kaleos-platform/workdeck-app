import { z } from 'zod'
import type { ActionDefinition, ActionExecContext } from './types'
import type { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { dbOr } from '@/lib/db-or'
import { StaleBaseVersionError, ToolUserError } from '@/lib/agent/tools/errors'
import { learnRule } from '@/lib/finance/classify'
import { normalizeFinKey, directionForType } from '@/lib/finance/kifrs-seed'
import { normalizeMemoInput } from '@/lib/finance/memo'

// 제네릭 파라미터 액션을 배열(ActionDefinition[])에 담기 위한 위더너.
// TParams는 execute/snapshot에서 반공변 위치라 좁은 타입이 넓은 타입에 직접 대입 불가 →
// 정의 시점 타입 안전성은 유지하고 등록 시점에만 위젯한다.
function def<T>(d: ActionDefinition<T>): ActionDefinition {
  return d as unknown as ActionDefinition
}

// ─── 1) finance.transaction.reclassify ──────────────────────────────────────
// 재사용: app/api/finance/transactions/[id]/route.ts PATCH 로직(categoryId 검증 →
//   classStatus=CLASSIFIED · isTransfer=category.type==='TRANSFER' → learn!==false면
//   learnRule → update). route 핸들러/NextResponse 벗기고 spaceId 우선 순수 도메인.
const reclassifyParams = z.object({
  transactionId: z.string(),
  categoryId: z.string(),
  learn: z.boolean().optional(),
})

// 제안 시점 검증 — 다른 Space 의 id 로 승인 불가 액션이 큐에 쌓이지 않게(실행 시점에도 spaceId 로 다시 막는다).
async function assertInSpace(
  kind: 'transaction' | 'category' | 'account',
  id: string,
  spaceId: string
): Promise<void> {
  const where = { id, spaceId }
  const found =
    kind === 'transaction'
      ? await prisma.finTransaction.findFirst({ where, select: { id: true } })
      : kind === 'category'
        ? await prisma.finCategory.findFirst({ where, select: { id: true } })
        : await prisma.finAccount.findFirst({ where, select: { id: true } })
  if (!found) {
    const label = { transaction: '거래', category: '카테고리', account: '계좌' }[kind]
    throw new ToolUserError(`이 작업 공간에서 ${label}를 찾을 수 없습니다: ${id}`)
  }
}

// 기준 버전 — 실행이 쓰거나 판단에 쓰는 4칸 전부. updatedAt 은 무관한 갱신에도 바뀌어 쓰지 않는다.
const reclassifyVersion = (t: {
  categoryId: string | null
  classStatus: string
  isTransfer: boolean
  matchedRuleId: string | null
}) =>
  JSON.stringify({
    categoryId: t.categoryId,
    classStatus: t.classStatus,
    isTransfer: t.isTransfer,
    matchedRuleId: t.matchedRuleId,
  })

// 쓰기 전체를 한 트랜잭션에서 한다 — 작업 자격 바로 실행(learn:false)은 게이트 트랜잭션 안에서 이 본문을 쓴다.
// 순서: 행 잠금 → 기준 버전 확인 → 학습(같은 tx) → 4칸 한 번에 갱신. 학습이 실패하면 거래도 그대로다.
async function reclassifyInTx(
  tx: Prisma.TransactionClient,
  ctx: ActionExecContext,
  params: z.infer<typeof reclassifyParams>
) {
  const spaceId = ctx.spaceId
  // ① 거래 행을 잠가 다른 재분류·실행이 끼어들지 못하게 한다(잠금 순서의 맨 끝). 소유 검증 겸 learnRule 입력 로드.
  const rows = await tx.$queryRaw<
    Array<{
      id: string
      accountId: string
      description: string | null
      counterparty: string | null
      direction: 'IN' | 'OUT'
      categoryId: string | null
      classStatus: string
      isTransfer: boolean
      matchedRuleId: string | null
    }>
  >`SELECT "id", "accountId", "description", "counterparty", "direction"::text AS "direction",
        "categoryId", "classStatus"::text AS "classStatus", "isTransfer", "matchedRuleId"
      FROM "FinTransaction" WHERE "id" = ${params.transactionId} AND "spaceId" = ${spaceId} FOR UPDATE`
  const txn = rows[0]
  if (!txn) throw new Error('거래를 찾을 수 없습니다')
  // ② 제안 뒤 바뀌었으면 실행하지 않는다(baseVersion 이 없는 기존 제안은 건너뛴다).
  if (ctx.baseVersion && ctx.baseVersion !== reclassifyVersion(txn)) {
    throw new StaleBaseVersionError()
  }

  const category = await tx.finCategory.findFirst({
    where: { id: params.categoryId, spaceId },
    select: { id: true, type: true },
  })
  if (!category) throw new Error('계정과목을 찾을 수 없습니다')

  let matchedRuleId: string | null | undefined
  if (params.learn !== false) {
    const learned = await learnRule(
      spaceId,
      { description: txn.description, counterparty: txn.counterparty },
      params.categoryId,
      txn.direction,
      txn.accountId,
      undefined,
      tx
    )
    matchedRuleId = learned?.ruleId ?? null
  }

  await tx.finTransaction.update({
    where: { id: txn.id },
    data: {
      categoryId: params.categoryId,
      classStatus: 'CLASSIFIED',
      isTransfer: category.type === 'TRANSFER',
      ...(matchedRuleId !== undefined ? { matchedRuleId } : {}),
    },
  })

  return { transactionId: txn.id, categoryId: params.categoryId, classStatus: 'CLASSIFIED' }
}

const reclassify: ActionDefinition<z.infer<typeof reclassifyParams>> = {
  actionType: 'finance.transaction.reclassify',
  deckKey: 'finance',
  title: '거래 재분류',
  paramsSchema: reclassifyParams,
  requiredRole: 'ADMIN',
  scope: 'finance:write',
  // learn 기본/true 면 분류 규칙을 만들거나 덮어써 이후 자동 분류에 영향을 주고 이전 규칙 복구 근거가 없다 → 승인.
  // learn: false 는 거래 1건 분류만 바꾼다 → 바로 실행.
  external: (params) => params.learn !== false,
  validateCreate: async (ctx, params) => {
    await assertInSpace('transaction', params.transactionId, ctx.spaceId)
    await assertInSpace('category', params.categoryId, ctx.spaceId)
  },
  // 실행 전 상태 스냅샷 — diff·감사용. 실패해도 액션 생성은 진행되므로 관대하게(없으면 null).
  snapshot: async (ctx, params, db) => {
    const txn = await dbOr(db).finTransaction.findFirst({
      where: { id: params.transactionId, spaceId: ctx.spaceId },
      select: { categoryId: true, classStatus: true },
    })
    return txn ?? null
  },
  // 제안 시점 버전 — 실패하면 제안 생성을 거부한다.
  captureBaseVersion: async (ctx, params, db) => {
    const txn = await dbOr(db).finTransaction.findFirst({
      where: { id: params.transactionId, spaceId: ctx.spaceId },
      select: { categoryId: true, classStatus: true, isTransfer: true, matchedRuleId: true },
    })
    if (!txn) throw new ToolUserError(`거래를 찾을 수 없습니다: ${params.transactionId}`)
    return reclassifyVersion(txn)
  },
  executeInTx: reclassifyInTx,
  execute: (ctx, params) => prisma.$transaction((tx) => reclassifyInTx(tx, ctx, params)),
}

// ─── 2) finance.classrule.create ────────────────────────────────────────────
// 재사용: app/api/finance/rules/route.ts POST 로직(normalizeFinKey, directionForType,
//   findFirst → update/create, learnedFrom='USER').
const classruleParams = z.object({
  matchKey: z.string().min(1),
  categoryId: z.string(),
  matchType: z.enum(['EXACT', 'KEYWORD']),
  // 규칙 메모(선택) — 자동분류 시 스테이징 행 memo로 복사된다(FinClassRule.memo).
  memo: z.string().optional(),
  // 적용 계좌(선택) — 생략하면 전체 계좌 공통 규칙.
  accountId: z.string().optional(),
})

const classruleCreate: ActionDefinition<z.infer<typeof classruleParams>> = {
  actionType: 'finance.classrule.create',
  deckKey: 'finance',
  title: '분류 규칙 추가',
  paramsSchema: classruleParams,
  requiredRole: 'ADMIN',
  scope: 'finance:write',
  external: true, // 규칙은 이후 자동 분류 전체에 영향
  validateCreate: async (ctx, params) => {
    await assertInSpace('category', params.categoryId, ctx.spaceId)
    if (params.accountId) await assertInSpace('account', params.accountId, ctx.spaceId)
  },
  execute: async (ctx, params) => {
    const spaceId = ctx.spaceId

    const category = await prisma.finCategory.findFirst({
      where: { id: params.categoryId, spaceId },
      select: { id: true, type: true },
    })
    if (!category) throw new Error('계정과목을 찾을 수 없습니다')

    const accountId = params.accountId ?? null
    if (accountId) {
      const account = await prisma.finAccount.findFirst({
        where: { id: accountId, spaceId },
        select: { id: true },
      })
      if (!account) throw new Error('계좌를 찾을 수 없습니다')
    }

    const normalizedKey = normalizeFinKey(params.matchKey)
    const direction = directionForType(category.type)

    // 메모 정규화 — undefined=변경 없음(유지), null/빈="삭제"(null), 그 외 trim 문자열.
    const memoResult = normalizeMemoInput(params.memo)
    if (!memoResult.ok) throw new Error(memoResult.error)

    // (spaceId, accountId, matchKey, direction) 멱등 — null 포함 가능해 findFirst → update/create.
    const existing = await prisma.finClassRule.findFirst({
      where: { spaceId, accountId, matchKey: normalizedKey, direction },
      select: { id: true },
    })
    const created = !existing
    const rule = existing
      ? await prisma.finClassRule.update({
          where: { id: existing.id },
          data: {
            categoryId: params.categoryId,
            matchType: params.matchType,
            learnedFrom: 'USER',
            // undefined면 memo 필드를 data에서 생략해 기존 값을 유지한다.
            ...(memoResult.value === undefined ? {} : { memo: memoResult.value }),
          },
          select: { id: true },
        })
      : await prisma.finClassRule.create({
          data: {
            spaceId,
            matchKey: normalizedKey,
            categoryId: params.categoryId,
            matchType: params.matchType,
            learnedFrom: 'USER',
            direction,
            accountId,
            memo: memoResult.value ?? null,
          },
          select: { id: true },
        })

    return { ruleId: rule.id, created }
  },
}

// finance deck 승인 큐 액션.
export const financeActions: ActionDefinition[] = [def(reclassify), def(classruleCreate)]
