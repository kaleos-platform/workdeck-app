# 네이버 광고 관리 deck P1b (개요 · 검색어 성과 화면) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. UI Task(6~10)는 시작 전에 `DESIGN.md`와 `.claude/skills/workdeck-ui/SKILL.md`를 읽는다.

**Goal:** P1a가 쌓은 데이터를 읽기 전용 화면 2개로 보여 준다 — `/d/naver-ads`(개요), `/d/naver-ads/search-terms`(검색어 성과). 기준은 구매 전환 ROAS이고, 「데이터 없음·수집 실패」와 「실적 0」이 절대 같은 모양으로 보이지 않는다.

**Architecture:** 서버 컴포넌트 page가 `searchParams`를 파싱해 `src/lib/naver-ads/view-data.ts`(Prisma 조회, `spaceId` 범위)를 부르고, 조회 결과를 순수 함수(`coverage` → `overview-core`/`search-terms-core`)로 화면 모델로 바꿔 컴포넌트에 props로 넘긴다. API route는 만들지 않는다. 필터·정렬·페이지는 전부 URL 쿼리이고 `<Link>`/`router.replace`로 바꾼다. 클라이언트 컴포넌트는 필터(Select·Sheet), 차트(recharts), 캠페인 표 펼침뿐이다.

**Tech Stack:** Next.js 16 App Router(서버 컴포넌트), Prisma 7 `groupBy`, recharts 3(이미 설치), shadcn `Table`·`Badge`·`Select`·`Sheet`·`Popover`, jest + @testing-library/react.

**Spec:** `docs/decks/naver-ads/prd.md` §2·§5.1·§5.3·§7, 합의 와이어프레임 `docs/design/plans/naver-ads-p1b/`(plan.md의 ①~⑧과 「결정(에디 2027-01-01)」). 이 계획은 **P1b만** 다룬다.

## Global Constraints

- **읽기 전용.** DB 쓰기·네이버 API 호출·스키마 변경·마이그레이션·새 cron·새 의존성 없음. `released: false` 유지. 접근은 기존 `app/d/naver-ads/layout.tsx`의 `requireDeckAccess`가 막는다(쓰기 가드 작업 없음).
- 모든 Prisma 조회 `where`에 `spaceId`를 넣는다. `spaceId`는 `resolveDeckContext(NAVER_ADS_DECK_ID)`에서만 얻는다(쿼리 값으로 받지 않는다).
- 전환 조회에는 **항상 `reportType` 하나를 지정**한다. 개요 = `AD_CONVERSION`, 검색어 = `SHOPPINGKEYWORD_CONVERSION_DETAIL`. 둘을 한 합계에 넣지 않는다(P1a R5, 이중 집계).
- 화면 모델에서 `null` = 알 수 없음/계산 불가(「—」), `0` = 수집된 실제 0. 숫자 포맷 함수 하나(`format.ts`)만 이 변환을 한다. 컴포넌트에서 `?? 0`, `|| 0`으로 null을 0으로 바꾸지 않는다.
- 날짜는 KST `YYYY-MM-DD` 문자열. `plan.ts`의 `kstToday`·`addDays`·`ymdToDate`를 재사용한다(새 날짜 유틸 금지).
- UI: `DESIGN.md` — 상태 색 emerald/amber/red/blue + `dark:` 짝, 하드코딩 색 금지(차트는 `var(--chart-n)`·`var(--border)`), 숫자 `tabular-nums`, 카드 격자 대신 가벼운 지표 줄, 표는 `table-fixed` + `TableHead` `w-[Npx]` + `min-w`(합계 이상) + 첫 열 `sticky left-0 bg-background`(02-architecture §3.2), 아이콘 버튼 `aria-label`.
- 용어(`CONTEXT.md`): 검색어(키워드 아님), 구매 전환, 구매 ROAS, 전체 전환 ROAS, 데이터 없음.
- 주석·문서 한국어, 식별자 영어, `any` 금지. 커밋 `✨ feat(naver-ads): …`. 작업 중 브랜치 조작·`git add -A` 금지(바꾼 파일만 add).

## Review Focus

1. **없음과 0이 섞임** — 일지가 FAILED/PENDING/없음인 날이 0으로 합산되거나, 실제 0이 「—」로 나온다. (Task 2 전체, Task 3 `수집된 날에 행이 없으면 0`, Task 9 `0과 없음의 막대가 다르다`)
2. **이중 집계** — 두 전환 보고서를 합치거나 `reportType` 없이 조회. (Task 5 `전환 조회는 reportType 하나만`)
3. **ROAS 분자·분모 기간 불일치** — 전환을 모르는 날의 광고비가 분모에 들어가 ROAS가 낮게 나온다. (Task 2 `전환만 실패해도 그 날은 통째로 뺀다`, Task 5 `보관 시작 전 날은 광고비도 뺀다`·`연결일이 다른 두 계정`)
   3b. **일부 계정 누락이 완전한 것처럼 보임** — 한 계정만 실패해도 안내가 나와야 하고, 최근 7일 밖의 실패·영구 누락도 상태 줄에 보여야 한다. (Task 4 `한 계정만 완전`, Task 2 `등록은 끝났는데 오래된 FAILED 1건`)
4. **백필이 안 만든 일지** — P1a 백필은 활동일(광고비·전환 > 0)만, 보관 한도 안 보고서에만 일지를 만든다. 백필이 끝난 계정의 「세 보고서 모두 일지 없는 과거 날」은 광고비·전환 0이 확인된 날(`ZERO`)이지 「노출 없음」도 수집 실패도 아니다. 보관 한도 밖은 `BEFORE`, 매일 수집 기간의 일지 없음은 미수집이다. 계정마다 연결 시점이 다르다. (Task 2 `백필이 건너뛴 날은 ZERO`, `연결일이 다른 두 계정`, `명시 실패는 BEFORE보다 우선`)
5. **장바구니 섞인 ROAS가 기본** — 구매 ROAS는 `convType === 'purchase'`만. (Task 3 `구매는 purchase만`)
6. **다른 Space 데이터** — 조작한 `?campaign=`·`?brand=`로 다른 Space 행이 보이면 안 된다. (Task 5 `모든 조회에 spaceId`)

## 코드에서 확인한 사실 (다시 조사하지 말 것)

- 서버 page 패턴: `app/d/seller-ops/shipping/channel-orders/page.tsx` — `resolveDeckContext('<deck>')` → `'error' in ctx`면 `redirect` → `await searchParams` → lib 로더 → 뷰 컴포넌트. 같은 폴더 `loading.tsx`(pulse 막대). 오류 화면은 `app/d/recruiting/error.tsx`.
- `DeckShell`이 본문에 `p-4 md:p-8`을 준다. page에서 padding을 또 주지 않는다.
- 사이드바: `src/components/layout/sidebar.tsx` L371 `isInquirySidebar`, L761 블록(`RailLink` + 섹션 제목 `<p>`). 모바일 메뉴(`mobile-navigation.tsx`)는 같은 `Sidebar`를 쓰므로 따로 고칠 것 없음. 테스트 패턴 `src/components/layout/__tests__/sidebar-inquiry-nav.test.tsx`.
- 차트: recharts. 패턴 `src/components/inquiry/inquiry-daily-chart.tsx`(토큰 색, `role="img"` + 요약 `aria-label`, `useBelowSm`), 막대+선은 `src/components/sh/sales-analytics/channel-revenue-stacked-chart.tsx`(`ComposedChart`). jsdom에서는 recharts 본문이 그려지지 않아 렌더 테스트는 `aria-label`·범례만 본다(`inquiry-daily-chart-render.test.tsx`, `window.matchMedia` mock 필요).
- 인덱스: `NaverAdSearchTermDaily`·`NaverAdConversionDaily` `@@index([spaceId, date])`, `NaverAdCollectionLog` `@@unique([spaceId, customerId, date, reportType])`·`@@index([spaceId, status])`, `NaverAdEntity` `@@index([spaceId, customerId, type])`. 화면 조회는 전부 `spaceId + date 범위`라 **인덱스 추가 없음**.
- 백필(`src/lib/naver-ads/backfill.ts`): 기간 `[오늘-365, 어제]`, 캠페인별 `/stats` 일별에서 활동일만 골라 보관 한도 안 보고서 종류에 PENDING 일지를 만든다. 비활동일은 일지가 없다. 전부 끝나면 `NaverAdAccountState.backfillDoneAt`. 매일 수집(`dueItems`)은 어제부터 7일 × 보고서 3종 × 계정 전부를 대상으로 하므로, deck을 켠 뒤의 날짜는 항상 일지가 있다.
- 전환 보고서가 `NONE`이고 성과 보고서가 `OK`인 날 = 클릭은 있었고 전환 0건(실제 0). 성과 보고서가 `NONE`인 날 = 노출 자체가 없음(화면 용어 「노출 없음」).
- `NaverAdEntity.brandKey`는 ADGROUP만 채워진다(예 `ameaning`, `kreamd`). 화면 라벨은 같은 광고그룹의 `channelKey` 표시 문자열에서 ` (https://…)` 부분을 뗀 값(예 「크림드 kreamd」), channelKey가 없으면 brandKey(`Brand` 테이블 연결은 P2).
- `src/components/ui/`에 `tooltip`·`popover`·`sheet`·`select`·`table`·`badge` 있음. 페이지네이션·정보 아이콘 공용 컴포넌트는 없음.

## 설계 결정 (질문 1~10)

| #   | 결정                                                                                                                                                                                                                                                                                  | 이유                                                                                    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| 1   | 개요(지표·추이·캠페인/광고그룹 표)의 전환 = `AD_CONVERSION`, 검색어 표의 전환 = `SHOPPINGKEYWORD_CONVERSION_DETAIL`. 광고비·노출·클릭은 둘 다 `NaverAdSearchTermDaily`. 검색어 전환을 볼 수 있는 시작일은 **계정별** `doneDay − 45일`(Space 전체 시작일은 쓰지 않는다 — Codex 1차 #1) | 소재 전환은 365일 보관이라 90일 합계가 온전하고, 검색어 단위는 45일짜리 보고서에만 있다 |
| 2   | 판정 단위는 **(계정, 날짜) 칸**. 아래 「없음과 0 규칙」 표대로 `DATA`/`ZERO`/`OFF`/`UNKNOWN`/`BEFORE`로 나누고, `UNKNOWN`·`BEFORE` 칸은 광고비·전환을 **통째로** 합계에서 뺀다                                                                                                        | 일지가 계정×날짜×보고서 단위이고, 한쪽만 빼면 ROAS 분자·분모 기간이 어긋난다            |
| 3   | 구매 = `convType === 'purchase'`(직접 `convMethod 1` + 간접 `2` 합산, 둘을 따로도 보관). 전체 전환 ROAS = 모든 convType 금액 ÷ 광고비(회색 보조). 광고비는 저장값 그대로(VAT 포함). 분모 0이면 `null`(「—」)                                                                          | PRD §5.1                                                                                |
| 4   | 브랜드 = ADGROUP 엔티티 `brandKey`. 기간 = 어제(KST)까지 7/30/90일(기본 30). URL `?days=&brand=`, 검색어는 `&campaign=&adgroup=&q=&page=&sort=`(`sort=cost` 내림차순 기본, 오름차순은 `cost:asc`). 기본값은 URL에서 뺀다. 잘못된 값은 기본값으로                                      | PRD §3 브랜드 ≠ 계정                                                                    |
| 5   | 순수 함수(단위 테스트) + `view-data.ts`의 Prisma `groupBy`. 서버 컴포넌트가 직접 호출, API route 없음. 검색어 정렬·페이지는 합친 뒤 메모리에서(구매 ROAS 정렬은 두 테이블을 합쳐야 함). 인덱스·마이그레이션 없음                                                                      | `channel-orders` 패턴, 02-architecture §1                                               |
| 6   | 직접/간접 정의 문구는 상수 2개(`CONV_METHOD_HELP`)로만 두고, 값은 아래 「관리 세션이 채울 값」 V1을 쓴다. 비어 있으면 Task 7을 멈추고 보고                                                                                                                                            | 확인 안 된 정의를 사실처럼 쓰지 않는다                                                  |
| 6b  | 정의 표시는 ⓘ 버튼 + `Popover`(hover 전용 `Tooltip` 대신)                                                                                                                                                                                                                             | 터치 화면에서 Radix Tooltip은 탭으로 열리지 않는다. 키보드·탭·클릭 모두 열린다          |
| 7   | 사이드바 섹션 「네이버 광고 관리」: 개요 · 검색어 성과. 자리 표시 문구 삭제                                                                                                                                                                                                           | 단일 사이드바 섹션 원칙                                                                 |
| 8   | 읽기 전용, 쓰기 가드 작업 없음                                                                                                                                                                                                                                                        | Global Constraints                                                                      |
| 9   | 모바일: 같은 표, 가로 스크롤 + 첫 열 고정. 기간 버튼 3개는 항상 보이고 나머지 필터는 「필터」 버튼 → `Sheet`                                                                                                                                                                          | 에디 결정                                                                               |
| 10  | 빈 상태 6종(아래 표)                                                                                                                                                                                                                                                                  | DESIGN §7                                                                               |
| +   | 개요 표: 기간에 행이 있는 캠페인만, 광고비 내림차순, **광고비 > 0인 캠페인은 펼친 채** 시작. 행 클릭 → 검색어 성과(그 캠페인·광고그룹 필터)                                                                                                                                           | 에디: 「그룹이 곧 상품이라 한 화면에서 봐야 함」                                        |
| +   | 검색어 표의 모든 열(노출·클릭·광고비 포함)은 **검색어 전환을 아는 날만** 집계하고, 표 위에 「90일 중 41일 기준 · 검색어별 구매는 11월 17일부터」를 적는다                                                                                                                             | 한 행 안에 기간이 다른 숫자를 섞지 않는다                                               |

### grill-with-docs 결정 (에디 2027-01-01)

- 성과 보고서 NONE인 날의 화면 용어 = **「노출 없음」**(버린 안: 광고 꺼짐 — 켜져 있어도 노출이 없던 날까지 꺼짐으로 보임 / 데이터 없음 — 수집 안 됨과 헷갈림). 코드 식별자 `OFF`는 유지, 사용자에게 보이는 글자만 「노출 없음」. `CONTEXT.md` 갱신.
- 수집 안 된 날은 광고비까지 **통째로 제외 + ⚠**(버린 안: 광고비는 넣고 ROAS만 제외 — 숫자마다 기간이 달라짐). 검색어 표의 「전환 아는 날만 모든 열 집계」도 같은 원칙.
- 직접·간접 정의 = **ⓘ 누르면 열리는 Popover**(버린 안: hover Tooltip — 휴대폰에서 안 보임).
- 브랜드 라벨 = channelKey 표시 문자열(「크림드 kreamd」) — 관리 세션 판단(코드로 해결).

### 없음과 0 규칙 (Task 2가 구현, 화면 전체가 따른다)

`startDay = kstToday(backfillStartedAt)`, `doneDay = kstToday(backfillDoneAt)`. 보관 일수는 `plan.ts`의 `RETENTION_DAYS`(성과 180 · 검색어 전환 45 · 소재 전환 365)를 쓴다.

보고서 하나의 날짜 상태 `reportState(계정, 날짜, 보고서)` — 위에서부터 먼저 맞는 줄:

| 조건                                                                                                   | 결과                                                                                            |
| ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| 일지 `OK`                                                                                              | `DATA`                                                                                          |
| 일지 `NONE`                                                                                            | `NONE`                                                                                          |
| 일지 `FAILED` · `PENDING`                                                                              | `UNKNOWN` — 명시 일지는 아래 추론보다 항상 우선한다                                             |
| 일지 없음 + 계정 상태 없음 또는 `backfillDoneAt` 없음(`backfillCampaignsDone` 부분 진행은 보지 않는다) | `UNKNOWN`                                                                                       |
| 일지 없음 + 날짜 ≥ `startDay`(매일 수집이 일지를 만들었어야 하는 기간)                                 | `UNKNOWN`                                                                                       |
| 일지 없음 + 날짜 < `addDays(doneDay, -RETENTION_DAYS[보고서])`                                         | `BEFORE`(연결 시점에 이미 보관 기간이 지나 받을 수 없던 날)                                     |
| 일지 없음 + 같은 계정·날짜에 다른 보고서 일지가 하나라도 있음                                          | `UNKNOWN`                                                                                       |
| 일지 없음 + 그 밖(백필 창 안이고 세 보고서 모두 일지 없음)                                             | `ZERO` — 백필이 `/stats`로 광고비 0 · 전환 0을 확인하고 건너뛴 날. **노출이 있었는지는 모른다** |

- `BEFORE` 기준을 `startDay`가 아니라 `doneDay`로 잡는다: 백필은 캠페인을 하나씩 스캔하고 보관 한도를 스캔 시점으로 자르므로, 스캔이 여러 날 걸리면 늦게 스캔한 캠페인은 그만큼 한도가 밀린다. `doneDay` 기준이 같거나 더 보수적이다(하루에 끝나면 둘이 같다).
- Space 전체의 「보관 시작일」은 쓰지 않는다. 계정마다 연결 시점이 달라 시작일이 다르다.

칸 상태 `cellState(계정, 날짜, 전환 보고서 C)` — 성과 보고서 P = `SHOPPINGKEYWORD_DETAIL`. 위에서부터:

0. 그 칸에 캠페인 엔티티가 없는 성과·전환 행이 하나라도 있음(`unsyncedCells`) → `UNKNOWN`
1. P 또는 C의 일지가 `FAILED`·`PENDING` → `UNKNOWN`
2. P 또는 C가 `BEFORE` → `BEFORE`
3. P 또는 C가 `UNKNOWN` → `UNKNOWN`
4. P·C 모두 `ZERO` → `ZERO`
5. P가 `NONE` → `OFF`(화면 용어 「노출 없음」 — **성과 보고서의 명시 `NONE` 일지뿐**. 그 날의 전환 행은 합계에 넣는다 — 늦은 전환)
6. 그 밖 → `DATA`(행이 없으면 실제 0)

| 자리                                                                                                          | `DATA`                              | `ZERO`                                                    | `OFF`                                  | `UNKNOWN`                                                                                               | `BEFORE`                            |
| ------------------------------------------------------------------------------------------------------------- | ----------------------------------- | --------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| 합계(지표 줄·표)                                                                                              | 더한다                              | 0으로 더한다(행이 없다)                                   | 전환만 더한다                          | 뺀다                                                                                                    | 뺀다                                |
| 지표 줄                                                                                                       | 값                                  | 값(0)                                                     | —                                      | 값 옆 amber ⚠ 「수집 안 된 N일 제외」                                                                   | (검색어 화면 안내 줄)               |
| 추이 차트(날짜 상태 우선순위 `UNKNOWN` > `BEFORE` > `DATA` > `ZERO` > `OFF`, `BEFORE`는 `UNKNOWN`처럼 그린다) | 막대(0이면 높이 2px 막대) + ROAS 점 | 2px 막대, 툴팁 「광고비·구매 0(노출 수 미확인)」          | 막대·점 없음(빈칸), 툴팁 「노출 없음」 | 빗금 띠, 막대·점 없음                                                                                   | 빗금 띠                             |
| 표                                                                                                            | 값                                  | 표 위 회색 「노출 수 미집계 N일(광고비·구매 0은 확인됨)」 | —                                      | 그 행의 계정에 `UNKNOWN` 칸이 있으면 이름 옆 ⚠(Popover 「이 계정은 N일이 수집되지 않아 빠져 있습니다」) | 표 위 안내 줄(행마다 표시하지 않음) |

`DATA`·`ZERO` 칸이 하나도 없고 전환 행도 없으면 지표는 0이 아니라 전부 「—」(`totals: null`)이다.

**캠페인 범위(Codex 2차 #1)**: 두 화면 모두 성과 행과 전환 행에 **같은 캠페인 집합** — `NaverAdEntity`의 `type CAMPAIGN`·`campaignType 'SHOPPING'` — 을 적용한다(`shoppingCampaignIds`, 순수 함수에서 거른다). `AD_CONVERSION`은 계정 전체 소재 전환이라 WEB_SITE 등 다른 유형의 구매가 섞여 저장된다(`collect.ts`는 유형으로 거르지 않는다). `SHOPPINGKEYWORD_DETAIL`·`SHOPPINGKEYWORD_CONVERSION_DETAIL`은 쇼핑검색 전용 보고서라 다른 유형 행이 없지만 같은 필터를 똑같이 건다(분자·분모 범위가 코드상 하나). 캠페인 엔티티가 아직 없는 행(동기화 전 새 캠페인 — `CAMPAIGN` 엔티티 자체가 없음)이 있는 **(계정, 날짜) 칸은 통째로 `UNKNOWN`**이다(Codex 3차): 수집 실패와 똑같이 그 칸의 광고비·전환을 함께 빼고 ⚠·「수집 안 된 N일 제외」에 들어가며, 표 위와 빈 상태 위에 amber 「캠페인 정보가 아직 없는 캠페인 N개(다음 수집 때 반영)」를 보여 준다. 행만 빼면 실제 실적이 있는데 「광고비와 구매가 없었습니다」(`NO_SPEND`)로 보이고, SHOPPING으로 간주하면 다른 유형 구매가 비용 없이 분자에 들어간다. 엔티티가 있고 유형이 SHOPPING이 아닌 캠페인의 행은 그냥 걸러 내고 칸 상태에 영향을 주지 않는다. 따라서 `NO_SPEND`는 실제로 빈 `DATA`·`ZERO` 칸에서만 나오고, 전부 미동기화면 `NOT_COLLECTED`가 된다. 대상 계정 = `NaverAdAccountState`가 있는 계정 중, 브랜드·캠페인·광고그룹 필터가 있으면 그 엔티티가 속한 계정.

### 빈 상태

| 코드            | 조건                                                                      | 문구(제목 / 설명 / 행동)                                                                                    |
| --------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `NO_ACCOUNT`    | Space에 `NaverAdAccountState` 0행                                         | 아직 수집된 광고 데이터가 없습니다 / 매일 새벽 자동으로 수집합니다. 첫 수집 뒤 이 화면에 나타납니다 / 없음  |
| `NOT_COLLECTED` | 기간의 모든 칸이 `UNKNOWN`·`BEFORE`                                       | 이 기간은 아직 수집되지 않았습니다 / 지난 데이터 채우기 n/m 또는 수집 실패 N일(상태 줄과 같은 값) / 없음    |
| `NO_ACTIVITY`   | 아는 칸이 전부 `OFF`이고 전환 행 없음                                     | 이 기간에는 광고 노출이 없었습니다 / 광고가 꺼져 있었거나 노출되지 않았습니다 / [90일로 보기](days≠90일 때) |
| `NO_SPEND`      | 아는 칸에 `DATA`·`ZERO`가 있는데 표에 나올 행이 없음(지표는 0으로 보인다) | 이 기간에는 광고비와 구매가 없었습니다 / 노출 수는 확인되지 않은 날이 있을 수 있습니다 / [90일로 보기]      |
| `NO_MATCH`      | 검색어 화면, 필터·검색 결과 0행                                           | 조건에 맞는 검색어가 없습니다 / 검색어나 필터를 바꿔 보세요 / [필터 지우기]                                 |
| 오류            | 조회 예외                                                                 | `error.tsx` — 화면을 불러오지 못했습니다 / [다시 시도]                                                      |

## 관리 세션이 채울 값

| #   | 값                                                     | 상태                                                                                                                                                                                                                                                                                                                                    |
| --- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| V1  | 직접 전환 · 간접 전환 정의 문구(각 한 문장) + 출처 URL | 직접: 「광고를 클릭하고 30분 안에 일어난 전환입니다.」 · 간접: 「광고를 클릭하고 30분이 지난 뒤, 계정에 설정한 전환 추적 기간(7~20일) 안에 일어난 전환입니다.」 · sourceUrl: `https://www.i-boss.co.kr/ab-74577-287` (2027-01-01 관리 세션 확인: 업계 자료 여러 곳 일치, 네이버 공식 원문은 검색되지 않아 기본 일수는 문구에 넣지 않음) |

## File Structure

| 파일                                                                                                                         | 책임                                                                                                                                                                                             |
| ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/lib/deck-routes.ts` (수정)                                                                                              | `NAVER_ADS_SEARCH_TERMS_PATH`                                                                                                                                                                    |
| `src/lib/naver-ads/view-params.ts` (생성)                                                                                    | URL 쿼리 파싱·기간·링크 만들기(순수)                                                                                                                                                             |
| `src/lib/naver-ads/coverage.ts` (생성)                                                                                       | 일지 → 칸 상태, 수집 상태 줄 모델(순수)                                                                                                                                                          |
| `src/lib/naver-ads/metrics.ts` (생성)                                                                                        | 지표 합산·비율(순수)                                                                                                                                                                             |
| `src/lib/naver-ads/overview-core.ts`, `search-terms-core.ts` (생성)                                                          | 화면 모델 만들기(순수)                                                                                                                                                                           |
| `src/lib/naver-ads/view-data.ts` (생성)                                                                                      | Prisma 조회 + 위 순수 함수 호출(`server-only`)                                                                                                                                                   |
| `src/lib/naver-ads/format.ts` (생성)                                                                                         | 숫자·날짜 표기, `null` → 「—」                                                                                                                                                                   |
| `src/components/naver-ads/*.tsx` (생성)                                                                                      | `status-line` · `empty-state` · `conv-help` · `amount-split` · `partial-mark` · `filters`(client) · `kpi-row` · `daily-chart`(client) · `campaign-table`(client) · `search-term-table` · `pager` |
| `app/d/naver-ads/page.tsx` (수정), `loading.tsx` · `error.tsx` · `search-terms/page.tsx` · `search-terms/loading.tsx` (생성) | 진입점                                                                                                                                                                                           |
| `src/components/layout/sidebar.tsx` (수정)                                                                                   | 사이드바 섹션                                                                                                                                                                                    |
| `**/__tests__/*.test.ts(x)`                                                                                                  | 단위·렌더 테스트                                                                                                                                                                                 |
| `docs/decks/naver-ads/prd.md`, `DESIGN.md` §8 (수정)                                                                         | 상태·결정 기록                                                                                                                                                                                   |

---

### Task 1: URL 쿼리 · 기간 · 링크 (순수)

**Files:** Modify `src/lib/deck-routes.ts`(Naver Ads 블록) · Create `src/lib/naver-ads/view-params.ts` · Test `src/lib/naver-ads/__tests__/view-params.test.ts`

**Interfaces — Produces:**

```ts
// deck-routes.ts
export const NAVER_ADS_SEARCH_TERMS_PATH = `${NAVER_ADS_BASE_PATH}/search-terms`

// view-params.ts
export const RANGE_DAYS = [7, 30, 90] as const
export type RangeDays = (typeof RANGE_DAYS)[number]
export const SORT_KEYS = [
  'cost',
  'impressions',
  'clicks',
  'purchaseCount',
  'purchaseAmount',
  'purchaseRoas',
  'allRoas',
] as const
export type SortKey = (typeof SORT_KEYS)[number]
export const PAGE_SIZE = 50
export type RawQuery = Record<string, string | string[] | undefined>
export type ViewParams = { days: RangeDays; brand: string | null }
export type SearchTermParams = ViewParams & {
  campaign: string | null
  adgroup: string | null
  q: string
  page: number
  sort: SortKey
  dir: 'asc' | 'desc'
}
export function parseViewParams(sp: RawQuery): ViewParams
export function parseSearchTermParams(sp: RawQuery): SearchTermParams
/** to = 어제(KST), from = to - (days-1). dates 는 오름차순 */
export function dateRange(now: Date, days: RangeDays): { from: string; to: string; dates: string[] }
/** 기본값(days 30, page 1, sort cost desc, 빈 값)은 쿼리에서 뺀다 */
export function overviewHref(p: Partial<ViewParams>): string
export function searchTermsHref(p: Partial<SearchTermParams>): string
```

- [ ] **Step 1: 실패하는 테스트**

| 테스트                     | 입력                                                                                                                  | 기대                                                                                                          |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| 기본값                     | `{}`                                                                                                                  | `days 30, brand null`, 검색어 `page 1, sort 'cost', dir 'desc', q ''`                                         |
| 잘못된 days                | `days: '15'` · `'abc'` · `['7','90']`                                                                                 | 30 · 30 · 7(배열은 첫 값)                                                                                     |
| id 형식                    | `campaign: 'cmp-a001'` / `'a b;--'` / 65자                                                                            | 그대로 / null / null (`/^[A-Za-z0-9_-]{1,64}$/`. brand·adgroup도 같음)                                        |
| q                          | `'  원피스  '` / 101자                                                                                                | `'원피스'` / 앞 100자                                                                                         |
| page                       | `'0'` · `'-3'` · `'2.5'` · `'x'`                                                                                      | 전부 1                                                                                                        |
| sort                       | `'purchaseRoas:asc'` / `'cost'` / `'hack'`                                                                            | `purchaseRoas, asc` / `cost, desc` / `cost, desc`                                                             |
| UTC 19시의 어제는 KST 기준 | `now = 2027-01-01T19:30:00Z`, 7                                                                                       | `to '2027-01-01'`, `from '2026-12-26'`, `dates.length 7`                                                      |
| 링크는 기본값을 뺀다       | `overviewHref({ days: 30, brand: null })` / `searchTermsHref({ days: 7, adgroup: 'grp-1', q: '수분 크림', page: 1 })` | `'/d/naver-ads'` / `'/d/naver-ads/search-terms?days=7&adgroup=grp-1&q=%EC%88%98%EB%B6%84+%ED%81%AC%EB%A6%BC'` |

- [ ] **Step 2: 실패 확인** — `npx jest src/lib/naver-ads/__tests__/view-params.test.ts` → FAIL(모듈 없음).
- [ ] **Step 3: 구현** — `URLSearchParams`로 링크를 만든다. 쿼리 순서는 `days, brand, campaign, adgroup, q, sort, page` 고정.
- [ ] **Step 4: 통과 확인** — 같은 명령 PASS.
- [ ] **Step 5: Commit** — `✨ feat(naver-ads): 화면 URL 쿼리·기간 계산`

---

### Task 2: 칸 상태와 수집 상태 줄 (순수)

**Files:** Create `src/lib/naver-ads/coverage.ts` · Test `src/lib/naver-ads/__tests__/coverage.test.ts`

**Interfaces:**

- Consumes: `ReportType`, `CollectStatus`, `RETENTION_DAYS`, `withinRetention`, `kstToday`, `addDays` (`./plan`) — 보관 일수를 새로 정의하지 않는다
- Produces:

```ts
export type LogRow = {
  customerId: string
  date: string
  reportType: ReportType
  status: CollectStatus
}
export type AccountRow = {
  customerId: string
  backfillStartedAt: Date | null
  backfillDoneAt: Date | null
}
export type CellState = 'DATA' | 'ZERO' | 'OFF' | 'UNKNOWN' | 'BEFORE'
export type ConvReport = 'AD_CONVERSION' | 'SHOPPINGKEYWORD_CONVERSION_DETAIL'
export type Coverage = {
  customerIds: string[] // 대상 계정
  dates: string[]
  cell(customerId: string, date: string): CellState
  /** DATA·ZERO·OFF 인 날짜(계정별) — 조회 조건과 합산에 쓴다 */
  knownDates(customerId: string): string[]
  /** 대상 계정을 합친 날짜 상태. 우선순위 UNKNOWN > BEFORE > DATA > ZERO > OFF */
  dayState(date: string): CellState
  unknownDates(customerId?: string): string[] // UNKNOWN 칸이 있는 날짜(중복 없이 오름차순)
  beforeDates(customerId?: string): string[]
  zeroDates(): string[] // ZERO 칸이 있는 날짜
  completeDates(): string[] // 모든 대상 계정이 DATA·ZERO·OFF 인 날짜
  /** 그 계정의 conv 보고서 수집 가능 시작일 = addDays(doneDay, -RETENTION_DAYS[conv]). 백필 미완료면 null */
  convStart(customerId: string): string | null
}
export function buildCoverage(input: {
  logs: LogRow[] // 기간 안 일지, 보고서 3종 전부(ZERO 판정에 필요)
  unsyncedCells?: { customerId: string; date: string }[] // 캠페인 엔티티 없는 행이 있는 칸 → UNKNOWN
  accounts: AccountRow[]
  customerIds: string[]
  dates: string[]
  conv: ConvReport
}): Coverage

export type CollectionStatus = {
  lastCollectedDate: string | null // OK·NONE 일지가 있는 가장 최근 날짜
  missingRecent: string[] // 어제부터 7일 중 보고서 3종 가운데 하나라도 UNKNOWN 인 날짜
  /** null = 모든 계정 backfillDoneAt 있음 + 7일 창 밖 보관 한도 안 PENDING·FAILED 0 + gaps 0 */
  backfill: { done: number; total: number } | null
  retrying: number // 7일 창 밖 · 보관 한도 안 FAILED 일지의 날짜 수(수집 cron 이 하루 1회 재시도)
  /** 일지 자체가 없는 공백: backfillDoneAt 있는 계정의 [startDay, 어제-7] × 보고서 3종 중 일지 없음 + 보관 한도 안. 날짜 수. 수집 cron 은 7일 창만 채워서 자동 복구되지 않는다 */
  gaps: number
  lost: number // 보관 한도가 지난 FAILED·PENDING 일지 + 보관 한도가 지난 무일지 공백의 날짜 수(다시 받을 수 없음)
  termConvStarts: { customerId: string; start: string }[] // 백필 끝난 계정의 검색어 전환 시작일
}
/** 캠페인 엔티티(유형 무관)가 없는 campaignId 를 가진 행의 칸과 그 캠페인 수 */
export function findUnsynced(
  rows: { customerId: string; date: string; campaignId: string }[],
  knownCampaignIds: Set<string>
): { cells: { customerId: string; date: string }[]; campaigns: number }

export function buildCollectionStatus(input: {
  now: Date
  accounts: AccountRow[]
  recentLogs: LogRow[] // 어제부터 7일치
  lastCollectedDate: string | null
  oldDoneCount: number // 7일 창 밖 OK·NONE 일지 수
  oldOpenLogs: LogRow[] // 7일 창 밖 FAILED·PENDING 일지
  /** 가장 이른 startDay 부터 어제-7 까지 존재하는 일지의 키(상태 무관) — 무일지 공백 계산용 */
  dailyLogKeys: { customerId: string; date: string; reportType: ReportType }[]
}): CollectionStatus
```

- [ ] **Step 1: 실패하는 테스트** — 위 「없음과 0 규칙」 표를 그대로 옮긴다. 기본 계정 `A`: `backfillStartedAt = backfillDoneAt = 2026-12-31T20:00Z`(KST 2027-01-01 → `startDay = doneDay = '2027-01-01'`, 검색어 전환 시작 `'2026-11-17'`). 「성과」 = `SHOPPINGKEYWORD_DETAIL`, 「전환」 = `conv`로 준 보고서.

| 테스트                                         | 입력                                                                                                                                                                            | 기대                                                                                                   |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| OK+OK는 DATA                                   | 성과 OK, 전환 OK                                                                                                                                                                | `DATA`                                                                                                 |
| 전환 NONE은 실제 0                             | 성과 OK, 전환 NONE                                                                                                                                                              | `DATA`                                                                                                 |
| 성과 NONE만 노출 없음                          | 성과 NONE, 전환 NONE                                                                                                                                                            | `OFF`                                                                                                  |
| 전환만 실패해도 그 날은 통째로 뺀다            | 성과 OK, 전환 FAILED                                                                                                                                                            | `UNKNOWN`                                                                                              |
| PENDING은 미수집                               | 성과 PENDING                                                                                                                                                                    | `UNKNOWN`                                                                                              |
| 백필이 건너뛴 날은 ZERO(노출 없음 아님)        | 12-20, 세 보고서 모두 일지 없음                                                                                                                                                 | `ZERO`                                                                                                 |
| 계약: 노출만 있고 비용·전환 0인 날             | P1a `activityDays([{ date: '2026-12-20', salesAmt: 0, ccnt: 0 }, { date: '2026-12-21', salesAmt: 500, ccnt: 0 }])` → `backfillItems`로 만든 일지(12-21만 생김)를 OK로 바꿔 입력 | 12-20 `ZERO`(`OFF` 아님), 12-21 `DATA`                                                                 |
| 백필 완료 전의 일지 없는 날                    | `backfillDoneAt: null`, 12-20 일지 없음                                                                                                                                         | `UNKNOWN`                                                                                              |
| 매일 수집 기간의 일지 없는 날                  | 2027-01-02(≥ `startDay`), 일지 없음                                                                                                                                             | `UNKNOWN`                                                                                              |
| 계정 상태가 없으면 미수집                      | `accounts: []`                                                                                                                                                                  | `UNKNOWN`                                                                                              |
| 다른 보고서만 일지가 있으면 미수집             | 12-20 성과 OK, `AD_CONVERSION` 일지 없음(conv `AD_CONVERSION`)                                                                                                                  | `UNKNOWN`                                                                                              |
| 45일 경계                                      | conv 검색어, 11-17 일지 없음 / 11-16 성과 OK·검색어 전환 일지 없음                                                                                                              | `ZERO` / `BEFORE`                                                                                      |
| 연결일이 다른 두 계정                          | A `doneDay` 2026-12-01(시작 10-17), B `doneDay` 2027-01-01(시작 11-17). 11-10: A 성과 OK+검색어 전환 OK, B 성과 OK·검색어 전환 일지 없음                                        | A `DATA`, B `BEFORE`(`DATA`·`ZERO` 아님). `convStart('A') '2026-10-17'`, `convStart('B') '2026-11-17'` |
| 명시 실패는 BEFORE보다 우선                    | B 11-10 검색어 전환 일지 FAILED                                                                                                                                                 | `UNKNOWN`                                                                                              |
| 스캔이 여러 날 걸린 계정                       | `startDay` 12-30, `doneDay` 01-01, 11-16 성과 OK·검색어 전환 일지 없음                                                                                                          | `BEFORE`(기준은 `doneDay`)                                                                             |
| 개요는 365일 기준                              | conv `AD_CONVERSION`, 11-10 OK+OK                                                                                                                                               | `DATA`                                                                                                 |
| 날짜 상태 합치기                               | A `DATA`+B `UNKNOWN` / A `OFF`+B `DATA` / A `ZERO`+B `OFF` / A `OFF`+B `OFF` / A `DATA`+B `BEFORE`                                                                              | `UNKNOWN` / `DATA` / `ZERO` / `OFF` / `BEFORE`                                                         |
| known·unknown·complete                         | A: DATA, ZERO, OFF, UNKNOWN 4일 / B: 4일 모두 DATA                                                                                                                              | `knownDates('A')` 3개, `unknownDates()` 1개, `completeDates()` 3개, `zeroDates()` 1개                  |
| 미동기화 캠페인 행이 있는 칸은 UNKNOWN         | 12-21 성과 OK+전환 OK, `unsyncedCells [{ A, 12-21 }]` / 12-20(`ZERO`였을 날)도 같은 입력                                                                                        | 둘 다 `UNKNOWN`, `unknownDates()`에 포함, `knownDates('A')`에서 빠짐                                   |
| findUnsynced                                   | 행: `cmp-1`(엔티티 있음) 12-20, `cmp-new` 12-21 두 행, `cmp-new2` 12-21                                                                                                         | `cells [{ A, 12-21 }]`(중복 없음), `campaigns 2`                                                       |
| 상태 줄: 누락일                                | 어제 `AD_CONVERSION` FAILED, 나머지 OK                                                                                                                                          | `missingRecent = [어제]`                                                                               |
| 상태 줄: 백필 진행                             | `oldDoneCount 40`, `oldOpenLogs` PENDING 60개(보관 한도 안)                                                                                                                     | `backfill = { done: 40, total: 100 }`, `retrying 0`, `lost 0`                                          |
| 상태 줄: 완료                                  | 모든 계정 `backfillDoneAt` + `oldOpenLogs []`                                                                                                                                   | `backfill = null`, `retrying 0`, `lost 0`                                                              |
| 상태 줄: 등록은 끝났는데 오래된 FAILED 1건     | `backfillDoneAt` 있음, PENDING 0, 20일 전 성과 FAILED 1건                                                                                                                       | `backfill ≠ null`(`{ done: N, total: N+1 }`), `retrying 1`                                             |
| 상태 줄: 보관 지난 실패는 영구 누락            | 50일 전 검색어 전환 FAILED 1건 + 46일 전 PENDING 1건                                                                                                                            | `lost 2`, `retrying 0`, `backfill = null`(다시 받을 수 없어 진행 중으로 세지 않는다)                   |
| 상태 줄: 같은 날 여러 보고서 실패              | 20일 전 성과·`AD_CONVERSION` 둘 다 FAILED                                                                                                                                       | `retrying 1`(날짜 수)                                                                                  |
| 상태 줄: 검색어 전환 시작일                    | 계정 A(완료)·C(`backfillDoneAt null`)                                                                                                                                           | `termConvStarts = [{ customerId: 'A', start: '2026-11-17' }]`                                          |
| 상태 줄: cron이 10일 멈췄다 7일만 복구         | `startDay` 2026-12-01, 어제 = 2027-01-10. `dailyLogKeys`에 12-01~12-31 전부 있고 01-01~01-03은 없음(01-04~01-10은 최근 7일)                                                     | `gaps 3`, `lost 0`, `backfill ≠ null`(완료 아님), `retrying 0`                                         |
| 상태 줄: 그 공백이 보관 한도를 넘김            | 위와 같고 어제 = 2027-03-01                                                                                                                                                     | `lost 3`(검색어 전환 45일 초과), `gaps 3`(성과·소재 전환은 아직 한도 안)                               |
| 상태 줄: 백필 창의 무일지는 공백이 아니다      | `startDay` 이전 날짜에 일지 없음                                                                                                                                                | `gaps 0`(그 날들은 `ZERO`/`BEFORE` 규칙)                                                               |
| 상태 줄: 백필 미완료 계정은 공백을 세지 않는다 | `backfillDoneAt null`                                                                                                                                                           | `gaps 0`, `backfill ≠ null`                                                                            |

- [ ] **Step 2: 실패 확인** — `npx jest src/lib/naver-ads/__tests__/coverage.test.ts` → FAIL.
- [ ] **Step 3: 구현** — 일지를 `customerId|date|reportType` Map으로 만들고 규칙 표 순서대로 판정한다. 보관 일수는 `RETENTION_DAYS`, 한도 판정은 `withinRetention`(`./plan`)을 그대로 쓴다(숫자 45·180·365를 다시 적지 않는다). `backfill.total` = `oldDoneCount` + 보관 한도 안 `oldOpenLogs` 수.
- [ ] **Step 4: 통과 확인** — PASS.
- [ ] **Step 5: Commit** — `✨ feat(naver-ads): 수집 일지 기준 없음·0 판정`

---

### Task 3: 지표 합산 + 개요 모델 (순수)

**Files:** Create `src/lib/naver-ads/metrics.ts`, `src/lib/naver-ads/overview-core.ts` · Test `src/lib/naver-ads/__tests__/overview-core.test.ts`

**Interfaces:**

- Consumes: `Coverage`, `CollectionStatus` (Task 2), `ViewParams`·`dateRange` 결과 (Task 1)
- Produces:

```ts
// metrics.ts
export type Metrics = {
  impressions: number
  clicks: number
  cost: number
  purchaseCount: number
  purchaseAmount: number // convType purchase, 직접+간접(+그 밖 convMethod)
  purchaseDirect: number
  purchaseIndirect: number // convMethod 1 / 2 금액
  allConvAmount: number // 모든 convType 금액
}
export type Ratios = { purchaseRoas: number | null; allRoas: number | null; cpc: number | null }
export type PerfInput = { impressions: number; clicks: number; cost: number }
export type ConvInput = {
  convMethod: number
  convType: string
  convCount: number
  convAmount: number
}
export function emptyMetrics(): Metrics
export function addPerf(m: Metrics, r: PerfInput): void
export function addConv(m: Metrics, r: ConvInput): void
/** ROAS 는 % (금액 ÷ 광고비 × 100). 분모 0 이면 null */
export function ratios(m: Metrics): Ratios

// overview-core.ts
export type EntityLite = {
  customerId: string
  type: 'CAMPAIGN' | 'ADGROUP'
  entityId: string
  campaignType: string | null // CAMPAIGN 만: 'SHOPPING' · 'WEB_SITE' …
  parentId: string | null
  name: string
  brandKey: string | null
}
type Key = { customerId: string; date: string; campaignId: string; adgroupId: string }
export type PerfDay = Key & PerfInput
export type ConvDay = Key & ConvInput
export type EmptyReason = 'NO_ACCOUNT' | 'NOT_COLLECTED' | 'NO_ACTIVITY' | 'NO_SPEND' | 'NO_MATCH'
export type AdgroupRow = Metrics &
  Ratios & { id: string; name: string; brandKey: string | null; partial: boolean }
export type CampaignRow = Metrics &
  Ratios & { id: string; name: string; partial: boolean; adgroups: AdgroupRow[] }
export type DailyPoint = {
  date: string
  state: 'DATA' | 'ZERO' | 'OFF' | 'UNKNOWN'
  cost: number | null
  purchaseAmount: number | null
  purchaseRoas: number | null
}
export type OverviewView = {
  range: { from: string; to: string; days: number }
  brands: { key: string; label: string }[] // ADGROUP brandKey + channelKey 라벨(위 규칙), key 오름차순
  totals: (Metrics & Ratios) | null // null = DATA 칸도 전환 행도 없음
  unknownDates: string[]
  zeroDates: string[] // 광고비·구매 0 확인, 노출 수 미확인인 날
  unsyncedCampaigns: number // 캠페인 엔티티가 없어 뺀 캠페인 수(성과·전환 행 기준)
  daily: DailyPoint[]
  campaigns: CampaignRow[] // 광고비 내림차순, 광고그룹도 같음
  empty: EmptyReason | null
}
/** type CAMPAIGN 이고 campaignType === 'SHOPPING' 인 캠페인 id. 성과·전환 행 모두 이 집합에 있는 campaignId 만 쓴다 */
export function shoppingCampaignIds(entities: EntityLite[]): Set<string>
/** brand 필터에 맞는 광고그룹 id 와 그 계정. brand 가 null 이면 전체 */
export function scopeByBrand(
  entities: EntityLite[],
  brand: string | null
): { adgroupIds: Set<string> | null; customerIds: Set<string> | null }
export function buildOverview(input: {
  range: { from: string; to: string; dates: string[] }
  brand: string | null
  coverage: Coverage
  entities: EntityLite[]
  perf: PerfDay[]
  conv: ConvDay[]
  hasAccounts: boolean
  unsyncedCampaigns: number // findUnsynced 결과(조회 단계에서 계산해 coverage 에도 반영돼 있다)
}): OverviewView
```

- [ ] **Step 1: 실패하는 테스트**

| 테스트                              | 입력                                                                                                                                                                     | 기대                                                                                                                                          |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 구매는 purchase만                   | conv: `purchase` 30,000 + `add_to_cart` 50,000, cost 10,000                                                                                                              | `purchaseAmount 30000`, `allConvAmount 80000`, `purchaseRoas 300`, `allRoas 800`                                                              |
| 직접·간접을 나눠 갖는다             | purchase method1 20,000 · method2 10,000 · method3 5,000                                                                                                                 | `purchaseDirect 20000`, `purchaseIndirect 10000`, `purchaseAmount 35000`                                                                      |
| 분모 0은 null                       | cost 0, purchase 10,000 / clicks 0                                                                                                                                       | `purchaseRoas null` / `cpc null`                                                                                                              |
| 수집된 날에 행이 없으면 0           | 3일 모두 `DATA`, perf·conv 빈 배열                                                                                                                                       | `totals.cost === 0`(null 아님), `daily[i].cost === 0`, `daily[i].purchaseRoas === null`, `empty === null`                                     |
| UNKNOWN 칸은 통째로 뺀다            | 1/1 `DATA` cost 100, 1/2 `UNKNOWN`인데 perf cost 900·conv 행이 DB에 있음                                                                                                 | `totals.cost 100`, 1/2 `daily = { state 'UNKNOWN', cost null, purchaseAmount null, purchaseRoas null }`, `unknownDates ['…01-02']`            |
| OFF 날의 늦은 전환은 더한다         | 1/3 `OFF`, conv purchase 12,000                                                                                                                                          | `totals.purchaseAmount`에 포함, `daily` 1/3 `state 'OFF', cost null, purchaseAmount 12000`                                                    |
| ZERO 날은 0이고 빈칸이 아니다       | 12/20 `ZERO`(일지·행 없음)                                                                                                                                               | `daily = { state 'ZERO', cost 0, purchaseAmount 0, purchaseRoas null }`, `zeroDates ['2026-12-20']`, 합계에 0으로 포함, `unknownDates`에 없음 |
| 계정이 둘일 때 행 단위 ⚠            | A 전부 `DATA`, B에 `UNKNOWN` 1일                                                                                                                                         | A 캠페인 `partial false`, B 캠페인·광고그룹 `partial true`                                                                                    |
| 브랜드 필터                         | adgroup g1 `ameaning`, g2 `kreamd`, brand `ameaning`                                                                                                                     | g2 행·합계 제외, 캠페인 합계 = 남은 광고그룹 합, `brands = ['ameaning','kreamd']`(필터와 무관하게 전체)                                       |
| 엔티티에 없는 광고그룹              | perf에 `grp-x`, 엔티티 없음                                                                                                                                              | brand null: 이름 = id로 포함 / brand 지정: 제외                                                                                               |
| 쇼핑검색 캠페인만 센다              | 같은 계정: SHOPPING 캠페인 cost 10,000 + purchase 30,000, WEB_SITE 캠페인 purchase 50,000(성과 행 없음)                                                                  | `totals.purchaseAmount 30000`, `purchaseRoas 300`, `campaigns`에 WEB_SITE 없음, `daily` 구매에도 없음, `unsyncedCampaigns 0`                  |
| 미동기화 캠페인: 일부               | `coverage`가 1/2를 `UNKNOWN`으로 준 상태(`unsyncedCells`), 1/1 `cmp-1` cost 100, 1/2 `cmp-1` cost 300 + `cmp-new` cost 5,000·purchase 9,000, `unsyncedCampaigns: 1` 입력 | `totals.cost 100`(1/2는 `cmp-1` 것도 함께 빠짐), `unknownDates`에 1/2, `view.unsyncedCampaigns 1`, `empty null`                               |
| 미동기화 캠페인: 전부               | 기간의 모든 행이 `cmp-new`, 행이 있는 칸 전부 `UNKNOWN`·나머지 칸 없음                                                                                                   | `totals null`, `empty 'NOT_COLLECTED'`(`NO_SPEND` 아님), `unsyncedCampaigns 1`                                                                |
| 유형이 다른 캠페인은 칸 상태와 무관 | WEB_SITE 캠페인(엔티티 있음) 전환만 있는 `DATA` 칸                                                                                                                       | 그 칸은 `DATA` 그대로, 합계 0, `unsyncedCampaigns 0`                                                                                          |
| 정렬                                | 캠페인 cost 100·300·200                                                                                                                                                  | 300, 200, 100. 광고그룹도 cost 내림차순                                                                                                       |
| 빈 상태                             | `hasAccounts false` / 모든 칸 `UNKNOWN` / 모든 칸 `OFF` + 행 없음 / 모든 칸 `ZERO`                                                                                       | `'NO_ACCOUNT'` / `'NOT_COLLECTED'`, `totals null` / `'NO_ACTIVITY'`, `totals null` / `'NO_SPEND'`, `totals.cost === 0`(null 아님)             |
| 합계 = 캠페인 행의 합               | 임의 2계정 3캠페인                                                                                                                                                       | `totals.cost === sum(campaigns.cost)`                                                                                                         |

- [ ] **Step 2: 실패 확인** — `npx jest src/lib/naver-ads/__tests__/overview-core.test.ts` → FAIL.
- [ ] **Step 3: 구현** — 행마다 `coverage.cell(customerId, date)`가 `DATA`·`ZERO`·`OFF`일 때만 더한다(`ZERO`·`OFF` 날에는 성과 행이 없지만 같은 조건으로 처리). `daily`는 `coverage.dayState(date)`가 `UNKNOWN`·`BEFORE`면 `state 'UNKNOWN'` + 값 전부 null, `OFF`면 `cost null`, `ZERO`면 `cost 0`. 이 함수들은 `spaceId`를 받지 않는다(격리는 Task 5).
- [ ] **Step 4: 통과 확인** — PASS.
- [ ] **Step 5: Commit** — `✨ feat(naver-ads): 지표 합산과 개요 화면 모델`

---

### Task 4: 검색어 성과 모델 (순수)

**Files:** Create `src/lib/naver-ads/search-terms-core.ts` · Test `src/lib/naver-ads/__tests__/search-terms-core.test.ts`

**Interfaces:**

- Consumes: `Metrics`·`Ratios`·`addPerf`·`addConv`·`ratios`, `EntityLite`·`EmptyReason`, `Coverage`, `SearchTermParams`·`PAGE_SIZE`
- Produces:

```ts
type TermKey = { customerId: string; searchTerm: string; campaignId: string; adgroupId: string }
export type TermPerf = TermKey & PerfInput // 조회 단계에서 이미 아는 날만 합쳐 온 값
export type TermConv = TermKey & ConvInput
export type SearchTermRow = Metrics &
  Ratios & {
    searchTerm: string
    adgroupCount: number // 이 검색어가 들어온 광고그룹 수
    adgroupName: string | null // 1개일 때만 이름(엔티티 없으면 id)
    partial: boolean
  }
export type SearchTermsView = {
  range: { from: string; to: string; days: number }
  unsyncedCampaigns: number
  basis: {
    completeDays: number
    totalDays: number // completeDays = 모든 대상 계정이 DATA·ZERO·OFF 인 날짜 수
    unknownDates: string[]
    beforeDates: string[]
    zeroDays: number
    starts: { customerId: string; start: string }[] // 기간에 BEFORE 칸이 있는 계정의 검색어 전환 시작일
  }
  rows: SearchTermRow[] // 현재 페이지
  total: number
  page: number
  pageCount: number
  empty: EmptyReason | null
}
export function buildSearchTerms(input: {
  range: { from: string; to: string; dates: string[] }
  params: SearchTermParams
  coverage: Coverage
  entities: EntityLite[]
  perf: TermPerf[]
  conv: TermConv[]
  hasAccounts: boolean
  unsyncedCampaigns: number
}): SearchTermsView
```

- [ ] **Step 1: 실패하는 테스트**

| 테스트                            | 입력                                                                                                                              | 기대                                                                                  |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| 같은 검색어는 한 행               | `원피스`가 g1·g2, 광고그룹 필터 없음                                                                                              | 1행, `adgroupCount 2`, `adgroupName null`, cost = 합                                  |
| 광고그룹이 하나면 이름            | `원피스`가 g1만                                                                                                                   | `adgroupCount 1`, `adgroupName 'g1 이름'`                                             |
| 전환만 있는 검색어(늦은 전환)     | perf 없음, conv purchase 9,000                                                                                                    | 행 있음, `cost 0`, `purchaseRoas null`, `purchaseAmount 9000`                         |
| 구매 0과 ROAS                     | cost 5,000, conv 없음                                                                                                             | `purchaseCount 0`, `purchaseAmount 0`, `purchaseRoas 0`(분모 > 0이므로 0)             |
| 구매는 purchase만, 직접·간접 분리 | Task 3과 같은 conv                                                                                                                | 같은 기대                                                                             |
| 기본 정렬                         | cost 100·300·200                                                                                                                  | 300, 200, 100                                                                         |
| null은 항상 끝                    | `sort purchaseRoas`, 값 50 · null · 200, desc / asc                                                                               | `200, 50, null` / `50, 200, null`                                                     |
| 같은 값이면 검색어 순             | cost 동점 `나`, `가`                                                                                                              | `가`, `나`(`localeCompare('ko')`)                                                     |
| 페이지                            | 120행, page 3 / page 9                                                                                                            | 20행·`pageCount 3` / page 3으로 고정                                                  |
| 행 단위 ⚠                         | 검색어가 계정 B(UNKNOWN 1일)에 있음                                                                                               | `partial true`                                                                        |
| 기준 일수                         | 계정 1개, 30일 중 `BEFORE` 10, `UNKNOWN` 2, 나머지 known                                                                          | `basis = { completeDays 18, totalDays 30, beforeDates 10개, unknownDates 2개, … }`    |
| 한 계정만 완전                    | A 30일 전부 `DATA`, B가 15일 전 하루 `UNKNOWN`(최근 7일 밖)                                                                       | `completeDays 29`, `unknownDates` 1개(30 아님)                                        |
| 계정별 시작일                     | A·B의 `convStart`가 다르고 둘 다 기간에 `BEFORE` 있음                                                                             | `basis.starts` 2개(계정 id 오름차순)                                                  |
| ZERO 날                           | `ZERO` 4일                                                                                                                        | `basis.zeroDays 4`, 그 날들은 `completeDays`에 포함                                   |
| 쇼핑검색 캠페인만 센다            | `원피스`: SHOPPING 캠페인 cost 5,000·purchase 9,000 + WEB_SITE 캠페인 purchase 20,000                                             | `purchaseAmount 9000`                                                                 |
| 미동기화 캠페인: 일부             | `coverage`에 `UNKNOWN` 1일(미동기화 칸), 입력 `unsyncedCampaigns 1`, 나머지 날 행 있음                                            | 행은 남은 날 기준, `basis.unknownDates` 1개, `view.unsyncedCampaigns 1`, `empty null` |
| 미동기화 캠페인: 전부             | 아는 칸 없음(전부 `UNKNOWN`), perf·conv 빈 배열, `unsyncedCampaigns 1`                                                            | `empty 'NOT_COLLECTED'`(`NO_SPEND`·`NO_MATCH` 아님), `unsyncedCampaigns 1`            |
| 빈 상태                           | 계정 없음 / 모든 칸 `BEFORE` / 아는 칸이 전부 `OFF` + 행 0 / `ZERO`·`DATA` 칸 있음 + 행 0 + 필터 없음 / 행 0 + `q` 또는 필터 있음 | `'NO_ACCOUNT'` / `'NOT_COLLECTED'` / `'NO_ACTIVITY'` / `'NO_SPEND'` / `'NO_MATCH'`    |

- [ ] **Step 2: 실패 확인** — `npx jest src/lib/naver-ads/__tests__/search-terms-core.test.ts` → FAIL.
- [ ] **Step 3: 구현** — `searchTerm`으로 Map에 합친 뒤 정렬·자르기. `basis`는 `coverage.completeDates()`·`unknownDates()`·`beforeDates()`·`zeroDates()`·`convStart()`에서 만든다(`starts`는 기간에 `BEFORE` 칸이 있는 계정만). 이 함수들은 `spaceId`를 받지 않는다 — 입력은 이미 한 Space의 조회 결과다(격리는 Task 5). 정렬 위에 `// ponytail: 메모리 정렬 — 기간 내 검색어가 2만 개를 넘거나 응답이 1.5초를 넘으면 SQL 집계로 옮긴다` 주석.
- [ ] **Step 4: 통과 확인** — PASS.
- [ ] **Step 5: Commit** — `✨ feat(naver-ads): 검색어 성과 화면 모델`

---

### Task 5: 조회 (Prisma)

**Files:** Create `src/lib/naver-ads/view-data.ts` · Test `src/lib/naver-ads/__tests__/view-data.test.ts`(`/** @jest-environment node */`, `jest.mock('@/lib/prisma', …)`, `jest.mock('server-only', () => ({}))`)

**Interfaces:**

- Consumes: Task 1~4 전부, `prisma`, `ymdToDate`
- Produces:

```ts
export type OverviewPage = { view: OverviewView; status: CollectionStatus }
export type SearchTermsPage = {
  view: SearchTermsView
  status: CollectionStatus
  brands: string[]
  campaigns: { id: string; name: string }[]
  adgroups: { id: string; name: string; campaignId: string | null }[]
}
export function loadOverview(spaceId: string, params: ViewParams, now: Date): Promise<OverviewPage>
export function loadSearchTerms(
  spaceId: string,
  params: SearchTermParams,
  now: Date
): Promise<SearchTermsPage>
```

공통 조회(`loadBase`, 내부 함수) — `Promise.all`:

| #   | 조회                                                                                                                                                                                                                 | 조건                                                                                                                                                                               |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a   | `naverAdAccountState.findMany`                                                                                                                                                                                       | `spaceId`                                                                                                                                                                          |
| b   | `naverAdEntity.findMany` `select { customerId, type, entityId, parentId, name, brandKey, channelKey, campaignType }`(`raw` 제외)                                                                                     | `spaceId, type in [CAMPAIGN, ADGROUP]`                                                                                                                                             |
| c   | `naverAdCollectionLog.findMany` `select { customerId, date, reportType, status }`                                                                                                                                    | `spaceId, date ∈ [min(from, 어제-6), to]`, **보고서 3종 전부**(`ZERO` 판정에 필요) — 기간 일지와 최근 7일 일지를 한 번에                                                           |
| d   | `naverAdCollectionLog.findFirst` `orderBy date desc`                                                                                                                                                                 | `spaceId, status in [OK, NONE]` → `lastCollectedDate`                                                                                                                              |
| e1  | `naverAdCollectionLog.count`                                                                                                                                                                                         | `spaceId, date < 어제-6, status in [OK, NONE]` → `oldDoneCount`                                                                                                                    |
| e2  | `naverAdCollectionLog.findMany` `select { customerId, date, reportType, status }`                                                                                                                                    | `spaceId, date < 어제-6, status in [FAILED, PENDING]` → `oldOpenLogs`(`spaceId, status` 인덱스, 보통 0~수십 행)                                                                    |
| e3  | `naverAdCollectionLog.findMany` `select { customerId, date, reportType }`                                                                                                                                            | `spaceId, date ∈ [가장 이른 startDay, 어제-7]` → `dailyLogKeys`. 백필 끝난 계정이 없으면 건너뛴다. `// ponytail: 계정 2개 기준 1년에 약 2,200행 — 느려지면 날짜별 count 로 바꾼다` |
| g   | (검색어 화면만) `naverAdSearchTermDaily.groupBy({ by: [customerId, date, campaignId] })` + `naverAdConversionDaily.groupBy({ by: [customerId, date, campaignId] })`(`reportType: SHOPPINGKEYWORD_CONVERSION_DETAIL`) | `spaceId, date ∈ [from, to]` → `findUnsynced` 입력. 반환 ≤ 날짜 90 × 캠페인 수(수백 행). 개요는 이미 날짜가 있는 집계 행으로 `findUnsynced`를 부른다                               |

예상 규모(AML, 한 Space): 원본 하루 약 900행 → 저장 집계(날짜×계정×캠페인×광고그룹×소재×검색어×기기) 활동일 하루 300~500행. 90일 스캔 ≤ 4.5만 행(`spaceId, date` 인덱스). 개요 `groupBy` 반환 ≤ 날짜 90 × 광고그룹 약 10 = 약 900행(+전환 수백 행). 검색어 `groupBy` 반환 = 서로 다른 (계정, 검색어, 캠페인, 광고그룹) — 아는 날이 최대 45일이라 2만 행을 넘지 않고 보통 수천 행. 일지(c) ≤ 97일 × 3종 × 계정 2 = 582행.

개요: `naverAdSearchTermDaily.groupBy({ by: [customerId, date, campaignId, adgroupId], _sum: { impressions, clicks, cost } })` + `naverAdConversionDaily.groupBy({ by: [customerId, date, campaignId, adgroupId, convMethod, convType], _sum: { convCount, convAmount } })` — 조건 `spaceId, date ∈ [from, to]`, 전환은 `reportType: 'AD_CONVERSION'`.

검색어: 대상 계정마다 `coverage.knownDates(c)`를 구해 `OR: [{ customerId: c, date: { in: [...] } }]`로 **아는 날만** 조회한다(아는 날이 하나도 없으면 두 조회를 건너뛰고 빈 배열). `by: [customerId, searchTerm, campaignId, adgroupId]`(전환은 `+ convMethod, convType`), 전환은 `reportType: 'SHOPPINGKEYWORD_CONVERSION_DETAIL'`. 필터: `campaign` → `campaignId`, `adgroup` → `adgroupId`, `brand` → `adgroupId: { in: [...] }`(Task 3 `scopeByBrand`), `q` → `searchTerm: { contains: q, mode: 'insensitive' }`. 두 조회에 같은 필터를 건다. `by`에 `date`를 넣지 않는다 — 날짜별 상태는 일지(c)로만 판단한다.

- [ ] **Step 1: 실패하는 테스트**

| 테스트                                | 확인                                                                                                                                                                                                                                     |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 모든 조회에 spaceId                   | mock된 모든 prisma 호출의 `where.spaceId === 's1'` (호출 목록을 돌며 확인)                                                                                                                                                               |
| 전환 조회는 reportType 하나만         | `loadOverview` → `naverAdConversionDaily.groupBy`의 `where.reportType === 'AD_CONVERSION'`, `loadSearchTerms` → `'SHOPPINGKEYWORD_CONVERSION_DETAIL'`. `in`·생략이면 실패                                                                |
| 엔티티 조회는 raw를 가져오지 않는다   | `select`에 `raw` 없음                                                                                                                                                                                                                    |
| 기간은 DB 경계에서 Date               | `where.date.gte`가 `ymdToDate(from)`과 같음                                                                                                                                                                                              |
| 보관 시작 전 날은 광고비도 뺀다       | 90일, 계정 A `doneDay` 2027-01-01 → 검색어 성과·전환 조회의 A `date.in`에 2026-11-17 이전 날짜 없음                                                                                                                                      |
| 연결일이 다른 두 계정                 | A `doneDay` 12-01(시작 10-17), B `doneDay` 01-01(시작 11-17), 11-10에 둘 다 성과 OK·A만 검색어 전환 OK → 11-10이 A의 `date.in`에는 있고 B에는 없음(성과·전환 조회 둘 다). B의 11-10 광고비가 합계에 안 들어간다                          |
| 실패한 날은 조회에서 빠진다           | 그 계정의 전환 일지 FAILED인 날짜가 `date.in`에 없음                                                                                                                                                                                     |
| 아는 날이 없으면 조회하지 않는다      | 모든 칸 `BEFORE` → 두 `groupBy` 호출 0회, `view.empty === 'NOT_COLLECTED'`                                                                                                                                                               |
| 필터가 두 조회에 같이 걸린다          | `campaign, adgroup, q` 지정 → perf·conv `where` 둘 다 `campaignId, adgroupId, searchTerm.contains`                                                                                                                                       |
| 두 Space가 섞이지 않는다              | `where`(`spaceId`·`reportType`·`date`)를 실제로 적용하는 가짜 prisma(배열 `filter`)에 s1·s2 행을 같이 넣음 → `loadOverview('s1')` 합계 = s1 행만, `?campaign=<s2의 캠페인 id>`로 `loadSearchTerms('s1')` → `rows []`, `empty 'NO_MATCH'` |
| 두 보고서가 섞이지 않는다             | 같은 가짜 prisma에 같은 날 `AD_CONVERSION` 30,000 + `SHOPPINGKEYWORD_CONVERSION_DETAIL` 30,000 → 개요 `purchaseAmount 30000`, 검색어 합 30,000(60,000 아님)                                                                              |
| 캠페인 유형이 섞이지 않는다           | 같은 가짜 prisma·같은 계정에 SHOPPING 캠페인 cost 10,000 + `AD_CONVERSION` purchase 30,000, WEB_SITE 캠페인 `AD_CONVERSION` purchase 50,000 → `loadOverview` `purchaseAmount 30000`·`purchaseRoas 300`(800 아님)                         |
| 미동기화 캠페인만 있는 기간           | 가짜 prisma: 일지 전부 OK, 모든 성과·전환 행이 엔티티 없는 `cmp-new` → `loadOverview`·`loadSearchTerms` 둘 다 `empty 'NOT_COLLECTED'`, `totals null`, `unsyncedCampaigns 1`(지표 0·`NO_SPEND` 아님)                                      |
| 순서: 미동기화 칸을 먼저 구한다       | `loadSearchTerms`에서 g 결과의 칸 날짜가 본 조회 `date.in`에 없음                                                                                                                                                                        |
| 검색어 조회는 날짜별 행을 받지 않는다 | `loadSearchTerms`의 두 `groupBy` `by`에 `date` 없음                                                                                                                                                                                      |
| 계정이 없으면 집계 조회를 하지 않는다 | `accountState []` → `groupBy` 0회, `empty 'NO_ACCOUNT'`                                                                                                                                                                                  |
| `_sum`의 null은 0                     | `_sum: { cost: null }` 행 → 모델의 cost 0(조회된 행은 수집된 날의 값이라 0이 맞다)                                                                                                                                                       |

- [ ] **Step 2: 실패 확인** — `npx jest src/lib/naver-ads/__tests__/view-data.test.ts` → FAIL.
- [ ] **Step 3: 구현** — 파일 맨 위 `import 'server-only'`. `Date` → `YYYY-MM-DD`는 `toISOString().slice(0, 10)`(`@db.Date`는 UTC 자정). 대상 계정 = a의 계정 ∩ 필터 엔티티의 계정(필터 없으면 a 전체). 개발 환경에서만(`process.env.NODE_ENV !== 'production'`) 로더 끝에 `console.info('[naver-ads] loadSearchTerms', { ms, perfRows, convRows })` 한 줄을 남긴다(값은 숫자뿐, 검색어·id 금지). 저장소의 `server-timing`은 API 응답 전용이라 서버 page에는 쓰지 않는다.
- [ ] **Step 4: 통과 확인** — PASS. `npm run typecheck`(`NODE_OPTIONS=--max-old-space-size=8192`) 오류 0.
- [ ] **Step 5: Commit** — `✨ feat(naver-ads): 개요·검색어 성과 조회`

---

### Task 6: 사이드바 섹션

**Files:** Modify `src/components/layout/sidebar.tsx`(L371 부근 변수, L761 inquiry 블록 뒤) · Test `src/components/layout/__tests__/sidebar-naver-ads.test.tsx`

- [ ] **Step 1: 실패하는 테스트** — `sidebar-inquiry-nav.test.tsx`와 같은 mock으로 `<Sidebar variant="naver-ads" role="MEMBER" />`.

| 테스트                         | 기대                                                                                                                    |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| 섹션과 메뉴 순서               | 텍스트 「네이버 광고 관리」 섹션 제목, 링크 `개요`(`/d/naver-ads`) → `검색어 성과`(`/d/naver-ads/search-terms`)         |
| 개요는 정확히 일치할 때만 활성 | path `/d/naver-ads/search-terms` → `검색어 성과`만 활성 클래스 `bg-white/10`(inquiry 테스트와 같은 단언), `개요`는 없음 |

- [ ] **Step 2: 실패 확인** — `npx jest src/components/layout/__tests__/sidebar-naver-ads.test.tsx` → FAIL.
- [ ] **Step 3: 구현** — `const isNaverAdsSidebar = variant === 'naver-ads'`. inquiry 블록을 본떠 `RailLink` 2개: 개요(`LayoutDashboard`, `pathname === NAVER_ADS_BASE_PATH`), 검색어 성과(`Search`, `pathname.startsWith(NAVER_ADS_SEARCH_TERMS_PATH)`). 역할 조건 없음(읽기 전용).
- [ ] **Step 4: 통과 확인** — PASS + `npx jest src/components/layout` 전체 PASS.
- [ ] **Step 5: Commit** — `✨ feat(naver-ads): 사이드바 개요·검색어 성과 메뉴`

---

### Task 7: 표기 함수 + 공용 조각 (상태 줄 · 빈 상태 · 직접/간접 · ⚠)

**Files:** Create `src/lib/naver-ads/format.ts`, `src/components/naver-ads/{status-line,empty-state,conv-help,amount-split,partial-mark}.tsx` · Test `src/lib/naver-ads/__tests__/format.test.ts`, `src/components/naver-ads/__tests__/pieces.test.tsx`

**Interfaces — Produces:**

```ts
// format.ts
export const DASH = '—'
export function won(n: number | null): string      // 1234567 → '1,234,567원', null → '—', 0 → '0원'
export function count(n: number | null): string    // '1,234', null → '—'
export function pct(n: number | null): string      // 278.4 → '278%', 0 → '0%', null → '—' (반올림 정수)
export function mdLabel(ymd: string): string       // '2027-01-01' → '1월 1일'
export const CONV_METHOD_HELP: { direct: string; indirect: string; sourceUrl: string } // 값 = 「관리 세션이 채울 값」 V1

// components (전부 props 만 받는 표시 컴포넌트)
StatusLine({ status }: { status: CollectionStatus })
EmptyState({ reason, clearHref, widerHref }: { reason: EmptyReason; clearHref?: string; widerHref?: string })
ConvHelp()                                   // ⓘ 버튼(aria-label '직접·간접 전환 설명') + Popover
AmountSplit({ amount, direct, indirect }: { amount: number | null; direct: number | null; indirect: number | null })
PartialMark({ days }: { days: number })      // amber ⚠ 버튼 + Popover
UnsyncedNotice({ campaigns }: { campaigns: number }) // amber 한 줄. 두 page 가 상태 줄 바로 아래에(빈 상태여도) 그린다
```

- [ ] **Step 0: V1 확인(차단 조건)** — 이 문서 「관리 세션이 채울 값」 V1 칸이 비어 있으면 **이 Task를 시작하지 말고 관리 세션에 보고**한다. 정의 문구를 스스로 지어내거나 와이어프레임 초안을 그대로 쓰지 않는다. 채워져 있으면 그 문장을 `CONV_METHOD_HELP`에 글자 그대로 넣는다.
- [ ] **Step 1: 실패하는 테스트**

| 테스트                      | 기대                                                                                                                                                                                                                                            |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| null과 0이 다르게 나온다    | `won(null) === '—'`, `won(0) === '0원'`, `pct(null) === '—'`, `pct(0) === '0%'`, `count(0) === '0'`                                                                                                                                             |
| 상태 줄: 정상               | `lastCollectedDate` 어제, 누락 없음 → 「마지막 수집 1월 1일」(emerald 배지), 누락·채우기 배지 없음                                                                                                                                              |
| 상태 줄: 누락               | `missingRecent` 2개 → 「누락 2일」(amber) + `title`에 날짜 목록                                                                                                                                                                                 |
| 상태 줄: 채우기             | `backfill { done: 40, total: 100 }` → 「지난 데이터 채우는 중 40/100」(blue)                                                                                                                                                                    |
| 상태 줄: 보관 안내          | `termConvStarts [{ A, '2026-11-17' }]` → 「검색어별 구매는 11월 17일부터(네이버 보관 45일)」. 날짜가 다른 두 계정이면 계정별로. 빈 배열이면 「검색어별 구매는 아직 없음(네이버 보관 45일)」                                                     |
| 상태 줄: 오래된 실패        | `retrying 1` → 「수집 실패 1일 재시도 중」(amber) — 최근 7일 밖 실패도 보인다                                                                                                                                                                   |
| 상태 줄: 영구 누락          | `lost 3` → 「영구 누락 3일」(red) + `title` 「네이버 보관 기간이 지나 다시 받을 수 없습니다」                                                                                                                                                   |
| 상태 줄: 무일지 공백        | `gaps 3` → 「수집 누락 3일(자동 복구 안 됨)」(red) — 「재시도 중」과 다른 배지                                                                                                                                                                  |
| 상태 줄: 수집 전            | `lastCollectedDate null` → 「아직 수집 전」                                                                                                                                                                                                     |
| 금액 나눔                   | `AmountSplit 1021000 / 802000 / 219000` → 「1,021,000원」 + 회색 줄 「직접 802,000 · 간접 219,000」                                                                                                                                             |
| 금액 나눔: 없음             | `amount null` → 「—」만, 회색 줄 없음                                                                                                                                                                                                           |
| 금액 나눔: 실제 0           | `0/0/0` → 「0원」 + 「직접 0 · 간접 0」                                                                                                                                                                                                         |
| 정의 Popover                | ⓘ 클릭 → `CONV_METHOD_HELP.direct`·`.indirect` 문장이 보임(상수 참조로 단언)                                                                                                                                                                    |
| ⚠                           | `PartialMark days=3` 클릭 → 「이 계정은 3일이 수집되지 않아 빠져 있습니다」                                                                                                                                                                     |
| 빈 상태 5종                 | reason마다 위 「빈 상태」 표의 제목, `NO_MATCH`는 `clearHref` 링크 「필터 지우기」, `NO_ACTIVITY`는 `widerHref` 있을 때만 「90일로 보기」                                                                                                       |
| 빈 상태에서도 미동기화 안내 | `UnsyncedNotice({ campaigns: 1 })` → 「캠페인 정보가 아직 없는 캠페인 1개(다음 수집 때 반영)」, `campaigns 0`이면 아무것도 안 그림. Task 9·10 page 테스트: `empty 'NOT_COLLECTED'` + `unsyncedCampaigns 1` → 빈 상태 제목과 이 안내가 함께 보임 |

- [ ] **Step 2: 실패 확인** — `npx jest src/lib/naver-ads/__tests__/format.test.ts src/components/naver-ads` → FAIL.
- [ ] **Step 3: 구현** — 배지 색은 DESIGN §2.2 조합(`bg-emerald-50 border-emerald-200 text-emerald-700 dark:bg-emerald-950 dark:border-emerald-800 dark:text-emerald-400` 등). 상태 줄은 `flex flex-wrap gap-2 text-xs`. 회색 줄은 `text-xs text-muted-foreground tabular-nums`.
- [ ] **Step 4: 통과 확인** — PASS.
- [ ] **Step 5: Commit** — `✨ feat(naver-ads): 표기 함수와 상태 줄·빈 상태·직접/간접 표시`

---

### Task 8: 필터 (기간 · 브랜드 · 캠페인 · 광고그룹 · 검색)

**Files:** Create `src/components/naver-ads/filters.tsx`(`'use client'`) · Test `src/components/naver-ads/__tests__/filters.test.tsx`

**Interfaces — Produces:**

```ts
type Option = { id: string; name: string }
export function NaverAdsFilters(
  props:
    | { screen: 'overview'; params: ViewParams; brands: string[] }
    | {
        screen: 'search-terms'
        params: SearchTermParams
        brands: string[]
        campaigns: Option[]
        adgroups: (Option & { campaignId: string | null })[]
      }
): JSX.Element
```

- 기간: `<Link>` 3개(7일·30일·90일) 묶음, 현재 값 `aria-current="true"`. **모바일에서도 항상 보인다.**
- 나머지(브랜드 `Select`, 검색어 화면은 + 캠페인·광고그룹 `Select`, 검색어 `Input`): `sm` 이상은 한 줄, `sm` 미만은 「필터」 버튼(적용 개수 배지) → 아래쪽 `Sheet` 안에 같은 컨트롤. `useBelowSm`으로 가른다.
- 값이 바뀌면 `overviewHref`/`searchTermsHref`로 만든 주소에 `router.replace`. **필터가 바뀌면 `page`는 1로**, 캠페인이 바뀌면 그 캠페인에 없는 `adgroup`은 지운다. 검색어는 Enter 또는 「검색」 버튼으로만 적용한다(입력마다 이동하지 않음).
- 브랜드가 1개 이하면 브랜드 Select를 그리지 않는다.

- [ ] **Step 1: 실패하는 테스트**(`next/navigation` mock, `matchMedia` mock)

| 테스트                                 | 기대                                                                                                              |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 기간 링크                              | 「7일」 href = `overviewHref({ ...params, days: 7 })`, 현재 30일에 `aria-current`                                 |
| 기간을 바꿔도 다른 필터 유지           | 검색어 화면 `adgroup grp-1, q 원피스` → 「90일」 href에 `adgroup=grp-1`·`q=` 유지, `page` 없음                    |
| 브랜드 선택                            | `kreamd` 선택 → `replace('/d/naver-ads?brand=kreamd')`                                                            |
| 필터 변경 시 page 초기화               | `page 3`에서 캠페인 선택 → 주소에 `page` 없음                                                                     |
| 캠페인 변경 시 맞지 않는 광고그룹 제거 | `adgroup grp-1`(campaign cmp-1) 상태에서 cmp-2 선택 → 주소에 `adgroup` 없음                                       |
| 검색은 Enter로만                       | 입력만 → `replace` 0회, Enter → `q=` 포함 1회                                                                     |
| 모바일은 Sheet                         | `matchMedia.matches true` → 브랜드 Select가 바로 안 보이고 「필터」 버튼, 클릭 후 보임. 기간 링크는 처음부터 보임 |
| 브랜드 1개면 숨김                      | `brands: ['ameaning']` → 브랜드 Select 없음                                                                       |

- [ ] **Step 2~4: 실패 확인 → 구현 → 통과** — `npx jest src/components/naver-ads/__tests__/filters.test.tsx`.
- [ ] **Step 5: Commit** — `✨ feat(naver-ads): 기간·브랜드·캠페인·검색 필터`

---

### Task 9: 개요 화면 (지표 줄 · 일별 추이 · 캠페인 표 · page)

**Files:** Create `src/components/naver-ads/{kpi-row,daily-chart,campaign-table}.tsx`, `app/d/naver-ads/loading.tsx`, `app/d/naver-ads/error.tsx` · Modify `app/d/naver-ads/page.tsx` · Test `src/components/naver-ads/__tests__/{kpi-row,daily-chart,campaign-table}.test.tsx`, `app/d/naver-ads/__tests__/page.test.tsx`

**Interfaces:**

- Consumes: `loadOverview`, `OverviewView`, `DailyPoint`, `CampaignRow`, Task 7 조각, `NaverAdsFilters`, `searchTermsHref`
- Produces: `KpiRow({ totals, unknownDays })`, `DailyChart({ daily })`(client) + 순수 `toChartData(daily)`·`chartSummary(daily)`, `CampaignTable({ campaigns, params })`(client)

화면 순서(와이어프레임 ①~⑤): `h1 「개요」` → 상태 줄 → 필터 → 지표 줄 → 일별 추이 → 캠페인 표. `empty`가 있으면 지표 줄부터 아래를 `EmptyState`로 바꾼다(상태 줄·필터는 남긴다). 단 `NO_SPEND`는 지표 줄(0)·차트를 그대로 두고 캠페인 표만 `EmptyState`로 바꾼다.

- **지표 줄**: `dl` 한 줄(`flex flex-wrap gap-x-8 gap-y-3`, 카드 없음) — 광고비 · 구매(건) · 구매 금액(`AmountSplit` + `ConvHelp`) · 구매 ROAS(가장 굵게) · CPC · 전체 전환 ROAS(`text-muted-foreground`, 라벨 「전체 전환 ROAS(장바구니 등 포함)」). `totals null`이면 전부 「—」. `unknownDays > 0`이면 줄 끝에 amber 「⚠ 수집 안 된 N일 제외」. 캠페인 표 위에는 `zeroDates.length > 0`일 때 회색 「노출 수 미집계 N일(광고비·구매 0은 확인됨)」.
- **일별 추이**: `ComposedChart` — 광고비 `Bar`(`var(--chart-2)`, `minPointSize={2}`로 0도 2px 막대), 구매 ROAS `Line`(오른쪽 축, `connectNulls={false}`). `toChartData`: `DATA` → `cost` 숫자, `ZERO` → `cost 0`(2px 막대, 빈칸 아님) + 툴팁 「광고비·구매 0(노출 수 미확인)」, `OFF` → `cost null`, `UNKNOWN` → `cost null` + 그 날짜에 `ReferenceArea x1=x2=date fill="url(#naver-ads-hatch)"`(`<defs><pattern>` 대각선, 선 색 `var(--muted-foreground)`). 차트 아래 범례 글자: 「▨ 수집 안 됨 · 빈칸 노출 없음 · 낮은 막대 0원」. 툴팁은 상태별 문구(「수집되지 않은 날」/「노출 없음」/값). `role="img"` + `aria-label={chartSummary(daily)}`. 모바일(`useBelowSm`)은 최근 14일만.
- **캠페인 표**: 열 = 캠페인/광고그룹(sticky, `w-[240px]`) · 노출 · 클릭 · 광고비 · CPC · 구매 · 구매 금액(머리에 `ConvHelp`, 셀 `AmountSplit`) · 구매 ROAS · 전체 전환 ROAS(회색). `table-fixed min-w-[960px]`. 캠페인 행 앞 ▸/▾ 버튼(`aria-expanded`, `aria-label '광고그룹 펼치기'`), 초기 펼침 = `cost > 0`. 광고그룹 행은 들여쓰기 + 브랜드 `Badge`. 이름은 `<Link href={searchTermsHref({ days, brand, campaign[, adgroup] })}>`, 행 클릭도 같은 주소로 `router.push`(▸ 버튼·⚠ 버튼은 `stopPropagation`). `partial`이면 이름 옆 `PartialMark`.

- [ ] **Step 1: 실패하는 테스트**

| 테스트                      | 기대                                                                                                                                                                                                                                                                                              |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 지표: totals null           | 6개 값 전부 「—」, 「0원」 문자열 없음                                                                                                                                                                                                                                                            |
| 지표: 실제 0                | `cost 0, purchaseCount 0, purchaseRoas null` → 「0원」「0」, ROAS 「—」                                                                                                                                                                                                                           |
| 지표: 수집 안 된 날         | `unknownDays 2` → 「수집 안 된 2일 제외」                                                                                                                                                                                                                                                         |
| 지표: 전체 전환 ROAS는 보조 | 라벨에 「장바구니」 포함, 구매 ROAS가 DOM에서 먼저                                                                                                                                                                                                                                                |
| 0과 없음의 막대가 다르다    | `toChartData([DATA cost 0, ZERO, OFF, UNKNOWN])` → `[{ cost: 0, unknown: false, note: null }, { cost: 0, unknown: false, note: '광고비·구매 0(노출 수 미확인)' }, { cost: null, unknown: false, note: '노출 없음' }, { cost: null, unknown: true, note: '수집되지 않은 날' }]`, ROAS는 넷 다 null |
| 차트 요약                   | `chartSummary` → 「최근 30일 광고비 합계 1,234,000원, 수집 안 된 날 2일, 노출 없는 날 5일」(`ZERO` 날은 어느 쪽에도 세지 않는다)                                                                                                                                                                  |
| 차트 렌더                   | `role="img"` + 위 `aria-label`, 범례 문구 3개                                                                                                                                                                                                                                                     |
| 표: 초기 펼침               | cost 300 캠페인의 광고그룹 행 보임, cost 0 캠페인은 `aria-expanded="false"`                                                                                                                                                                                                                       |
| 표: 펼침 토글               | ▸ 클릭 → 광고그룹 행 보임, `router.push` 호출 0회                                                                                                                                                                                                                                                 |
| 표: 이동                    | 광고그룹 이름 href = `searchTermsHref({ days: 30, brand: null, campaign: 'cmp-1', adgroup: 'grp-1' })`                                                                                                                                                                                            |
| 표: ⚠                       | `partial true` 행에만 「수집되지 않아」 버튼                                                                                                                                                                                                                                                      |
| page: 조회 인자             | `searchParams { days: '7', brand: 'ameaning' }` → `loadOverview('s1', { days: 7, brand: 'ameaning' }, Date)`                                                                                                                                                                                      |
| page: 컨텍스트 오류         | `resolveDeckContext`가 error → `redirect('/my-deck')`                                                                                                                                                                                                                                             |
| page: 빈 상태               | `view.empty 'NO_ACTIVITY'` → 제목 문구 보임, 표 없음, 상태 줄 있음                                                                                                                                                                                                                                |
| page: 자리 표시 문구 삭제   | 「화면은 준비 중입니다」 없음                                                                                                                                                                                                                                                                     |

- [ ] **Step 2: 실패 확인** — `npx jest src/components/naver-ads app/d/naver-ads` → FAIL.
- [ ] **Step 3: 구현** — page는 `channel-orders/page.tsx` 구조. `loading.tsx`는 pulse 막대(`aria-busy`, `aria-label="네이버 광고 개요 불러오는 중"`), `error.tsx`는 `app/d/recruiting/error.tsx` 복제(함수 이름만 변경).
- [ ] **Step 4: 통과 확인** — PASS, `npm run typecheck` 오류 0.
- [ ] **Step 5: Commit** — `✨ feat(naver-ads): 개요 화면`

---

### Task 10: 검색어 성과 화면

**Files:** Create `src/components/naver-ads/{search-term-table,pager}.tsx`, `app/d/naver-ads/search-terms/{page,loading}.tsx` · Test `src/components/naver-ads/__tests__/search-term-table.test.tsx`, `app/d/naver-ads/search-terms/__tests__/page.test.tsx`

**Interfaces:**

- Consumes: `loadSearchTerms`, `SearchTermsView`, `SearchTermParams`, `searchTermsHref`, Task 7·8
- Produces: `SearchTermTable({ view, params })`, `Pager({ page, pageCount, hrefFor })` — **둘 다 서버 컴포넌트**(정렬·페이지는 `<Link>`)

화면 순서: `h1 「검색어 성과」` → 상태 줄 → 필터 → 기준 안내 줄 → 표 → 페이지.

- **기준 안내 줄**(`text-xs text-muted-foreground`): `unknownDates`나 `beforeDates`가 하나라도 있으면 그린다(`completeDays`와 무관하게 — 한 계정만 빠져도 보여야 한다). 「{totalDays}일 중 {completeDays}일이 모든 계정에서 수집됨」 + `beforeDates`가 있으면 「 · 검색어별 구매는 {M월 D일}부터 볼 수 있습니다(네이버 보관 45일)」(`starts`의 날짜가 계정마다 다르면 「계정 {customerId}: {M월 D일}부터」를 계정별로) + `unknownDates`가 있으면 amber 「 · 수집 안 된 N일 제외」. 이와 별개로 `zeroDays > 0`이면 회색 「노출 수 미집계 {zeroDays}일(광고비·구매 0은 확인됨)」.
- **표**: 열 = 검색어(sticky, `w-[220px]`, `truncate` + `title`, 아래 회색 줄에 광고그룹 이름 또는 「광고그룹 N개」) · 노출 · 클릭 · 광고비 · 구매 · 구매 금액(`ConvHelp` + `AmountSplit`) · 구매 ROAS · 전체 전환 ROAS(회색). `table-fixed min-w-[900px]`, 머리 줄 `sticky top-0 bg-background`. 열 머리는 `<Link>`: 현재 정렬 열을 누르면 방향 반대, 다른 열은 `desc`, `aria-sort` 표시, 정렬을 바꾸면 `page` 1.
- **페이지**: 「이전 · n / m · 다음」 링크(`aria-label`), 끝에서는 비활성 `span`. `pageCount ≤ 1`이면 그리지 않는다. 옆에 「검색어 {total}개」.

- [ ] **Step 1: 실패하는 테스트**

| 테스트                               | 기대                                                                                                                                                                                                      |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 합친 행 표시                         | `adgroupCount 3` → 「광고그룹 3개」, `adgroupCount 1` → 광고그룹 이름                                                                                                                                     |
| 구매 0과 없음                        | `purchaseCount 0, purchaseRoas 0` 행 → 「0」「0%」 / `cost 0, purchaseRoas null` 행 → ROAS 「—」                                                                                                          |
| 직접·간접                            | 행의 구매 금액 셀에 「직접 … · 간접 …」                                                                                                                                                                   |
| 정렬 링크                            | 현재 `cost desc` → 광고비 머리 href에 `sort=cost%3Aasc`, 구매 ROAS 머리 href에 `sort=purchaseRoas`, 광고비 머리 `aria-sort="descending"`                                                                  |
| 정렬 변경 시 page 1                  | `page 3`에서 머리 링크 href에 `page` 없음                                                                                                                                                                 |
| 기준 안내                            | `basis { completeDays 18, totalDays 30, beforeDates 10개, unknownDates 2개, zeroDays 0, starts [{ A, '2026-11-17' }] }` → 「30일 중 18일이 모든 계정에서 수집됨」「11월 17일부터」「수집 안 된 2일 제외」 |
| 계정마다 시작일이 다르면 따로 적는다 | `starts [{ '2630153', '2026-10-17' }, { '4409937', '2026-11-17' }]` → 「계정 2630153: 10월 17일부터 · 계정 4409937: 11월 17일부터」                                                                       |
| 전부 수집됐으면 안내 없음            | `completeDays === totalDays` → 「수집됨」 문구 없음                                                                                                                                                       |
| 한 계정만 완전해도 안내가 나온다     | 계정 A 30일 전부 수집, B가 15일 전 하루 FAILED → 「30일 중 29일이 모든 계정에서 수집됨」「수집 안 된 1일 제외」가 보임                                                                                    |
| 노출 수 미집계                       | `zeroDays 4` → 「노출 수 미집계 4일」                                                                                                                                                                     |
| 페이지 링크                          | `page 2 / 3` → 이전 href `page` 없음(1쪽), 다음 href `page=3`, 필터·정렬 유지                                                                                                                             |
| ⚠                                    | `partial true` 행만 표시                                                                                                                                                                                  |
| page: 조회 인자                      | `searchParams { campaign: 'cmp-1', q: '원피스', sort: 'clicks:asc', page: '2' }` → `loadSearchTerms('s1', 파싱 결과, Date)`                                                                               |
| page: NO_MATCH                       | 「조건에 맞는 검색어가 없습니다」 + 「필터 지우기」 href = `searchTermsHref({ days })`                                                                                                                    |

- [ ] **Step 2~4: 실패 확인 → 구현 → 통과** — `npx jest src/components/naver-ads app/d/naver-ads`. `loading.tsx`는 Task 9와 같은 모양(`aria-label="검색어 성과 불러오는 중"`).
- [ ] **Step 5: Commit** — `✨ feat(naver-ads): 검색어 성과 화면`

---

### Task 11: 전체 검증 + 문서

- [ ] **Step 1: 자동 검증**(순서대로, 전부 통과해야 다음으로)
  - `npx jest src/lib/naver-ads src/components/naver-ads src/components/layout app/d/naver-ads --runInBand` → PASS(P1a 테스트 포함)
  - `NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck` → 오류 0
  - `npx eslint src/lib/naver-ads src/components/naver-ads app/d/naver-ads src/components/layout/sidebar.tsx src/lib/deck-routes.ts` → 오류 0
  - `NODE_OPTIONS=--max-old-space-size=8192 npm run build` → 성공
  - `git diff --stat origin/develop -- prisma vercel.json package.json` → 출력 없음(스키마·cron·의존성 변경 없음)
  - `grep -rnE "\?\? 0|\|\| 0" src/components/naver-ads app/d/naver-ads` → 0건(null을 0으로 바꾸는 곳 없음). `grep -rnE "TODO|test\.skip|\.only\(" src/lib/naver-ads src/components/naver-ads app/d/naver-ads` → 0건
- [ ] **Step 2: 라이브 확인(관리 세션이 수행 — 구현 작업자는 하지 않는다)** — dev DB에는 수집 데이터가 없다. 관리 세션이 dev DB(운영 아님)의 QA Space에 `naver-ads` DeckInstance를 켜고 아래 경우를 담은 표본 행을 넣은 뒤(스크립트는 저장소 밖, 커밋 안 함), `workdeck-ui` 스킬의 라이브 작업대(`next dev -H 127.0.0.1 -p 3210`)로 띄워 브라우저 작업자(GPT)에게 캡처를 맡기고 와이어프레임 `overview.excalidraw`·`search-terms.excalidraw`와 한 장씩 대조한다.
  - 표본: 계정 2개(한쪽은 백필 진행 중) · `DATA` 날(구매 있음/0) · 성과 `NONE` 날 · 전환 `FAILED` 날 · 검색어 전환 보관 시작 전 날(두 계정의 `backfillDoneAt`을 다르게) · 백필이 건너뛴 날(`ZERO`, 일지 없음) · 최근 7일 밖 FAILED 1건 · 보관 지난 FAILED 1건 · 직접+간접 구매 · 장바구니 전환 · 같은 검색어가 광고그룹 2개에 · 검색어 60개 이상(2쪽)
  - 확인: ① 상태 줄 배지 4종 ② 7/30/90·브랜드가 URL과 함께 바뀜 ③ 지표 줄의 「—」·「0원」·⚠ ④ 차트에서 빗금·빈칸·2px 막대가 구분됨(**`ReferenceArea` 빗금이 안 그려지면 Task 9로 되돌린다**) ⑤ 캠페인 펼침·행 클릭 이동 ⑥ 검색어 합친 행·정렬·페이지·기준 안내 ⑦ ⓘ·⚠ Popover가 키보드와 탭으로 열림 ⑧ 390px: 첫 열 고정 가로 스크롤, 필터 Sheet, 글자 넘침 없음 ⑨ 다크 모드 상태 색 ⑩ axe `serious`·`critical` 0건 ⑪ 빈 상태 5종(`?brand=`·`?q=` 조작) ⑫ 상태 줄의 「수집 실패 N일 재시도 중」·「영구 누락 N일」, 검색어 안내 줄의 계정별 시작일
- [ ] **Step 3: 문서** — `docs/decks/naver-ads/prd.md` §7 P1b 행에 「구현: `docs/plans/2027-01-01-naver-ads-p1b.md`」 추가, `DESIGN.md` §8에 한 줄: `2027-01-01 — 네이버 광고 관리 개요·검색어 성과 — 캠페인 → 광고그룹 펼침, 같은 검색어 한 행 + 「광고그룹 N개」, 구매 금액 합산 + 직접·간접 줄 + 정의 Popover, 없음은 「—」·빗금 / 버린 안: 캠페인만, 광고그룹별 행, 합산만. 시안 docs/design/plans/naver-ads-p1b/`.
- [ ] **Step 4: Commit** — `📝 docs(naver-ads): P1b 계획·결정 기록`(이 계획 파일 포함)

## 배포 · 배포 후 확인

1. develop PR(캡처 첨부) → CI 통과 → **에디 명시 승인 후 main**. 마이그레이션·환경 변수·cron 변경이 없어 배포 절차는 코드 배포뿐이다.
2. 배포 후 확인(관리 세션, 의식주의 Space, 보기만):
   - `/d/naver-ads` — 상태 줄의 마지막 수집일이 어제이고 「누락」이 `CronRun`(`/api/cron/naver-ads-collect`) 결과와 맞는다. 캠페인이 꺼져 있는 동안은 최근 기간이 「이 기간에는 광고가 꺼져 있었습니다」로 나와야 한다(0원이 아니라).
   - `?days=90` — 「26년 홍보지원\_에이엠엘」의 구매 금액·광고비를 조회 MCP `naver_ads_get_stats`(같은 기간, 캠페인 id)의 `purchaseConvAmt`·`salesAmt`와 비교한다. 수집 안 된 날이 없을 때 차이는 광고비 ±1%·구매 금액 일치가 기준이다. 어긋나면 화면을 고치기 전에 일지 `warning`을 먼저 본다.
   - `/d/naver-ads/search-terms?days=90` — 기준 안내의 계정별 시작일이 그 계정 `backfillDoneAt`(KST) − 45일과 같고, 그 전 날짜의 광고비가 표에 섞이지 않았다(표 광고비 합 ≤ 개요 광고비).
   - 다른 Space 계정으로 `/d/naver-ads` 접근 → 기존 가드대로 막힌다.
   - **측정(1회)**: `/d/naver-ads/search-terms?days=90`을 3번 열어 Vercel 로그의 요청 소요 시간과 화면의 「검색어 N개」를 기록한다. 기준: 서버 응답 1.5초 이하·검색어 2만 개 이하. 넘으면 그때 SQL 집계·정렬(또는 기간 제한)로 옮기는 계획을 따로 세운다 — 미리 바꾸지 않는다.
3. 재개(2027-01) 뒤 첫 주: 실제 `DATA` 날이 생기면 지표 줄·차트·검색어 표를 한 번 더 캡처해 P2 착수 자료로 남긴다.

## 롤백

- 화면만 추가했고 DB·cron·설정 변경이 없다. 문제가 있으면 PR을 revert해 배포하면 P1a 자리 표시 화면으로 돌아가고, 수집은 영향이 없다.
- 일부만 문제면(예: 차트 빗금) 해당 커밋만 revert한다. Task 1~5(순수·조회)는 화면 없이 남아도 동작에 영향이 없다.
- `released=false`이고 의식주의 Space에만 켜져 있어 다른 고객 노출은 없다.

## 이 계획에서 하지 않는 것

- 제외 키워드 후보·입찰가 제안·손익분기·「등록함」 표시 — P2. 검색어 행 상세 패널도 P2(에디 결정).
- 소재(상품) 필터·소재 단위 행, 상품 매칭, `Brand` 테이블 연결(브랜드 이름 표시) — P2. P1b의 브랜드 라벨은 channelKey 표시 문자열에서 만든다.
- 평균 노출순위·기기(PC/모바일) 분리 열 — 데이터는 있지만 합의 와이어프레임에 없다.
- 직접만 보기 토글, 날짜 직접 선택, 엑셀 내보내기, 에밀리용 MCP 조회 도구.
- API route, 클라이언트 캐시, 집계 테이블·인덱스 추가 — 지금 규모(일 수백 행)에서 불필요. 검색어 조회가 느려지면 그때 SQL 집계로 옮긴다.
- 개요 전환(`AD_CONVERSION`)과 검색어 전환 합계의 상호 대조 표시 — 보관 기간이 달라 숫자가 다른 것이 정상이고, 각 화면이 자기 기준을 적는다.
- 수동 재수집 버튼, API 키 연결 화면, `released` 변경.
- 무일지 공백의 자동 복구(수집 cron `dueItems`가 7일 창 밖의 일지 없는 날도 다시 넣게 하는 것) — 수집 쪽 backlog다. P1b는 화면에 「수집 누락 N일(자동 복구 안 됨)」·「영구 누락」으로 드러내기만 한다.

## Codex adversarial review 반영 (gpt-6-astra, 2027-01-01) — 1차 4건 + 2차 2건 + 3차 1건: 반영 7, 보류 0

| #            | 지적                                                                                                          | 반영                                                                                                                                                                                                                                                                                                            |
| ------------ | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 (high)     | Space 전체 보관 시작일이 늦게 연결한 계정의 미수집 전환을 0으로 만들고, 시작일 이전의 FAILED/PENDING을 가린다 | Space 단위 시작일 조회를 없앰. `BEFORE`는 계정 × 보고서별 `doneDay − RETENTION_DAYS`로 판정하고 명시 FAILED/PENDING이 항상 우선(「없음과 0 규칙」, Task 2). 연결일이 다른 두 계정 + 45일 경계 회귀 테스트(Task 2·5). 안내 줄은 계정별 시작일 표시(Task 10)                                                      |
| 2 (medium)   | 백필이 건너뛴 날은 「노출 없음」의 증거가 아니다                                                              | 별도 상태 `ZERO`(광고비·구매 0 확인, 노출 수 미확인): 합계에 0, 차트 2px 막대 + 전용 툴팁, 표 위 「노출 수 미집계 N일」. `OFF`「노출 없음」은 성과 보고서의 명시 `NONE`뿐. 백필 미완료·다른 보고서 일지가 있는 날의 일지 없음은 `UNKNOWN`. P1a `activityDays`·`backfillItems`를 그대로 쓰는 계약 테스트(Task 2) |
| 3 (medium)   | 한 계정만 완전해도 검색어 화면의 누락 안내가 사라진다                                                         | `completeDays` = 모든 대상 계정이 아는 날짜. `UNKNOWN`·`BEFORE` 칸이 하나라도 있으면 안내 표시. A 완전 / B 최근 7일 밖 실패 모델·렌더 테스트(Task 4·10)                                                                                                                                                         |
| 4 (medium)   | PENDING 없이 FAILED만 남은 백필을 완료로 숨긴다                                                               | 완료 = 모든 계정 `backfillDoneAt` + 창 밖 PENDING 0 + 보관 한도 안 FAILED 0. 한도 지난 FAILED·PENDING은 「영구 누락 N일」, 한도 안 FAILED는 「수집 실패 N일 재시도 중」(Task 2·7)                                                                                                                               |
| 다음 단계    | Space 격리가 mock 빈 배열로만 검증됨                                                                          | 순수 함수는 `spaceId`를 받지 않는다(한 Space 조회 결과만 입력). 격리는 조회 단계 책임이라 `where`를 실제로 적용하는 가짜 prisma에 두 Space · 두 reportType fixture를 넣어 검증(Task 5). 실DB 통합 테스트는 만들지 않음                                                                                          |
| 다음 단계    | 90일 집계 비용 미측정                                                                                         | 예상 행 수 명시(Task 5), 검색어 조회는 `by`에 date 없음, dev 전용 소요 시간·행 수 로그, 배포 후 측정 + 전환 기준(배포 후 확인 4)                                                                                                                                                                                |
| 2-1 (high)   | 개요 광고비는 쇼핑검색만, 구매는 계정 전체 `AD_CONVERSION`이라 다른 유형 캠페인의 구매가 ROAS를 부풀린다      | 성과·전환 양쪽에 같은 SHOPPING 캠페인 집합(`shoppingCampaignIds`, `EntityLite.campaignType`). 엔티티 없는 캠페인은 제외 + `unsyncedCampaigns` 경고. 혼합 유형 회귀 테스트(Task 3·4·5)                                                                                                                           |
| 2-2 (medium) | 일지 자체가 없는 7일 창 밖 공백이 완료로 숨는다                                                               | `gaps`(「수집 누락 N일(자동 복구 안 됨)」), 보관 한도 넘으면 `lost`. 완료 조건에 `gaps 0` 추가. 10일 중단 후 7일 복구·보관 만료 테스트(Task 2·5·7). 자동 복구는 수집 쪽 backlog(하지 않는 것)                                                                                                                   |
| 3-1 (medium) | 엔티티 미동기화로 모든 행이 빠지면 `NO_SPEND`·지표 0으로 확인된 0처럼 보인다                                  | 새 빈 상태를 만들지 않고 기존 규칙 재사용: 미동기화 캠페인 행이 있는 (계정, 날짜) 칸을 `UNKNOWN`으로(칸 규칙 0번, `findUnsynced`, 조회 g). 전부 미동기화 → `NOT_COLLECTED` + 안내, 유형이 다른 캠페인은 칸 상태와 무관. 두 화면 일부·전부 제외 테스트와 빈 상태 안내 렌더 테스트(Task 2·3·4·5·7)                |
