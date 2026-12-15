import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { resolveWorkspace, errorResponse } from '@/lib/api-helpers'
import { invalidateCoupangAdsCache } from '@/lib/coupang-ads/cache'
import { NEGATIVE_KEYWORD_RULES } from '@/lib/coupang-ads/negative-keyword-rules'
import { suggestCampaignBreakeven } from '@/lib/coupang-ads/campaign-breakeven-suggestion'

type Ctx = { params: Promise<{ campaignId: string }> }

// GET /api/coupang-ads/campaigns/[campaignId]/breakeven
//   → { campaignId, breakevenRoas(저장값|null), source, suggestion: { breakevenRoas|null, coverage, from, to, holdReason, holdMessage } }
// 제안값 계산(브랜드 운영 마진 조회)은 이 경로에서만 한다.
export async function GET(_request: NextRequest, { params }: Ctx) {
  const resolved = await resolveWorkspace()
  if ('error' in resolved) return resolved.error
  const workspaceId = resolved.workspace.id
  const { campaignId } = await params

  const saved = await prisma.campaignBreakeven.findUnique({
    where: { workspaceId_campaignId: { workspaceId, campaignId } },
    select: { breakevenRoas: true, source: true, updatedAt: true },
  })
  // 제안값 계산(브랜드 운영 마진 집계)이 실패해도 저장값 조회·비우기는 되게 한다
  const suggestion = await suggestCampaignBreakeven(workspaceId, campaignId).catch((err) => {
    console.error('[breakeven] 제안값 계산 실패', err)
    return null
  })
  return NextResponse.json({
    campaignId,
    breakevenRoas: saved?.breakevenRoas ?? null,
    source: saved?.source ?? null,
    updatedAt: saved?.updatedAt ?? null,
    suggestion,
  })
}

// PUT body: { breakevenRoas: number(100~2000) | null, source?: 'manual' | 'seller-ops' }
// null 이면 저장값 삭제(마진 손실 판정·CPA 하한 해제). 워커 키로는 쓸 수 없다.
export async function PUT(request: NextRequest, { params }: Ctx) {
  if (request.headers.get('x-worker-api-key')) return errorResponse('허용되지 않는 요청입니다', 403)
  const resolved = await resolveWorkspace({ write: true })
  if ('error' in resolved) return resolved.error
  const workspaceId = resolved.workspace.id
  const { campaignId } = await params

  let body: { breakevenRoas?: unknown; source?: unknown }
  try {
    body = await request.json()
  } catch {
    return errorResponse('요청 형식이 올바르지 않습니다', 400)
  }
  if (!body || typeof body !== 'object') return errorResponse('요청 형식이 올바르지 않습니다', 400)
  const { BREAKEVEN_MIN_ROAS: min, BREAKEVEN_MAX_ROAS: max } = NEGATIVE_KEYWORD_RULES
  const v = body.breakevenRoas
  if (v !== null && (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max)) {
    return errorResponse(`breakevenRoas 는 ${min}~${max} 사이 숫자이거나 null 이어야 합니다`, 400)
  }
  if (body.source !== undefined && body.source !== 'manual' && body.source !== 'seller-ops') {
    return errorResponse('source 값이 올바르지 않습니다', 400)
  }
  const source = body.source ?? 'manual'

  const campaign = await prisma.adRecord.findFirst({
    where: { workspaceId, campaignId },
    select: { id: true },
  })
  if (!campaign) return errorResponse('캠페인을 찾을 수 없습니다', 404)

  if (v === null) {
    await prisma.campaignBreakeven.deleteMany({ where: { workspaceId, campaignId } })
  } else {
    await prisma.campaignBreakeven.upsert({
      where: { workspaceId_campaignId: { workspaceId, campaignId } },
      create: { workspaceId, campaignId, breakevenRoas: v, source },
      update: { breakevenRoas: v, source },
    })
  }
  invalidateCoupangAdsCache(workspaceId)
  return NextResponse.json({ success: true, breakevenRoas: v })
}
