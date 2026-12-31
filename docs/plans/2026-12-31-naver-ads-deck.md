# 네이버 광고 관리 deck P1a (골격 + 매일 수집) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `naver-ads` deck을 준비중 상태로 등록하고, 네이버 쇼핑검색 검색어 성과·전환 보고서를 매일 자동으로 쌓는다(화면·판정 규칙 없음).

**Architecture:** Vercel cron이 기존 `naver-searchad.ts` 클라이언트로 하루치 대용량 보고서를 받아, 순수 함수로 집계한 뒤 (계정 × 날짜 × 보고서) 단위로 교체 적재하고 수집 일지를 남긴다. 한 번에 다 못 받으므로 cron은 「일지 기준으로 아직 안 받은 항목」을 시간 예산 안에서 처리하고 다음 실행이 이어받는다. 백필은 수집 cron이 계정 상태(`NaverAdAccountState.backfillDoneAt`)가 비어 있는 동안 보관 한도 안 활동일을 일지에 `PENDING`으로 넣고(자동 백필, 에디 결정 2026-12-31), 같은 cron이 소화한다. 알림은 별도 점검 cron이 일지를 보고 보낸다.

**Tech Stack:** Next.js 16 App Router(route handler), Prisma 7 + PostgreSQL, jest(`@/lib/prisma` mock), Vercel cron(`withCronRun`), Slack(`sendSystemNotification`).

**Spec:** `docs/decks/naver-ads/prd.md` (에디 승인 2026-12-31). 이 계획은 §7의 **P1a만** 다룬다. P1b(화면)·P2(판정)는 별도 계획.

## Global Constraints

- 스키마 변경은 `npx prisma migrate dev --name <작업명>`만 쓴다. `prisma db push`, 운영 DB 직접 SQL, `vercel env pull`, `vercel --prod`, 운영 DB 일회성 스크립트 금지. 마이그레이션 파일은 반드시 커밋한다.
- `npx prisma migrate dev`가 shadow DB 오류(P3006/P1014 `storage.buckets`)로 막히면 **멈추고 관리 세션에 보고**한다. 임의 우회 금지.
- 데이터 키는 `spaceId`다. 쿠팡 deck의 `workspaceId` 방식을 따르지 않는다.
- 네이버 계정에는 **조회만** 한다. `naverRequest`의 `GET`과 보고서 생성 `POST /stat-reports` 외 쓰기 호출을 추가하지 않는다.
- `released: false` 유지. API 키 연결 화면을 만들지 않는다.
- 「데이터 없음(NONE)」과 「실적 0」을 같은 값으로 저장하지 않는다. 보고서 없는 날(400/10004, status `NONE`)은 일지에 `NONE`으로만 남긴다.
- 비용은 VAT 포함 원 단위 정수로 저장한다. 날짜가 `2026-03-30` 이전(`< 2026-03-30`)인 보고서 cost는 ×1.1 한다.
- 보관 한도: `SHOPPINGKEYWORD_DETAIL` 180일, `SHOPPINGKEYWORD_CONVERSION_DETAIL` 45일, `AD_CONVERSION` 365일. 한도 밖 날짜는 요청하지 않는다.
- 비밀값(API 키·서명·`authtoken` 포함 URL)을 로그·cron detail·일지·Slack에 쓰지 않는다. 오류 문구는 `maskSecrets` 후 500자로 자른다.
- 날짜는 KST 기준이다. 코드 안에서는 `YYYY-MM-DD` 문자열로 다루고 DB 경계에서만 `new Date(`${ymd}T00:00:00Z`)`로 바꾼다(`@db.Date`).
- 주석·커밋 설명·문서는 한국어, 식별자는 영어. `any` 금지. 커밋은 `✨ feat(naver-ads): …` 형식.
- 새 의존성을 추가하지 않는다.

## Review Focus

1. **보고서 형식이 바뀜**(열 수가 다르거나 숫자 칸에 숫자가 아님) → 틀린 수치를 조용히 넣지 않고 그 항목을 `FAILED`로 남긴다. (Task 4 `열 수가 다르면 ReportFormatError`, Task 8 `형식 오류는 FAILED이고 기존 행을 건드리지 않는다`)
2. **데이터가 있던 날이 재수집에서 NONE** → 일시 오류일 수 있으므로 기존 행을 지우지 않고 경고만 남긴다. 중간에 FAILED가 끼어도 같다. (Task 8 `OK였던 날의 재수집이 NONE이면 행을 보존한다`, `OK→FAILED→NONE 순서에서도 행을 보존한다`)
3. **실행 시간 초과·응답 없는 호출** → 모든 네이버 호출이 마감시각에 맞춘 제한 시간을 갖고, 마감이 가까우면 새 항목을 시작하지 않는다. 만들던 보고서는 작업 번호를 남겨 다음 실행이 이어받는다. (Task 8 `마감이 가까우면 남은 항목을 시작하지 않는다`, `응답 없는 호출도 마감 안에 끝난다`, `60초 안에 안 만들어진 보고서는 다음 실행이 같은 작업을 이어받는다`)
4. **한 계정만 실패·지연**(자격증명 오류·429 지속) → 계정을 번갈아 처리하고 같은 실행에서 2번 실패한 계정은 그 실행에서 뺀다. (Task 8 `실패하는 계정이 다른 계정을 굶기지 않는다`)
5. **KST 날짜 경계** — cron은 UTC 19~21시(KST 다음날 04~06시)에 돈다. 「어제」가 UTC 날짜로 계산되면 하루 밀린다. (Task 5 `UTC 19시 실행의 어제는 KST 기준이다`)

## 코드에서 확인한 사실 (다시 조사하지 말 것)

- **접근 경로**: 의식주의 Space가 `inquiry`를 쓰는 경로는 어드민 「구독 현황 → 시범 업무」(`POST /api/admin/subscriptions/pilot-decks` → `src/lib/spaces/enable-pilot-deck.ts`)다. `BillingDeckProduct`가 `isActive`이고 `released=false`면 `DeckInstance`만 만든다(FREE_BETA면 `SpaceDeckAccess` 없음). `naver-ads`도 같은 경로로 켠다(배포 후 운영 절차 참조) — 코드 변경 불필요.
- **파기 위험 없음**: `src/lib/billing/data-purge.ts`의 후보는 `SpaceDeckAccess.trialEndsAt != null && exemptFlag=false && pricingMode='SUBSCRIPTION'`인 행뿐이고, `PURGERS` 등록부에 `recruiting`만 있어 그 외 업무는 `judge`가 `no_purger`로 건너뛴다(`data-purge-core.ts:54`). 시범으로 켠 FREE_BETA deck은 후보 자체가 안 된다. → 추가 작업 없음. 단, 나중에 `naver-ads`를 유료 공개하면서 purger를 추가할 때 수집 테이블 포함 여부를 따로 결정해야 한다.
- **DeckInstance를 켜면 카드가 `/d/naver-ads`로 연결**된다(`getDeckHref`). P1a에 화면은 없지만 404를 막으려고 안내 문구만 있는 자리 표시 페이지를 둔다(Task 1).
- `DeckVariant`에 값을 추가하면 `MarketingDeckSlug`(`src/lib/marketing/types.ts`)에서 빼야 `DECK_LANDINGS` 타입이 깨지지 않는다(`inquiry` 전례).
- 보고서 생성·폴링·다운로드는 `src/lib/agent/tools/naver-ads-tools.ts`의 `getStatReport.execute` 안에 인라인으로 있다. 수집기가 같이 쓰도록 `naver-searchad.ts`로 옮긴다(Task 3).
- `naverRequest`는 오류 본문의 코드를 버린다 → 10004 판별을 위해 `NaverApiError`에 `status`·`code`를 싣는다(Task 3).
- cron 패턴: `withCronRun(path, handler, 'cron-secret', isOk)` + 라우트의 `export const maxDuration`(예: `app/api/cron/credential-health/route.ts`) + `vercel.json` `crons`.
- 단위 테스트 패턴: 파일 맨 위 `/** @jest-environment node */`, `jest.mock('@/lib/prisma', …)`(예: `src/lib/agent/integrations/__tests__/naver-searchad.test.ts`). 실제 DB를 쓰는 e2e 테스트는 만들지 않는다.

## 실측 결과 (관리 세션, 2026-12-31, 조회 전용 MCP)

| # | 확인한 것 | 결과 | 쓰는 곳 |
|---|---|---|---|
| M1 | 데이터 없는 날 오류 본문에 `code: 10004`가 숫자로 오는지 | **MCP로 확인 불가**(도구가 문구만 돌려줌). 400 + `code === 10004`와 status `NONE` 둘 다 처리한다. 배포 후 첫 실행의 일지로 확인(캠페인 정지 중이면 전부 `NONE`이어야 한다. `FAILED`면 `isNaverNoData` 조건을 고친다) | Task 3 `isNaverNoData` |
| M2 | `/stats` 응답 모양 | **확인.** 여러 id 합계: `{ data: [{ id, clkCnt, salesAmt, … }] }`. 단일 id 일별: `{ summary: { dateStart, dateEnd }, data: [{ dateStart, dateEnd, clkCnt, salesAmt, ccnt, … }] }`. 92일은 MCP 도구 자체 한도(그대로 92일씩 자른다) | Task 5 `parseStatsTotals`·`parseStatsDaily` |
| M3 | `SHOPPINGKEYWORD_DETAIL` 열 의미 | **확인.** 11 imp(950 vs `/stats` 960 — 소폭 차이라 노출은 대조하지 않는다), 12 clk(일치), 13 cost(24,270 vs 24,269 — 허용 오차 안), 14 rankSum(÷imp = avgRnk), 15 viewCnt(0). 7·8·9는 시간·지역·매체 | Task 4 열 지도 |
| M4 | `/ncc/adgroups` 채널 필드 | **가정과 다름.** `pcChannelKey`는 표시용 문자열이다: `"크림드 kreamd (https://smartstore.naver.com/kreamd)"`, `"에이엠엘 aml (https://smartstore.naver.com/ameaning)"`. `pcChannelId`·`mobileChannelId`는 `bsn-…` | Task 6 `brandKeyFromChannel` |
| M5 | (재개 후) 전날 보고서가 KST 몇 시부터 나오는지 | **미확인**(캠페인 정지 중). 04시에 없을 수 있다고 보고 성과도 2일 재수집 | Task 5 `REFETCH_DAYS` |

`/ncc/ads`(소재)는 MCP 도구가 없어 사전 실측이 안 된다. 그래서 소재는 응답 원문(`raw`)을 함께 저장하고, 첫 동기화 때 cron detail에 필드 이름 목록(`sampleAdKeys`, 값 없음)을 남겨 P1b에서 상품번호 필드를 확정한다.

## File Structure

| 파일 | 책임 |
|---|---|
| `src/lib/deck-routes.ts`, `src/lib/deck-meta.ts`, `src/lib/marketing/types.ts`, `src/lib/billing/catalog-defaults.ts`, `prisma/seed.ts` (수정) | deck 등록 |
| `app/d/naver-ads/layout.tsx`, `app/d/naver-ads/page.tsx` (생성) | 접근 가드 + 「수집 중」 자리 표시 |
| `prisma/schema.prisma` (수정), `prisma/migrations/*_naver_ads_collection/`, `prisma/migrations/*_seed_naver_ads_deckapp/` (생성) | 테이블 5개(RLS 켬)·enum 3개, DeckApp·상품 등록 |
| `src/lib/agent/integrations/naver-searchad.ts`, `src/lib/agent/tools/naver-ads-tools.ts` (수정) | 보고서 호출 공용화, 오류 코드 |
| `src/lib/naver-ads/report-rows.ts` (생성) | TSV 행 → 집계 행(순수) |
| `src/lib/naver-ads/plan.ts` (생성) | 날짜·수집 대상·활동일·대조·점검 판정·호출 제한 시간(순수) |
| `src/lib/naver-ads/entities.ts` (생성) | 캠페인·광고그룹·소재 메타데이터 동기화 |
| `src/lib/naver-ads/collect.ts` (생성) | 보고서 받기(이어받기)·교체 적재·일지·`/stats` 대조·실행 루프 |
| `src/lib/naver-ads/backfill.ts` (생성) | 백필이 끝나지 않은 계정의 활동일을 찾아 일지에 PENDING 넣기 |
| `app/api/cron/naver-ads-collect/route.ts`, `app/api/cron/naver-ads-health/route.ts` (생성), `vercel.json` (수정) | 진입점 |
| `src/lib/naver-ads/__tests__/*.test.ts`, `app/api/**/__tests__/*.test.ts` | 단위 테스트 |

---

### Task 1: deck 등록 + 자리 표시 페이지

**Files:**
- Modify: `src/lib/deck-routes.ts`(파일 끝), `src/lib/deck-meta.ts`, `src/lib/marketing/types.ts:4`, `src/lib/billing/catalog-defaults.ts`, `prisma/seed.ts:19-33`
- Create: `app/d/naver-ads/layout.tsx`, `app/d/naver-ads/page.tsx`
- Test: `src/lib/__tests__/deck-meta.test.ts`(기존 파일에 추가)

**Interfaces:**
- Produces: `NAVER_ADS_DECK_ID = 'naver-ads'`, `NAVER_ADS_BASE_PATH = '/d/naver-ads'` (`@/lib/deck-routes`); `DeckVariant`에 `'naver-ads'`.

- [ ] **Step 1: 실패하는 테스트 추가** (`src/lib/__tests__/deck-meta.test.ts`)

```ts
import { DECK_CATALOG_DEFAULTS } from '../billing/catalog-defaults'
import { DECK_PRICING_ROWS } from '../marketing/pricing-data'

it('naver-ads: 메타·경로가 등록되고 준비중이며 가격표에는 없다', () => {
  expect(getDeckMeta('naver-ads')?.name).toBe('네이버 광고 관리')
  expect(getDeckHref('naver-ads')).toBe('/d/naver-ads')
  expect(DECK_CATALOG_DEFAULTS.find((d) => d.id === 'naver-ads')).toEqual({
    id: 'naver-ads',
    name: '네이버 광고 관리',
    monthlyPrice: 30000,
    released: false,
  })
  expect(DECK_PRICING_ROWS.some((r) => (r.slug as string) === 'naver-ads')).toBe(false)
})
```

- [ ] **Step 2: 실패 확인** — `npx jest src/lib/__tests__/deck-meta.test.ts` → FAIL(`getDeckMeta('naver-ads')`가 null).

- [ ] **Step 3: 등록**
  - `deck-routes.ts`: `// ─── Naver Ads ───` 블록에 `NAVER_ADS_DECK_ID`, `NAVER_ADS_BASE_PATH` 추가.
  - `deck-meta.ts`: `DeckVariant`에 `'naver-ads'`. `DECK_META['naver-ads'] = { name: '네이버 광고 관리', href: NAVER_ADS_BASE_PATH, icon: Megaphone, gradient: 'from-lime-500 to-green-700', description: '네이버 쇼핑검색 광고의 검색어별 성과와 구매 전환을 매일 쌓아 구매 기준 ROAS로 봅니다.' }`. `DECK_ENTRY`는 건드리지 않는다(기본 `/d/<id>`).
  - `marketing/types.ts`: `Exclude<DeckVariant, 'workdeck' | 'inquiry' | 'naver-ads'>`, 주석에 naver-ads 추가.
  - `catalog-defaults.ts`: 배열 끝에 `{ id: 'naver-ads', name: '네이버 광고 관리', monthlyPrice: 30000, released: false }`(쿠팡 광고 관리와 같은 예정가).
  - `prisma/seed.ts` `deckApps`: `{ id: 'naver-ads', name: '네이버 광고 관리', isActive: true }`.

- [ ] **Step 4: 자리 표시 페이지** — `layout.tsx`는 `app/d/inquiry/layout.tsx`와 같은 구조로 `requireDeckAccess(NAVER_ADS_DECK_ID)` + `<DeckShell variant="naver-ads" dataDeck="naver-ads" …>`. `page.tsx`는 서버 컴포넌트로 제목 「네이버 광고 관리」와 문구 「광고 데이터를 매일 수집하고 있습니다. 화면은 준비 중입니다.」만 보여 준다(사이드바 메뉴·데이터 조회 없음. 화면 구성은 P1b에서 ui-plan 합의 후).

- [ ] **Step 5: 통과 확인** — `npx jest src/lib/__tests__/deck-meta.test.ts src/lib/billing` → PASS, `npm run typecheck` → 오류 0.

- [ ] **Step 6: Commit** — `✨ feat(naver-ads): deck 등록(준비중)과 자리 표시 페이지`

---

### Task 2: Prisma 모델 + 마이그레이션

**Files:**
- Modify: `prisma/schema.prisma`(`Space` 모델에 역참조 5줄, 파일 끝에 블록 추가)
- Create: `prisma/migrations/<ts>_naver_ads_collection/migration.sql`, `prisma/migrations/<ts>_seed_naver_ads_deckapp/migration.sql`

**Interfaces:**
- Produces: Prisma 모델 `naverAdSearchTermDaily`, `naverAdConversionDaily`, `naverAdCollectionLog`, `naverAdEntity`, `naverAdAccountState`; enum `NaverAdReportType`, `NaverAdCollectStatus`, `NaverAdEntityType`.

- [ ] **Step 1: 스키마 추가** — 아래 그대로. `Space`에는 `naverAdSearchTermDaily NaverAdSearchTermDaily[]` 등 역참조 5개를 「// 네이버 광고 관리 (naver-ads)」 주석 아래 넣는다.

```prisma
// ─── 네이버 광고 관리 (naver-ads) ─────────────────────────────────────────────
enum NaverAdReportType {
  SHOPPINGKEYWORD_DETAIL
  SHOPPINGKEYWORD_CONVERSION_DETAIL
  AD_CONVERSION
}

enum NaverAdCollectStatus {
  PENDING // 아직 안 받음(백필 대기 · 보고서 만드는 중)
  OK
  NONE // 네이버에 그 날 보고서 없음 — 실적 0 과 다르다
  FAILED
}

enum NaverAdEntityType {
  CAMPAIGN
  ADGROUP
  AD
}

// 검색어 일별 성과 — SHOPPINGKEYWORD_DETAIL 을 시간·지역·매체 구분 없이 합친 행
model NaverAdSearchTermDaily {
  id          String   @id @default(cuid())
  spaceId     String
  customerId  String
  date        DateTime @db.Date // KST
  campaignId  String
  adgroupId   String
  adId        String
  searchTerm  String
  device      String // "M" | "P"
  impressions Int
  clicks      Int
  cost        Int // 원, VAT 포함
  rankSum     Int // 노출순위 합 — 평균순위 = rankSum / impressions

  space Space @relation(fields: [spaceId], references: [id], onDelete: Cascade)

  @@unique([spaceId, customerId, date, campaignId, adgroupId, adId, searchTerm, device])
  @@index([spaceId, date])
}

// 전환 일별 — reportType 으로 단위가 갈린다. 두 단위를 합산하면 이중 집계다.
//  SHOPPINGKEYWORD_CONVERSION_DETAIL = 검색어 단위(45일 보관), AD_CONVERSION = 소재 단위(searchTerm "", 365일 보관)
model NaverAdConversionDaily {
  id         String            @id @default(cuid())
  spaceId    String
  customerId String
  reportType NaverAdReportType
  date       DateTime          @db.Date // KST, 전환일
  campaignId String
  adgroupId  String
  adId       String
  searchTerm String
  device     String
  convMethod Int // 1 직접 · 2 간접
  convType   String // purchase · add_to_cart …
  convCount  Int
  convAmount Int // 원

  space Space @relation(fields: [spaceId], references: [id], onDelete: Cascade)

  @@unique([spaceId, customerId, reportType, date, campaignId, adgroupId, adId, searchTerm, device, convMethod, convType])
  @@index([spaceId, date])
}

// 수집 일지 — 계정 × 날짜 × 보고서. 화면은 이것으로 「없음」과 「0」을 구분한다.
model NaverAdCollectionLog {
  id         String               @id @default(cuid())
  spaceId    String
  customerId String
  date       DateTime             @db.Date
  reportType NaverAdReportType
  status     NaverAdCollectStatus
  rowCount   Int                  @default(0) // 받은 보고서 원본 행 수
  error      String? // FAILED 사유(마스킹, 500자)
  warning    String? // /stats 대조 차이 등
  fetchedAt  DateTime? // 마지막 시도
  lastOkAt   DateTime? // 마지막으로 OK·NONE 이 된 시각
  // 60초 안에 안 만들어진 보고서 작업 번호 — 다음 실행이 같은 작업을 이어받는다. 끝나면(OK·NONE·FAILED) 비운다.
  // downloadUrl 은 authtoken 이 들어 있어 저장하지 않는다.
  reportJobId String?

  space Space @relation(fields: [spaceId], references: [id], onDelete: Cascade)

  @@unique([spaceId, customerId, date, reportType])
  @@index([spaceId, status])
}

// 캠페인·광고그룹·소재 메타데이터(매일 갱신). 브랜드는 계정이 아니라 광고그룹 채널로 판정한다.
model NaverAdEntity {
  id           String            @id @default(cuid())
  spaceId      String
  customerId   String
  type         NaverAdEntityType
  entityId     String // cmp-… · grp-… · nad-…
  parentId     String?
  name         String
  campaignType String? // CAMPAIGN 만: SHOPPING · WEB_SITE …
  status       String?
  bidAmt       Int?
  channelKey   String? // ADGROUP 만: pcChannelKey 원문. 예 "에이엠엘 aml (https://smartstore.naver.com/ameaning)"
  brandKey     String? // channelKey 안 URL 의 마지막 경로 조각(소문자). 예 ameaning
  productRef   String? // AD 만: 스마트스토어 상품번호(필드 미확정 — raw 참조)
  raw          Json
  syncedAt     DateTime

  space Space @relation(fields: [spaceId], references: [id], onDelete: Cascade)

  @@unique([spaceId, entityId])
  @@index([spaceId, customerId, type])
}

// 계정별 진행 상태 — 「끝까지 성공했을 때만」 시각을 적는다(부분 성공을 완료로 보지 않는다).
model NaverAdAccountState {
  id             String    @id @default(cuid())
  spaceId        String
  customerId     String
  entitySyncedAt DateTime? // 캠페인·광고그룹·소재 동기화가 전부 성공한 마지막 시각
  backfillStartedAt     DateTime? // 첫 백필 시도 시각(한 번 적고 바꾸지 않는다) — 「이틀째 안 끝남」 알림 기준
  backfillCampaignsDone String[]  @default([]) // 활동일 등록을 마친 캠페인 id — 다음 실행은 나머지만 한다
  backfillDoneAt        DateTime? // 캠페인 목록 전부가 위 배열에 들어간 시각. null 이면 수집 실행마다 이어서 한다

  space Space @relation(fields: [spaceId], references: [id], onDelete: Cascade)

  @@unique([spaceId, customerId])
}
```

- [ ] **Step 2: 마이그레이션 생성 + RLS** — `npx prisma migrate dev --create-only --name naver_ads_collection`. 생성된 `migration.sql` 끝에 테이블 5개 각각 `ALTER TABLE "<테이블>" ENABLE ROW LEVEL SECURITY;`를 붙인다(`NaverAdSearchTermDaily`, `NaverAdConversionDaily`, `NaverAdCollectionLog`, `NaverAdEntity`, `NaverAdAccountState`). 정책(POLICY)·GRANT는 넣지 않는다 — 서버(Prisma)만 읽고 쓴다. `DROP`이 0건인지 확인: `grep -icE "^DROP|DROP TABLE|DROP COLUMN|DROP TYPE" prisma/migrations/*_naver_ads_collection/migration.sql` → `0`. 그다음 `npx prisma migrate dev`로 적용. (DROP이 1건 이상이거나 P3006이면 멈추고 관리 세션에 보고.)

- [ ] **Step 3: DeckApp·상품 등록 마이그레이션** — `npx prisma migrate dev --create-only --name seed_naver_ads_deckapp` 후 `prisma/migrations/20261130110000_seed_inquiry_deckapp/migration.sql`과 같은 SQL을 id `'naver-ads'`, 이름 `'네이버 광고 관리'`, 설명 `'네이버 쇼핑검색 검색어 성과·구매 전환 수집'`, `'FREE_BETA'`, `30000`, `released=false`로 쓴다(`BillingDeckProduct`는 `ON CONFLICT DO NOTHING`). 그다음 `npx prisma migrate dev`로 적용.

- [ ] **Step 4: 확인** — `npx jest src/lib/__tests__/migration-rls-lint.test.ts` → PASS(새 테이블 5개 모두 RLS 켬, GRANT·DISABLE 없음). `npm run typecheck` → 오류 0. `git status`에 마이그레이션 폴더 2개가 보인다.

- [ ] **Step 5: Commit** — `✨ feat(naver-ads): 수집 테이블과 DeckApp 등록 마이그레이션`

---

### Task 3: 보고서 호출 공용화 + 오류 코드

**Files:**
- Modify: `src/lib/agent/integrations/naver-searchad.ts`, `src/lib/agent/tools/naver-ads-tools.ts:207-287`
- Test: `src/lib/agent/integrations/__tests__/naver-searchad.test.ts`(기존 파일에 추가)

**Interfaces:**
- Produces (`@/lib/agent/integrations/naver-searchad`):

```ts
export class NaverApiError extends ToolUserError {
  status?: number
  code?: number
  retryable: boolean // 기본 false. 다시 하면 될 수 있는 오류에만 true 를 명시한다
  constructor(message: string, info?: { status?: number; code?: number; retryable?: boolean })
}
/** 데이터 없는 날 — 400 이면서 code 10004 */
export function isNaverNoData(err: unknown): boolean
/** err instanceof NaverApiError && err.retryable === true. 「status 가 없다」로 추정하지 않는다 */
export function isNaverTransient(err: unknown): boolean
export type NaverReportJob = { reportJobId: number; status: string; downloadUrl?: string; reportTp?: string }
export const REPORT_PENDING: ReadonlySet<string> // REGIST · RUNNING · WAITING · AGGREGATING
/** statDate 는 YYYY-MM-DD */
export function createStatReport(secret: NaverSecret, customerId: string, reportTp: string, statDate: string, timeoutMs?: number): Promise<NaverReportJob>
export function getStatReportJob(secret: NaverSecret, customerId: string, reportJobId: string | number, timeoutMs?: number): Promise<NaverReportJob>
export function downloadStatReport(secret: NaverSecret, customerId: string, downloadUrl: string, timeoutMs?: number): Promise<string[][]>
```

- [ ] **Step 1: 실패하는 테스트 추가**

```ts
describe('보고서 공용 함수', () => {
  it('400 + code 10004 는 데이터 없음으로 판별된다', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ code: 10004, title: '지표가 확인되지 않습니다.' }), { status: 400 })
    )
    const err = await createStatReport(SECRET, '4409937', 'AD_CONVERSION', '2026-12-30').catch((e) => e)
    expect(err).toBeInstanceOf(NaverApiError)
    expect(err.status).toBe(400)
    expect(err.code).toBe(10004)
    expect(isNaverNoData(err)).toBe(true)
  })
  it('다른 400 과 500 은 데이터 없음이 아니다', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ code: 11001 }), { status: 400 }))
    expect(isNaverNoData(await createStatReport(SECRET, '1', 'AD', '2026-12-30').catch((e) => e))).toBe(false)
    expect(isNaverNoData(new Error('x'))).toBe(false)
  })
  it('createStatReport 는 statDt 를 YYYYMMDD 로 보낸다', async () => {
    fetchMock.mockResolvedValue(ok({ reportJobId: 7, status: 'REGIST' }))
    await createStatReport(SECRET, '4409937', 'SHOPPINGKEYWORD_DETAIL', '2026-11-15')
    expect(JSON.parse(call().init.body as string)).toEqual({ reportTp: 'SHOPPINGKEYWORD_DETAIL', statDt: '20261115' })
  })
  it('200 응답의 본문을 읽다 끊기면 빈 응답이 아니라 오류다', async () => {
    const broken = () => new Response(new ReadableStream({ start: (c) => c.error(new Error('reset')) }), { status: 200 })
    fetchMock.mockImplementation(async () => broken())
    const err = await downloadStatReport(SECRET, '1', 'https://api.searchad.naver.com/report-download?authtoken=t').catch((e) => e)
    expect(err).toBeInstanceOf(NaverApiError)
    expect(isNaverTransient(err)).toBe(true)
  })
  it('다운로드: 빈 본문만 0행이고, TSV 가 아닌 응답(JSON)은 오류다', async () => {
    fetchMock.mockResolvedValue(ok(''))
    expect(await downloadStatReport(SECRET, '1', 'https://api.searchad.naver.com/report-download')).toEqual([])
    fetchMock.mockResolvedValue(ok({ unexpected: true }))
    await expect(downloadStatReport(SECRET, '1', 'https://api.searchad.naver.com/report-download')).rejects.toBeInstanceOf(NaverApiError)
  })
  // 실제 오류가 만들어지는 경로로 확인한다(직접 만든 NaverApiError 로 단언하지 않는다)
  const jobErr = () => getStatReportJob(SECRET, '1', 77).catch((e) => e)
  const dl = (url = 'https://api.searchad.naver.com/report-download') => downloadStatReport(SECRET, '1', url).catch((e) => e)
  it('다시 하면 되는 오류: 429 소진·500·시간 초과·연결 실패·본문 끊김', async () => {
    fetchMock.mockImplementation(async () => new Response('{}', { status: 429 })) // 재시도 대기는 기존 429 테스트와 같은 방식으로 넘긴다
    expect(isNaverTransient(await jobErr())).toBe(true)
    fetchMock.mockImplementation(async () => new Response('{}', { status: 500 }))
    expect(isNaverTransient(await jobErr())).toBe(true)
    fetchMock.mockRejectedValue(Object.assign(new Error('t'), { name: 'TimeoutError' }))
    expect(isNaverTransient(await jobErr())).toBe(true)
    fetchMock.mockRejectedValue(new TypeError('fetch failed'))
    expect(isNaverTransient(await jobErr())).toBe(true)
  })
  it('다시 해도 같은 오류: 10MB 초과·허용 안 된 주소·TSV 아님·404', async () => {
    fetchMock.mockResolvedValue(new Response('x', { status: 200, headers: { 'content-length': String(11 * 1024 * 1024) } }))
    expect(isNaverTransient(await dl())).toBe(false)
    expect(isNaverTransient(await dl('https://evil.example/x'))).toBe(false)
    fetchMock.mockResolvedValue(ok({ unexpected: true }))
    expect(isNaverTransient(await dl())).toBe(false)
    fetchMock.mockResolvedValue(new Response('{}', { status: 404 }))
    expect(isNaverTransient(await jobErr())).toBe(false)
    expect(isNaverTransient(new Error('x'))).toBe(false)
  })
  it('downloadStatReport 는 네이버가 아닌 주소를 거부하고 TSV 를 행으로 돌려준다', async () => {
    await expect(downloadStatReport(SECRET, '1', 'https://evil.example/x')).rejects.toThrow('허용하지 않는')
    fetchMock.mockResolvedValue(ok('a\tb\n\nc\td\n'))
    expect(await downloadStatReport(SECRET, '1', 'https://api.searchad.naver.com/report-download?authtoken=t')).toEqual([['a', 'b'], ['c', 'd']])
  })
})
```

- [ ] **Step 2: 실패 확인** — `npx jest src/lib/agent/integrations/__tests__/naver-searchad.test.ts` → FAIL(export 없음).

- [ ] **Step 3: 구현**
  - `naverRequest`의 `!res.ok` 분기: 본문 JSON의 `code`가 숫자면 `new NaverApiError(msg, { status: res.status, code })`, 아니면 `{ status: res.status }`.
  - `naverRequest`의 본문 읽기(`res.text().catch(() => '')`): **`res.ok`인데 읽기가 실패하면** `NaverApiError('네이버 검색광고 응답 본문을 읽지 못했습니다', { retryable: true })`를 던진다. 지금은 `''`로 삼켜 `null`을 돌려주므로 끊긴 다운로드가 「0행」으로 보인다. `!res.ok`일 때의 읽기 실패는 지금처럼 상태 코드 오류로 둔다.
  - `retryable: true`를 붙이는 곳은 `naverRequest` 안 **네 군데뿐**이다: ① `fetch` reject(시간 초과·연결 실패) ② 재시도를 다 쓴 429 ③ status ≥ 500 ④ 위 본문 읽기 실패. 10MB 초과, `assertDownloadUrl` 실패, TSV 아님, 그 밖의 4xx, `asJob` 형식 오류는 기본값(false) 그대로 둔다 — 같은 작업을 다시 받아도 똑같이 실패하므로 작업 번호를 쥐고 있으면 안 된다.
  - `downloadStatReport`: 결과가 `null`(제대로 읽은 빈 본문)이면 `[]`, 문자열이면 `parseTsv`, 그 밖(JSON으로 해석된 값)이면 `NaverApiError('보고서 다운로드 응답이 TSV 가 아닙니다')`.
  - 세 함수는 도구 파일의 `asJob`·`getJob`·생성·다운로드 로직을 그대로 옮긴 것이다. `asJob` 형식 오류는 지금처럼 `ToolUserError('네이버 보고서 응답 형식이 올바르지 않습니다')`. 다운로드는 `GET '/report-download'` + `url: assertDownloadUrl(downloadUrl)` + `parseTsv`.
  - `naver-ads-tools.ts`의 `getStatReport.execute`는 세 함수를 호출하도록 바꾸고(45초 마감 루프·`limit` 자르기는 그대로), 파일 안의 `REPORT_PENDING`·`Job`·`asJob`·`getJob`을 지운다. 도구 동작·설명은 바꾸지 않는다.

- [ ] **Step 4: 통과 확인** — 같은 명령 → 기존 테스트 포함 전부 PASS.

- [ ] **Step 5: Commit** — `♻️ refactor(naver-ads): 보고서 생성·조회·다운로드를 공용 클라이언트로 이동`

---

### Task 4: 보고서 행 집계 (순수)

**Files:**
- Create: `src/lib/naver-ads/report-rows.ts`
- Test: `src/lib/naver-ads/__tests__/report-rows.test.ts`

**Interfaces:**
- Produces:

```ts
export class ReportFormatError extends Error {}
export type PerfRow = { date: string; customerId: string; campaignId: string; adgroupId: string; adId: string; searchTerm: string; device: string; impressions: number; clicks: number; cost: number; rankSum: number }
export type ConvRow = { date: string; customerId: string; campaignId: string; adgroupId: string; adId: string; searchTerm: string; device: string; convMethod: number; convType: string; convCount: number; convAmount: number }
export const VAT_INCLUDED_FROM = '2026-03-30'
/** date < VAT_INCLUDED_FROM 이면 Math.round(cost * 1.1) */
export function adjustCostForVat(cost: number, date: string): number
export function aggregatePerfRows(rows: string[][]): PerfRow[]
export function aggregateConvRows(rows: string[][], reportType: 'SHOPPINGKEYWORD_CONVERSION_DETAIL' | 'AD_CONVERSION'): ConvRow[]
```

열 지도(0부터, `*`는 M3 실측 대상):

| 보고서 | 열 수 | 쓰는 열 | 버리는 열 |
|---|---|---|---|
| `SHOPPINGKEYWORD_DETAIL` | 16 | 0 date, 1 customerId, 2 campaignId, 3 adgroupId, 4 searchTerm, 5 adId, 10 device, 11 imp*, 12 clk*, 13 cost*, 14 rankSum* | 6 bsnChannelId, 7 시간, 8 지역, 9 매체, 15 viewCnt* |
| `SHOPPINGKEYWORD_CONVERSION_DETAIL` | 15 | 0~5 위와 같음, 10 device, 11 convMethod, 12 convType, 13 convCnt, 14 convAmt | 6~9 |
| `AD_CONVERSION` | 13 | 0~3, 5 adId, 8 device, 9 convMethod, 10 convType, 11 convCnt, 12 convAmt. searchTerm은 `''` | 4 keywordId, 6, 7 |

규칙: 집계 키는 출력 타입의 숫자 아닌 칸 전부. 검색어는 다듬지 않는다(trim·소문자화 없음). VAT 보정은 **합친 뒤** 한 번. 열 수가 다르거나, 날짜가 8자리 숫자가 아니거나, 숫자 칸이 유한한 수가 아니면 `ReportFormatError`(행 번호 포함, 행 내용은 넣지 않는다).

- [ ] **Step 1: 실패하는 테스트**

```ts
/** @jest-environment node */
import { adjustCostForVat, aggregateConvRows, aggregatePerfRows, ReportFormatError } from '../report-rows'

const perf = (over: Record<number, string> = {}) => {
  const r = ['20261115', '4409937', 'cmp-1', 'grp-1', '여성팬티추천', 'nad-1', 'bsn-1', '23', '01', '612594', 'M', '1', '0', '0', '1', '0']
  for (const [i, v] of Object.entries(over)) r[Number(i)] = v
  return r
}

describe('aggregatePerfRows', () => {
  it('시간·지역·매체만 다른 행을 하나로 합친다', () => {
    const out = aggregatePerfRows([perf(), perf({ 7: '09', 8: '02', 9: '8753', 11: '3', 12: '1', 13: '1100', 14: '5' })])
    expect(out).toEqual([{ date: '2026-11-15', customerId: '4409937', campaignId: 'cmp-1', adgroupId: 'grp-1', adId: 'nad-1', searchTerm: '여성팬티추천', device: 'M', impressions: 4, clicks: 1, cost: 1100, rankSum: 6 }])
  })
  it('기기·검색어·소재가 다르면 따로 둔다(검색어는 다듬지 않는다)', () => {
    expect(aggregatePerfRows([perf(), perf({ 10: 'P' }), perf({ 4: '여성팬티추천 ' }), perf({ 4: '' }), perf({ 5: 'nad-2' })])).toHaveLength(5)
  })
  it('2026-03-30 이전 비용은 합친 뒤 ×1.1, 당일부터는 그대로', () => {
    expect(aggregatePerfRows([perf({ 0: '20260329', 13: '500' }), perf({ 0: '20260329', 7: '01', 13: '505' })])[0].cost).toBe(1106) // round(1005*1.1)
    expect(aggregatePerfRows([perf({ 0: '20260330', 13: '1000' })])[0].cost).toBe(1000)
    expect(adjustCostForVat(1000, '2026-03-29')).toBe(1100)
  })
  it('열 수가 다르면 ReportFormatError', () => {
    expect(() => aggregatePerfRows([perf().slice(0, 15)])).toThrow(ReportFormatError)
  })
  it('숫자 칸이 숫자가 아니면 ReportFormatError', () => {
    expect(() => aggregatePerfRows([perf({ 13: 'abc' })])).toThrow(ReportFormatError)
  })
  it('빈 입력은 빈 배열', () => expect(aggregatePerfRows([])).toEqual([]))
})

describe('aggregateConvRows', () => {
  const detail = ['20261121', '4409937', 'cmp-1', 'grp-1', '질염팬티', 'nad-1', 'bsn-1', '20', '02', '684926', 'M', '1', 'purchase', '1', '51100']
  const ad = ['20261105', '4409937', 'cmp-1', 'grp-1', '-', 'nad-1', 'bsn-1', '8753', 'M', '1', 'purchase', '1', '54900']
  it('검색어 전환: 시간·지역·매체를 합치고 직접/간접·전환 종류는 나눈다', () => {
    const out = aggregateConvRows([detail, [...detail.slice(0, 7), '21', '01', '8753', ...detail.slice(10)], [...detail.slice(0, 11), '2', 'purchase', '1', '30000'], [...detail.slice(0, 11), '1', 'add_to_cart', '2', '0']], 'SHOPPINGKEYWORD_CONVERSION_DETAIL')
    expect(out).toHaveLength(3)
    expect(out.find((r) => r.convMethod === 1 && r.convType === 'purchase')).toMatchObject({ date: '2026-11-21', searchTerm: '질염팬티', device: 'M', convCount: 2, convAmount: 102200 })
  })
  it('소재 전환: 검색어는 빈 문자열', () => {
    expect(aggregateConvRows([ad], 'AD_CONVERSION')).toEqual([{ date: '2026-11-05', customerId: '4409937', campaignId: 'cmp-1', adgroupId: 'grp-1', adId: 'nad-1', searchTerm: '', device: 'M', convMethod: 1, convType: 'purchase', convCount: 1, convAmount: 54900 }])
  })
  it('보고서 종류와 열 수가 안 맞으면 ReportFormatError', () => {
    expect(() => aggregateConvRows([ad], 'SHOPPINGKEYWORD_CONVERSION_DETAIL')).toThrow(ReportFormatError)
  })
})
```

- [ ] **Step 2: 실패 확인** — `npx jest src/lib/naver-ads/__tests__/report-rows.test.ts` → FAIL(모듈 없음).
- [ ] **Step 3: 구현** — 위 열 지도·규칙대로. `Map<string, Row>`에 키를 `\t`로 이어 합친다.
- [ ] **Step 4: 통과 확인** — 같은 명령 → PASS.
- [ ] **Step 5: Commit** — `✨ feat(naver-ads): 보고서 행 집계와 VAT 보정`

---

### Task 5: 수집 계획·대조·점검 판정 (순수)

**Files:**
- Create: `src/lib/naver-ads/plan.ts`
- Test: `src/lib/naver-ads/__tests__/plan.test.ts`

**Interfaces:**
- Produces:

```ts
export type ReportType = 'SHOPPINGKEYWORD_DETAIL' | 'SHOPPINGKEYWORD_CONVERSION_DETAIL' | 'AD_CONVERSION'
export type CollectStatus = 'PENDING' | 'OK' | 'NONE' | 'FAILED'
export const REPORT_TYPES: ReportType[] // 위 순서
export const RETENTION_DAYS: Record<ReportType, number> // 180 · 45 · 365
// 매일 다시 받는 일수(어제 포함). 성과 2일은 전날 보고서가 새벽에 아직 없을 때를 대비한 값(재개 후 M5 확인해 조정).
export const REFETCH_DAYS: Record<ReportType, number> // 2 · 7 · 7
export const HEAL_DAYS = 7 // 이 안의 누락·FAILED 는 매 실행 다시 시도

export function kstToday(now: Date): string // YYYY-MM-DD
export function addDays(ymd: string, n: number): string
export function ymdToDate(ymd: string): Date // `${ymd}T00:00:00Z`
/** kstToday - date <= RETENTION_DAYS[type] */
export function withinRetention(now: Date, date: string, type: ReportType): boolean

export type LogState = { customerId: string; date: string; reportType: ReportType; status: CollectStatus; fetchedAt: Date | null }
export type DueItem = { customerId: string; date: string; reportType: ReportType }
export function dueItems(now: Date, customerIds: string[], logs: LogState[]): DueItem[]

export type DailyStat = { date: string; salesAmt: number; ccnt: number }
/** 비용>0 또는 전환>0 인 날, 중복 없이 오름차순 */
export function activityDays(stats: DailyStat[]): string[]
/** 활동일 × 보고서 종류 중 [from, to] 안이고 보관 한도 안인 것 */
export function backfillItems(now: Date, customerId: string, days: string[], from: string, to: string): DueItem[]

export type CampaignTotals = { campaignId: string; clicks: number; cost: number; purchaseCount: number; purchaseAmount: number }
export function parseStatsTotals(json: unknown): CampaignTotals[] // M2 ①
export function parseStatsDaily(json: unknown): DailyStat[] // M2 ②
export function reconcileWarnings(stats: CampaignTotals[], stored: CampaignTotals[], check: 'perf' | 'purchase'): string[]

export const EXPIRING_DAYS = 7
export type HealthAlert = { customerId: string; reportType: ReportType; kind: 'MISSING' | 'FAILED_2D' | 'EXPIRING'; count?: number }
export function evaluateHealth(now: Date, customerIds: string[], logs: LogState[]): HealthAlert[]

/** 네이버 호출 1건의 제한 시간 = clamp(남은 시간 − 10초, 1초, 20초) */
export function callTimeoutMs(deadlineMs: number, nowMs?: number): number
/** 여러 대기열에서 하나씩 번갈아 꺼낸다: [[a1,a2,a3],[b1]] → [a1,b1,a2,a3] */
export function interleave<T>(queues: T[][]): T[]
```

`dueItems` 규칙 — `D = addDays(kstToday(now), -1)`, `todayStart` = KST 오늘 0시:
1. **창 안**: 계정 × 종류 × 날짜(`D-(HEAL_DAYS-1)` ~ `D`)마다, 일지가 없거나 / `FAILED`·`PENDING`이거나 / (날짜가 `D-(REFETCH_DAYS[type]-1)` 이후이고 `fetchedAt < todayStart`)이면 대상. 정렬: 날짜 내림차순 → `REPORT_TYPES` 순 → `customerIds` 순.
2. **백필**: 창 밖 일지 중 `withinRetention`이고, `PENDING`이거나 (`FAILED`이고 `fetchedAt`이 없거나 `< todayStart` — 하루 한 번만 다시 시도)인 것. 정렬: 종류 우선순위 `SHOPPINGKEYWORD_CONVERSION_DETAIL` → `SHOPPINGKEYWORD_DETAIL` → `AD_CONVERSION`(보관이 짧은 것부터), 날짜 오름차순.
3. 결과 = 1 뒤에 2. `customerIds`에 없는 계정의 일지는 무시.

`reconcileWarnings` 규칙 — `stats`의 캠페인마다 `stored`(없으면 전부 0)와 비교. `'perf'`: 클릭이 다르면, 비용 차이가 `max(10, stats.cost * 0.01)`보다 크면 경고. `'purchase'`: 구매 건수·금액이 다르면 경고. 문구: `"cmp-1 비용 /stats 12000 ≠ 적재 11000"`(클릭·구매건수·구매금액도 같은 형식).

`evaluateHealth` 규칙 — 계정 × 종류마다: `D` 일지가 없거나 `PENDING`이면 `MISSING`, `D`와 `D-1`이 모두 `FAILED`면 `FAILED_2D`. 그리고 날짜와 무관하게 `PENDING`·`FAILED` 일지 중 보관 종료까지 남은 날(`RETENTION_DAYS[type] − (kstToday − date)`)이 0~`EXPIRING_DAYS`인 것이 있으면 `EXPIRING`(`count` = 그런 일지 수). 순서: 계정 → 종류 → `MISSING`·`FAILED_2D`·`EXPIRING`.

`parseStats*`는 모양이 다르면 throw. 숫자 칸이 없으면 0.

- [ ] **Step 1: 실패하는 테스트** (`NOW = new Date('2026-12-31T19:00:00Z')` = KST 2027-01-01 04:00 → 오늘 `2027-01-01`, D `2026-12-31`)

```ts
/** @jest-environment node */
const NOW = new Date('2026-12-31T19:00:00Z')
const log = (date: string, reportType: ReportType, status: CollectStatus, fetchedAt: string | null = null, customerId = 'c1'): LogState =>
  ({ customerId, date, reportType, status, fetchedAt: fetchedAt ? new Date(fetchedAt) : null })

it('UTC 19시 실행의 어제는 KST 기준이다', () => {
  expect(kstToday(NOW)).toBe('2027-01-01')
  expect(dueItems(NOW, ['c1'], [])[0]).toEqual({ customerId: 'c1', date: '2026-12-31', reportType: 'SHOPPINGKEYWORD_DETAIL' })
})
it('일지가 없으면 최근 7일 × 3종 = 21건', () => expect(dueItems(NOW, ['c1'], [])).toHaveLength(21))
it('오늘 이미 받은 항목은 빠지고, 어제 받은 전환은 7일 치를 다시 받는다', () => {
  const days = Array.from({ length: 7 }, (_, i) => addDays('2026-12-31', -i))
  const today = days.flatMap((d) => REPORT_TYPES.map((t) => log(d, t, 'OK', '2026-12-31T19:05:00Z')))
  expect(dueItems(NOW, ['c1'], today)).toEqual([])
  const yesterday = days.flatMap((d) => REPORT_TYPES.map((t) => log(d, t, 'OK', '2026-12-30T19:05:00Z')))
  const due = dueItems(NOW, ['c1'], yesterday)
  expect(due.filter((i) => i.reportType === 'SHOPPINGKEYWORD_DETAIL').map((i) => i.date)).toEqual(['2026-12-31', '2026-12-30'])
  expect(due.filter((i) => i.reportType === 'AD_CONVERSION')).toHaveLength(7)
  expect(due).toHaveLength(16)
})
it('창 안의 FAILED 는 오늘 시도했어도 다시 대상이고, NONE 은 OK 와 같이 취급한다', () => {
  const base = (s: CollectStatus) => dueItems(NOW, ['c1'], [log('2026-12-27', 'SHOPPINGKEYWORD_DETAIL', s, '2026-12-31T19:05:00Z')])
    .some((i) => i.date === '2026-12-27' && i.reportType === 'SHOPPINGKEYWORD_DETAIL')
  expect(base('FAILED')).toBe(true)
  expect(base('NONE')).toBe(false)
})
it('백필 PENDING 은 창 항목 뒤에, 검색어 전환부터 오래된 날 순으로 온다', () => {
  const due = dueItems(NOW, ['c1'], [log('2026-11-20', 'AD_CONVERSION', 'PENDING'), log('2026-11-25', 'SHOPPINGKEYWORD_CONVERSION_DETAIL', 'PENDING'), log('2026-11-20', 'SHOPPINGKEYWORD_CONVERSION_DETAIL', 'PENDING')])
  expect(due.slice(21)).toEqual([
    { customerId: 'c1', date: '2026-11-20', reportType: 'SHOPPINGKEYWORD_CONVERSION_DETAIL' },
    { customerId: 'c1', date: '2026-11-25', reportType: 'SHOPPINGKEYWORD_CONVERSION_DETAIL' },
    { customerId: 'c1', date: '2026-11-20', reportType: 'AD_CONVERSION' },
  ])
})
it('보관 한도를 넘긴 PENDING 은 요청하지 않는다', () => {
  expect(dueItems(NOW, ['c1'], [log('2026-11-16', 'SHOPPINGKEYWORD_CONVERSION_DETAIL', 'PENDING')])).toHaveLength(21) // 46일 전
  expect(withinRetention(NOW, '2026-11-17', 'SHOPPINGKEYWORD_CONVERSION_DETAIL')).toBe(true) // 45일 전
  expect(withinRetention(NOW, '2026-07-05', 'SHOPPINGKEYWORD_DETAIL')).toBe(true) // 180일 전
  expect(withinRetention(NOW, '2026-07-04', 'SHOPPINGKEYWORD_DETAIL')).toBe(false)
})
it('활동일: 비용이나 전환이 있는 날만, 클릭 0 이어도 전환이 있으면 포함', () => {
  expect(activityDays([{ date: '2026-11-30', salesAmt: 0, ccnt: 1 }, { date: '2026-11-29', salesAmt: 0, ccnt: 0 }, { date: '2026-11-21', salesAmt: 5000, ccnt: 0 }, { date: '2026-11-21', salesAmt: 100, ccnt: 0 }]))
    .toEqual(['2026-11-21', '2026-11-30'])
})
it('백필 대상: 범위·보관 한도 밖은 뺀다', () => {
  const items = backfillItems(NOW, 'c1', ['2026-06-01', '2026-11-10', '2026-11-21'], '2026-01-01', '2026-11-30')
  expect(items.filter((i) => i.date === '2026-06-01').map((i) => i.reportType)).toEqual(['AD_CONVERSION'])
  expect(items.filter((i) => i.date === '2026-11-10').map((i) => i.reportType)).toEqual(['SHOPPINGKEYWORD_DETAIL', 'AD_CONVERSION'])
  expect(items.filter((i) => i.date === '2026-11-21')).toHaveLength(3)
  expect(backfillItems(NOW, 'c1', ['2026-11-21'], '2026-11-22', '2026-11-30')).toEqual([])
})
it('대조: 클릭·구매는 정확히, 비용은 1%·10원까지 허용', () => {
  const s = (o: Partial<CampaignTotals>): CampaignTotals => ({ campaignId: 'cmp-1', clicks: 10, cost: 12000, purchaseCount: 1, purchaseAmount: 51100, ...o })
  expect(reconcileWarnings([s({})], [s({ cost: 11900 })], 'perf')).toEqual([])
  expect(reconcileWarnings([s({})], [s({ cost: 11000 })], 'perf')).toEqual(['cmp-1 비용 /stats 12000 ≠ 적재 11000'])
  expect(reconcileWarnings([s({})], [s({ clicks: 9 })], 'perf')).toHaveLength(1)
  expect(reconcileWarnings([s({})], [s({ purchaseAmount: 0, purchaseCount: 0 })], 'purchase')).toHaveLength(2)
  expect(reconcileWarnings([s({})], [], 'perf')).toHaveLength(2) // 적재가 없는데(NONE) /stats 에는 실적
  expect(reconcileWarnings([s({})], [s({ purchaseAmount: 0 })], 'perf')).toEqual([])
})
it('점검: 어제 일지가 없으면 MISSING, 이틀 연속 FAILED 면 FAILED_2D, 하루 실패는 알리지 않는다', () => {
  const ok = REPORT_TYPES.map((t) => log('2026-12-31', t, 'NONE', '2026-12-31T19:05:00Z'))
  expect(evaluateHealth(NOW, ['c1'], ok)).toEqual([])
  expect(evaluateHealth(NOW, ['c1'], ok.slice(1))).toEqual([{ customerId: 'c1', reportType: 'SHOPPINGKEYWORD_DETAIL', kind: 'MISSING' }])
  const f = (d: string) => log(d, 'AD_CONVERSION', 'FAILED', '2026-12-31T19:05:00Z')
  expect(evaluateHealth(NOW, ['c1'], [...ok.slice(0, 2), f('2026-12-31')])).toEqual([])
  expect(evaluateHealth(NOW, ['c1'], [...ok.slice(0, 2), f('2026-12-31'), f('2026-12-30')])).toEqual([{ customerId: 'c1', reportType: 'AD_CONVERSION', kind: 'FAILED_2D' }])
})
it('/stats 응답 해석', () => {
  expect(parseStatsTotals({ data: [{ id: 'cmp-1', clkCnt: 3, salesAmt: 3300, purchaseCcnt: 1, purchaseConvAmt: 51100 }] }))
    .toEqual([{ campaignId: 'cmp-1', clicks: 3, cost: 3300, purchaseCount: 1, purchaseAmount: 51100 }])
  expect(parseStatsDaily({ summary: { dateStart: '2026-11-30', dateEnd: '2026-11-30' }, data: [{ dateStart: '2026-11-30', dateEnd: '2026-11-30', clkCnt: 0, salesAmt: 0, ccnt: 1 }] })).toEqual([{ date: '2026-11-30', salesAmt: 0, ccnt: 1 }])
  expect(() => parseStatsTotals({ nope: 1 })).toThrow()
})
it('창 밖 FAILED 는 하루 한 번 다시 대상이다', () => {
  const has = (fetchedAt: string) => dueItems(NOW, ['c1'], [log('2026-11-25', 'AD_CONVERSION', 'FAILED', fetchedAt)]).some((i) => i.date === '2026-11-25')
  expect(has('2026-12-30T19:05:00Z')).toBe(true) // 어제 실패
  expect(has('2026-12-31T19:05:00Z')).toBe(false) // 오늘 이미 시도
})
it('점검: 보관 종료 7일 안의 미수집 항목은 EXPIRING', () => {
  const ok = REPORT_TYPES.map((t) => log('2026-12-31', t, 'NONE', '2026-12-31T19:05:00Z'))
  const T = 'SHOPPINGKEYWORD_CONVERSION_DETAIL' as const
  expect(evaluateHealth(NOW, ['c1'], [...ok, log('2026-11-24', T, 'FAILED', '2026-12-31T19:05:00Z'), log('2026-11-23', T, 'PENDING'), log('2026-11-25', T, 'PENDING')]))
    .toEqual([{ customerId: 'c1', reportType: T, kind: 'EXPIRING', count: 2 }]) // 11-25 는 8일 남음
})
it('호출 제한 시간은 남은 시간에 맞춰 줄어든다', () => {
  expect(callTimeoutMs(100_000, 0)).toBe(20_000)
  expect(callTimeoutMs(100_000, 85_000)).toBe(5_000)
  expect(callTimeoutMs(100_000, 95_000)).toBe(1_000)
})
it('interleave 는 대기열을 번갈아 꺼낸다', () => {
  expect(interleave([['a1', 'a2', 'a3'], ['b1'], []])).toEqual(['a1', 'b1', 'a2', 'a3'])
})
```

- [ ] **Step 2: 실패 확인** — `npx jest src/lib/naver-ads/__tests__/plan.test.ts` → FAIL.
- [ ] **Step 3: 구현** — 위 규칙대로. `kstToday`는 `new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10)`. `parseStats*`는 `data` 배열만 읽는다(`summary` 무시).
- [ ] **Step 4: 통과 확인** — 같은 명령 → PASS.
- [ ] **Step 5: Commit** — `✨ feat(naver-ads): 수집 대상·활동일·대조·점검 판정`

---

### Task 6: 메타데이터 동기화

**Files:**
- Create: `src/lib/naver-ads/entities.ts`
- Test: `src/lib/naver-ads/__tests__/entities.test.ts`

**Interfaces:**
- Consumes: `naverRequest`, `NaverCred`(Task 3 파일), `prisma.naverAdEntity`·`prisma.naverAdAccountState`(Task 2), `callTimeoutMs`·`kstToday`(Task 5).
- Produces:

```ts
export type EntityRow = { type: 'CAMPAIGN' | 'ADGROUP' | 'AD'; entityId: string; parentId: string | null; name: string; campaignType: string | null; status: string | null; bidAmt: number | null; channelKey: string | null; brandKey: string | null; productRef: string | null }
/** 문자열 안의 스토어 URL 에서 마지막 경로 조각을 소문자로. URL 이 없으면 null */
export function brandKeyFromChannel(channelKey: string | null | undefined): string | null
/** 네이버 응답 1건 → 행. id 가 없으면 null(건너뜀) */
export function mapEntity(type: EntityRow['type'], raw: Record<string, unknown>): EntityRow | null
export type EntitySyncResult = {
  skipped: boolean // 오늘 이미 전부 성공해서 부르지 않음
  complete: boolean // 캠페인·광고그룹·소재까지 전부 성공(skipped 면 true)
  campaigns: number; adgroups: number; ads: number
  sampleAdKeys: string[]
  error?: string // 중간 실패 사유(마스킹, 500자)
}
/** 계정 1개의 캠페인(전 유형) + SHOPPING 캠페인의 광고그룹·소재를 upsert. throw 하지 않는다 */
export function syncNaverAdEntities(spaceId: string, cred: NaverCred, customerId: string, opts: { now: Date; deadlineMs: number }): Promise<EntitySyncResult>
```

필드 지도(M4 실측 반영. 소재는 미확정이라 `raw`가 정본):
- CAMPAIGN: `nccCampaignId`, `name`, `campaignTp`→campaignType, `status`.
- ADGROUP: `nccAdgroupId`, `nccCampaignId`→parentId, `name`, `status`, `bidAmt`, `pcChannelKey`→channelKey(원문 그대로). `pcChannelId`·`mobileChannelId`(`bsn-…`)는 `raw`에만 남긴다.
- AD: `nccAdId`, `nccAdgroupId`→parentId, name은 `referenceData.productName ?? nccAdId`, `status`, `adAttr.bidAmt`→bidAmt, `referenceKey`→productRef.

`brandKeyFromChannel`: 문자열에서 `(?:https?://)?<호스트>/<경로>` 꼴의 첫 토큰을 찾아(공백·`)` 전까지) 끝의 `/`를 떼고 마지막 경로 조각을 소문자로 돌려준다.

동작:
- 건너뛰기: `naverAdAccountState.entitySyncedAt >= KST 오늘 0시`면 `{ skipped: true, complete: true }`(네이버 호출 없음).
- 시작 조건: 남은 시간이 `ENTITY_SYNC_MIN_MS`(15초, 이 파일의 export 상수) 미만이면 부르지 않고 `{ skipped: false, complete: false, error: '시간 부족' }`.
- 호출: `GET /ncc/campaigns` → SHOPPING 캠페인마다 `GET /ncc/adgroups?nccCampaignId=` → 광고그룹마다 `GET /ncc/ads?nccAdgroupId=`. 호출 사이 300ms, 모든 호출에 `timeoutMs: callTimeoutMs(deadlineMs)`. 호출 직전 남은 시간이 10초 미만이면 거기서 멈춘다(`complete: false`, `error: '시간 부족'`).
- upsert 키는 `spaceId_entityId`. 사라진 항목은 지우지 않는다(과거 행의 이름이 필요).
- **전부 성공했을 때만** `naverAdAccountState`를 upsert해 `entitySyncedAt = now`. 중간에 실패하면 그때까지 upsert한 행은 두고 `complete: false`로 돌려준다 → 다음 실행이 처음부터 다시 한다.
- `sampleAdKeys`는 첫 소재의 최상위 키와 `referenceData.*` 키 이름(값 없음).

- [ ] **Step 1: 실패하는 테스트** — `@/lib/prisma`(`naverAdAccountState.findUnique`·`upsert`, `naverAdEntity.upsert`)와 `@/lib/agent/integrations/naver-searchad`의 `naverRequest`를 mock. `opts = { now: NOW, deadlineMs: Date.now() + 200_000 }`.

```ts
it('채널 표시 문자열에서 브랜드 키를 뽑는다', () => {
  expect(brandKeyFromChannel('에이엠엘 aml (https://smartstore.naver.com/ameaning)')).toBe('ameaning')
  expect(brandKeyFromChannel('크림드 kreamd (https://smartstore.naver.com/kreamd)')).toBe('kreamd')
  expect(brandKeyFromChannel('smartstore.naver.com/ameaning')).toBe('ameaning')
  expect(brandKeyFromChannel('https://smartstore.naver.com/Kreamd/')).toBe('kreamd')
  expect(brandKeyFromChannel('주소 없는 채널')).toBeNull()
  expect(brandKeyFromChannel(null)).toBeNull()
})
it('광고그룹: 채널 원문·브랜드·입찰가·상위 캠페인을 담는다', () => {
  const key = '에이엠엘 aml (https://smartstore.naver.com/ameaning)'
  expect(mapEntity('ADGROUP', { nccAdgroupId: 'grp-1', nccCampaignId: 'cmp-1', name: '그룹', status: 'PAUSED', bidAmt: 50, pcChannelKey: key, pcChannelId: 'bsn-1' }))
    .toEqual({ type: 'ADGROUP', entityId: 'grp-1', parentId: 'cmp-1', name: '그룹', campaignType: null, status: 'PAUSED', bidAmt: 50, channelKey: key, brandKey: 'ameaning', productRef: null })
  expect(mapEntity('ADGROUP', { name: 'id 없음' })).toBeNull()
})
it('SHOPPING 캠페인만 광고그룹·소재를 따라가고, 전부 성공하면 완료 시각을 적는다', async () => {
  // naverRequest: /ncc/campaigns → [SHOPPING cmp-1, WEB_SITE cmp-2], /ncc/adgroups(cmp-1) → [grp-1], /ncc/ads(grp-1) → [nad-1]
  const r = await syncNaverAdEntities('sp1', CRED, '4409937', opts)
  expect(r).toMatchObject({ skipped: false, complete: true, campaigns: 2, adgroups: 1, ads: 1 })
  expect(naverRequestMock.mock.calls.map((c) => c[3])).toEqual(['/ncc/campaigns', '/ncc/adgroups', '/ncc/ads'])
  expect(naverRequestMock.mock.calls.every((c) => c[4].timeoutMs <= 20_000)).toBe(true)
  expect(entityUpsertMock).toHaveBeenCalledTimes(4)
  expect(entityUpsertMock.mock.calls[0][0].where).toEqual({ spaceId_entityId: { spaceId: 'sp1', entityId: 'cmp-1' } })
  expect(stateUpsertMock.mock.calls[0][0].update).toEqual({ entitySyncedAt: NOW })
})
it('소재 조회가 실패하면 완료로 적지 않는다', async () => {
  // /ncc/ads 만 reject
  const r = await syncNaverAdEntities('sp1', CRED, '4409937', opts)
  expect(r).toMatchObject({ complete: false })
  expect(r.error).toBeDefined()
  expect(stateUpsertMock).not.toHaveBeenCalled()
})
it('캠페인 조회가 실패해도 throw 하지 않고 미완료로 돌려준다', async () => {
  naverRequestMock.mockRejectedValue(new Error('boom'))
  expect(await syncNaverAdEntities('sp1', CRED, '4409937', opts)).toMatchObject({ complete: false, campaigns: 0 })
})
it('오늘 이미 전부 동기화했으면 네이버를 부르지 않는다', async () => {
  stateFindMock.mockResolvedValue({ entitySyncedAt: new Date('2026-12-31T15:30:00Z') }) // KST 2027-01-01 00:30
  expect(await syncNaverAdEntities('sp1', CRED, '4409937', opts)).toMatchObject({ skipped: true, complete: true })
  expect(naverRequestMock).not.toHaveBeenCalled()
})
```

- [ ] **Step 2: 실패 확인** — `npx jest src/lib/naver-ads/__tests__/entities.test.ts` → FAIL.
- [ ] **Step 3: 구현** — 위 지도·동작대로. `raw`에는 응답 객체를 그대로 넣는다(`Prisma.InputJsonValue`로 캐스팅).
- [ ] **Step 4: 통과 확인** — PASS.
- [ ] **Step 5: Commit** — `✨ feat(naver-ads): 캠페인·광고그룹·소재 메타데이터 동기화`

---

### Task 7: 자동 백필 (활동일을 일지에 PENDING으로 넣기)

**Files:**
- Create: `src/lib/naver-ads/backfill.ts`
- Test: `src/lib/naver-ads/__tests__/backfill.test.ts`

**Interfaces:**
- Consumes: `naverRequest`, `NaverCred`, `parseStatsDaily`·`activityDays`·`backfillItems`·`addDays`·`kstToday`·`ymdToDate`·`callTimeoutMs`(Task 5), `prisma.naverAdCollectionLog`·`prisma.naverAdAccountState`(Task 2).
- Produces:

```ts
/**
 * 계정 1개의 백필 대상 등록. 기간 = [kstToday - 365일, 어제]. 캠페인 하나씩 처리하고 끝날 때마다 진행을 저장한다.
 * 「할지 말지」는 호출자(Task 8)가 정한다: backfillDoneAt 이 null 일 때만 부른다. 캠페인 목록은 여기서 직접 받는다(전체 동기화에 기대지 않는다).
 * 시간이 모자라면 finished: false 로 돌아온다(다음 실행이 남은 캠페인부터). 네이버·DB 오류는 throw — 그때까지 끝낸 캠페인은 저장돼 있다.
 */
export const BACKFILL_CAMPAIGN_MIN_MS = 20_000 // 남은 시간이 이보다 적으면 다음 캠페인을 시작하지 않는다
export function enqueueNaverAdsBackfill(input: { spaceId: string; cred: NaverCred; customerId: string; now: Date; deadlineMs: number }): Promise<{ campaigns: number; done: number; finished: boolean; enqueued: number }>
```

동작:
1. `naverAdAccountState`를 upsert(없으면 생성)하고, `backfillStartedAt`이 null일 때만 `now`를 적는다(`updateMany where backfillStartedAt: null`). 이미 있으면 바꾸지 않는다.
2. `GET /ncc/campaigns` **1회**로 그 계정의 전 캠페인 id를 받는다(유형 무관, `nccCampaignId`). 이 호출이 실패하면 throw(아무것도 적지 않음). `naverAdEntity`는 읽지 않는다 — 광고그룹·소재 동기화가 느리거나 실패해도 백필은 시작된다. `backfillCampaignsDone`에 없는 것만 순서대로 처리한다.
3. 캠페인 1개: `/stats` 일별(`id` 단일, `fields=["salesAmt","ccnt"]`, `timeIncrement=1`, `timeRange`를 92일씩 잘라 4회) → `parseStatsDaily` → `activityDays` → `backfillItems`. 호출 사이 300ms, `timeoutMs: callTimeoutMs(deadlineMs)`. **한 트랜잭션**으로 `naverAdCollectionLog.createMany({ data: status 'PENDING', skipDuplicates: true })` + state `backfillCampaignsDone: { push: campaignId }`.
4. 캠페인을 시작하기 전 남은 시간이 `BACKFILL_CAMPAIGN_MIN_MS` 미만이면 멈추고 `finished: false`(캠페인 도중에는 멈추지 않는다 — 4회 호출이 끝나야 저장).
5. 캠페인 목록 전부가 `backfillCampaignsDone`에 들어가면 `backfillDoneAt = now`, `finished: true`. 캠페인이 0개면 바로 완료(2번 조회가 성공해 받은 「진짜 0개」이므로 안전).

보고서는 여기서 받지 않는다 — Task 8이 `dueItems` 2번 규칙으로 소화한다. 여러 캠페인이 같은 날 활동했으면 `skipDuplicates`가 중복을 막는다. `deadlineMs`는 호출자가 준 **준비 단계 마감**(계정당 40초, Task 8)이라 캠페인 1~3개씩 여러 실행에 걸쳐 끝난다.

- [ ] **Step 1: 실패하는 테스트** (`NOW = new Date('2026-12-31T19:00:00Z')`, 기본 `deadlineMs = Date.now() + 200_000`)

| 테스트 | 단언 |
|---|---|
| `활동일만 보고서 종류별 PENDING 으로 넣는다` | `/stats` 일별 `data`가 `[{ dateStart: '2026-11-21', salesAmt: 5000, ccnt: 0 }, { dateStart: '2026-11-22', salesAmt: 0, ccnt: 0 }]` → `createMany` data가 `2026-11-21` × 3종뿐, 전부 `status: 'PENDING'`, `skipDuplicates: true` |
| `클릭 0 이어도 전환이 있는 날은 넣는다` | `{ dateStart: '2026-11-30', salesAmt: 0, ccnt: 1 }` → 3건 |
| `92일씩 나눠 조회한다` | 캠페인 1개 → `/stats` 호출 4회, 각 `timeRange` 길이 ≤ 92일, 겹침·빈틈 없음, 마지막 until = `2026-12-31`(어제) |
| `보관 한도 밖 종류는 넣지 않는다` | 100일 전 활동일 → `SHOPPINGKEYWORD_CONVERSION_DETAIL` 없음 |
| `캠페인마다 진행을 저장하고, 전부 끝나면 완료 시각을 적는다` | 캠페인 `cmp-1`·`cmp-2` → `createMany` 2회, state update에 `backfillCampaignsDone: { push: 'cmp-1' }` 다음 `{ push: 'cmp-2' }`(각각 `createMany`와 같은 `tx`), 마지막에 `backfillDoneAt: NOW`, 결과 `{ campaigns: 2, done: 2, finished: true }` |
| `끝낸 캠페인은 다시 조회하지 않는다` | state `backfillCampaignsDone: ['cmp-1']`, 캠페인 `cmp-1`·`cmp-2` → `/stats` 호출 4회 모두 `id: 'cmp-2'` |
| `/stats 가 실패하면 앞 캠페인 진행은 남고 완료로 적지 않는다` | `cmp-2`의 호출 reject → rejects, `cmp-1`의 `push`는 호출됨, `backfillDoneAt` 미기록 |
| `시간이 모자라면 다음 캠페인을 시작하지 않는다` | `deadlineMs: Date.now() + 19_000`(목록 조회 뒤 20초 미만) → `{ done: 0, finished: false }`, `/stats` 미호출, throw 없음 |
| `첫 시도 시각은 한 번만 적는다` | 첫 호출: `updateMany` where `{ spaceId, customerId, backfillStartedAt: null }`, data `{ backfillStartedAt: NOW }`. upsert의 update 쪽에 `backfillStartedAt` 키 없음 |
| `캠페인이 0개면 바로 완료로 적는다` | `/ncc/campaigns` → `[]` → `{ campaigns: 0, done: 0, finished: true, enqueued: 0 }`, `/stats` 미호출, `backfillDoneAt: NOW` |
| `캠페인 목록을 직접 받고, 못 받으면 아무것도 적지 않는다` | 첫 `naverRequest` 경로가 `/ncc/campaigns`이고 `naverAdEntity`는 조회하지 않는다. 그 호출이 reject → rejects, `createMany`·`push`·`backfillDoneAt` 미기록 |

- [ ] **Step 2: 실패 확인** — `npx jest src/lib/naver-ads/__tests__/backfill.test.ts` → FAIL.
- [ ] **Step 3: 구현** — 위 동작대로.
- [ ] **Step 4: 통과 확인** — PASS.
- [ ] **Step 5: Commit** — `✨ feat(naver-ads): 활동일 자동 백필 대상 등록`

---

### Task 8: 수집 실행 (보고서 받기 · 교체 적재 · 일지 · 대조)

**Files:**
- Create: `src/lib/naver-ads/collect.ts`
- Test: `src/lib/naver-ads/__tests__/collect.test.ts`

**Interfaces:**
- Consumes: Task 3 `createStatReport`·`getStatReportJob`·`downloadStatReport`·`isNaverNoData`·`REPORT_PENDING`·`loadNaverCred`·`naverRequest`; Task 4 집계 함수·`ReportFormatError`; Task 5 `dueItems`·`interleave`·`callTimeoutMs`·`reconcileWarnings`·`parseStatsTotals`·`ymdToDate`; Task 6 `syncNaverAdEntities`; Task 7 `enqueueNaverAdsBackfill`; `NAVER_ADS_DECK_ID`(Task 1); `maskSecrets`(`@/lib/agent/audit`).
- Produces:

```ts
export const ITEM_MIN_MS = 75_000 // 남은 시간이 이보다 적으면 새 항목을 시작하지 않는다
export const REPORT_BUILD_TIMEOUT_MS = 60_000
export const REPORT_POLL_MS = 3_000
export const POLL_STOP_MS = 25_000 // 남은 시간이 이보다 적으면 폴링을 멈추고 작업 번호를 남긴다
export const CALL_MIN_MS = 10_000 // 남은 시간이 이보다 적으면 새 네이버 호출을 하지 않는다
export const ACCOUNT_FAIL_LIMIT = 2 // 한 실행에서 이만큼 실패한 계정은 그 실행에서 뺀다
export const PREP_TOTAL_MS = 80_000 // 한 실행의 준비 단계(동기화·백필 등록) 전체 상한
export const PREP_ACCOUNT_MS = 40_000 // 계정 1개의 준비 상한
export type FetchResult = { status: 'OK'; rows: string[][] } | { status: 'NONE' } | { status: 'BUILDING'; reportJobId: string }
/** 새 작업을 만들면 폴링 전에 onJobCreated 로 번호를 알린다(호출자가 일지에 저장) */
export function fetchReport(cred: NaverCred, customerId: string, reportType: ReportType, date: string, opts: { deadlineMs: number; reportJobId?: string | null; onJobCreated?: (reportJobId: string) => Promise<void> }): Promise<FetchResult>
export type IngestOutcome = 'OK' | 'NONE' | 'FAILED' | 'BUILDING'
export function collectItem(spaceId: string, cred: NaverCred, item: DueItem, opts: { now: Date; deadlineMs: number }): Promise<IngestOutcome>
/** 수집 대상 Space 와 계정: naver-ads DeckInstance 가 켜져 있고 naver-searchad 자격증명이 있는 Space */
export function loadTargets(audit: string[]): Promise<{ targets: { spaceId: string; cred: NaverCred; customerIds: string[] }[]; skipped: { spaceId: string; reason: string }[] }>
export function runNaverAdsCollect(opts: { now?: Date; deadlineMs: number }): Promise<{ targets: number; processed: number; ok: number; none: number; failed: number; building: number; remaining: number; skipped: { spaceId: string; reason: string }[]; entitySync: Record<string, unknown>[]; backfill: Record<string, unknown>[]; decryptedCredentialIds: string[] }>
```

**시간 예산**(라우트 `maxDuration` 300초, 실행 마감 `deadlineMs` = 시작 + 200초):
- 모든 네이버 호출은 `timeoutMs: callTimeoutMs(deadlineMs)`(= 남은 시간 − 10초, 1~20초)로 부른다. 남은 시간이 `CALL_MIN_MS` 미만이면 부르지 않는다.
- 준비 단계(동기화·백필 등록)는 실행당 `PREP_TOTAL_MS` 80초, 계정당 `PREP_ACCOUNT_MS` 40초까지만 쓴다 → 보고서 수집에 항상 120초 이상 남는다(그중 마지막 75초는 새 항목을 시작하지 않는 구간).
- `naverRequest`는 429에 최대 2번 재시도(대기 1초 + 2초)하고 시도마다 같은 제한 시간을 쓴다 → 호출 1건의 최악은 `3 × timeout + 3초`. 남은 30초에 시작한 호출이 가장 길게 넘겨(63초) 마감 후 33초, 즉 시작 후 233초에 끝난다. 그 뒤로는 새 호출이 없으므로 `withCronRun` 기록까지 60초 이상 남는다.

동작:
- `fetchReport`: `opts.reportJobId`가 있으면 `getStatReportJob`부터 한다. 그 조회가 `isNaverTransient` 오류(429·5xx·시간 초과·연결 실패·본문 끊김)면 번호를 그대로 둔 채 오류를 던지고, **그 밖의 오류(404 등 — 작업이 없어진 것)일 때만** 번호를 버리고 새로 만든다. 번호가 없으면 `createStatReport` 후 **폴링 전에** `onJobCreated(번호)`. `REPORT_PENDING`인 동안 3초마다 `getStatReportJob` — 만든 뒤 60초가 지났거나 남은 시간이 `POLL_STOP_MS` 미만이면 `{ status: 'BUILDING', reportJobId }`. `BUILT`+`downloadUrl`이면 `downloadStatReport`. `isNaverNoData` 오류나 status `NONE`이면 `{ status: 'NONE' }`. 제대로 받은 `BUILT`가 0행이어도 `NONE`. 그 밖의 status(`ERROR` 등)면 `Error('보고서 생성 실패: <status>')`(번호 버림). `withCredError`는 쓰지 않는다(10004가 매일 자격증명 오류로 기록되지 않게).
- `collectItem`: 기존 일지를 읽어 `reportJobId`를 `fetchReport`에 넘긴다. `onJobCreated`에서는 일지의 `reportJobId`만 바로 저장한다(일지가 없으면 `status: 'PENDING'`으로 생성, 있으면 다른 칸은 그대로) → 집계 → **한 트랜잭션**에서
  - `OK`: 해당 테이블에서 범위(`spaceId, customerId, date` + 전환은 `reportType`)를 `deleteMany` 후 `createMany`. 일지 upsert `{ status: 'OK', rowCount: 원본 행 수, error: null, warning: null, reportJobId: null, fetchedAt: now, lastOkAt: now }`.
  - `NONE`: 기존 일지의 **`rowCount > 0`이면(상태가 OK든 FAILED든 PENDING이든)** 행을 지우지 않고 일지를 `{ status: 'OK', warning: '재수집 결과가 NONE — 이전 행 유지', reportJobId: null, fetchedAt: now }`로만 갱신(결과는 `'OK'`, `rowCount` 그대로). 아니면 범위 `deleteMany` + 일지 `{ status: 'NONE', rowCount: 0, error: null, reportJobId: null, fetchedAt: now, lastOkAt: now }`.
  - `BUILDING`: 데이터 행은 건드리지 않고 일지 upsert `{ status: 'PENDING', reportJobId, fetchedAt: now }`(`rowCount`·`lastOkAt` 그대로). 결과 `'BUILDING'` — 실패로 세지 않는다. `PENDING`은 `dueItems`가 매 실행 다시 집는다. `downloadUrl`은 어디에도 저장하지 않는다.
  - 예외(네이버 오류·`ReportFormatError`·DB 오류): 데이터 행은 건드리지 않고 일지 upsert `{ status: 'FAILED', error: maskSecrets(message).slice(0, 500), fetchedAt: now }`(`rowCount`·`lastOkAt`은 그대로 — `rowCount`가 NONE 보존 판정의 근거다). **`reportJobId`는 `isNaverTransient(err)`이면 그대로 두고**(다음 시도가 같은 작업을 이어받는다), 그 밖(작업 최종 실패·10MB 초과·주소 검증 실패·TSV 아님·`ReportFormatError`·DB 오류)이면 null로 비운다. 결과 `'FAILED'`. throw하지 않는다.
- 대조(`collectItem` 안, 적재 트랜잭션 뒤): 종류가 `SHOPPINGKEYWORD_DETAIL`(`'perf'`, SHOPPING 캠페인 id) 또는 `AD_CONVERSION`(`'purchase'`, 그 계정 전 캠페인 id)이고 결과가 `OK`/`NONE`일 때만. `naverAdEntity`에서 캠페인 id를 읽어(최대 100개. `// ponytail: 캠페인 100개 초과 계정은 앞 100개만 대조 — 넘으면 나눠 호출`) `GET /stats`(`ids`, `fields=["clkCnt","salesAmt","purchaseCcnt","purchaseConvAmt"]`, `timeRange={since: date, until: date}`, `timeoutMs: callTimeoutMs(deadlineMs)`) → `parseStatsTotals`. 적재 합계는 `groupBy(campaignId)`(구매는 `convType='purchase'`, 직접+간접). 노출은 대조하지 않는다(M3: 보고서와 `/stats`가 소폭 다름). `reconcileWarnings` 결과가 있으면 일지 `warning`에 `'; '`로 이어 저장(500자). 캠페인 id가 없으면 `warning: '캠페인 메타데이터 없음 — 대조 생략'`, 남은 시간이 `CALL_MIN_MS` 미만이면 `'시간 부족 — 대조 생략'`, `/stats` 호출이 실패하면 `'/stats 대조 실패'`. 어느 경우도 상태는 바꾸지 않는다.
- `runNaverAdsCollect`:
  1. `loadTargets`. `customerIds`는 `Object.values(cred.config.customers)`의 중복 제거.
  2. (Space, 계정)마다 준비 — **준비에는 따로 상한이 있다.** 계정의 준비 마감 `prepDeadline = min(deadlineMs, 실행 시작 + PREP_TOTAL_MS, 이 계정 준비 시작 + PREP_ACCOUNT_MS)`. 덜 끝난 것은 다음 실행이 이어서 한다. 순서가 중요하다 — **백필이 먼저**다(보관 기간이 지나면 되돌릴 수 없고, 전체 동기화는 처음부터 다시 하는 작업이라 느린 계정에서 백필 시간을 다 먹는다).
     - ① 백필: `naverAdAccountState.backfillDoneAt`이 null이고 `prepDeadline`까지 `BACKFILL_CAMPAIGN_MIN_MS`(20초) 이상 남았으면 `enqueueNaverAdsBackfill({ …, deadlineMs: prepDeadline })`. 동기화 결과와 무관하다(캠페인 목록을 스스로 받는다). 결과(`done`/`campaigns`/`finished`)를 `backfill`에 남긴다. throw는 잡아 사유(마스킹)만 남긴다 — `backfillDoneAt`이 null이라 다음 실행이 **남은 캠페인부터** 다시 한다.
     - ② 동기화: `prepDeadline`까지 `ENTITY_SYNC_MIN_MS`(15초) 이상 남았으면 `syncNaverAdEntities(…, { now, deadlineMs: prepDeadline })`, 아니면 건너뛴다. 결과를 `entitySync`에 남긴다. 백필이 끝나기 전 며칠은 동기화가 밀릴 수 있다 — 그동안 대조는 `'캠페인 메타데이터 없음 — 대조 생략'` 경고로 남고 수집·적재에는 영향이 없다.
     - ③ 일지 조회(`date >= D-6` 또는 `status IN ('PENDING', 'FAILED')`) → `dueItems(now, [customerId], logs)` = 그 계정의 대기열. 백필이 방금 넣은 PENDING도 여기에 잡힌다. 준비를 건너뛰어도 대기열은 만든다.
  3. `interleave(계정별 대기열)` 순서로 `collectItem`. 항목 시작 전 `deadlineMs - Date.now() < ITEM_MIN_MS`면 중단. 한 실행에서 `FAILED`가 `ACCOUNT_FAIL_LIMIT`번 난 (Space, 계정)의 남은 항목은 건너뛴다. 처리하지 못한 항목 수는 전부 `remaining`.
  4. 한 Space·계정의 예외(준비 단계 포함)가 다른 Space·계정을 막지 않는다.

- [ ] **Step 1: 실패하는 테스트** — mock: `@/lib/prisma`(`$transaction: (fn) => fn(tx)`, `tx`/`prisma`의 `naverAdSearchTermDaily`·`naverAdConversionDaily`·`naverAdCollectionLog`·`naverAdEntity`·`naverAdAccountState`·`deckInstance`), `@/lib/agent/integrations/naver-searchad`(위 함수들, `isNaverNoData`·`REPORT_PENDING`은 실제 구현 유지), `../entities`, `../backfill`. 폴링 대기는 `jest.useFakeTimers()` + `advanceTimersByTimeAsync`로 넘긴다. 기본 `opts = { now: NOW, deadlineMs: Date.now() + 200_000 }`. 테스트 이름과 단언:

| 테스트 | 단언 |
|---|---|
| `성과 보고서를 집계해 날짜 범위를 교체 적재한다` | `deleteMany` where `{ spaceId: 'sp1', customerId: 'c1', date: ymdToDate('2026-11-15') }` 1회 → `createMany` data 길이 = 집계 행 수(원본 3행 → 2행), 일지 upsert `status: 'OK', rowCount: 3, reportJobId: null` |
| `같은 보고서를 두 번 적재해도 결과가 같다(멱등)` | `collectItem` 2회 호출 후 `createMany.mock.calls[0][0]`과 `[1][0]`이 `toEqual`, 매번 `deleteMany`가 `createMany`보다 먼저 호출됨(`mock.invocationCallOrder`) |
| `전환 교체 범위에는 reportType 이 들어간다` | `AD_CONVERSION` 적재 시 `deleteMany` where에 `reportType: 'AD_CONVERSION'` — 검색어 전환 행은 지우지 않는다 |
| `10004 는 NONE 으로 남기고 0 행을 만들지 않는다` | `createStatReport`가 `NaverApiError(…, { status: 400, code: 10004 })`로 reject → 결과 `'NONE'`, `createMany` 미호출, 일지 `status: 'NONE', rowCount: 0` |
| `status NONE 보고서와 0행 BUILT 도 NONE 이다` | 두 경우 모두 결과 `'NONE'` |
| `OK였던 날의 재수집이 NONE이면 행을 보존한다` | 기존 일지 `{ status: 'OK', rowCount: 5 }` → `deleteMany` 미호출, 일지 `status: 'OK'`, `warning`에 `'NONE'` 포함, update에 `rowCount` 키 없음 |
| `OK→FAILED→NONE 순서에서도 행을 보존한다` | 기존 일지 `{ status: 'FAILED', rowCount: 5 }` + 이번 결과 NONE → `deleteMany` 미호출, 일지 `status: 'OK'`, `warning` 정의됨 |
| `데이터가 없던 날의 NONE 은 NONE 으로 남긴다` | 기존 일지 `{ status: 'FAILED', rowCount: 0 }` → 일지 `status: 'NONE'` |
| `형식 오류는 FAILED이고 기존 행을 건드리지 않는다` | 열 15개짜리 성과 행 → 결과 `'FAILED'`, `deleteMany`·`createMany` 미호출, 일지 `status: 'FAILED'`, `error` 정의됨, update 쪽에 `lastOkAt`·`rowCount` 키 없음 |
| `오류 문구의 비밀값은 일지에 남지 않는다` | reject 메시지에 `authtoken=abc123secret` 포함 → 일지 `error`에 `abc123secret` 없음, 길이 ≤ 500 |
| `60초 안에 안 만들어진 보고서는 다음 실행이 같은 작업을 이어받는다` | ① `createStatReport` → `{ reportJobId: 77, status: 'RUNNING' }`, `getStatReportJob`이 계속 `RUNNING` → 결과 `'BUILDING'`, 일지 `status: 'PENDING', reportJobId: '77'`, `deleteMany` 미호출, 일지 어디에도 `downloadUrl` 없음. ② 기존 일지 `{ status: 'PENDING', reportJobId: '77' }`, `getStatReportJob(…, '77')` → `BUILT` → 결과 `'OK'`, **`createStatReport` 미호출**, 일지 `reportJobId: null` |
| `새 작업 번호는 폴링 전에 저장한다` | `createStatReport` → `{ reportJobId: 77, status: 'RUNNING' }` 직후 첫 `getStatReportJob`이 reject(500) → 결과 `'FAILED'`인데 일지에 `reportJobId: '77'`이 남아 있다(저장 호출이 `getStatReportJob`보다 먼저, `invocationCallOrder`) |
| `작업 조회가 429·500·시간 초과로 실패하면 번호를 지키고 다음 실행이 이어받는다` | 세 경우 각각: 기존 `reportJobId: '77'`, `getStatReportJob` reject(`NaverApiError`, `retryable: true` — status 429 / 500 / 시간 초과) → 결과 `'FAILED'`, `createStatReport` 미호출, FAILED 일지 update에 `reportJobId` 키 없음. 이어서 다시 호출: `getStatReportJob('77')` → `BUILT` → 결과 `'OK'`, **`createStatReport` 총 0회** |
| `작업이 없어졌으면(404) 새로 만든다` | 기존 `reportJobId: '77'`, `getStatReportJob('77')` reject(status 404, `retryable: false`) → `createStatReport` 1회, 결과 `'OK'` |
| `다운로드 본문이 끊기면 NONE 이 아니라 FAILED 이고 번호를 지킨다` | 기존 일지 `{ status: 'OK', rowCount: 5 }`, `getStatReportJob` → `BUILT`, `downloadStatReport` reject(`NaverApiError`, `retryable: true`) → 결과 `'FAILED'`(NONE 아님), `deleteMany` 미호출, FAILED update에 `reportJobId` 키 없음 |
| `다시 받아도 같은 오류면 번호를 버린다` | 세 경우 각각: `downloadStatReport` reject — 10MB 초과 / 허용 안 된 주소 / TSV 아님(모두 `retryable: false`, status 없음) → 결과 `'FAILED'`, 일지 `reportJobId: null`. 다음 호출은 `createStatReport`부터 시작 |
| `작업이 ERROR 로 끝나면 번호를 버린다` | `getStatReportJob` → `{ status: 'ERROR' }` → 결과 `'FAILED'`, 일지 `reportJobId: null` |
| `응답 없는 호출도 마감 안에 끝난다` | `deadlineMs: Date.now() + 30_000`, `getStatReportJob`이 `RUNNING`만 → 폴링 없이(또는 1회 뒤) `'BUILDING'`. 모든 네이버 mock 호출의 `timeoutMs` 인자가 ≤ 20_000이고 ≥ 1_000. 적재 뒤 `jest.setSystemTime`으로 시각을 마감 5초 전으로 옮기면 `/stats` 대조를 부르지 않고 `warning`에 `'시간 부족'`(상태는 `OK` 그대로) |
| `/stats 와 다르면 일지에 경고를 남긴다` | 적재 비용 합 1100, `/stats` `salesAmt: 5000` → 일지 `warning`에 `'비용 /stats 5000 ≠ 적재 1100'` 포함, status는 `'OK'` |
| `NONE 인데 /stats 에 실적이 있으면 경고한다` | 결과 `'NONE'` + `/stats` `clkCnt: 3` → `warning` 정의됨 |
| `검색어 전환은 /stats 를 부르지 않는다` | `SHOPPINGKEYWORD_CONVERSION_DETAIL` 적재 시 `naverRequest` 미호출 |
| `마감이 가까우면 남은 항목을 시작하지 않는다` | 계정 1개·일지 없음, `deadlineMs: Date.now() + 1000` → `processed: 0`, `remaining: 21`, `createStatReport`·`syncNaverAdEntities`·`enqueueNaverAdsBackfill` 미호출(준비 마감까지 15초·20초가 안 남음) |
| `실패하는 계정이 다른 계정을 굶기지 않는다` | 계정 `c1`(먼저 나옴)의 `createStatReport`는 항상 reject(500), `c2`는 성공, 일지 없음 → `c1` 대상 `createStatReport` 호출이 정확히 2회, `c2`는 21건 전부 처리(`ok + none === 21`), `failed: 2`, `remaining: 19`, throw 없음 |
| `계정을 번갈아 처리한다` | 두 계정 모두 성공 → `createStatReport` 호출의 `customerId`가 `c1, c2, c1, c2, …` |
| `동기화가 계속 느려도 백필은 실행마다 진행한다` | **`../backfill`은 실제 구현**(`jest.requireActual`), `naverAdAccountState`·`naverAdCollectionLog`는 메모리 가짜, 가짜 타이머. 캠페인 3개, `/stats` 호출 1건 5초(캠페인 1개 ≈ 21초), `syncNaverAdEntities` mock은 넘겨받은 마감까지 쓰고 `{ complete: false }`. `runNaverAdsCollect`를 3번 연속 실행 → 실행마다 `backfillCampaignsDone` 길이 1 → 2 → 3, PENDING `createMany` 호출 1 → 2 → 3회, 3회차 뒤 `backfillDoneAt` 기록. 매 실행 `enqueueNaverAdsBackfill`(첫 `/ncc/campaigns` 호출)이 `syncNaverAdEntities`보다 먼저(`invocationCallOrder`)이고, 끝낸 캠페인의 `/stats`는 다시 부르지 않는다 |
| `준비가 느린 계정이 수집을 굶기지 않는다` | `c1` 준비(백필 + 동기화 mock)가 마감까지 다 씀 → `c1`에 넘긴 `deadlineMs` ≤ `c1` 준비 시작 + 40_000, `c2`에 넘긴 `deadlineMs` ≤ 실행 시작 + 80_000, 같은 실행에서 **`c2` 항목이 1건 이상 처리됨** |
| `준비 상한을 다 쓰면 남은 계정의 동기화·백필은 건너뛰고 대기열만 만든다` | `c1` 준비가 80초를 다 씀 → `c2`의 `syncNaverAdEntities`·`enqueueNaverAdsBackfill` 미호출, `c2` 항목은 처리됨 |
| `백필이 끝나지 않은 계정은 자동 백필하고, 끝난 계정은 부르지 않는다` | `backfillDoneAt: null` → `enqueueNaverAdsBackfill` 1회(동기화 결과와 무관 — `syncNaverAdEntities`가 `{ complete: false }`여도 호출). `backfillDoneAt`이 있으면 미호출 |
| `백필이 실패해도 일반 수집은 하고, 다음 실행이 백필을 다시 시도한다` | `enqueueNaverAdsBackfill` reject → 같은 실행의 `ok + none > 0`, `backfill[0]`에 사유. `runNaverAdsCollect`를 한 번 더 부르면(`backfillDoneAt` 여전히 null) `enqueueNaverAdsBackfill` 총 2회 |
| `자격증명이 없는 Space 는 건너뛰고 사유를 남긴다` | `loadNaverCred` reject → `skipped: [{ spaceId, reason }]`, `targets: 0` |
| `복호화한 자격증명 id 를 결과에 남긴다` | `decryptedCredentialIds`가 `['ncred']` |

- [ ] **Step 2: 실패 확인** — `npx jest src/lib/naver-ads/__tests__/collect.test.ts` → FAIL.
- [ ] **Step 3: 구현** — 위 동작대로.
- [ ] **Step 4: 통과 확인** — `npx jest src/lib/naver-ads` → PASS.
- [ ] **Step 5: Commit** — `✨ feat(naver-ads): 보고서 교체 적재·수집 일지·/stats 대조·자동 백필 연결`

---

### Task 9: 수집 cron

**Files:**
- Create: `app/api/cron/naver-ads-collect/route.ts`
- Modify: `vercel.json`(`crons` 배열 끝)
- Test: `app/api/cron/naver-ads-collect/__tests__/route.test.ts`

**Interfaces:**
- Consumes: `runNaverAdsCollect`(Task 8), `withCronRun`.

- [ ] **Step 1: 실패하는 테스트** — `withCronRun` mock은 `app/api/cron/db-health/__tests__/route.test.ts`처럼 handler를 그대로 돌려준다. `runNaverAdsCollect` mock.

```ts
it('마감시각을 시작 + 200초로 넘겨 수집을 돌리고 결과를 돌려준다', async () => {
  runMock.mockResolvedValue({ targets: 1, processed: 3, ok: 2, none: 1, failed: 0, building: 0, remaining: 0 })
  const before = Date.now()
  const detail = await (GET as unknown as (r: NextRequest) => Promise<Record<string, unknown>>)(new NextRequest('http://x/api/cron/naver-ads-collect'))
  expect(detail).toMatchObject({ processed: 3, failed: 0 })
  const { deadlineMs } = runMock.mock.calls[0][0]
  expect(deadlineMs - before).toBeGreaterThanOrEqual(200_000)
  expect(deadlineMs - before).toBeLessThan(205_000)
})
```

- [ ] **Step 2: 실패 확인** — `npx jest app/api/cron/naver-ads-collect` → FAIL.
- [ ] **Step 3: 구현** — `export const runtime = 'nodejs'`, `export const maxDuration = 300`, `export const GET = withCronRun('/api/cron/naver-ads-collect', async () => runNaverAdsCollect({ deadlineMs: Date.now() + 200_000 }), 'cron-secret', (d) => (d.failed as number) === 0)`. `vercel.json`: `{ "path": "/api/cron/naver-ads-collect", "schedule": "*/15 19-21 * * *" }`(UTC. KST 04:00~06:45 열두 번(15분 간격 — 실행 최악 233초라 겹치지 않는다) — 실행마다 200초 예산만큼 처리하고 나머지는 다음 실행이 이어받는다. 보고서 1건 약 15초 기준 하루 약 100건(일상 수요는 계정 2개 × 16건 = 32건, 나머지는 백필). 마감 200초는 Task 8 「시간 예산」의 최악 233초 + 기록 여유 근거).
- [ ] **Step 4: 통과 확인** — PASS. `node -e "JSON.parse(require('fs').readFileSync('vercel.json','utf8'))"` → 오류 없음.
- [ ] **Step 5: Commit** — `✨ feat(naver-ads): 매일 수집 cron`

---

### Task 10: 수집 점검 cron + Slack 알림

**Files:**
- Create: `app/api/cron/naver-ads-health/route.ts`
- Modify: `vercel.json`(`crons`)
- Test: `app/api/cron/naver-ads-health/__tests__/route.test.ts`

**Interfaces:**
- Consumes: `evaluateHealth`·`kstToday`·`addDays`·`ymdToDate`(Task 5), `sendSystemNotification`, `loadSpaceCredentialConfig`(`@/lib/agent/integrations/space-credential`, 복호화 없이 `customers`만 읽는다), `NAVER_ADS_DECK_ID`, `prisma.naverAdAccountState`.

동작: `naver-ads` DeckInstance가 켜진 Space마다 `loadSpaceCredentialConfig<NaverConfig>(spaceId, 'naver-searchad')`로 계정 목록을 읽는다(자격증명이 없으면 `alerts`에 `{ spaceId, kind: 'NO_CREDENTIAL' }`). 일지(`date >= D-1` 또는 `status IN ('PENDING', 'FAILED')`)를 읽어 `evaluateHealth`. 계정 상태도 본다: `backfillDoneAt`이 null이고 `backfillStartedAt < now − 2일`이면 `{ customerId, kind: 'BACKFILL_STUCK' }`(일지 시각은 매일 수집이 갱신하므로 기준으로 쓰지 않는다). 경고가 하나라도 있으면 `sendSystemNotification`(운영 채널, `spaceId` 생략) 1회: 제목 `:warning: 네이버 광고 수집 점검`, 본문은 Space 이름·계정·보고서 종류·종류별 사유(`MISSING` → 「어제 치를 받지 못했습니다」, `FAILED_2D` → 「이틀 연속 실패」, `EXPIRING` → 「N건이 7일 안에 네이버 보관 기간을 넘깁니다」, `BACKFILL_STUCK` → 「지난 데이터 등록이 이틀째 끝나지 않았습니다」)와 마지막 줄 「검색어 전환은 45일 뒤 사라집니다」. 대상 Space가 없거나 경고가 없으면 보내지 않는다. cron이 하루 한 번이라 해결될 때까지 매일 한 번 알린다. 반환 `{ spaces, alerts, notified }`. 스케줄 `"30 0 * * *"`(UTC = KST 09:30, 수집 실행이 모두 끝난 뒤). 수집 cron이 아예 안 돌아도 이 cron이 `MISSING`으로 잡는다.

- [ ] **Step 1: 실패하는 테스트**

| 테스트 | 단언 |
|---|---|
| `어제 일지가 다 있으면 알리지 않는다` | 일지 3종 × 계정 2개 `NONE`, `backfillDoneAt` 있음 → `notified: false`, `sendSystemNotification` 미호출 |
| `어제 일지가 없으면 한 번 알린다` | 일지 없음 → 호출 1회, `text`에 `'네이버 광고 수집'`과 계정 id 포함, `spaceId` 인자 없음 |
| `이틀 연속 FAILED 면 알린다` | `D`·`D-1` `AD_CONVERSION` `FAILED` → `text`에 `'이틀 연속 실패'` |
| `보관 종료가 가까운 미수집 백필 항목을 알린다` | 38일 전 `SHOPPINGKEYWORD_CONVERSION_DETAIL` `FAILED` 1건 → `text`에 `'보관 기간'`, 일지 조회 where에 `status: { in: ['PENDING', 'FAILED'] }` 포함 |
| `매일 수집은 되는데 백필 등록이 사흘째 실패하면 알린다` | 어제 일지 3종 `OK`(`fetchedAt` 오늘), state `{ backfillDoneAt: null, backfillStartedAt: 3일 전 }` → `alerts`에 `BACKFILL_STUCK`, 알림 1회. `backfillStartedAt`이 1일 전이거나 null이면 없음 |
| `대상 Space 가 없으면 조용히 끝난다` | `deckInstance.findMany` → `[]` → `{ spaces: 0, alerts: [], notified: false }` |
| `자격증명이 없는 Space 는 NO_CREDENTIAL 로 알린다` | `loadSpaceCredentialConfig` reject → `alerts`에 `NO_CREDENTIAL`, 호출 1회 |

- [ ] **Step 2: 실패 확인** — `npx jest app/api/cron/naver-ads-health` → FAIL.
- [ ] **Step 3: 구현** — `withCronRun('/api/cron/naver-ads-health', handler)`, `maxDuration = 60`. 알림 실패(false 반환)는 `notified: false`로만 남긴다.
- [ ] **Step 4: 통과 확인** — PASS.
- [ ] **Step 5: Commit** — `✨ feat(naver-ads): 수집 누락·연속 실패·보관 임박 Slack 알림`

---

### Task 11: 전체 검증

- [ ] **Step 1:** `npm run typecheck` → 오류 0.
- [ ] **Step 2:** `npm run lint` → 오류 0.
- [ ] **Step 3:** `npm test` → 전부 PASS(기존 스위트 무회귀. `naver-searchad.test.ts`·`migration-rls-lint.test.ts` 포함).
- [ ] **Step 4:** `npm run build` → 성공(`.env.local`의 dev DB에 `prisma migrate deploy`가 적용할 것이 없어야 한다).
- [ ] **Step 5:** 변경 파일에서 `TODO`·`test.skip`·`.only`·`console.log`(오류 로그 제외) 검색 → 0건. `git diff develop --stat`에 이 계획의 File Structure 밖 파일이 없는지 확인.
- [ ] **Step 6:** PR 본문에 적는다: 스키마 변경(테이블 5·enum 3·RLS 켬·데이터 마이그레이션 1), env 변경 없음, 아래 「배포 후 운영 절차」.

## 배포 후 운영 절차 (코드 아님 — 관리 세션·에디)

1. main 배포 후 어드민 「구독 현황 → 시범 업무」에서 의식주의 Space에 `네이버 광고 관리`를 켠다(에디 또는 운영자 계정. `inquiry` 때와 같은 방법).
2. 다음 날 `CronRun`(`/api/cron/naver-ads-collect`) detail에서 `targets: 1`, `failed: 0`, `entitySync[].complete: true`, `sampleAdKeys`를 확인한다. 캠페인이 멈춰 있는 동안 어제 치는 전부 `NONE`이 정상이다. **어제 치가 `FAILED`면 M1 가정(400 + code 10004)이 틀린 것**이니 일지 `error` 문구를 보고 `isNaverNoData`를 고친다.
3. 백필은 자동이다: 계정마다 `backfillDoneAt`이 적힐 때까지 수집 실행이 캠페인 단위로 활동일 등록을 이어서 하고(실행당 계정마다 최대 40초), 등록된 PENDING은 수집 cron이 하루 열두 번, 한 번에 200초씩 소화한다(약 110건 → 3일 안팎). CronRun detail의 `backfill`에서 `enqueued`를 확인한다. 이틀 넘게 안 끝나거나 보관 종료가 가까운 미수집 항목이 있으면 점검 cron이 Slack으로 알린다.
4. 검색어 전환(45일)은 배포가 늦을수록 11월 캠페인 분이 줄어든다(PRD §5.7에서 수용. 소재 전환 365일이 대체).

## 롤백

- 수집 중지: `vercel.json`에서 cron 2개를 빼고 배포하거나, 어드민에서 의식주의 Space의 `naver-ads` DeckInstance를 끈다(대상 0개가 되어 아무것도 호출하지 않는다).
- 테이블 5개는 추가만 했으므로 코드만 되돌려도 다른 기능에 영향이 없다. 테이블 삭제가 필요하면 새 마이그레이션으로 한다(운영 직접 SQL 금지).
- 백필을 다시 돌려야 하면(예: 열 지도 수정 후) `backfillDoneAt`을 비우는 **데이터 마이그레이션**을 배포한다. 이미 `OK`·`NONE`인 날은 `skipDuplicates`로 건너뛰므로 다시 받으려면 그 일지를 `PENDING`으로 돌리는 SQL을 같은 마이그레이션에 넣는다.
- Task 3 리팩터가 MCP 도구에 문제를 내면 그 커밋만 되돌린다(도구 동작은 바꾸지 않았고 기존 테스트가 지킨다).

## 이 계획에서 하지 않는 것

- 화면(개요·검색어 성과), 사이드바 메뉴 — P1b.
- 손익분기·제외 후보·입찰 제안, 상품 매칭(`productRef` → 워크덱 상품), `Brand` 테이블 연결 — P2 이후. P1a는 `brandKey` 문자열과 소재 `raw`만 남긴다.
- 보고서 작업 삭제(`DELETE /stat-reports`) — 지금 MCP 도구도 지우지 않는다. 네이버에 작업 수 한도가 있으면 실패가 일지 `FAILED`와 알림으로 드러나고, 그때 추가한다.
- 검색어 전환 합계와 소재 전환 합계의 상호 대조 — `/stats` 대조로 충분하다고 보고 뺐다.
- 어드민 백필 라우트·수동 재실행 화면 — 자동 백필로 대체(에디 결정 2026-12-31).

## Codex adversarial review 반영 (gpt-6-astra, 2026-12-31) — 1차 8건 + 2차 4건 + 3차 2건: 반영 14, 보류 0

| # | 지적 | 반영 |
|---|---|---|
| 1 | OK→FAILED→NONE에서 보존 행 삭제 | NONE 보존 조건을 일지 `rowCount > 0`으로(Task 8) |
| 2 | 「일지 수 > 0」으로 백필 완료 추정 | `NaverAdAccountState.backfillDoneAt`(Task 2·7·8), 번호표 행 삭제 |
| 3 | 창 밖 FAILED 백필이 재시도·점검에서 빠짐 | `dueItems` 2번 규칙에 하루 1회 재시도, 점검 `EXPIRING`(Task 5·10) |
| 4 | 마감을 항목 시작 전에만 확인 | 모든 호출에 `callTimeoutMs`, 폴링 중단, 예산 200초(Task 5·6·7·8·9) |
| 5 | 60초 넘는 보고서를 매번 새로 만듦 | 일지 `reportJobId`로 이어받기(Task 2·8) |
| 6 | 실패 계정이 다른 계정을 굶김 | 계정 번갈아 처리 + 실행당 2회 실패 시 제외(Task 5·8) |
| 7 | 부분 동기화를 완료로 취급 | `entitySyncedAt`은 전부 성공 시에만(Task 6) |
| 8 | RLS 누락 | 5개 테이블 `ENABLE ROW LEVEL SECURITY` + lint 테스트(Task 2) |
| 2-1 | 준비 단계가 예산을 다 써 수집이 굶고, 백필이 매번 처음부터 | 준비 상한(실행 80초·계정 40초), 캠페인 단위 진행 저장 `backfillCampaignsDone`(Task 2·7·8) |
| 2-2 | 끊긴 다운로드가 0행 → NONE | `naverRequest` 본문 읽기 실패는 오류, `downloadStatReport`는 문자열·빈 본문만 인정(Task 3·8) |
| 2-3 | 일시 오류에 살아 있는 `reportJobId`를 버림 | 생성 직후 저장, 429·5xx·시간 초과·본문 실패는 번호 유지, 429 아닌 4xx·작업 최종 실패만 폐기(Task 3·8) |
| 2-4 | `BACKFILL_STUCK`이 매일 갱신되는 일지 시각 기준 | `backfillStartedAt`(한 번만 기록) 기준(Task 2·7·10) |
| 3-1 | 동기화와 백필이 계정당 40초를 같이 써서 느린 동기화가 백필을 영영 막음 | 백필을 먼저 실행, 캠페인 목록은 `/ncc/campaigns` 1회로 직접 조회(전체 동기화와 분리), 최소 시간 상수 `BACKFILL_CAMPAIGN_MIN_MS` 20초·`ENTITY_SYNC_MIN_MS` 15초, 3회 연속 실행 테스트(Task 6·7·8) |
| 3-2 | 「status 없음 = 일시 오류」 추정으로 영구 오류에도 작업 번호 유지 | `NaverApiError.retryable` 명시(429·5xx·시간 초과·연결 실패·본문 끊김만 true), 실제 오류 경로 테스트(Task 3·8) |
