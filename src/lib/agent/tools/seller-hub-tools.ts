import { z } from 'zod'
import { requireDeck } from '@/lib/mcp/context'
import {
  querySalesSummary,
  queryStockStatus,
  queryReorderStatus,
  queryProductRanking,
} from '@/lib/sh/queries'
import { queryProductOptions } from '@/lib/sh/product-options-query'
import { queryOptionSalesVelocity } from '@/lib/sh/option-velocity-query'
import { queryProductMargin } from '@/lib/sh/margin-query'
import { loadKeywordReview } from '@/lib/sh/keyword-review-query'
import { runReorderPlanRequest } from '@/lib/inv/reorder-engine/run-plan-request'
import { summarizeReorderPreview } from '@/lib/inv/reorder-engine/reorder-preview-summary'
import { buildAppUrl } from '@/lib/domain'
import { prisma } from '@/lib/prisma'
import { ToolUserError } from './errors'
import type { ToolDefinition } from './types'

const DECK = 'seller-hub'

/**
 * 브랜드 운영(seller-hub) Deck 조회(read) tool 4종.
 * route와 동일한 queries.ts 함수를 공유한다.
 * requireDeck(ctx.spaceId)가 비활성 deck 시 throw → route.ts의 try/catch가 isError로 변환.
 */

/** GET /api/sh/dashboard/sales-summary 대응 — 판매 요약(MTD vs 지난달 동기간 + 최근 30일 + 브랜드별). */
const sellerHubGetSalesSummaryTool: ToolDefinition = {
  name: 'sellerhub_get_sales_summary',
  description:
    '판매 요약을 반환합니다. 이번달 누적(MTD) vs 지난달 동기간의 총매출·총주문(증감% 포함)과 최근 30일 매출·주문, 브랜드별 주문수·판매량·주문 증감%를 포함합니다. 기간은 현재 시각(KST) 기준으로 자동 산정됩니다.',
  inputSchema: {},
  mode: 'read',
  scope: 'sellerhub:read',
  async execute(ctx) {
    await requireDeck(ctx.spaceId, DECK)
    return querySalesSummary(ctx.spaceId)
  },
}

/** GET /api/sh/inventory/stock-status 대응 — 재고 현황(KPI·브랜드 트리·위치·상품 롤업·SKU×위치 매트릭스). */
const sellerHubGetStockStatusTool: ToolDefinition = {
  name: 'sellerhub_get_stock_status',
  description:
    '재고 현황 전체를 반환합니다. KPI(총 SKU/수량/재고가치/부족 SKU), 재고 건전성 분포, 브랜드→그룹 트리, 위치별 집계, 상품 단위 롤업(정상/부족/결품/과잉 옵션 수), SKU×위치 매트릭스(matrix.rows)를 포함합니다. 필터(brandId/groupId/productId/q/onlyLow)는 matrix.rows에만 적용되며 나머지 집계는 항상 전체 기준이라 응답이 큽니다. 특정 상품의 SKU/옵션 목록만 필요하면 sellerhub_get_product_options를 쓰세요(응답이 훨씬 작고 옵션별 원가·재고·채널 판매가를 포함).',
  inputSchema: {
    brandId: z.string().optional(),
    groupId: z.string().optional(),
    productId: z.string().optional(),
    q: z.string().optional(),
    onlyLow: z.boolean().optional(),
  },
  mode: 'read',
  scope: 'sellerhub:read',
  async execute(ctx, params) {
    await requireDeck(ctx.spaceId, DECK)
    return queryStockStatus(ctx.spaceId, {
      brandId: params.brandId as string | undefined,
      groupId: params.groupId as string | undefined,
      productId: params.productId as string | undefined,
      q: params.q as string | undefined,
      onlyLow: params.onlyLow as boolean | undefined,
    })
  },
}

/** GET /api/sh/dashboard/reorder-status 대응 — 초안 발주 + 예측 검증(ELIGIBLE/MEASURED) 롤업. */
const sellerHubGetReorderStatusTool: ToolDefinition = {
  name: 'sellerhub_get_reorder_status',
  description:
    '발주 계획 현황을 반환합니다. 초안(DRAFT) 발주 계획 수와 샘플(최대 5건, 각 계획 상세 링크 url 포함), 예측 검증 계획 수(ELIGIBLE=정산 대기, MEASURED=최근 결과)를 계획 단위로 집계해 포함합니다. 계획 링크를 안내할 때는 url 을 그대로 쓰세요.',
  inputSchema: {},
  mode: 'read',
  scope: 'sellerhub:read',
  async execute(ctx) {
    await requireDeck(ctx.spaceId, DECK)
    const status = await queryReorderStatus(ctx.spaceId)
    return {
      ...status,
      draftSamples: status.draftSamples.map((p) => ({
        ...p,
        url: buildAppUrl(
          `/d/seller-ops/inventory/reorder/plans/${p.planId}?spaceId=${ctx.spaceId}`
        ),
      })),
    }
  },
}

/** GET /api/sh/dashboard/product-ranking 대응 — 최근 30일 주문건수 기준 상위/부진 상품(각 5개). */
const sellerHubGetProductRankingTool: ToolDefinition = {
  name: 'sellerhub_get_product_ranking',
  description:
    '최근 30일 주문건수 기준 상위 상품(top 5)과 부진 상품(bottom 5)을 반환합니다. 상위는 직접배송 채널 주문건수 desc, 부진은 활성 상품 카탈로그를 대상으로 주문건수 asc(0판매 포함, 로켓그로스 판매 상품은 제외)입니다. window(집계 기간)도 함께 반환합니다.',
  inputSchema: {},
  mode: 'read',
  scope: 'sellerhub:read',
  async execute(ctx) {
    await requireDeck(ctx.spaceId, DECK)
    return queryProductRanking(ctx.spaceId)
  },
}

/** SKU/옵션 단위 조회 — 재고·원가는 내부 옵션 기준, 채널은 판매가에만 관여. */
const sellerHubGetProductOptionsTool: ToolDefinition = {
  name: 'sellerhub_get_product_options',
  description:
    '상품의 SKU/옵션 목록만 반환합니다. 각 옵션의 skuCode·옵션명·옵션값(size/color/package/type)·재고수량·재고가치·단위원가(VAT 제외)·안전재고와 판매채널별 판매가(salesChannels: 채널·리스팅·판매가·단가환산·수수료율·수수료액)를 포함합니다. productId 또는 q(상품명·관리명·옵션명·SKU 검색)로 좁히세요. page/pageSize(기본 10, 최대 200)로 페이지네이션하며 summary와 rows가 분리되어 있습니다. 옵션 1건이 채널 리스팅 전체를 싣기 때문에 기본값이 작습니다 — 옵션이 많은 상품은 nextCursor(다음에 읽을 절대 오프셋)를 offset 인자로 넘겨 이어서 받으세요. 응답이 50KB를 넘으면 rows가 잘리고 summary.truncatedForSize=true가 됩니다. 스키마에 없는 필드는 null이 아니라 missingFields 배열로 알려줍니다. 재고 전체 현황이 필요한 게 아니라면 sellerhub_get_stock_status 대신 이 tool을 쓰세요.',
  inputSchema: {
    productId: z.string().optional(),
    productIds: z.array(z.string()).optional(),
    q: z.string().optional(),
    page: z.number().optional(),
    pageSize: z.number().optional(),
    offset: z.number().optional(),
    includeInactive: z.boolean().optional(),
  },
  mode: 'read',
  scope: 'sellerhub:read',
  async execute(ctx, params) {
    await requireDeck(ctx.spaceId, DECK)
    return queryProductOptions(ctx.spaceId, {
      productId: params.productId as string | undefined,
      productIds: params.productIds as string[] | undefined,
      q: params.q as string | undefined,
      page: params.page as number | undefined,
      pageSize: params.pageSize as number | undefined,
      offset: params.offset as number | undefined,
      includeInactive: params.includeInactive as boolean | undefined,
    })
  },
}

/** 옵션 단위 공헌이익 — finance/ads 지표를 SKU 기준으로 합류시킨다. */
const sellerHubGetProductMarginTool: ToolDefinition = {
  name: 'sellerhub_get_product_margin',
  description:
    '기간(from~to, YYYY-MM-DD KST)의 SKU/옵션 단위 공헌이익을 반환합니다. 옵션별 revenue·cogs·shippingCost·packagingCost·commissionFee·adCost·contributionProfit·contributionMarginRatio를 계산합니다. 매출·수량은 판매분석 상품 랭킹과 같은 집계 함수(loadProductSales)를 씁니다. 단 이 도구는 전체 채널을, 랭킹 화면은 판매채널만 보므로 합계가 약간 다를 수 있습니다. 원가는 상품 상세와 같은 규칙(생산차수 연동 상품은 생산차수 가중평균 단가, 아니면 수동 원가)을 따릅니다. 직접배송(DelOrder)과 쿠팡 로켓그로스를 합산하고, 광고비는 외부 옵션ID 브리지 → 캠페인↔상품 매핑 순으로 귀속합니다. 귀속에 실패한 금액은 옵션에 배분하지 않고 summary.unattributedRevenue·unallocatedAdCost로 분리하며, coverage에 경로별 귀속률을 함께 반환하니 수치 해석 시 반드시 확인하세요. 배송비는 FIXED 채널의 경우 주문 1건당 부과를 매출 비중으로 배분하며 로켓그로스는 0입니다(쿠팡 배송). productIds/optionIds/channel로 좁혀도 옵션별 비용은 달라지지 않습니다. 상품 카테고리 관리에서 「판매분석 제외」로 표시한 카테고리(체험단·부자재 등)는 판매 실적에서 제외되어 summary.excludedRevenue 로 따로 나오며(제외된 카테고리 이름은 summary.excludedProductGroups), excludeProductGroupNames 에 카테고리 이름을 넘겨 바꾸거나 빈 배열을 넘겨 포함시킬 수 있습니다(판매분석 랭킹 화면과 같은 기본값). page/pageSize(기본 50)로 페이지네이션합니다.',
  inputSchema: {
    from: z.string(),
    to: z.string(),
    productIds: z.array(z.string()).optional(),
    optionIds: z.array(z.string()).optional(),
    channel: z.string().optional(),
    page: z.number().optional(),
    pageSize: z.number().optional(),
    excludeProductGroupNames: z.array(z.string()).optional(),
  },
  mode: 'read',
  scope: 'sellerhub:read',
  async execute(ctx, params) {
    await requireDeck(ctx.spaceId, DECK)
    return queryProductMargin(ctx.spaceId, {
      from: params.from as string,
      to: params.to as string,
      productIds: params.productIds as string[] | undefined,
      optionIds: params.optionIds as string[] | undefined,
      channel: params.channel as string | undefined,
      page: params.page as number | undefined,
      pageSize: params.pageSize as number | undefined,
      excludeProductGroupNames: params.excludeProductGroupNames as string[] | undefined,
    })
  },
}

/** 옵션 단위 판매속도·소진예상일·로켓그로스 보충/생산 판단 — 발주와 동일 수요·재고 규칙. */
const sellerHubGetOptionSalesVelocityTool: ToolDefinition = {
  name: 'sellerhub_get_option_sales_velocity',
  description:
    'SKU/옵션 단위 판매속도와 로켓그로스 보충·생산 판단 지표를 반환합니다. 생산 후보 선별용입니다 — 위치(로켓그로스·자체) 분배까지 포함한 발주 수량은 sellerhub_get_reorder_preview 로 상품별로 확인하세요. 옵션별로 기간 판매수량(salesQty, GROSS — 기간별 취소/반품 데이터가 없어 미차감이며 missingFields 로 명시)·일평균 판매속도·직전 동일 기간 대비 증감%(velocityChangePct), 재고 분해(rocketGrowthQty=로켓그로스 가용에서 반품등급 차감, returnGradeQty, thirdPartyQty=로켓그로스 외 외부 물류 위치(3PL 등), officeQty=사무실, incomingQty=생산 중 — 진행 중 생산 차수 + 외부 물류 입고 대기분), 재고가치(stockValue=전사 가용×단위원가 VAT 제외, 원가 미입력 시 0), 소진예상일(daysOfCoverRocketGrowth/daysOfCoverTotal, 판매 0이면 null)을 포함합니다. ' +
    '[로켓 이동 판단] suggestedReplenishQty=목표재고일수 기준 이동 권장, cappedReplenishQty=3PL+사무실 출고 가능 내, replenishmentStatus(OUT_OF_STOCK_RISK/REPLENISH/WATCH/OK/NO_SALES)+statusReason 은 로켓그로스 판매·재고만 봅니다. leadTimeDays(기본 7)는 로켓 이동 리드타임입니다. ' +
    '[생산 판단] 발주 계획 엔진과 같은 계산입니다 — 채널 파라미터와 무관하게 활성 판매채널 전체 수요·전사 재고 기준. forecastModel=상품 발주 설정 모델, 없으면 발주 화면과 같은 백테스트 추천 모델(recommendedModel, 상품 전 옵션 기준). productionDailyRate=그 모델의 일률(상품 분석 기간 기본 90일, 품절일 제외, 정산 보정 전 — 미리보기 dailyForecast 와 같은 값). suggestedProductionQty=발주 엔진 수량: 일평균×정산 보정×(리드타임+목표 커버일수)+안전재고−(재고+생산 중)을 발주 단위(roundUnit, 기본 10)로 올림, 필요량이 단위 절반 미만이면 0. 재고는 쿠팡 반품 등급을 뺀 전 위치 합. productionLeadTimeDays 는 상품별 발주 설정 값이고 없으면 defaultProductionLeadTimeDays(기본 20, 발주 화면과 동일)이며 leadTimeSource(config/default)로 구분합니다. productionTargetCoverDays=targetCoverDays 지정값, 없으면 상품 발주 설정(기본 30). daysOfCoverWithIncoming=(재고+생산 중−안전재고)/일평균, productionStatus(PRODUCE_NOW=리드타임 내 소진, PRODUCE_SOON=리드타임+목표 커버일수 미달, OK, NO_SALES, CHECK_STOCK=재고 음수 — 기록 없이 출고돼 생산 판단 전 재고 확인 필요, onlyNeedsProduction·totalSuggestedProductionQty 에서 제외, DISCONTINUED=단종 옵션 — 생산하지 않음·권장량 0, 남은 재고의 로켓 이동 판단은 그대로, EXCLUDED=발주 예측 제외 상품 — 권장량 0, NEW_OPTION=이력 60일 미만 신상품인데 생산이 필요해 보임 — 엔진 권장량 0·수량은 발주 화면 수동 입력, onlyNeedsProduction 에 포함. 소진일상 생산 필요라도 발주 단위 라운딩 후 0이면 OK)+productionStatusReason, optionStatus(ACTIVE/DISCONTINUED). ' +
    '발주 계획과 다른 점: 레이어드(로켓그로스 몫) 분할 없음 — 로켓 몫이 따로 필요한 상품은 미리보기 수량이 더 클 수 있으니 위치 분배·최종 수량은 sellerhub_get_reorder_preview, 계획 생성 요청은 sellerhub_create_reorder_plan 을 쓰세요. 로켓 이동 판단·dailyVelocity 는 기간 판매÷일수 단순 평균입니다. 기간은 마감일(어제, KST) 앵커이며 periodDays(기본 30)·targetCoverDays·statusThresholds(기본 7/21/30일)를 조정할 수 있습니다. channel 미지정=로켓그로스 연동 채널, "all"=활성 판매채널 전체(협찬·송장 발급·재고 이동 등 비판매 채널 제외, 발주 예측과 같은 수요 정의), 채널 이름/id 지정 시 그 채널만 — salesQty·dailyVelocity 에 적용됩니다. ' +
    'sortBy: rocket(기본, 로켓 소진 급한 순)/production(전사 소진 급한 순)/stockValue(재고가치 큰 순). onlyNeedsReplenishment·onlyNeedsProduction 으로 필터합니다. summary 에 로켓·생산 상태별 SKU 수, 권장수량 합계, 보충 불가 SKU 수, 총 재고가치, 생산 리드타임 기본값 적용 SKU 수, 재고 음수 SKU 수(negativeStockSkuCount — 재고 기록 없이 출고된 SKU, 생산 판단 전 확인 필요)가 있습니다.',
  inputSchema: {
    periodDays: z.number().optional(),
    productIds: z.array(z.string()).optional(),
    optionIds: z.array(z.string()).optional(),
    q: z.string().optional(),
    channel: z.string().optional(),
    targetCoverDays: z.number().optional(),
    leadTimeDays: z.number().optional(),
    defaultProductionLeadTimeDays: z.number().optional(),
    statusThresholds: z
      .object({
        outOfStockRiskDays: z.number().optional(),
        replenishDays: z.number().optional(),
        watchDays: z.number().optional(),
      })
      .optional(),
    onlyNeedsReplenishment: z.boolean().optional(),
    onlyNeedsProduction: z.boolean().optional(),
    sortBy: z.enum(['rocket', 'production', 'stockValue']).optional(),
    includeInactive: z.boolean().optional(),
    page: z.number().optional(),
    pageSize: z.number().optional(),
    offset: z.number().optional(),
  },
  mode: 'read',
  scope: 'sellerhub:read',
  async execute(ctx, params) {
    await requireDeck(ctx.spaceId, DECK)
    return queryOptionSalesVelocity(ctx.spaceId, {
      periodDays: params.periodDays as number | undefined,
      productIds: params.productIds as string[] | undefined,
      optionIds: params.optionIds as string[] | undefined,
      q: params.q as string | undefined,
      channel: params.channel as string | undefined,
      targetCoverDays: params.targetCoverDays as number | undefined,
      leadTimeDays: params.leadTimeDays as number | undefined,
      defaultProductionLeadTimeDays: params.defaultProductionLeadTimeDays as number | undefined,
      statusThresholds: params.statusThresholds as
        | { outOfStockRiskDays?: number; replenishDays?: number; watchDays?: number }
        | undefined,
      onlyNeedsReplenishment: params.onlyNeedsReplenishment as boolean | undefined,
      onlyNeedsProduction: params.onlyNeedsProduction as boolean | undefined,
      sortBy: params.sortBy as 'rocket' | 'production' | 'stockValue' | undefined,
      includeInactive: params.includeInactive as boolean | undefined,
      page: params.page as number | undefined,
      pageSize: params.pageSize as number | undefined,
      offset: params.offset as number | undefined,
    })
  },
}

/** 주간 키워드 리뷰 — 광고 검색어 성과 기반 발굴·정리 후보(거절 이력 억제 반영). */
const sellerHubGetKeywordReviewTool: ToolDefinition = {
  name: 'sellerhub_get_keyword_review',
  description:
    '쿠팡 광고 검색어 데이터가 있는 상품(채널상품 또는 단독 리스팅)별 키워드 리뷰를 반환합니다. 워크스페이스 최신 적재일까지 30일 기준으로 상품마다 광고 합계(노출·주문·광고비), 현재 키워드 수와 채널별 한도(쿠팡 20, 그 외 30), 발굴 후보(discover, 상위 10: 주문·클릭 근거), 정리 후보(prune: 노출 0 키워드), 승인 대기 제안 id(pendingProposal), 최근 90일 내 거절되어 제외된 단어(suppressed), 마지막 상품명·키워드 변경 시각(lastChangeAt)과 측정 중 여부(measuring: 변경 후 14일)를 담습니다. measuring=true 상품은 제안하지 마세요(거부됩니다). 주문 많은 순, 최대 50개. 제안은 sellerhub_propose_keyword_update 로 상품 단위 묶음으로 올리세요.',
  inputSchema: {
    limit: z.number().optional(),
    targetId: z.string().optional(),
  },
  mode: 'read',
  scope: 'sellerhub:read',
  async execute(ctx, params) {
    await requireDeck(ctx.spaceId, DECK)
    return loadKeywordReview(ctx.spaceId, {
      limit: params.limit as number | undefined,
      targetId: params.targetId as string | undefined,
    })
  },
}

/**
 * 상품 하나의 발주 미리보기 — 발주 화면 위저드 기본값과 같은 계산(dryRun, 저장 없음).
 * 속도 툴(sellerhub_get_option_sales_velocity)로 고른 생산 후보의 권장 수량은 이 값을 쓴다.
 */
const sellerHubGetReorderPreviewTool: ToolDefinition = {
  name: 'sellerhub_get_reorder_preview',
  description:
    '상품 하나의 발주 권장 수량을 발주 화면(위저드 기본값)과 같은 계산으로 반환합니다(저장 없음). 추천·선택 예측 모델, 리드타임·목표 커버일수, 옵션별 발주 수량과 연동 위치(로켓그로스)·자체·3PL 분배(linkedQty·ownQty), 재고+입고예정 소진일, 합계(totalOrderQty·linkedTotalQty·ownTotalQty), 로켓 SKU 세트 배분을 포함합니다. 발주 수량이 0인 옵션은 options에서 빠지고 noOrderOptionCount로 셉니다. 생산 권장 수량을 보고할 때는 sellerhub_get_option_sales_velocity 의 suggestedProductionQty 대신 이 값을 쓰세요.',
  inputSchema: { productId: z.string() },
  mode: 'read',
  scope: 'sellerhub:read',
  async execute(ctx, params) {
    await requireDeck(ctx.spaceId, DECK)
    const productId = params.productId as string
    // 발주 예측 제외 상품은 오류 대신 결과로 돌려준다 — 오류가 이어지면 에이전트 런타임이
    // MCP 서버 전체를 연결 불가로 차단해 주간 분석이 멈춘다(2026-12-28).
    const config = await prisma.invReorderConfig.findFirst({
      where: { productId, product: { spaceId: ctx.spaceId } },
      select: { excludeFromForecast: true },
    })
    if (config?.excludeFromForecast) {
      return {
        productId,
        excludedFromForecast: true,
        totalOrderQty: 0,
        message: '발주 예측에서 제외된 상품입니다 — 발주 수량 0. 다른 상품 조회를 계속하세요.',
      }
    }
    const res = await runReorderPlanRequest(
      { spaceId: ctx.spaceId, userId: null },
      { productId, dryRun: true, excludeRocketLayer: false, linkedLocationIds: [] }
    )
    const data = (await res.json()) as Record<string, unknown>
    if (!res.ok) throw new ToolUserError(String(data.message ?? data.error ?? '발주 미리보기 실패'))
    return {
      ...summarizeReorderPreview(data as unknown as Parameters<typeof summarizeReorderPreview>[0]),
      reorderScreenUrl: 'https://app.workdeck.work/d/seller-ops/inventory/reorder',
    }
  },
}

export const sellerHubTools: ToolDefinition[] = [
  sellerHubGetKeywordReviewTool,
  sellerHubGetSalesSummaryTool,
  sellerHubGetStockStatusTool,
  sellerHubGetReorderStatusTool,
  sellerHubGetProductRankingTool,
  sellerHubGetProductOptionsTool,
  sellerHubGetProductMarginTool,
  sellerHubGetOptionSalesVelocityTool,
  sellerHubGetReorderPreviewTool,
]
