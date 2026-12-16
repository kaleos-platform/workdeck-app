import { z } from 'zod'
import type { ActionDefinition, ActionExecContext } from './types'
import { prisma } from '@/lib/prisma'
import { dbOr } from '@/lib/db-or'
import { requireDeck } from '@/lib/mcp/context'
import { StaleBaseVersionError, ToolUserError } from '@/lib/agent/tools/errors'
import { createDraftPosting } from '@/lib/hiring/postings'
import { postingPositionSchema } from '@/lib/validations/hiring-posts'
import { buildAppUrl } from '@/lib/domain'
import { RECRUITING_BASE_PATH } from '@/lib/deck-routes'
import type { Prisma } from '@/generated/prisma/client'

// 모집 관리 공고 초안 제안 — 승인 후에만 반영되고 결과는 항상 DRAFT(발행은 사람이 웹에서).

const DECK = 'recruiting'

function def<T>(d: ActionDefinition<T>): ActionDefinition {
  return d as unknown as ActionDefinition
}

// 직무 기준정보(positionId) 연결은 웹에서만 — 에이전트는 근무 조건 텍스트·수치만 제안한다.
const positionParams = postingPositionSchema.omit({ positionId: true })

const closingDateParam = z
  .string()
  .date('마감일은 YYYY-MM-DD 형식이어야 합니다')
  .nullable()
  .optional()
  .describe('지원 마감일 YYYY-MM-DD(KST). null 이면 상시 모집. 생략하면 초안은 오늘+14일')

export const postingDraftParams = z.object({
  title: z.string().trim().min(1).max(200),
  closingDate: closingDateParam,
  positions: z.array(positionParams).max(10).optional(),
})
export type PostingDraftParams = z.infer<typeof postingDraftParams>

export const postingUpdateParams = z
  .object({
    postingId: z.string().min(1),
    title: z.string().trim().min(1).max(200).optional(),
    closingDate: closingDateParam,
    // 지정하면 공고의 모집 직무 전체를 이 목록으로 바꾼다
    positions: z.array(positionParams).max(10).optional(),
  })
  .refine(
    (p) => p.title !== undefined || p.closingDate !== undefined || p.positions !== undefined,
    '바꿀 항목(title·closingDate·positions)을 하나 이상 지정하세요'
  )
export type PostingUpdateParams = z.infer<typeof postingUpdateParams>

function todayKst(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date())
}

function parseClosingDate(value: string | null | undefined) {
  if (value === undefined || value === null) return value
  if (value < todayKst()) throw new ToolUserError('마감일은 오늘 이후여야 합니다')
  return new Date(`${value}T00:00:00Z`)
}

type PositionInput = z.infer<typeof positionParams>

async function createPositions(
  tx: Prisma.TransactionClient,
  spaceId: string,
  postingId: string,
  positions: PositionInput[],
  linkByName = new Map<string, string>()
) {
  // 순차 create — createdAt 순서가 제안 순서와 같도록(createMany 는 같은 시각)
  for (const { workDays, ...rest } of positions) {
    const positionId = linkByName.get(rest.name)
    await tx.hiringPostingPosition.create({
      data: {
        spaceId,
        postingId,
        ...(positionId && { positionId }),
        ...(workDays ? { workDays } : {}),
        ...rest,
      },
    })
  }
}

function editUrl(postingId: string) {
  return buildAppUrl(`${RECRUITING_BASE_PATH}/postings/${postingId}/build`)
}

/** 수정 가능한 초안인지 — 같은 Space·DRAFT·미발행·이관 대상 아님 */
async function assertEditableDraft(
  spaceId: string,
  postingId: string,
  db: Pick<typeof prisma, 'hiringPosting' | 'hiringMigrationRecord'> = prisma
) {
  const posting = await db.hiringPosting.findFirst({
    where: { id: postingId, spaceId },
    select: { status: true, publishedAt: true },
  })
  if (!posting) throw new ToolUserError('공고를 찾을 수 없습니다(hiring_list_postings 로 확인)')
  if (posting.status !== 'DRAFT' || posting.publishedAt)
    throw new ToolUserError(
      '발행된 적 있는 공고는 수정할 수 없습니다. hiring_propose_posting_draft 로 새 초안을 제안하세요'
    )
  // 오프닝 이관 공고는 행이 바뀌면 남은 지원서 이관이 막힌다
  const migrated = await db.hiringMigrationRecord.findFirst({
    where: { spaceId, targetModel: 'HiringPosting', targetId: postingId },
    select: { id: true },
  })
  if (migrated) throw new ToolUserError('이전(이관) 중인 공고는 에이전트가 수정할 수 없습니다')
}

const createDraft = def<PostingDraftParams>({
  actionType: 'recruiting.posting.create_draft',
  deckKey: DECK,
  title: '채용 공고 초안 작성',
  paramsSchema: postingDraftParams,
  requiredRole: 'ADMIN',
  scope: 'hiring:write',
  resultUrl: (result) => (result as { editUrl?: string } | null)?.editUrl ?? null,
  retryableAfterFailure: true,
  async validateCreate(ctx, params) {
    await requireDeck(ctx.spaceId, DECK)
    parseClosingDate(params.closingDate)
  },
  async execute(ctx: ActionExecContext, params) {
    await requireDeck(ctx.spaceId, DECK)
    const closingDate = parseClosingDate(params.closingDate)
    const posting = await prisma.$transaction(async (tx) => {
      // 작성자 = 승인한 구성원(메일 알림 담당자가 된다)
      const created = await createDraftPosting(tx, {
        spaceId: ctx.spaceId,
        authorUserId: ctx.deciderId ?? null,
        title: params.title,
        closingDate,
      })
      await createPositions(tx, ctx.spaceId, created.id, params.positions ?? [])
      return created
    })
    return { postingId: posting.id, status: posting.status, editUrl: editUrl(posting.id) }
  },
})

// 쓰기 전체를 한 트랜잭션에서 한다 — 작업 자격 바로 실행은 게이트 트랜잭션 안에서 이 본문을 쓴다.
async function updateDraftInTx(
  tx: Prisma.TransactionClient,
  ctx: ActionExecContext,
  params: PostingUpdateParams
) {
  // 트랜잭션 커넥션만 쓴다 — 운영 풀이 max=1 이라 전역 prisma 를 쓰면 이 트랜잭션이 끝나길 기다리며 교착한다.
  await requireDeck(ctx.spaceId, DECK, tx)
  await assertEditableDraft(ctx.spaceId, params.postingId, tx)
  const closingDate = parseClosingDate(params.closingDate)
  // 발행과 같은 행 잠금 — 승인 사이에 발행됐으면 반영하지 않는다. 기준 버전(updatedAt)이 있으면 같은 문장에서 확인한다.
  const locked = await tx.hiringPosting.updateMany({
    where: {
      id: params.postingId,
      spaceId: ctx.spaceId,
      status: 'DRAFT',
      publishedAt: null,
      ...(ctx.baseVersion ? { updatedAt: new Date(ctx.baseVersion) } : {}),
    },
    data: {
      // 바꿀 칼럼이 없어도 UPDATE 가 실행돼 행이 잠기도록 항상 쓴다(withUnpublishedPosting 과 동일)
      publishedAt: null,
      ...(params.title !== undefined && { title: params.title }),
      ...(closingDate !== undefined && { closingDate }),
    },
  })
  if (locked.count !== 1) {
    // 발행됐는지 먼저 가린다 — 아니면 제안 이후 다른 곳에서 수정된 것이다.
    const now = await tx.hiringPosting.findFirst({
      where: { id: params.postingId, spaceId: ctx.spaceId },
      select: { status: true, publishedAt: true },
    })
    if (!now || now.status !== 'DRAFT' || now.publishedAt) {
      throw new ToolUserError('공고가 이미 발행되어 수정하지 않았습니다')
    }
    throw new StaleBaseVersionError()
  }
  if (params.positions) {
    // 웹에서 연결한 직무 기준정보는 같은 이름의 직무에 그대로 이어 붙인다
    const existing = await tx.hiringPostingPosition.findMany({
      where: { postingId: params.postingId, spaceId: ctx.spaceId, positionId: { not: null } },
      select: { name: true, positionId: true },
    })
    const linkByName = new Map(existing.map((e) => [e.name, e.positionId!]))
    await tx.hiringPostingPosition.deleteMany({
      where: { postingId: params.postingId, spaceId: ctx.spaceId },
    })
    await createPositions(tx, ctx.spaceId, params.postingId, params.positions, linkByName)
  }
  return { postingId: params.postingId, status: 'DRAFT', editUrl: editUrl(params.postingId) }
}

const updateDraft = def<PostingUpdateParams>({
  actionType: 'recruiting.posting.update_draft',
  deckKey: DECK,
  title: '채용 공고 초안 수정',
  paramsSchema: postingUpdateParams,
  requiredRole: 'ADMIN',
  scope: 'hiring:write',
  resultUrl: (result) => (result as { editUrl?: string } | null)?.editUrl ?? null,
  retryableAfterFailure: true,
  async validateCreate(ctx, params) {
    await requireDeck(ctx.spaceId, DECK)
    parseClosingDate(params.closingDate)
    await assertEditableDraft(ctx.spaceId, params.postingId)
  },
  async snapshot(ctx, params, db) {
    return dbOr(db).hiringPosting.findFirst({
      where: { id: params.postingId, spaceId: ctx.spaceId },
      select: {
        title: true,
        closingDate: true,
        positions: {
          where: { spaceId: ctx.spaceId },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
      },
    })
  },
  // 제안 시점 버전 = 공고 updatedAt. 실패하면 제안 생성을 거부한다.
  async captureBaseVersion(ctx, params, db) {
    const posting = await dbOr(db).hiringPosting.findFirst({
      where: { id: params.postingId, spaceId: ctx.spaceId },
      select: { updatedAt: true },
    })
    if (!posting) throw new ToolUserError('공고를 찾을 수 없습니다(hiring_list_postings 로 확인)')
    return posting.updatedAt.toISOString()
  },
  executeInTx: updateDraftInTx,
  execute: (ctx, params) => prisma.$transaction((tx) => updateDraftInTx(tx, ctx, params)),
})

export const recruitingActions: ActionDefinition[] = [createDraft, updateDraft]
