import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { resolveWorkspace, errorResponse } from '@/lib/api-helpers'
import { invalidateCoupangAdsCache } from '@/lib/coupang-ads/cache'
import {
  NEGATIVE_KEYWORD_RULES,
  matchTerms,
  negativeKeywordWindow,
  normalizeTerm,
} from '@/lib/coupang-ads/negative-keyword-rules'

const PREVIEW_LIST_MAX = 20

function validateTerm(raw: unknown): { term: string; normalized: string } | string {
  if (typeof raw !== 'string') return 'term 이 필요합니다'
  const term = raw.trim()
  const normalized = normalizeTerm(term)
  if (normalized.length < NEGATIVE_KEYWORD_RULES.TERM_MIN_LENGTH) {
    return `단어는 공백 제외 ${NEGATIVE_KEYWORD_RULES.TERM_MIN_LENGTH}글자 이상이어야 합니다`
  }
  if (term.length > NEGATIVE_KEYWORD_RULES.TERM_MAX_LENGTH) {
    return `단어는 ${NEGATIVE_KEYWORD_RULES.TERM_MAX_LENGTH}자 이하여야 합니다`
  }
  return { term, normalized }
}

async function campaignExists(workspaceId: string, campaignId: string) {
  return !!(await prisma.adRecord.findFirst({
    where: { workspaceId, campaignId },
    select: { id: true },
  }))
}

// GET /api/coupang-ads/negative-keyword-terms?campaignId=
//   → { terms: [{ id, term, createdAt }] }
// GET ?campaignId=&preview=단어
//   → { preview: { term, matchedCount, withOrdersCount, keywords: [{ keyword, adCost30, orders90 }] (최대 20) } }
//   최근 30일 지출이 있는 검색어 기준(사전이 실제로 후보에 영향을 주는 범위).
export async function GET(request: NextRequest) {
  const resolved = await resolveWorkspace()
  if ('error' in resolved) return resolved.error
  const workspaceId = resolved.workspace.id

  const sp = request.nextUrl.searchParams
  const campaignId = sp.get('campaignId')
  if (!campaignId) return errorResponse('campaignId 가 필요합니다', 400)

  const previewRaw = sp.get('preview')
  if (previewRaw === null) {
    const terms = await prisma.negativeKeywordTerm.findMany({
      where: { workspaceId, campaignId },
      select: { id: true, term: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    })
    return NextResponse.json({ terms })
  }

  const v = validateTerm(previewRaw)
  if (typeof v === 'string') return errorResponse(v, 400)

  const { end, start30, start90 } = negativeKeywordWindow(new Date())
  const rows = await prisma.$queryRaw<
    Array<{ keyword: string; adCost30: number | string | null; orders90: number | string | null }>
  >(Prisma.sql`
    SELECT "keyword",
      SUM("adCost") FILTER (WHERE "date" >= ${start30}) AS "adCost30",
      SUM(COALESCE("orders14d", "orders1d")) AS "orders90"
    FROM "AdRecord"
    WHERE "workspaceId" = ${workspaceId} AND "campaignId" = ${campaignId}
      AND "keyword" IS NOT NULL AND "keyword" <> ''
      AND "date" >= ${start90} AND "date" < ${end}
      AND NOT EXISTS (
        SELECT 1 FROM "KeywordStatus" ks
        WHERE ks."workspaceId" = ${workspaceId} AND ks."campaignId" = ${campaignId}
          AND ks."keyword" = "AdRecord"."keyword"
          AND (ks."removedAt" IS NOT NULL OR ks."dismissedUntil" > now())
      )
    GROUP BY "keyword"
    HAVING SUM("adCost") FILTER (WHERE "date" >= ${start30}) > 0
  `)
  const matched = rows
    .filter((r) => matchTerms(r.keyword, [v]) !== null)
    .map((r) => ({
      keyword: r.keyword,
      adCost30: Number(r.adCost30 ?? 0),
      orders90: Number(r.orders90 ?? 0),
    }))
    .sort((a, b) => b.adCost30 - a.adCost30)
  return NextResponse.json({
    preview: {
      term: v.term,
      matchedCount: matched.length,
      withOrdersCount: matched.filter((m) => m.orders90 > 0).length,
      keywords: matched.slice(0, PREVIEW_LIST_MAX),
    },
  })
}

// POST /api/coupang-ads/negative-keyword-terms  body: { campaignId, term }
// 워커 키로는 쓸 수 없다(사람 세션 전용).
export async function POST(request: NextRequest) {
  if (request.headers.get('x-worker-api-key')) return errorResponse('허용되지 않는 요청입니다', 403)
  const resolved = await resolveWorkspace({ write: true })
  if ('error' in resolved) return resolved.error
  const workspaceId = resolved.workspace.id

  let body: { campaignId?: unknown; term?: unknown }
  try {
    body = await request.json()
  } catch {
    return errorResponse('요청 형식이 올바르지 않습니다', 400)
  }
  if (!body || typeof body !== 'object') return errorResponse('요청 형식이 올바르지 않습니다', 400)
  if (typeof body.campaignId !== 'string' || !body.campaignId) {
    return errorResponse('campaignId 가 필요합니다', 400)
  }
  const v = validateTerm(body.term)
  if (typeof v === 'string') return errorResponse(v, 400)
  if (!(await campaignExists(workspaceId, body.campaignId))) {
    return errorResponse('캠페인을 찾을 수 없습니다', 404)
  }

  try {
    const created = await prisma.negativeKeywordTerm.create({
      data: { workspaceId, campaignId: body.campaignId, term: v.term, normalized: v.normalized },
      select: { id: true, term: true, createdAt: true },
    })
    invalidateCoupangAdsCache(workspaceId)
    return NextResponse.json({ success: true, term: created }, { status: 201 })
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      return errorResponse('이미 등록된 단어입니다', 409)
    }
    throw e
  }
}

// DELETE /api/coupang-ads/negative-keyword-terms?campaignId=&id=
export async function DELETE(request: NextRequest) {
  if (request.headers.get('x-worker-api-key')) return errorResponse('허용되지 않는 요청입니다', 403)
  const resolved = await resolveWorkspace({ write: true })
  if ('error' in resolved) return resolved.error
  const workspaceId = resolved.workspace.id

  const sp = request.nextUrl.searchParams
  const campaignId = sp.get('campaignId')
  const id = sp.get('id')
  if (!campaignId || !id) return errorResponse('campaignId, id 가 필요합니다', 400)

  const res = await prisma.negativeKeywordTerm.deleteMany({
    where: { id, workspaceId, campaignId },
  })
  if (res.count === 0) return errorResponse('단어를 찾을 수 없습니다', 404)
  invalidateCoupangAdsCache(workspaceId)
  return NextResponse.json({ success: true })
}
