# 네이버 광고 관리 — 기간 설정 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 개요·검색어 성과 화면에서 시작일·종료일(빠른 기간 6종 + 날짜 입력 2칸)로 기간을 고르고, 광고가 없어 빈 화면이면 「마지막 광고 기간 보기」 버튼으로 광고가 있던 마지막 기간으로 간다.

**Architecture:** URL 은 `from`/`to` 하나로 통일한다. `view-params.ts`가 `days`(옛 링크)·`from`/`to`를 `Period` 하나로 해석하고, 그 뒤 코드는 `Period`만 안다. 상태 줄(최근 7일)은 기간과 떼어 `now`에서 구한다. 마지막 광고 기간은 빈 화면일 때만 `NaverAdSearchTermDaily`에서 계정별 `findFirst` 2번(unique 인덱스)으로 찾는다.

**Tech Stack:** Next.js 16 App Router(server page + client filters), Prisma 7, jest(next/jest, 타입 검사 없음) + @testing-library/react, shadcn `Button`·`Input`·`Select`, recharts.

**Spec:** `docs/superpowers/specs/2027-01-02-naver-ads-period-design.md` (에디 승인), 와이어프레임 `docs/design/plans/naver-ads-period/plan.md`

## Global Constraints

- 스키마·인덱스·의존성·cron·`vercel.json` 변경 없음. 운영 DB 직접 SQL 금지. 달력 라이브러리 추가 금지(`<input type="date">`).
- 빠른 기간 라벨(그대로, 이 순서): `어제` · `최근 7일` · `최근 30일` · `최근 90일` · `이번 달` · `지난 달`. 모바일 Select 에서 어느 것과도 안 맞으면 `직접 선택`.
- 기본 기간 `최근 30일`. 종료일 ≤ 어제(KST). 기간 길이 최대 365일(`from = to − 364일`). 과거 하한 없음.
- URL 쿼리 순서: `from, to, brand, campaign, adgroup, q, sort, page`. `days`는 읽기만 하고 만들지 않는다. `isDefault`면 `from`/`to`를 뺀다.
- 기간을 바꿀 때 개요는 `brand`, 검색어 성과는 `brand, campaign, adgroup, q, sort` 유지 + `page` → 1. 「필터 지우기」는 기간만 남긴다.
- 빈 화면 버튼 라벨: `마지막 광고 기간 보기 (M월 D일~M월 D일)` — `mdLabel(from)`~`mdLabel(to)`, 예 `마지막 광고 기간 보기 (10월 28일~11월 26일)`. 버튼 `variant="outline" size="sm"`.
- `BEFORE_START` 제목: `이 기간은 네이버 보관 기간이 지나 볼 수 없습니다`
  - 설명(개요): `광고 성과는 M월 D일부터 있습니다`
  - 설명(검색어 성과): `검색어별 구매는 M월 D일부터 볼 수 있습니다(네이버 보관 45일)` — 45 는 `RETENTION_DAYS.SHOPPINGKEYWORD_CONVERSION_DETAIL`
- 그래프 요약: `M월 D일~M월 D일 광고비 합계 …` (뒤 `, 수집 안 된 날 N일, 노출 없는 날 N일[, 보관 시작 전 N일]`은 그대로).
- 모바일 그래프는 마지막 14일만 그리고, 기간이 14일을 넘으면 한 줄 `마지막 14일만 표시`.
- 날짜 입력 `aria-label` `시작일`·`종료일`, `max` = 어제, 종료일 `min` = 시작일. 기간 묶음 `role="group" aria-label="기간"`. 버튼 `h-11 sm:h-9`, 현재 값 `default`·나머지 `outline`·`aria-current`.
- 날짜 입력: 달력에서 고르면 바로 `router.replace`, 키보드로 치면 blur·Enter 에서 확정(spec 「값이 바뀌면 바로」를 좁힘 — 칸마다 중간 값이 유효한 날짜로 나오기 때문, 확인 요청 중).
- 어제·빠른 기간은 서버가 한 `now`로 계산해 props 로 내려 준다(브라우저 시계 금지, `getDaysAgoStrKst` 금지).
- `any` 금지. jest 는 타입을 안 보므로 **각 Task 끝에** `NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck` → 0.

## Review Focus

1. 키보드로 날짜를 치면 입력칸이 칸마다 중간 값(연도 `0002-…`, 월 `1` → `…-01-…`, 일 `26` → `…-02`)을 유효한 날짜로 낸다 → 중간 값으로 이동하거나 반대쪽 끝을 당기면 안 되고, 입력 중 포커스를 잃으면 안 된다. 키보드 입력은 blur·Enter 에서 확정, 달력 선택은 바로. 연도 < 1000 은 무효 날짜. Task 1(`validYmd`)·Task 4.
2. 줄인 결과가 지금 기간과 같으면(종료일이 이미 어제인데 미래 날짜 입력) URL 이 안 바뀌어 다시 그리지 않는다 → 입력칸이 적용된 값으로 돌아와야 한다. Task 4.
3. 없는 날짜 `2026-02-30`·`2026-13-01`·`2026-00-10` → 던지지 않고(`toISOString` RangeError) 기본값. Task 1.
4. 과거 기간(예 11월)을 봐도 `missingRecent`·`gaps`·`lost`가 기본 기간과 같다. Task 3.
5. 계정 둘 중 하나만 최근 광고 → L 은 그 계정의 날, S 는 두 계정을 합쳐 [L−29, L]에서 가장 이른 날. Task 3.

---

### Task 1: 기간 모델 + 사용처 전환

**Files:**

- Modify: `src/lib/naver-ads/view-params.ts` (전체: `ViewParams` :21, parse :38-56, `dateRange` :58-66, `href` :68-82)
- Modify: `src/lib/naver-ads/view-data.ts:73` (`dateRange(params.period)`만)
- Modify: `src/components/naver-ads/filters.tsx:36-44, 96-100, 174-190` (props, `hrefFor`, 버튼)
- Modify: `src/components/naver-ads/campaign-table.tsx:114`
- Modify: `app/d/naver-ads/page.tsx:18-39`, `app/d/naver-ads/search-terms/page.tsx:18-49`
- Test: `src/lib/naver-ads/__tests__/view-params.test.ts`(다시 씀), `filters.test.tsx:41-91,159`, `campaign-table.test.tsx:35,56`, `search-term-table.test.tsx:53`(`parseSearchTermParams(sp, NOW)`), `search-terms-core.test.ts:88-97`(`PARAMS.period`), `view-data.test.ts:96-98, 201, 250, 266, 418`(`NOW` 인자), `app/d/naver-ads/__tests__/page.test.tsx:57-61`, `app/d/naver-ads/search-terms/__tests__/page.test.tsx:68-73, 81-101`

**Interfaces:**

- Produces (`view-params.ts`):
  - `export type Period = { from: string; to: string; isDefault: boolean }`
  - `export type ViewParams = { period: Period; brand: string | null }` (`SearchTermParams`는 그대로 `ViewParams & {…}`)
  - `export const MAX_PERIOD_DAYS = 365`
  - `export function validYmd(v: string): boolean` — 형식 `YYYY-MM-DD`, 연도 ≥ 1000, 실제로 있는 날
  - `export function yesterdayKst(now: Date): string` = `addDays(kstToday(now), -1)`
  - `export function makePeriod(from: string, to: string, yesterday: string): Period` — `isDefault = from === addDays(yesterday, -29) && to === yesterday`
  - `export type QuickKey = 'yesterday' | 'last7' | 'last30' | 'last90' | 'thisMonth' | 'lastMonth'`
  - `export type QuickPeriod = { key: QuickKey; label: string; period: Period | null }` (null = 비활성)
  - `export function quickPeriods(now: Date): QuickPeriod[]`
  - `export function samePeriod(a: Period, b: Period | null): boolean` (from·to 비교)
  - `export function parseViewParams(sp: RawQuery, now: Date): ViewParams`, `parseSearchTermParams(sp: RawQuery, now: Date): SearchTermParams`
  - `export function dateRange(period: Period): { from: string; to: string; dates: string[] }`
  - `overviewHref(p: Partial<ViewParams>)`, `searchTermsHref(p: Partial<SearchTermParams>)` 이름 그대로
  - `RANGE_DAYS`·`RangeDays`는 `days` 해석용으로만 남긴다.
- Produces (UI): `NaverAdsFilters` props 에 `quick: QuickPeriod[]; yesterday: string` 추가(두 screen 공통).

- [ ] **Step 1: 실패 테스트** (`NOW = new Date('2027-01-02T03:00:00Z')`, Y = `2027-01-01`)
  - 해석 표 `it.each`: `{}` → `{ from:'2026-12-03', to:'2027-01-01', isDefault:true }` · `from=2026-11-01&to=2026-11-30` → 그대로, `isDefault:false` · 한쪽만 → 기본 · `from`이 `2026-02-30`·`2026-13-01`·`2026-00-10`·`0202-01-01` → 기본(던지지 않음) · `from=2026-12-10&to=2026-12-01` → 기본 · `from=2026-12-20&to=2027-03-01` → `to:'2027-01-01'` · `from=2027-02-01&to=2027-03-01` → 기본 · `from=2025-01-01&to=2026-12-31` → `from:'2026-01-01'` · `days=7` → `2026-12-26~2027-01-01` · `days=90` → `2026-10-04~2027-01-01` · `days=30`·`from=2026-12-03&to=2027-01-01` → `isDefault:true` · `days=15` → 기본 · `days=7&from=2026-11-01&to=2026-11-30` → from/to 우선 · 배열은 첫 값
  - 빠른 기간: NOW → 어제 `01-01~01-01`, 최근 7/30/90 `12-26`/`12-03`/`10-04`~`01-01`, 이번 달 `2027-01-01~2027-01-01`, 지난 달 `2026-12-01~2026-12-31`, 라벨 순서 = Global Constraints · `2027-01-01T03:00:00Z` → 이번 달 `period: null`, 지난 달 `2026-12-01~2026-12-31` · `2027-01-31T19:30:00Z`(KST 2월 1일) → 이번 달 null · `2028-03-05T03:00:00Z` → 지난 달 `2028-02-01~2028-02-29` · `last30.period.isDefault === true`, 나머지 false
  - 링크: `overviewHref({ period: 기본 })` → `/d/naver-ads` · `searchTermsHref({ period: {from:'2026-11-18',to:'2026-11-26',isDefault:false}, brand:'b', campaign:'c', adgroup:'g', q:'a', sort:'clicks', dir:'desc', page:2 })` → `/d/naver-ads/search-terms?from=2026-11-18&to=2026-11-26&brand=b&campaign=c&adgroup=g&q=a&sort=clicks&page=2` · 그 쿼리를 다시 parse 하면 같은 params · `days` 키는 어떤 링크에도 없음
  - `dateRange(makePeriod('2026-12-30','2027-01-02', …))` → dates 4개 오름차순(월·연 경계)
  - filters: `period('최근 7일')` href = `overviewHref({ ...overview, period: quick[1].period })` · `최근 30일`에 `aria-current` · 2일 NOW·기간 `01-01~01-01`이면 `어제`·`이번 달` 둘 다 `aria-current` · 1일 NOW 면 `이번 달`은 링크가 아니고 `aria-disabled="true"` · 검색어 성과에서 기간 링크는 `adgroup`·`q` 유지, `page=` 없음
  - campaign-table: 행 링크 = `searchTermsHref({ period, brand: null, campaign, adgroup })`, 기본 아닌 period 면 `from=`·`to=` 포함
  - pages: 한 `now`로 parse·load — `loadOverview`가 `('s1', parseViewParams(sp, now), now)`로 불림(`now`는 mock 호출 인자에서 꺼냄), `sp`는 고정 과거 날짜 `from=2026-11-01&to=2026-11-30&brand=ameaning`
- [ ] **Step 2:** `npx jest src/lib/naver-ads/__tests__/view-params.test.ts src/components/naver-ads app/d/naver-ads` → 새 테스트 FAIL
- [ ] **Step 3:** 구현. `validYmd`는 `/^\d{4}-\d{2}-\d{2}$/` + 연도 ≥ 1000 + `Date`가 유효하고 `toISOString().slice(0, 10)`이 원문과 같을 때만(유효성 먼저 — 무효 Date 의 `toISOString`은 던진다). 해석 순서와 줄이기는 spec 「해석 순서」 그대로(미래 `to` → Y, 길이 > 365 → `from = to − 364`, 그래도 `from > to`면 무효 → `days` → 기본). 달 계산:

  ```ts
  const Y = yesterdayKst(now)
  const monthStart = `${addDays(Y, 1).slice(0, 7)}-01` // 오늘이 속한 달 1일
  const lastMonthEnd = addDays(monthStart, -1)
  // 이번 달: addDays(Y, 1) === monthStart ? null : makePeriod(monthStart, Y, Y)
  // 지난 달: makePeriod(`${lastMonthEnd.slice(0, 7)}-01`, lastMonthEnd, Y)
  ```

  filters: `RANGE_DAYS` 버튼 자리를 `props.quick` 6개로(`samePeriod(params.period, q.period)`면 강조, `period: null`이면 `Pager`의 `Step`처럼 `<span aria-disabled="true">`), `hrefFor({ period })`. 모바일도 이 Task 에선 같은 링크(Task 4 에서 Select). pages: `const now = new Date()` 하나, `quick={quickPeriods(now)} yesterday={yesterdayKst(now)}`, `clearHref`는 `{ period: params.period }`, `widerHref` 전달 삭제(prop 은 Task 5 에서 없앰).

- [ ] **Step 4:** `npx jest src/lib/naver-ads src/components/naver-ads app/d/naver-ads` → PASS, typecheck → 0
- [ ] **Step 5:** Commit `✨ feat(naver-ads): 기간을 from·to 하나로 해석 + 빠른 기간 6종` (이 계획 파일도 함께 `git add`)

### Task 2: 보관 시작 전 빈 사유 `BEFORE_START`

**Files:**

- Modify: `src/lib/naver-ads/coverage.ts:29-43, 126-130` (`Coverage`에 멤버 추가)
- Modify: `src/lib/naver-ads/overview-core.ts:30, 48-58, 217-224`
- Modify: `src/lib/naver-ads/search-terms-core.ts:30-46, 123-130`
- Modify: `src/components/naver-ads/empty-state.tsx:14-29` (`COPY`가 `Record<EmptyReason, …>`라 제목을 여기서 넣는다)
- Test: `coverage.test.ts`, `overview-core.test.ts`, `search-terms-core.test.ts`, `search-term-table.test.tsx:43-52`(view 고정값에 `dataStart: null`)

**Interfaces:**

- Produces:
  - `EmptyReason`에 `'BEFORE_START'` 추가
  - `Coverage.dataStart(customerId: string): string | null` = `addDays(kstToday(backfillDoneAt), -Math.min(RETENTION_DAYS.SHOPPINGKEYWORD_DETAIL, RETENTION_DAYS[conv]))`, 백필 미완료 null. (개요의 `convStart`는 AD_CONVERSION 365일이라 BEFORE 를 만드는 성과 180일과 다르다 — 그래서 따로 둔다)
  - `OverviewView.dataStart: string | null`, `SearchTermsView.dataStart: string | null` — `empty === 'BEFORE_START'`일 때만 대상 계정 `dataStart` 중 가장 이른 값, 아니면 null

- [ ] **Step 1: 실패 테스트** (기존 테스트의 coverage 생성 방식 그대로)
  - coverage: done `2027-01-01`, `AD_CONVERSION` → `dataStart('A') === '2026-07-05'` · `SHOPPINGKEYWORD_CONVERSION_DETAIL` → `convStart('A')`와 같은 `'2026-11-17'` · 백필 미완료·없는 계정 → null
  - 두 core: 대상 칸 전부 `BEFORE` → `empty: 'BEFORE_START'`, `dataStart` = 두 계정 중 이른 날 · `BEFORE` 사이에 `UNKNOWN` 한 칸 → `NOT_COLLECTED`, `dataStart: null` · 대상 계정 0개 + `hasAccounts:true`(칸 없음) → `BEFORE_START` 아님(지금 결과 그대로) · 검색어 성과에서 `total > 0`이면 칸 상태와 무관하게 null(순서 유지)
- [ ] **Step 2:** `npx jest src/lib/naver-ads` → 새 테스트 FAIL
- [ ] **Step 3:** 두 `emptyReason()`에서 `NOT_COLLECTED` 검사 바로 앞에 `if (cells.length > 0 && cells.every((s) => s === 'BEFORE')) return 'BEFORE_START'`. 검색어 성과는 `total > 0` 검사 뒤 그대로.
- [ ] **Step 4:** `npx jest src/lib/naver-ads src/components/naver-ads` → PASS, typecheck → 0
- [ ] **Step 5:** Commit `✨ feat(naver-ads): 보관 시작 전 기간 빈 사유`

### Task 3: 상태 줄을 기간에서 분리 + 마지막 광고 기간 조회

**Files:**

- Modify: `src/lib/naver-ads/view-data.ts:29-41, 68-171, 175-188, 210-255, 272-348`
- Test: `src/lib/naver-ads/__tests__/view-data.test.ts` (가짜 prisma `findFirst` :45-48 가 `orderBy.date`를 따르게 고침, :199-205 일지 조건 단언을 `OR`에 맞춤)

**Interfaces:**

- Consumes: `Period`, `makePeriod`, `yesterdayKst`, `dateRange` (Task 1), `'BEFORE_START'`, `coverage.convStart` (Task 2)
- Produces: `OverviewPage.lastActive: Period | null`, `SearchTermsPage.lastActive: Period | null`

- [ ] **Step 1: 실패 테스트**
  - 분리(Review Focus 4): 최근 7일 일지 전부 OK 인 Space 에서 `parseViewParams({ from:'2026-11-01', to:'2026-11-30' }, NOW)`의 `status`가 기본 기간의 `status`와 같음(`missingRecent: []`, `gaps`·`lost` 같음) · 일지 조회 where 에 `OR`로 [기간]과 [`2026-12-26`~`2027-01-01`] 둘 다 · `dailyLogKeys` 조회 상한 = `2026-12-25`(어제−7, 기간 끝 아님)
  - 마지막 광고 기간: 의식주의 모양(계정 A done `2027-01-02`, 검색어 성과 행 `2026-10-18`~`2026-11-26`, 최근 일지 없음) → 개요 기본 화면 `empty`가 `NO_SPEND`(또는 `NO_ACTIVITY`)이고 `lastActive` = `{ from:'2026-10-28', to:'2026-11-26', isDefault:false }` · 검색어 성과 기본 화면 → `{ from:'2026-11-18', to:'2026-11-26' }`(전환 시작일 하한)
  - 행 없음 → null · 계정 B 만 `2026-11-26` 행, A 는 `2026-11-10` 행 → L `11-26`, S `11-10`(Review Focus 5) · brand 필터 → 그 브랜드 광고그룹 행만, 다른 브랜드 행만 있으면 null · WEB_SITE 캠페인 행은 안 셈 · L 이 기간 안(그 날 일지 FAILED 라 UNKNOWN, 나머지 ZERO → `NO_SPEND`) → null · `NO_MATCH` + `q` → perf `findFirst` 0번, null · `NOT_COLLECTED`·`NO_ACCOUNT`·빈 화면 아님 → perf `findFirst` 0번 · 후보 기간에 성과 행은 있으나 그 날들의 전환 일지가 FAILED(→ 전부 UNKNOWN) → null(Codex 1) · 브랜드 필터: 선택 브랜드 행은 11-18·11-26(둘 다 전환 FAILED)만, 같은 계정 다른 브랜드 행이 11-20(DATA) → null(Codex 2차) · 후보 기간 칸이 미동기화(`unsyncedCells`)뿐 → null · 검색어 성과에서 백필 완료가 2년 전인 계정(convStart 가 Y−365 보다 이전) → Y−365 이전 행만 있으면 null, 조회 where 의 `gte`가 Y−365(Codex 2) · 기간 11월(11월 행 없음·일지 없음 → ZERO 라 `NO_SPEND`)에 L = 어제·S = 어제−29 면 `isDefault:true`이고 링크에 `from`/`to` 없음
- [ ] **Step 2:** `npx jest src/lib/naver-ads/__tests__/view-data.test.ts` → FAIL
- [ ] **Step 3:** 구현
  - `loadBase`: `yesterday = yesterdayKst(now)`(:74), 일지 where `OR: [{ date: 기간 }, { date: { gte: recentFrom, lte: yesterday } }]`(:95-104), `Base`에 `yesterday`, `buildCollectionStatus`에는 `recentLogs: logs.filter((l) => l.date >= recentFrom)`, `buildCoverage`에는 전부. `loadDailyLogKeys` 상한 `addDays(yesterday, -HEAL_DAYS)`(:180).
  - 마지막 광고 기간(조회 규칙은 spec 「마지막 광고 기간」; 본문이 정해지지 않으므로 적는다):

  ```ts
  // 빈 사유가 NO_ACTIVITY·NO_SPEND·BEFORE_START, 또는 NO_MATCH 이면서 q 없음일 때만 부른다
  async function loadLastActive(
    spaceId: string,
    base: Base,
    filter: { campaign?: string | null; adgroup?: string | null },
    floor: (customerId: string) => string | null // 개요: () => addDays(base.yesterday, -365), 검색어 성과: max(Y−365, coverage.convStart(id)) — convStart 가 null 이면 null
  ): Promise<Period | null> {
    const shopping = [...shoppingCampaignIds(base.entities)].filter(
      (id) => !filter.campaign || id === filter.campaign
    )
    const floors = base.targets.flatMap((customerId) => {
      const gte = floor(customerId) // null 인 계정(백필 미완료)은 뺀다
      return gte && gte <= base.yesterday ? [{ customerId, gte }] : []
    })
    if (!shopping.length || !floors.length) return null
    const scope = {
      spaceId,
      campaignId: { in: shopping },
      adgroupId:
        filter.adgroup ?? (base.brandAdgroupIds ? { in: [...base.brandAdgroupIds] } : undefined),
    }
    // 계정별 1건씩(unique 인덱스 spaceId·customerId·date 앞부분을 탄다)
    const edge = async (order: 'asc' | 'desc', range: (gte: string) => [string, string] | null) =>
      (
        await Promise.all(
          floors.map(({ customerId, gte }) => {
            const r = range(gte)
            return r
              ? prisma.naverAdSearchTermDaily.findFirst({
                  where: {
                    ...scope,
                    customerId,
                    date: { gte: ymdToDate(r[0]), lte: ymdToDate(r[1]) },
                  },
                  orderBy: { date: order },
                  select: { date: true },
                })
              : null
          })
        )
      ).flatMap((row) => (row ? [ymd(row.date)] : []))
    const L = (await edge('desc', (gte) => [gte, base.yesterday])).sort().at(-1)
    if (!L) return null
    if (L >= base.range.from && L <= base.range.to) return null // 빈 이유가 광고 부재가 아님
    const lo = addDays(L, -29)
    const starts = await edge('asc', (gte) => {
      const from = gte > lo ? gte : lo
      return from <= L ? [from, L] : null
    })
    const S = starts.sort()[0] ?? L
    const candidate = makePeriod(S, L, base.yesterday)
    // 후보 기간의 일지로 coverage 칸을 다시 만들어, DATA 칸이 하나도 없으면(성과 행은 있으나 전환 일지 FAILED 등으로 전부 UNKNOWN/BEFORE) null
    return (await hasDisplayableCell(spaceId, base, candidate)) ? candidate : null
  }
  ```

  검색어 `q`는 where 에 넣지 않는다. 가짜 prisma `findFirst`는 `args.orderBy?.date === 'asc'`면 오름차순. `hasDisplayableCell`은 실제 화면과 같은 방식으로 후보 기간의 칸을 만든다 — 화면이 쓰는 `coverageFor`(같은 conv 종류: 개요 `AD_CONVERSION`, 검색어 성과 `SHOPPINGKEYWORD_CONVERSION_DETAIL`, `unsyncedCells` 포함)를 후보 기간 일지(`naverAdCollectionLog.findMany` 1건)로 돌려 표시 가능한 (계정, 날짜) = `DATA`·`ZERO` 칸을 얻고, 그 칸들 위에 `scope`(쇼핑검색·브랜드·캠페인·광고그룹) 조건을 그대로 건 `naverAdSearchTermDaily.findFirst`(`OR: [{ customerId, date: { in: 날짜들 } }, …]`) 1건이 있으면 참. 조회 2건 추가, 빈 화면에서만.

- [ ] **Step 4:** `npx jest src/lib/naver-ads` → PASS, typecheck → 0
- [ ] **Step 5:** Commit `✨ feat(naver-ads): 상태 줄을 기간과 분리 + 마지막 광고 기간 조회`

### Task 4: 날짜 입력 2칸 + 모바일 빠른 기간 Select

**Files:**

- Modify: `src/lib/naver-ads/view-params.ts` (함수 하나 추가)
- Modify: `src/components/naver-ads/filters.tsx:172-215`
- Test: `view-params.test.ts`, `filters.test.tsx:159-168`(모바일은 Select 로 다시 씀)

**Interfaces:**

- Consumes: `Period`, `QuickPeriod`, `makePeriod`, `samePeriod`, `MAX_PERIOD_DAYS` (Task 1)
- Produces: `export function editPeriod(current: Period, edge: 'from' | 'to', value: string, yesterday: string): Period | null` — 무효·빈 값 null. 바꾼 쪽을 어제로 줄이고, 순서가 뒤집히면 반대쪽을 맞추고, 365일을 넘으면 **반대쪽**을 당긴다(시작일 편집 → `to = from + 364`, 종료일 편집 → `from = to − 364`).

- [ ] **Step 1: 실패 테스트** (Y = `2027-01-01`, 현재 `2026-12-03~2027-01-01`)
  - `editPeriod`: `from='2026-12-20'` → `12-20~01-01` · `from='2027-01-05'` → `01-01~01-01` · `from='2025-06-01'` → `2025-06-01~2026-05-31`(시작일은 사용자가 고른 그대로) · `to='2026-11-01'` → `11-01~11-01` · `to='2027-03-01'` → `12-03~01-01` · 현재 `2026-01-01~2026-06-30`에서 `to='2027-01-01'` → `2026-01-02~2027-01-01` · `''`·`'0002-12-03'`·`'2026-02-30'` → null · 결과가 기본 30일이면 `isDefault:true`
  - filters(데스크톱): `시작일`·`종료일` 입력칸 값 = `period.from`/`to`, `max` = 어제, 종료일 `min` = 시작일 · 키 입력 없이 시작일 change `2026-12-20`(달력 선택) → `replace(overviewHref({ ...overview, period: editPeriod(...) }))` 1번 · 검색어 성과는 `page` 빠짐·`q` 유지 · 기간 `11-10~11-30`에서 종료일 keyDown(숫자) + change `2026-11-02` → `replace` 0번, 이어 change `2026-11-26` + blur → `replace` 1번, `from`은 `2026-11-10` 그대로(Review Focus 1) · keyDown + change `0002-12-03` + blur → `replace` 0번, 값은 적용된 날짜로 돌아옴 · 비우고 blur → 적용된 값으로 돌아옴 · keyDown + Enter → blur 와 같은 확정 · 종료일이 이미 어제인데 `2027-03-01` 확정 → `replace` 0번, 입력칸 값 `2027-01-01`(Review Focus 2) · props 를 바꾸지 않은 채(서버 응답 전) 시작일 `2026-12-10` 확정 후 종료일 `2026-12-20` 확정 → 두 번째 `replace` href 에 `from=2026-12-10&to=2026-12-20`(앞 변경 유지, Codex 3)
  - filters(모바일): 기간 링크 없음, `combobox` 이름 `기간`(보이는 값 포함)에 6개 + 현재 기간이 안 맞으면 `직접 선택` · `최근 7일` 고르면 `replace(최근 7일 href)` · 1일 NOW 면 `이번 달` option `aria-disabled` · 날짜 2칸은 Sheet 밖에 보임 · 기존 Sheet 동작(필터 수 배지 `2`) 유지
- [ ] **Step 2:** `npx jest src/lib/naver-ads/__tests__/view-params.test.ts src/components/naver-ads/__tests__/filters.test.tsx` → FAIL
- [ ] **Step 3:** 구현. 입력칸은 검색어 칸(`filters.tsx:140`)과 같은 비제어 방식: `key={period.from}`/`key={period.to}` + `defaultValue`. 칸마다 `typing` ref — 숫자·Backspace keyDown 에서 켬. `pendingRef`에 마지막으로 확정한 기간을 두고 다음 편집의 기준으로 쓴다(props 의 `period`가 바뀌면 `pendingRef`를 비움). `commit(edge, input)`: 기준 = `pendingRef.current ?? period`, `editPeriod` 결과가 null 이거나 `samePeriod(current, next)`면 `input.value`를 적용된 값으로 되돌림, 아니면 `router.replace(hrefFor({ period: next }))`. `onChange`는 `typing`이 꺼져 있을 때만(달력 선택) `commit`, `onBlur`·Enter 는 `typing`이면 끄고 `commit`. 모바일(`belowSm`)은 빠른 기간을 `Select` 하나(`h-11 w-full`)로, 날짜 2칸은 그 아래 한 줄(`~` 구분), 나머지 필터는 지금처럼 Sheet. 데스크톱은 버튼 묶음 옆에 날짜 2칸.
- [ ] **Step 4:** `npx jest src/lib/naver-ads src/components/naver-ads` → PASS, typecheck → 0
- [ ] **Step 5:** Commit `✨ feat(naver-ads): 기간 날짜 입력 + 모바일 빠른 기간 선택`

### Task 5: 빈 화면 버튼·보관 안내 + 일별 그래프

**Files:**

- Modify: `src/components/naver-ads/empty-state.tsx:14-87`
- Modify: `src/components/naver-ads/daily-chart.tsx:44-56, 84-95, 134-144, 165`
- Modify: `app/d/naver-ads/page.tsx:19-32`, `app/d/naver-ads/search-terms/page.tsx:19-50`
- Test: `pieces.test.tsx:190-243`(`widerHref` 사례 삭제), `daily-chart.test.tsx:56-73`, 두 page 테스트(`NO_SPEND` 고정값의 `daily: []`를 실제 날짜 점으로)

**Interfaces:**

- Consumes: `Period` (Task 1), `dataStart` (Task 2), `lastActive` (Task 3)
- Produces:
  - `EmptyState` props: `{ screen; reason; clearHref?: string; lastActive?: { href: string; period: Period } | null; dataStart?: string | null; status?; connection? }` — `widerHref` 삭제
  - `export function lastActiveLabel(p: Period): string`
  - `export function chartSummary(daily: DailyPoint[]): string` (전체 기간 점을 받는다), `export function hatchRanges(data: ChartDatum[]): { x1: string; x2: string }[]`

- [ ] **Step 1: 실패 테스트**
  - EmptyState: `NO_ACTIVITY`·`NO_SPEND`·`BEFORE_START` + `lastActive` → 링크 `마지막 광고 기간 보기 (10월 28일~11월 26일)`, href 그대로 · `NO_MATCH` + `lastActive` → 그 링크만, `필터 지우기` 없음 · `NO_MATCH`, `lastActive` 없음 → `필터 지우기` · `NOT_COLLECTED`·`NO_ACCOUNT` + `lastActive` → 링크 없음 · `BEFORE_START` 제목 + 설명(개요 `광고 성과는 7월 5일부터 있습니다`, 검색어 성과 `검색어별 구매는 11월 18일부터 볼 수 있습니다(네이버 보관 45일)`) · `90일로 보기`는 어디에도 없음
  - chart: `chartSummary(12-01~12-30 30일)` → `'12월 1일~12월 30일 광고비 합계 1,234,000원, 수집 안 된 날 2일, 노출 없는 날 5일'` · 하루짜리 before → `'12월 1일~12월 1일 광고비 합계 —, 수집 안 된 날 0일, 노출 없는 날 0일, 보관 시작 전 1일'` · `hatchRanges`: [U,U,D,U] → `[{x1:d1,x2:d2},{x1:d4,x2:d4}]` · 렌더: 4일 고정값의 `.recharts-reference-area` 1개 유지, 91일 → `.recharts-line-dots` 없음, 90일 → 있음 · 모바일 30일 → `마지막 14일만 표시` 보임, 막대 14개, `aria-label` = `chartSummary(전체 30일)` · 모바일 14일 → 그 줄 없음
  - pages: `lastActive` mock → 개요 링크 href = `overviewHref({ ...params, period: lastActive })`, 검색어 성과 = `searchTermsHref({ ...params, period: lastActive, page: 1 })` · `BEFORE_START` + `dataStart` → 설명 문구
- [ ] **Step 2:** `npx jest src/components/naver-ads app/d/naver-ads` → FAIL
- [ ] **Step 3:** 구현. 버튼 규칙: `lastActive`가 있고 사유가 `NO_ACTIVITY`·`NO_SPEND`·`BEFORE_START`·`NO_MATCH`면 그 버튼, 아니면 `NO_MATCH`에만 `필터 지우기`(「q 있으면 필터 지우기」는 Task 3 이 `lastActive`를 안 구해서 성립). 그래프: 빗금은 `hatchRanges(data)`마다 `ReferenceArea` 하나(`data` 안에서 이웃한 UNKNOWN 을 묶음), `dot={shown.length > 90 ? false : { r: 2 }}`, 요약은 `chartSummary(daily)`, `mobile && daily.length > 14`면 범례 아래 `text-xs text-muted-foreground` 한 줄. pages 는 `lastActive`·`dataStart`를 `EmptyState`로.
- [ ] **Step 4:** `npx jest src/lib/naver-ads src/components/naver-ads app/d/naver-ads` → PASS, typecheck → 0
- [ ] **Step 5:** Commit `✨ feat(naver-ads): 마지막 광고 기간 버튼·보관 안내·긴 기간 그래프`

### Task 6: 전체 검증

- [ ] `npx jest src/lib/naver-ads src/components/naver-ads app/d/naver-ads --runInBand` → PASS
- [ ] `NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck` → 0, 변경 파일 `npx eslint <files>` → 0, `NODE_OPTIONS=--max-old-space-size=8192 npm run build` → 성공
- [ ] `git diff --stat origin/develop -- prisma vercel.json package.json` → 출력 없음
- [ ] `grep -rn "widerHref\|90일로 보기\|days: params" src app` → 0건
- [ ] dev 라이브(dev DB만, 로그인은 memory `reference_local_dev_qa_login`): 의식주의 모양 표본 Space(과거 40일 검색어 성과만, 최근 빔)를 만들어 — 기본 화면 버튼 라벨·이동, 이동 뒤 상태 줄 배지·누락 수 그대로, 옛 `?days=90` 링크, 날짜 입력(키보드 연도 입력 포함), `BEFORE_START`(1년 전 기간) 확인 후 표본 삭제. 캡처는 `screenshot/`.
- [ ] 1년 측정(Codex 4): dev 전용 표본 Space 에 365일 × 하루 약 900행(계정 1개, 광고그룹 10개, 고유 검색어 약 5,000개) 검색어 성과와 45일 전환을 넣고(저장소 밖 스크립트, 끝나면 삭제) 기록한다 — 개요·검색어 성과 1년 각 응답 시간(`loadSearchTerms { ms, perfRows, convRows }` 로그 + 브라우저 서버 응답 시간), 빈 브랜드·캠페인 필터로 마지막 광고 기간 조회 시간, 그 `findFirst`의 `EXPLAIN`(dev DB).
- [ ] **배포 조건**: 검색어 성과 1년이 1.5초 또는 고유 검색어 2만 개를 넘으면 develop PR 전에 검색어 성과 화면만 최대 기간을 90일로 줄이는 완화(개요는 365일 유지)를 넣고 측정을 다시 한다. 개요가 1.5초를 넘으면 에디에게 보고하고 멈춘다.
- [ ] 모바일: 아이폰 미러링(Codex 위임, 보기만) — 기간 Select·날짜 2칸·`마지막 14일만 표시`·빈 화면 버튼 캡처 대조.

## 배포

develop PR → CI → **에디 승인 후 main**. 코드 배포만(스키마·cron·env 없음). 배포 후 운영 의식주의 개요에서 `마지막 광고 기간 보기 (10월 28일~11월 26일)` 버튼과 이동을 확인한다.

## 롤백

PR revert. 저장하는 데이터가 없어 되돌릴 데이터도 없다. 이미 공유된 `from`/`to` 링크는 revert 뒤 기본 30일로 열린다(옛 코드가 모르는 쿼리는 무시).

## 하지 않는 것

기간 비교, 주·월 묶음 그래프, 기간 기억, 사이드바 이동 시 기간 유지, 검색어 집계 SQL 이전, 인덱스 추가.

## Codex adversarial review 반영 (gpt-6-astra, 2027-01-02)

| #          | 지적                                                                                  | 반영                                                                                                    |
| ---------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 1 high     | 마지막 광고 기간이 실제 볼 수 있는 기간인지 확인 안 함(전환 일지 실패면 다시 빈 화면) | 반영 — `hasDisplayableCell`로 후보 기간 칸에 DATA 가 있을 때만 버튼(Task 3)                             |
| 2 medium   | 검색어 성과 조회 하한에 1년이 안 걸림                                                 | 반영 — max(Y−365, convStart)(Task 3)                                                                    |
| 3 medium   | 서버 응답 전 두 칸 연속 편집 시 앞 변경 유실                                          | 반영 — `pendingRef` 기준 + 테스트(Task 4)                                                               |
| 2차 medium | DATA 칸 하나로 통과 — 브랜드·캠페인 필터·미동기화 칸을 안 봄                          | 반영 — 화면과 같은 `coverageFor`로 표시 가능 칸을 만들고 그 칸 위에 필터 조건을 건 행 존재 확인(Task 3) |
| 4 medium   | 40일 표본으로는 1년 성능 검증 불가                                                    | 반영 — 365일 규모 dev 표본·EXPLAIN·배포 조건(Task 6)                                                    |
