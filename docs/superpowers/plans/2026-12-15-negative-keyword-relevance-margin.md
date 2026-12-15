# 제외 키워드 2단계 — 관련성 검토·단어 사전·마진 손실·캠페인별 기준 — 구현 계획

- 작성: 2026-12-15, 브랜치 `feat/coupang-negkw-relevance-margin`(origin/develop `b8fbbcc5` 기준), worktree `workdeck-app-coupang-negkw`
- 화면 합의: `docs/design/plans/negative-keyword-relevance-margin/`(와이어프레임 4장·plan.md, 2026-12-15 에디 승인, 탭 순서 「제외 후보·마진 손실·관련성 검토」, 처음 열리는 탭 = 항목 있는 첫 탭)
- 앞 단계: `docs/superpowers/plans/2026-11-25-coupang-negative-keyword-cards.md`(#1638·#1640), 리포트 규칙 통일 #1890·#1891

## 배경

선클렌징(30일 광고비 54만 원)에서 에디가 상품과 안 맞는 검색어 8개(`애터미 클렌징티슈`, `눈 닦는 티슈` 등)를 손으로 골라 제거했다. 각 90일 클릭 1~3·광고비 3~13천 원이라 지금 규칙(30일 1만 원·클릭 10·주문 0)에 영원히 안 걸리고, 숫자 기준을 낮추면 클릭 1~3 정상 검색어 수십 개가 같이 걸린다(전환율 7.6%에서 클릭 2·주문 0 확률 85%). 판정 근거가 숫자가 아니라 **상품 관련성**이었다. 또 주문이 있어도 광고비가 마진보다 큰 검색어(ROAS 104~108%)는 지금 규칙이 못 본다.

## 결정 (grill 2026-12-15, 에디)

1. 숫자 기준 = 「돈 쓰고 안 팔린 것」, 관련성 = 사람 검토 + 캠페인별 단어 사전(C안). AI 판정 없음.
2. 사전: 캠페인별 하나, 공백 무시 부분 일치(대소문자 무시), 2글자 이상, 추가 전 「걸리는 검색어 N개」 미리보기.
3. 사전에 걸려도 90일 주문이 있으면 후보 아님(보호 우선) — 보호 목록에 「사전: 단어」 표시.
4. 관련성 검토 목록: 30일 광고비 ≥ 3,000원·30일 주문 0·제거 안 함·관련 있음 표시 없음·사전 미매칭, 광고비 큰 순. 「상품과 안 맞음」=제거 후 복사(+사전 추가 제안), 「관련 있음」=이 목록에서만 90일 숨김(**새 칸**, 효율 판정과 무관).
5. 마진 손실: 손익분기 ROAS 가 있는 캠페인만. 판정 기간 = 오늘 기준 15~104일 전 90일(최근 14일 미확정 제외), 클릭 ≥ 30, 주문 ≥ 1, ROAS < 손익분기 × 0.8. 추정 손실 = `매출 ÷ (손익분기ROAS/100) − 광고비`(광고비 빼기 전 마진율 = 100/손익분기ROAS 이므로 앞 항이 광고비 빼기 전 마진). 음수면 손해. 최근 30일 ROAS 참고 표시(손익분기 이상이면 「회복」). 90일 주문 보호 적용 안 함, 매출 손실 경고.
6. 손익분기 ROAS: 캠페인 설정 직접 입력(비우면 마진 손실 판정 안 함). 브랜드 운영 데이터가 있으면 제안값 + 광고비 연결률 표시, 「적용」으로만 저장(자동 덮어쓰기 없음). 연결률 < 50% 면 제안 안 함.
7. 주문 0 후보의 광고비 하한 = 손익분기 CPA(30일 객단가 ÷ (손익분기 ROAS/100) — 예: 객단가 30,000원·286% → 10,490원, 객단가는 그 캠페인 30일 매출 ÷ 주문, 주문 0이면 1만 원). 손익분기 없으면 1만 원. 클릭 ≥ 10 유지.

## 변경 파일과 단계

### 1. 스키마 (마이그레이션 1개, schema-to-schema diff + `migrate deploy`, memory `reference_migrate_shadow_bypass`)

- `KeywordStatus.relevantUntil DateTime?` — 「관련 있음」 90일 숨김. `dismissedUntil`(제외 안 함, 후보 숨김)과 분리.
- 새 모델 `NegativeKeywordTerm { id, workspaceId, campaignId, term, normalized, createdAt; @@unique([workspaceId, campaignId, normalized]); @@index([workspaceId, campaignId]) }` — `normalized` = 공백 제거 + 소문자(NFC).
- 손익분기 ROAS: 새 모델 `CampaignBreakeven { workspaceId, campaignId, breakevenRoas Float, source String('manual'|'seller-ops'), updatedAt; @@unique([workspaceId, campaignId]) }`. CampaignTarget(effectiveDate 이력)에 넣지 않는 이유: 기존 targets API·UI 가 일 예산/목표 이력 모델이라 칸 추가 시 이력 의미가 섞이고, 손익분기는 현재값 하나면 충분.
- 모두 nullable/신규라 기존 소비처 영향 없음. 파괴 구문 0 확인.

### 2. 규칙·집계 (서버)

- `src/lib/coupang-ads/negative-keyword-rules.ts`
  - 상수 추가: `REVIEW_MIN_AD_COST=3000`, `RELEVANT_HIDE_DAYS=90`, `TERM_MIN_LENGTH=2`, `MARGIN_WINDOW_DAYS=90`, `MARGIN_SKIP_RECENT_DAYS=14`, `MARGIN_MIN_CLICKS=30`, `MARGIN_ROAS_RATIO=0.8`, `BREAKEVEN_MIN_COVERAGE=0.5`.
  - `normalizeTerm()`, `matchTerms(keyword, terms)`(공백 제거 부분 일치).
  - `classifyKeywords` 확장: 캠페인별 `minAdCost`(손익분기 CPA or 1만), 사전 매칭 → 30일 지출>0·90일 주문 0이면 금액·클릭 조건 없이 `termCandidates`(`matchedTerm` 표시, 숫자 규칙 후보와 겹치면 `candidates` 에만), 주문 있으면 보호에 `matchedTerm`. 반환에 `review[]`, `marginLoss[]`, `breakevenRoas`, `minAdCost` 추가.
- `src/lib/coupang-ads/negative-keyword-candidates.ts`: 집계 SQL 에 마진 창(15~104일 전) 광고비·클릭·주문·매출 FILTER 추가(창 = 104일, 기존 90일 창 → `start = end − 104일`), 30일 매출·주문(객단가용) 캠페인 합계, 사전·손익분기 로드. 쿼리 수 유지(집계 1 + 상태 + 이름 + 메타 + 지출중 + 사전 + 손익분기).
- `src/lib/coupang-ads/campaign-breakeven-suggestion.ts`(신규): workspace → `Workspace.spaceId` → seller-ops DeckInstance 활성 확인 → `queryProductMargin(spaceId, {from,to(최근 90일)}, {unpaginated:true})` 의 옵션 행에서 광고비전 마진율 `(contributionProfit + adCost)/revenue` 를 쓰고, 캠페인별 옵션 가중치는 `loadExternalOptionBridge` + `AdCampaignProductMap` 로 그 캠페인 광고비가 옵션에 귀속된 비율로 계산(margin-query 의 귀속 로직을 캠페인 단위로 재사용하도록 작은 export 함수 추출). 결과 `{ breakevenRoas, coverage, from, to } | null`. 연결률 < 50%·매출 0·원가 누락 다수면 null + 사유.

### 3. API

- `GET /api/coupang-ads/negative-keyword-candidates`: 응답에 캠페인별 `review`, `marginLoss`, `terms`, `breakevenRoas`, `minAdCost` 추가(워커 요약 필드는 그대로).
- `POST /api/coupang-ads/negative-keywords` action 추가: `relevant`(relevantUntil=now+90일, createMany skipDuplicates + updateMany, 트랜잭션), `unrelevant`(되돌리기).
- `POST|DELETE /api/coupang-ads/negative-keyword-terms` (신규): `{campaignId, term}` 검증(2글자+, 50자 이하, 캠페인 존재), 중복은 409. `GET ?campaignId=&preview=term` 은 걸리는 검색어 수·그중 주문 있음 수.
- `GET|PUT /api/coupang-ads/campaigns/[campaignId]/breakeven` (신규): GET = 저장값 + 제안값, PUT `{breakevenRoas: number(100~2000) | null, source}`.
- 모든 쓰기 `resolveWorkspace({ write: true })` + `invalidateCoupangAdsCache`. deck-write-guard 커버리지 테스트 통과 확인.

### 4. 화면 (와이어프레임대로, `workdeck-ui` + `DESIGN.md`)

- `negative-keywords-view.tsx` 를 캠페인 카드 컴포넌트로 분리(`campaign-card.tsx`), 카드 안 `Tabs` 3개, 처음 탭 = 항목 있는 첫 탭.
- 마진 손실 탭: 표·추정 손실 굵게·회복 Badge·매출 손실 경고(amber, `dark:` 짝). 손익분기 없으면 설정 안내 링크.
- 관련성 검토 탭: 행·일괄 「상품과 안 맞음」(기존 제거 후 복사 흐름 재사용) / 「관련 있음」(토스트 되돌리기), 제거 뒤 사전 추가 Popover(검색어 토큰 2글자+ 후보, 미리보기 수).
- 사전 Dialog: 입력·미리보기·칩 삭제.
- 손익분기: 카드 머리글 「손익분기 ROAS N% · 설정」 → 작은 Dialog(입력 + 제안값 적용). 캠페인 목표 설정 화면(`campaign-target-section.tsx`)에는 같은 Dialog 를 여는 링크 한 줄만(이력 UI 안 건드림).
- 모바일: 표 → 세로 목록, TabsList 가로 스크롤.

### 5. 리포트·워커

- 사전 매칭 후보는 응답에서 `candidates` 가 아닌 별도 배열 `termCandidates` 로 낸다(화면은 「제외 후보」 탭에 합쳐 `사전: 단어` 표시). 그래서 리포트 REMOVE_KEYWORD(`data-builder.ts` 가 `candidates` 사용)와 워커 Slack 후보 수(`candidates` 길이)는 코드 변경 없이 숫자 규칙 후보만 센다(Codex 지적 5). 마진 손실·관련성 검토도 리포트에 넣지 않는다.
- 워커 변경 없음.

## 범위 밖

- AI 관련성 판정, 작업 공간 공통 사전, 마진 손실의 리포트·Slack 노출, `AdCampaignProductMap` 편집 화면(연결률 낮으면 안내만).

## 검증

- 단위(jest): `normalizeTerm`·`matchTerms`(공백·대소문자), 사전 매칭 후보/보호 분기, 손익분기 CPA 하한(있음/없음/주문 0), 관련성 검토 조건(3천 원 경계·relevantUntil 미래/과거·사전 매칭 제외), 마진 손실(클릭 29/30, ROAS 경계 0.8, 주문 0 제외, 손익분기 없음), 추정 손실 계산, 회복 표시.
- DB e2e(dev DB, `jest.config.e2e.ts`): 마진 창 15~104일 경계(14일 전 행 제외·104일 전 포함), relevant/unrelevant 트랜잭션, 사전 409·400·미리보기 수, 손익분기 PUT 검증, 기존 테스트 유지.
- 제안값: seller-ops 시드(옵션·원가·판매·브리지)로 손익분기 계산 1건 + 연결률 < 50% null 1건.
- 화면 RTL: 첫 탭 선택 규칙, 「관련 있음」 후 행 사라짐, 사전 미리보기 표시, 손익분기 없을 때 안내.
- tsc·lint·build, 라이브 작업대 데스크톱/390px 캡처(GPT 위임 캡처 → 직접 판정), `/code-review`.
- 운영(읽기 전용): AML 선클렌징 사전에 8개 원인 단어 등록 전 미리보기 수 확인, 마진 손실 목록이 손익분기 입력 후 예상 범위인지, 조회 시간(현재 1.5초) 악화 2배 이내.

## 롤백

- 화면·API: PR revert. 새 테이블·칸은 nullable/독립이라 남겨도 무해(후속 마이그레이션으로 drop 가능).
- 손익분기 미입력 상태면 기존 동작과 같음(하한 1만 원, 마진 손실 탭 안내만) — 문제 시 운영에서 값을 비워 즉시 기존 판정으로 복귀.

## 배포

develop PR → release cherry-pick → main. 워커 변경 없음.

## Codex 적대 검토 (2026-12-15) — 지적 8건: 반영 6, 일부 반영 2

1. [high] 104일 창이 기존 90일 보호·30일 HAVING 을 바꿈 → **반영.** 기존 30일·90일 합계는 각자 날짜 FILTER 를 유지하고(`date >= start90`), 마진 창은 별도 FILTER(`start104 <= date < end-14일`). 조회 범위만 104일로 넓히고 HAVING 은 「30일 지출>0 OR 마진 창 지출>0」. 회귀 테스트: 91~104일 전 주문이 보호에 안 들어감, 최근 30일 지출 없는 손실 검색어가 마진 손실에 나옴, 기존 e2e 5개 그대로 통과.
2. [high] 제안 마진율에 채널 필터 없음 → **반영.** `queryProductMargin` 에 쿠팡 채널만 넘긴다(`channel` 파라미터, 워크스페이스에 연결된 쿠팡 채널). 쿠팡 채널이 여럿(로켓그로스·판매자배송)이라 광고 옵션의 판매 채널을 하나로 정할 수 없으면 제안 보류 + 사유. 채널별 마진이 다른 같은 옵션 테스트 추가.
3. [high] 원가 누락이 0으로 계산돼 마진율 부풀림 → **반영.** `margin-query` 옵션 행에 `costMissing`(원가 없음) 플래그를 추가해 반환(기존 소비처 영향 없는 필드 추가). 제안값은 캠페인 귀속 광고비 중 원가 누락 옵션 비중 > 10%, 광고비 연결률 < 50%, 광고비전 마진율 ≤ 0 이면 보류 + 사유. 각 경우 테스트.
4. [high] worker 키 경로가 쓰기 가드를 건너뜀 → **반영.** 새 쓰기 라우트(사전·손익분기·relevant)는 `x-worker-api-key` 요청을 403 으로 거부(워커가 쓸 일 없음). 기존 `negative-keywords` POST 도 같은 거부를 넣는다. 세션 MEMBER·만료 구독(402)·worker 키(403) HTTP 테스트.
5. [high] 사전 부분 일치가 검토 안 된 검색어를 리포트 REMOVE_KEYWORD 로 승격 → **일부 반영.** 에디 결정(사전 매칭 = 금액 무관 후보)은 유지하되: (a) 사전 매칭 후보는 「제외 후보」 탭에 `사전: 단어` 표시로만 나오고 사람이 「제거 후 복사」해야 등록됨(자동 등록 없음), (b) 사전 매칭분은 응답의 별도 배열 `termCandidates` 로 내서 **리포트·Slack 의 REMOVE_KEYWORD·후보 수에는 숫자 규칙 후보만** 들어가게 한다(에이전트에 미검토 신호가 가지 않게, 워커 수정 불필요), (c) 사전 Dialog 미리보기는 건수뿐 아니라 걸리는 검색어 목록(최대 20)을 보여 주고, 단어 삭제로 즉시 비활성화(롤백 경로). 「관련성 검토 목록에만 넣기」는 보류 — 같은 단어를 반복 판단하게 만들어 사전을 둔 목적과 어긋남.
6. [high] 손익분기 CPA 식 퍼센트 단위 누락 → **반영.** 위 결정 7 식 수정, 예시 금액을 단위 테스트에 고정, 운영 AML 기준 기존 1만 원 대비 후보 증감을 배포 전 읽기 전용으로 비교.
7. [medium] 제안값 계산이 후보 조회·리포트 경로에 들어감 → **반영.** 후보 조회는 저장된 손익분기 값만 읽는다. 제안값은 손익분기 Dialog 를 열 때 별도 GET 에서만 계산(workspace 단위 1회 `queryProductMargin` 후 캠페인별 분배). 실패해도 후보·리포트 경로 영향 없음.
8. [medium] 마이그레이션 절차가 저장소 규칙(`migrate dev`)과 다름 → **일부 반영.** 먼저 `npx prisma migrate dev --name keyword_relevance_margin` 을 시도한다. dev DB shadow 단계가 알려진 원인(`20260304231000_add_reports_storage_bucket_policies` 의 storage.buckets, P3006)으로 실패하면 지난 #1638 과 같은 우회(schema-to-schema diff → 마이그레이션 파일 → `migrate deploy`, 파괴 구문 0 확인, drift 판정 시 내 모델만 확인)를 쓰고 PR 본문에 적는다.
