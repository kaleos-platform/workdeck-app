# 채널 주문 관측 — 미종결 주문 일일 재조회 (2026-12-15)

## 목표

쿠팡·카페24 관측은 생성일/결제일 기준 최근 8일 창(`ADAPTER_WINDOW.overlapMs = 8일`)만 다시 읽는다. 8일 지나 발송·취소된 주문은
`ChannelOrderLine` 이 미종결로 남아 대사(`reconcile.ts judge` — 미종결 줄은 결제일 무관 포함)에서 B(배송 등록 누락)·E(출고 기한 지남)로 계속 뜬다.
예: 쿠팡 9104719298248(9일)·1104510468235(19일)·21104631171925(13일), 카페24 20261127-0000019(17일).

하루 1번, **미종결(미발송·미취소·송장 없음) + 결제 후 30일 이내** 관측 줄을 주문번호 단건 조회로 다시 읽어 상태·송장·발송일·취소를 갱신한다.
30일 초과는 재조회하지 않는다(리포트 「오래된 미처리」는 별도 작업). `reconcile-run.ts formatReport` 는 건드리지 않는다.

## 채널별 판단

| 채널   | 현재 증분 기준                                                                       | 재조회 필요 | 근거                                                                                                                                                                           |
| ------ | ------------------------------------------------------------------------------------ | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 쿠팡   | `ordersheets` `createdAtFrom/To` (주문 생성일) + 취소 목록 `returnRequests` (접수일) | **필요**    | `worker/src/channel-orders/coupang.ts` `eachSheetPage` — 창이 생성일이라 8일 넘은 주문은 다시 안 읽힘                                                                          |
| 카페24 | `GET /admin/orders` `date_type=pay_date` 8일                                         | **필요**    | `src/lib/channel-orders/adapters/cafe24.ts` `fetchWindow`                                                                                                                      |
| 네이버 | `last-changed-statuses` `lastChangedFrom/To` (변경 시각)                             | **불필요**  | `worker/src/channel-orders/naver.ts` `observeNaver` — 주문 나이와 무관하게 상태가 바뀐 시각의 창에 다시 잡힌다. 커서는 finish 성공 때만 전진하므로 실패해도 창을 놓치지 않는다 |

## 설계

### 대상 선정 (서버, `operations.ts startRefresh`)

- `channelId` 의 `ChannelOrderLine` 중 `dispatchedAt IS NULL AND trackingNumber IS NULL`, 취소 아님(`channelStatus`·`claimStatus` 에 CANCEL 없음 — `isCancelled` 와 같은 규칙, `claimStatus` null 은 OR 로 따로 포함: `NOT (null ILIKE ..)` 가 null 이 되어 빠지는 함정 방지),
  `paidAt ∈ [now−30일, now−3일)`.
  - 하한 7일(사용자 결정 「30일 이내」에서 좁힘 — 보고 항목): 그보다 최근 주문은 30분마다 도는 증분(8일 겹침)이 이미 다시 읽는다 — 호출 절약. 1일 여유.
- `externalOrderId` 로 중복 제거, 결제일 오래된 순, **채널당 최대 200주문**(`REFRESH_MAX_ORDERS`).
- 대상 목록은 operation `counts.orders` 에 저장(finish 에서 취소 신고 검증용). 주문번호는 개인정보 아님(기존 관측 행에도 저장됨).

### operation 종류 `REFRESH` (새 kind, 스키마 변경 없음 — `PipelineOperation.kind` 는 String)

- **lease**: 증분과 같은 `observeLease` 를 조건부로 잡는다(같은 채널 OBSERVE 와 동시 쓰기 금지, `ingestLines` 의 `lockLease` 재사용). 이미 실행 중이면 busy(409).
- **커서·전수 게이트 영향 없음**: `finishRefresh` 는 `observeCursor` 를 읽지도 쓰지도 않는다. 게이트(`reconcile-run.ts`)는 `kind='OBSERVE'`(최근 24h 실패)·`kind='FULL_SCAN'` 만 보므로 REFRESH 실패가 판정 불가를 만들지 않는다.
- `cleanupStaleOperations` 에 REFRESH 포함(15분 STARTED → FAILED timeout). 설정 변경 PUT 은 이미 kind 무관하게 STARTED 를 닫는다.
- `ingestLines` 는 kind `OBSERVE|REFRESH` 를 받는다(나머지 검증 동일 — strict 스키마, lease 소유).
- `finishRefresh({operationId, success, cancelledOrderIds?, errorCode?})`: 설정 행 잠금 → lease 소유·STARTED 확인 → `cancelledOrderIds` 중 계획 목록에 있는 것만 그 주문의 **미종결 줄**에 `claimStatus='CANCEL'`, `rawHash=''`(다음 적재 때 반드시 갱신되게) → op SUCCEEDED/FAILED → lease 해제. 취소 신고는 `success=false` 여도 반영(주문 단위 증거). 계획 밖 주문번호는 무시.

### 워커 계약 (기존 plan → ingest → finish 재사용)

- `POST /plan {channelId, kind:'REFRESH'}` — 쿠팡만 허용(네이버는 400). 응답 `{operationId, orders: string[], vendorId}`.
- `POST /ingest` — 기존 그대로(op.kind REFRESH 면 `ingestLines`).
- `POST /finish` — op.kind REFRESH 면 `{operationId, success, cancelledOrderIds?, errorCode?}`.

### 쿠팡 (워커)

- `coupang.ts refreshCoupang(get, vendorId, orderIds, hooks)`: 주문마다 `GET v4/vendors/{vendorId}/{orderId}/ordersheets`(증분의 취소 재조회와 같은 경로) → `parseSheet`(기존 화이트리스트 매핑 — receiver/orderer 안 읽음).
  - 400 「취소 또는 반품」(`isCancelledRefetchError`, #1662) → 취소 주문으로 모아 finish 에 `cancelledOrderIds` 로 신고. 재조회 시 취소 목록 원문이 없어 `cancelReceiptLines` 대신 서버가 기존 줄 키에 취소 표시.
  - **주문 단위 오류 격리**(오래된 순 + 즉시 중단이면 고장 난 주문 하나가 매일 뒤 주문을 막는다): data 빈 배열·구조 이상(StructureError)·400(취소 외)·404 → 그 주문만 건너뛰고 `failedOrders` 로 세고 계속. 401/403/IP 거부/429 소진/5xx/시한·요청 시간 초과 → 전체 중단.
  - 건너뛴 주문이 있으면 operation FAILED(`api_error`), 없으면 SUCCEEDED. 이미 적재한 줄·취소 신고는 그대로 반영(다음 날 미종결만 다시 대상).
  - 50주문마다 `hooks.page` 로 적재.
- 호출량: `CoupangApiClient.throttle`(분당 50회 대응 최소 간격, 프로세스 전역 공유) 그대로. 200주문 상한 ≈ 최대 4분, 실제 미종결 대상은 수~수십 건. 러너 12분 시한·서버 lease 15분 안.
- `runner.ts`: `runChannelOrders('REFRESH','coupang')` → 쿠팡 채널마다 REFRESH 1회. REFRESH 는 별도 분기 — start 응답에 windows 가 아니라 orders 가 오므로 `success = !error && failedOrders===0`(대상 0건도 성공), finish 본문 `{operationId, success, cancelledOrderIds, errorCode?}`.
- `index.ts`: `cron.schedule('10 8 * * *', …REFRESH)` — 쿠팡 전용, 기존 `coupangOrdersBusy` 가드 공유. 네이버는 호출 안 함.
  - **시각 제약**: `coupang()` 은 busy 면 기다리지 않고 건너뛴다. REFRESH 가 08:30 까지 끝나지 않으면 08:30 DAILY(증분+전수)가 빠지고 09시 대사가 `scan_period_short` 로 판정 불가가 된다. 그래서 시작 시각 + 러너 시한(12분) < 08:30 이 되도록 **08:10**(08:05 증분 뒤, 최악 08:22 종료). 예시 08:20 에서 바꾼 이유.

### 카페24 (앱 서버)

- `adapters/cafe24.ts runCafe24Refresh(channelId)`: `startRefresh` → 주문마다 `GET /admin/orders/{order_id}?embed=items`(문서 「주문 상세 조회」, 40회/초·10분 3,000회) → 응답 `order` 를 `parseOrdersPage({orders:[order]})` 로 같은 매핑(개인정보 필드 안 읽음) → `ingestLines` → `finishRefresh`.
  - 카페24 취소 주문은 조회가 막히지 않고 `canceled='T'`/`C*` 상태로 오므로 cancelledOrderIds 불필요.
  - 주문 단위 오류 격리(쿠팡과 같은 이유): `Cafe24StructureError`·HTTP 400/404 → 그 주문만 건너뜀. 인증·429 소진·5xx·network → 전체 중단.
  - 확인 못 한 점: 상세 조회의 `embed=items` 지원 — 문서 표가 클라이언트 렌더라 파라미터 표를 못 읽음. items 가 없으면 `Cafe24StructureError` 로 실패(잘못된 데이터 미적재) → 첫 운영 실행 결과(op error)로 확인.
- 스케줄: 기존 `*/30` 카페24 관측 cron(`/api/cron/channel-orders-cafe24`, maxDuration 300)에서 **KST 08:30 회차만**, 채널별 `runCafe24Observe` 가 끝난 뒤 실행 — 하루 1번, vercel.json·새 라우트 없음.
  - 대사 cron(09시)에 넣지 않는 이유: 그 라우트는 이미 증분+7일 전수+대사를 300초 안에 해야 해 시간 초과 시 대사 자체를 잃고, 09:00 은 `*/30` 관측 회차와 겹쳐 lease 경합(busy)으로 조용히 빠질 수 있다. 같은 라우트 안 직렬 실행이면 경합 없음.

## 변경 파일 (예상 15)

앱: `src/lib/channel-orders/types.ts`, `operations.ts`, `ingest.ts`, `adapters/cafe24.ts`, `app/api/collection/channel-orders/plan/route.ts`, `ingest/route.ts`, `finish/route.ts`, `app/api/cron/channel-orders-cafe24/route.ts`
워커: `worker/src/api-client.ts`, `channel-orders/coupang.ts`, `channel-orders/runner.ts`, `index.ts`
테스트: `worker/src/channel-orders/__tests__/coupang.test.ts`, `runner.test.ts`, `src/lib/channel-orders/__tests__/` 1개(대상 선정 where·finishRefresh 단위 — prisma 목)
12개 초과 이유: 워커 계약 3개 라우트(plan/ingest/finish)가 각각 kind 분기를 가져 새 kind 가 3곳을 건드린다.

## 검증

- 앱 `NODE_OPTIONS=--max-old-space-size=8192 npx tsc --noEmit -p .`, 워커 typecheck, 관련 jest(목만 — 운영 API 실호출 없음).
- 테스트 항목: 쿠팡 400 취소 → cancelledOrderIds, 일반 응답 → 적재·receiver 미포함, 러너 REFRESH 흐름·finish 본문, 서버 대상 where(30일/7일/미종결/null claimStatus), finishRefresh 가 커서를 안 바꾸고 계획 밖 주문번호 무시.

## 롤백

- 워커: `index.ts` 08:10 cron 줄 제거 후 재시작(또는 이전 커밋으로). 서버: 카페24 cron 의 refresh 분기 제거. 스키마·데이터 이전 없음 — REFRESH op 행은 남아도 무해.

## 운영 워커 반영(관리 세션)

- 운영 체크아웃 pull → `worker/` 에서 `npm ci`(새 의존성 없음 — lockfile 변화 없으면 생략 가능) → `npm run build`(있으면) → launchd 워커 재시작. 앱(Vercel) 배포가 먼저여야 함(워커가 kind REFRESH 를 보내면 구 서버는 400 → 그날 재조회 실패만, 다른 수집 영향 없음).

## 추가 지시 반영 (2026-12-15, 관리 세션) — 재조회 상한 30일 → 90일

리포트 PR #1916 이 「오래된 미처리 — 채널에서 직접 확인」 묶음을 결제 30~90일·미출고·송장 없음 관측 행으로 만든다.
8일 수집 창 탓에 상태가 굳은 11월 주문이 그 묶음에 잡음으로 쌓이지 않게 재조회 상한을 90일로 맞춘다. 이 절이 아래 본문·Codex 절보다 우선한다.

- 범위: 결제 후 **3~90일** 미종결(`REFRESH_DAYS=90`). 하한은 Codex 6번 반영값 3일 그대로(지시의 「하한 유지」 = 현재 값 유지로 해석, 7일로 되돌리지 않음 — 쿠팡 생성일 창 틈 때문).
- 상한 채널당 200주문 유지.
- **순서**: ① 결제 30일 이내(`REFRESH_RECENT_DAYS`) 먼저 — 아직 조치할 수 있는 주문, ② 그 뒤 30~90일. 각 구간 안은 `lastSeenAt` 오래된 순(재조회한 주문은 lastSeenAt 이 갱신돼 뒤로 밀림 → 30~90일 구간도 매일 돌아가며 기회). 30일 이내 미종결이 늘 200을 넘으면 30~90일은 굶지만 그 경우 리포트 묶음에 남아 직접 확인 대상이 된다.
- 호출량: 상한이 주문 수(200)라 쿠팡 최대 호출 수는 그대로(분당 50 throttle, 약 4분). 카페24 는 대상 결제일 수가 최대 87일로 늘 수 있어 240초 시한 안에서 끝나지 않으면 timeout 마감(이미 적재분 유지, 다음 날 lastSeenAt 순으로 이어짐).
- 쿠팡 단건 조회가 90일 된 주문을 돌려주는지는 미확인 — 안 되면 주문 단위 건너뜀(failedOrders)으로 드러난다.

## Codex 리뷰 (adversarial-review, 지적 7건 — 반영 6, 부분 반영 1)

구현은 아래 반영안이 위 본문보다 우선한다.

1. [high] 400 만으로 주문 전체 취소 표시 → 오판 위험 — **부분 반영**. 기존 #1662 주석·실측대로 400 「취소 또는 반품」은 주문 단위 응답(부분 취소는 200 + cancelCount)이라 그 주문의 미종결 줄은 더 출고할 것이 없다(반품도 출고 의무 없음). 취소 목록(returnRequests)은 접수일 창 조회만 돼 주문번호로 증거를 찾을 수 없다. 대신 되돌릴 수 있게: `claimStatus` 를 고유 표식 `REFRESH_CANCEL_400`(isCancelled 정규식에 걸림)으로, 대상은 그 주문의 **미종결 줄만**, 바뀐 주문번호는 op `counts.cancelledOrderIds` 에 남긴다. 쿠팡 미종결 줄의 이전 claimStatus 는 항상 null(parseSheet 가 CANCEL/PARTIAL_CANCEL/null 만 만들고 앞 둘은 이미 종결) → 복구 = 표식 줄 claimStatus null·rawHash ''. 실데이터 적재(rawHash '')가 오면 정상 값으로 덮인다. 테스트: 400 주문의 미종결 줄만 바뀌고 다른 주문·종결 줄은 그대로.
2. [high] 12분 시한은 채널별 — **반영**. REFRESH 실행 전체에 절대 예산(시작+14분, 모든 채널·요청 공유)을 둔다. 또 `index.ts` 쿠팡 DAILY 는 busy 면 건너뛰지 않고 :50 까지 1분 간격으로 기다린다(네이버 일일과 같은 패턴) — REFRESH 가 늦어도 08:30 전수가 빠지지 않는다.
3. [high] 카페24 300초 소비 — **반영**. 모든 채널 관측을 먼저 끝낸 뒤 refresh, refresh 는 라우트 시작 + 240초 절대 시한을 넘기면 다음 창을 읽지 않고 FAILED(timeout) 마감.
4. [high] 오래된 200건 고정 → 굶김 — **반영**. 대상 정렬을 `lastSeenAt` 오래된 순(재조회·관측이 본 줄은 뒤로 밀림)으로, 전체 대상 수·선택 수·실패 수를 op counts 에 기록.
5. [high] 롤백이 취소 표시를 못 되돌림 — **반영**(1번 표식·counts 로 복구 가능, 아래 롤백 절 보강).
6. [medium] 쿠팡 7일 하한이 생성일 창과 불일치 — **반영**. 하한을 3일로 낮춤(쿠팡 결제−생성 간격이 5일 넘는 경우만 틈 — 무통장 입금 기한 내). 카페24 는 결제일 창이라 어떤 하한이든 정합.
7. [medium] 카페24 상세 응답 미검증 — **반영(대안)**. 미검증 상세 엔드포인트 대신 **이미 운영 검증된 목록 조회**(`fetchWindow`, `date_type=pay_date`, `embed=items`)를 대상 주문들의 결제 KST 일자 창으로만 다시 읽는다. 주문 단위 오류·404 경로 자체가 없어짐. 호출 = 대상 결제일 수(≤27) × 페이지.

## 롤백(보강)

- 코드: 워커 08:10 cron 줄·카페24 cron refresh 분기 제거(또는 이전 커밋) 후 워커 재시작.
- 데이터: 잘못된 취소 표식은 `claimStatus='REFRESH_CANCEL_400'` 인 줄을 claimStatus null·rawHash '' 로 되돌리는 일회성 스크립트(prisma, 운영 직접 SQL 금지 규칙에 따라 앱 코드 경로)로 복구. 근거 주문번호는 REFRESH op counts.cancelledOrderIds.
