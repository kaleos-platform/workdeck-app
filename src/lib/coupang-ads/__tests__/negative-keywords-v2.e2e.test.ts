/**
 * 제외 키워드 2단계 e2e — 마진 창 경계, 관련성 검토, 사전, 손익분기, 워커 키 403. throwaway workspace, dev DB.
 * 실행: npx jest -c jest.config.e2e.ts src/lib/coupang-ads/__tests__/negative-keywords-v2.e2e.test.ts
 */
import path from 'path'
import { config } from 'dotenv'

config({ path: path.resolve(process.cwd(), '.env.local') })

import { prisma } from '@/lib/prisma'

jest.mock('@/lib/api-helpers', () => ({
  ...jest.requireActual('@/lib/api-helpers'),
  resolveWorkspace: jest.fn(),
}))
jest.mock('@/lib/coupang-ads/cache', () => ({ invalidateCoupangAdsCache: jest.fn() }))

import { resolveWorkspace } from '@/lib/api-helpers'
import { NextRequest } from 'next/server'
import { POST } from '@/app/api/coupang-ads/negative-keywords/route'
import {
  GET as rawTermsGET,
  POST as termsPOST,
  DELETE as rawTermsDELETE,
} from '@/app/api/coupang-ads/negative-keyword-terms/route'
import {
  GET as rawBeGET,
  PUT as bePUT,
} from '@/app/api/coupang-ads/campaigns/[campaignId]/breakeven/route'
import { kstDateKey } from '@/lib/coupang-ads/negative-keyword-rules'
import { getNegativeKeywordCandidates } from '@/lib/coupang-ads/negative-keyword-candidates'

const WS_ID = 'e2e00000-0000-4000-8000-00000000nk11'
const USER_ID = 'e2e00000-0000-4000-8000-00000000nk13'
const CAMP = 'e2e-negkw2-camp'
const RUN = !!(process.env.DATABASE_URL || process.env.DIRECT_URL)
const d = RUN ? describe : describe.skip

// 오늘 = 2026-11-25 KST. 마진 창 = 08-13 ~ 11-10 (11-11 이후 14일 제외, 08-12 이전 제외)
const NOW = new Date('2026-11-25T03:00:00Z')
const kst = (day: string) => new Date(`${day}T00:00:00+09:00`)

let reportId = ''
async function ad(
  keyword: string,
  day: string,
  o: { adCost?: number; clicks?: number; orders?: number; revenue?: number } = {}
) {
  await prisma.adRecord.create({
    data: {
      workspaceId: WS_ID,
      reportId,
      date: kst(day),
      adType: '키워드 광고',
      campaignId: CAMP,
      campaignName: 'E2E 제외키워드2',
      adGroup: 'g1',
      keyword,
      impressions: 100,
      clicks: o.clicks ?? 10,
      adCost: o.adCost ?? 10_000,
      ctr: 0,
      orders1d: 0,
      orders14d: o.orders ?? 0,
      revenue1d: 0,
      revenue14d: o.revenue ?? 0,
      roas1d: 0,
    },
  })
}

async function cleanup() {
  await prisma.workspace.deleteMany({ where: { id: WS_ID } })
  await prisma.user.deleteMany({ where: { id: USER_ID } })
}

const req = (url: string, method: string, body?: unknown, headers?: Record<string, string>) =>
  new NextRequest(`http://localhost${url}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers,
  })
const post = (body: unknown, headers?: Record<string, string>) =>
  POST(req('/api/coupang-ads/negative-keywords', 'POST', body, headers)) as Promise<Response>
const termPost = (body: unknown, headers?: Record<string, string>) =>
  termsPOST(
    req('/api/coupang-ads/negative-keyword-terms', 'POST', body, headers)
  ) as Promise<Response>
// 핸들러 반환 타입이 Response | undefined 라 테스트에서는 단언으로 좁힌다
const tGET = (r: NextRequest) => rawTermsGET(r) as Promise<Response>
const tDEL = (r: NextRequest) => rawTermsDELETE(r) as Promise<Response>
const bctx = { params: Promise.resolve({ campaignId: CAMP }) }
const bGET = (r: NextRequest, c: typeof bctx) => rawBeGET(r, c) as Promise<Response>
const bePut = (body: unknown, headers?: Record<string, string>) =>
  bePUT(
    req(`/api/coupang-ads/campaigns/${CAMP}/breakeven`, 'PUT', body, headers),
    bctx
  ) as Promise<Response>

d('제외 키워드 2단계 e2e', () => {
  beforeAll(async () => {
    await cleanup()
    await prisma.user.create({ data: { id: USER_ID, email: 'e2e-negkw-v2@throwaway.test' } })
    await prisma.workspace.create({ data: { id: WS_ID, ownerId: USER_ID, name: 'E2E NegKw v2' } })
    const up = await prisma.reportUpload.create({
      data: {
        fileName: 'negkw2.xlsx',
        periodStart: kst('2026-08-01'),
        periodEnd: kst('2026-11-25'),
        workspaceId: WS_ID,
      },
    })
    reportId = up.id
    ;(resolveWorkspace as jest.Mock).mockResolvedValue({ workspace: { id: WS_ID } })

    // 마진 손실 후보: 08-13(창 첫날, 포함)·11-10(창 마지막 날, 포함)만 합산. 08-12·11-11 은 제외돼야 한다.
    await ad('ml', '2026-08-13', { adCost: 50_000, clicks: 15, orders: 1, revenue: 60_000 })
    await ad('ml', '2026-11-10', { adCost: 50_000, clicks: 15, orders: 1, revenue: 60_000 })
    await ad('ml', '2026-08-12', { adCost: 900_000, clicks: 500, orders: 9, revenue: 9_000_000 })
    await ad('ml', '2026-11-11', { adCost: 900_000, clicks: 500, orders: 9, revenue: 9_000_000 })
    // 창 안쪽 클릭 29 → 제외
    await ad('few-clicks', '2026-09-01', {
      adCost: 100_000,
      clicks: 29,
      orders: 1,
      revenue: 10_000,
    })
    // 91일 전(08-26)·104일 전(08-13) 주문은 90일 보호에 안 들어감: 30일 지출만 있고 주문은 옛날
    await ad('old-order', '2026-11-01', { adCost: 10_000, clicks: 10 })
    await ad('old-order', '2026-08-26', { adCost: 1_000, clicks: 1, orders: 1, revenue: 5_000 })
    await ad('old-order', '2026-08-13', { adCost: 1_000, clicks: 1, orders: 1, revenue: 5_000 })
    // 관련성 검토: 30일 광고비 4천·주문 0
    await ad('rev-a', '2026-11-01', { adCost: 4_000, clicks: 2 })
    await ad('rev-b', '2026-11-01', { adCost: 3_000, clicks: 2 })
    await ad('rev-c', '2026-11-01', { adCost: 2_999, clicks: 2 })
    // 사전 미리보기용: 30일 지출 있음 + 주문 있음 / 없음
    await ad('애터미 티슈', '2026-11-01', { adCost: 1_000, clicks: 1 })
    await ad('눈 닦는티슈', '2026-11-02', { adCost: 2_000, clicks: 1, orders: 1, revenue: 9_000 })
    await ad('티슈 지난달', '2026-08-20', { adCost: 2_000, clicks: 1 }) // 30일 지출 없음 → 미리보기 제외
    // 미리보기는 실제 오늘 기준 — 실제 최근 지출 행
    const daysAgo = (n: number) => kstDateKey(new Date(Date.now() - n * 86_400_000))
    await ad('애터미 티슈', daysAgo(3), { adCost: 1_000, clicks: 1 })
    await ad('눈 닦는티슈', daysAgo(4), { adCost: 2_000, clicks: 1, orders: 1, revenue: 9_000 })
  })

  afterAll(async () => {
    await cleanup()
    await prisma.$disconnect()
  })

  it('마진 창 경계: 08-13~11-10 합산, 손익분기 없으면 마진 손실 없음 / 있으면 ROAS 로 판정', async () => {
    let c = (await getNegativeKeywordCandidates(WS_ID, NOW)).campaigns.find(
      (x) => x.campaignId === CAMP
    )!
    expect(c.breakevenRoas).toBeNull()
    expect(c.marginLoss).toEqual([])

    await bePut({ breakevenRoas: 300 })
    c = (await getNegativeKeywordCandidates(WS_ID, NOW)).campaigns.find(
      (x) => x.campaignId === CAMP
    )!
    expect(c.breakevenRoas).toBe(300)
    // ml: 광고비 10만·클릭 30·주문 2·매출 12만 → ROAS 120 < 240. 추정 손실 = 120000/3 − 100000 = −60,000
    expect(c.marginLoss.map((m) => m.keyword)).toEqual(['ml'])
    expect(c.marginLoss[0]).toMatchObject({
      adCost: 100_000,
      clicks: 30,
      orders: 2,
      revenue: 120_000,
      roas: 120,
      estimatedLoss: -60_000,
      // 최근 30일(11-10·11-11 행): 광고비 95만·매출 906만 → ROAS 954 ≥ 300 → 회복
      roas30: 954,
      recovered: true,
    })
  })

  it('90일 보호는 91~104일 전 주문을 보지 않는다(기존 90일 합계 불변)', async () => {
    // 손익분기가 있으면 캠페인 객단가로 후보 하한이 커지므로 지우고 기본 규칙(1만 원)으로 본다
    await prisma.campaignBreakeven.deleteMany({ where: { workspaceId: WS_ID } })
    const c = (await getNegativeKeywordCandidates(WS_ID, NOW)).campaigns.find(
      (x) => x.campaignId === CAMP
    )!
    expect(c.candidates.map((k) => k.keyword)).toContain('old-order')
    expect(c.protected.map((k) => k.keyword)).not.toContain('old-order')
  })

  it('관련성 검토 목록·relevant/unrelevant', async () => {
    const list = async () =>
      (await getNegativeKeywordCandidates(WS_ID, NOW)).campaigns
        .find((x) => x.campaignId === CAMP)!
        .review.map((k) => k.keyword)
        .filter((k) => k.startsWith('rev-'))
    expect(await list()).toEqual(['rev-a', 'rev-b']) // 2,999 제외, 광고비 큰 순

    const r = await post({ action: 'relevant', campaignId: CAMP, keywords: ['rev-a', 'rev-c'] })
    expect(r.status).toBe(200)
    expect(await list()).toEqual(['rev-b'])
    const st = await prisma.keywordStatus.findFirst({
      where: { workspaceId: WS_ID, keyword: 'rev-a' },
    })
    const days = (st!.relevantUntil!.getTime() - Date.now()) / 86_400_000
    expect(days).toBeGreaterThan(89.9)
    expect(days).toBeLessThan(90.1)
    expect(st!.dismissedUntil).toBeNull()

    expect(
      (await post({ action: 'unrelevant', campaignId: CAMP, keywords: ['rev-a'] })).status
    ).toBe(200)
    expect(await list()).toEqual(['rev-a', 'rev-b'])
  })

  it('사전: 검증 400, 등록, 중복 409(공백·대소문자 무시), 없는 캠페인 404, 미리보기, 삭제', async () => {
    expect((await termPost({ campaignId: CAMP, term: '가' })).status).toBe(400)
    expect((await termPost({ campaignId: CAMP, term: ' 티 ' })).status).toBe(400) // 공백 제외 1글자
    expect((await termPost({ campaignId: CAMP, term: 'x'.repeat(51) })).status).toBe(400)
    expect((await termPost({ campaignId: CAMP })).status).toBe(400)
    expect((await termPost({ campaignId: 'nope', term: '티슈' })).status).toBe(404)

    const ok = await termPost({ campaignId: CAMP, term: '눈 닦는' })
    expect(ok.status).toBe(201)
    const created = (await ok.json()).term
    expect((await termPost({ campaignId: CAMP, term: '눈닦는' })).status).toBe(409)

    const prev = await (
      await tGET(
        req(
          `/api/coupang-ads/negative-keyword-terms?campaignId=${CAMP}&preview=${encodeURIComponent('티슈')}`,
          'GET'
        )
      )
    ).json()
    expect(prev.preview.matchedCount).toBe(2) // 30일 지출 있는 것만
    expect(prev.preview.withOrdersCount).toBe(1)
    expect(prev.preview.keywords.map((k: { keyword: string }) => k.keyword)).toEqual([
      '눈 닦는티슈',
      '애터미 티슈',
    ])

    // 사전 후보: 금액 무관, 주문 있으면 보호(matchedTerm)
    const c = (await getNegativeKeywordCandidates(WS_ID, NOW)).campaigns.find(
      (x) => x.campaignId === CAMP
    )!
    expect(c.terms.map((t) => t.term)).toEqual(['눈 닦는'])
    expect(c.termCandidates).toEqual([])
    expect(c.protected.find((k) => k.keyword === '눈 닦는티슈')).toMatchObject({
      matchedTerm: '눈 닦는',
    })

    const del = await tDEL(
      req(`/api/coupang-ads/negative-keyword-terms?campaignId=${CAMP}&id=${created.id}`, 'DELETE')
    )
    expect(del.status).toBe(200)
    expect(
      (
        await tDEL(
          req(
            `/api/coupang-ads/negative-keyword-terms?campaignId=${CAMP}&id=${created.id}`,
            'DELETE'
          )
        )
      ).status
    ).toBe(404)
    const list = await (
      await tGET(req(`/api/coupang-ads/negative-keyword-terms?campaignId=${CAMP}`, 'GET'))
    ).json()
    expect(list.terms).toEqual([])
  })

  it('손익분기 PUT 검증·삭제, GET 은 저장값 + 제안(보류 사유)', async () => {
    for (const bad of [99, 2001, '300', undefined]) {
      expect((await bePut({ breakevenRoas: bad })).status).toBe(400)
    }
    expect((await bePut({ breakevenRoas: 300, source: 'x' })).status).toBe(400)
    expect(
      (await bePUT(req('/x', 'PUT', { breakevenRoas: 300 }), {
        params: Promise.resolve({ campaignId: 'nope' }),
      }))!.status
    ).toBe(404)
    expect((await bePut({ breakevenRoas: 100 })).status).toBe(200)
    expect((await bePut({ breakevenRoas: 2000 })).status).toBe(200)

    const g = await (await bGET(req('/x', 'GET'), bctx)).json()
    expect(g).toMatchObject({ campaignId: CAMP, breakevenRoas: 2000, source: 'manual' })
    expect(g.suggestion).toMatchObject({ breakevenRoas: null, holdReason: 'NO_SPACE' })

    expect((await bePut({ breakevenRoas: null })).status).toBe(200)
    expect(await prisma.campaignBreakeven.count({ where: { workspaceId: WS_ID } })).toBe(0)
  })

  it('워커 키 헤더가 있으면 모든 쓰기 403', async () => {
    const h = { 'x-worker-api-key': 'k' }
    expect((await post({ action: 'remove', campaignId: CAMP, keywords: ['a'] }, h)).status).toBe(
      403
    )
    expect((await post({ action: 'relevant', campaignId: CAMP, keywords: ['a'] }, h)).status).toBe(
      403
    )
    expect((await termPost({ campaignId: CAMP, term: '티슈' }, h)).status).toBe(403)
    expect(
      (
        await tDEL(
          req(
            `/api/coupang-ads/negative-keyword-terms?campaignId=${CAMP}&id=x`,
            'DELETE',
            undefined,
            h
          )
        )
      ).status
    ).toBe(403)
    expect((await bePut({ breakevenRoas: 300 }, h)).status).toBe(403)
    expect(await prisma.keywordStatus.count({ where: { workspaceId: WS_ID, keyword: 'a' } })).toBe(
      0
    )
  })
})
