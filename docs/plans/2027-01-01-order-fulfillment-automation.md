# 주문 처리 자동화 (수집 → 워크덱 배송 등록 → 위킵 → 송장 → 채널) 갱신 계획

- 작성: 2027-01-01. 워크트리 `/Users/kaleos/projects/workdeck-app-fulfill` (브랜치 `feat/order-fulfillment-automation`, origin/develop 기준)
- 상위 확정안: `docs/superpowers/plans/2026-11-15-order-fulfillment-pipeline.md` (grill 확정 + Codex 리뷰). 하위 실행 계획: `2026-11-21-order-pipeline-phase1.md`, `2026-11-24-channel-orders-worker.md`, `2026-12-15-channel-order-*`, `2026-12-16-channel-order-reconcile-page.md`, `2026-12-20-shipping-exchange-orders.md`
- 11-15 확정 결정은 재논의하지 않는다. 코드와 어긋나는 점만 §2 에 표시.
- 사용자 결정(2027-01-01): ① 상태 순서 11-15안 유지 — 위킵 업로드 전 발주확인(배송준비중), 송장 발급 후 송장 등록=발송처리 ② 위킵 조회(주문목록·송장)=서버 HTTP, 업로드=워커 Playwright ③ cutover 시각은 미리보기 결과를 보고 사용자가 직접 지정.

## 1. 목표

API 3채널(스마트스토어 판매자배송, 쿠팡 판매자배송, 카페24) 주문을 매일 ① 수집(운영 중) ② 워크덱 배송 데이터(DelOrder) 자동 등록 ③ 위킵 「에이엠엘\_엑셀」 판매처 엑셀 업로드·재조회 확인·재고 차감 ④ 위킵 송장 회수 → 채널 송장 등록·상태 변경. 주문·배송·송장 누락 0. 단계별 승인 스위치(기본 꺼짐). 반자동 6채널·N배송·로켓그로스는 이번 범위 밖.

## 2. 현재 자산 대 11-15 계획 갭

| 11-15 Phase / 항목        | 상태            | 근거(file:line)                                                                                                                                                                                                                              | 메모                                                                      |
| ------------------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| 0 실사(읽기)              | 부분            | 11-15 §12                                                                                                                                                                                                                                    | 쓰기 권한·위킵 양식/송장 export·택배사 코드 남음(§9)                      |
| 1 수집(관측) 3채널        | 완료            | `worker/src/channel-orders/{naver,coupang,runner}.ts`, `src/lib/channel-orders/adapters/cafe24.ts`, `app/api/collection/channel-orders/{plan,ingest,finish}`, `app/api/cron/channel-orders-cafe24/route.ts`, 워커 크론 `worker/src/index.ts` | 30분 증분, 08:30·17:30 전수, 미종결 재조회                                |
| ChannelFulfillmentSetting | 부분            | `prisma/schema.prisma`                                                                                                                                                                                                                       | observe·reconcileMode·matchKeyRule 만. 단계 스위치·cutover·배송 방식 없음 |
| PipelineOperation         | 부분            | `schema.prisma`, `src/lib/channel-orders/types.ts`                                                                                                                                                                                           | kind=OBSERVE·FULL_SCAN·REFRESH·RECONCILE 만                               |
| 원장(ExternalOrderLedger) | 없음(대체 가능) | `ChannelOrderLine @@unique([channelId, externalLineKey])`                                                                                                                                                                                    | 삭제 경로 없음 → §3에서 원장 재사용                                       |
| 4자 대사                  | 부분(3자)       | `reconcile.ts` judge, `reconcile-run.ts`                                                                                                                                                                                                     | 위킵 미대조                                                               |
| 주문 처리 현황 화면       | 부분            | `app/d/seller-ops/shipping/channel-orders/page.tsx`, `channel-order-todo.tsx`, `ChannelOrderAck`                                                                                                                                             | 할 일만, 단계·승인 없음                                                   |
| 교환 재발송               | 완료            | `DelOrder.orderType EXCHANGE`, `batch-outbound.ts`                                                                                                                                                                                           | 파이프라인 대상 아님                                                      |
| 발주확인(3채널)           | 없음            | 쓰기 엔드포인트 0건                                                                                                                                                                                                                          | 쿠팡 `CoupangApiClient` GET·본문 없는 PUT만                               |
| DelOrder 자동 생성        | 없음            | 선례 `nbaesong-sync.ts`(NAVER_API)                                                                                                                                                                                                           | **개인정보 경로 없음**(관측은 PII 미수집·ingest strict)                   |
| 위킵 파일 생성            | 부분            | `src/lib/del/delivery-file-generator.ts`, `format-templates.ts`                                                                                                                                                                              | 추적키 열 없음. 상품코드는 `InvLocationProductMap`                        |
| 위킵 업로드·재조회        | 없음            | —                                                                                                                                                                                                                                            |                                                                           |
| 재고 차감                 | 완료(MANUAL)    | `app/api/sh/shipping/batches/[batchId]/route.ts`, `batch-outbound.ts`                                                                                                                                                                        | 라우트 안 로직 → 공용 함수 추출 필요                                      |
| 송장 회수                 | 없음            | —                                                                                                                                                                                                                                            |                                                                           |
| 채널 송장 등록            | 없음            | 쿠팡 쓰기 잡 패턴 재사용(`CoupangWriteJob`, `coupang-write-poller.ts`)                                                                                                                                                                       |                                                                           |
| 혼합 주문 보호            | 없음            | `nbaesong-sync.ts`(orderNumber 단위 제외), `import/mapped-file.ts`                                                                                                                                                                           | 네이버 자동 생성 전 필수                                                  |
| 기존 주문 잠금            | 없음            | NAVER_API 검사 8곳(batches·orders·items·clone·match 라우트)                                                                                                                                                                                  |                                                                           |

**코드와 어긋나는 점**

- a) 11-15 §3 「카페24 API 연동 없음」은 틀림 — OAuth 있고 scope 에 `mall.write_order` 포함(`src/lib/cafe24/client.ts`). client 는 GET 만, 실제 토큰 쓰기 권한은 Phase 0 확인.
- b) 위킵 재고 자동 처리는 워커가 아니라 **Vercel cron 서버 HTTP 로그인**(`src/lib/inv/wekeep-client.ts`, `app/api/cron/wekeep-weekly-reconcile`), 주 1회. 업로드는 Q4(워커 Playwright) 유지, 주문목록·송장 조회는 서버 HTTP 세션 재사용 제안.
- c) 대사 B 는 결제 후 1영업일 뒤에만 뜸(`oneBusinessDayAfter`) → 회차 후보 판정 함수 별도.
- d) 대사는 `batch.source === 'MANUAL'` 만 읽음(`reconcile-run.ts` delOrderWhere) → 새 source 만들면 자동 등록 주문이 미등록으로 잡힘.

## 3. 데이터 모델 (추가만, 2단계에서 마이그레이션 1개)

**ExternalOrderLedger 만들지 않음**: `ChannelOrderLine` 이 채널 행 unique·삭제 경로 없음, 범위가 API 3채널이라 엑셀 행 키 불필요, 사람 엑셀 등록은 `matchKeyRule` 대조로 식별. 한계: 채널 삭제 시 cascade, 반자동 확대 시 재검토.

- `ChannelOrderLine` + `delOrderId String?`(FK, SetNull), `registeredAt DateTime?`(한 번 찍으면 안 지움 = 중복 차단). 조건부 갱신 `WHERE registeredAt IS NULL` 과 DelOrder 생성을 한 트랜잭션. `registeredAt` 있는데 `delOrderId` null = 고아 → 자동 재생성 금지, 보류. 기존 `trackingNumber`·`dispatchedAt` 은 채널 보고값이라 위킵 송장과 섞지 않음.
- `DelOrder` + `fulfillKey String?` `@@unique([spaceId, fulfillKey])`, `fulfillStatus String?`(`DRAFT|HANDED_OFF|SENT_TO_3PL|UNKNOWN|HELD|TRACKING_ISSUED|DISPATCHED`), `carrierCode`, `trackingNumber`(위킵 발급), `fulfillVersion Int @default(0)`(CAS). 기존 행은 null.
- **추적키 = 배송 단위**, `WD-<N|C|S>-<unitId>`: 네이버 orderId(판매자배송 줄만), 쿠팡 shipmentBoxId, 카페24 order_id. 결정적 값이라 재생성해도 같은 키 → 위킵 존재 확인 유지. `ponytail:` 네이버 한 주문 분리 출고 미지원(한 묶음), 생기면 productOrderId 묶음으로.
- `ChannelFulfillmentSetting` + `cutoverAt`, `shippingMethodId`, `autoRegister`·`autoSendTo3pl`·`autoDispatch Boolean @default(false)`.
- 외부 쓰기 선점 = 새 테이블 `FulfillWrite { id, spaceId, channelId, kind(CONFIRM|UPLOAD_3PL|DISPATCH), unitKey(추적키), status(CLAIMED|SUCCEEDED|FAILED|UNKNOWN), ownerOpId, payloadHash, createdAt, updatedAt, @@unique([kind, unitKey]) }` (Codex 4). 쓰기 전 INSERT 성공한 쪽만 실행 — 프로세스·cron 겹침과 무관하게 DB가 단일 실행 보장. `UNKNOWN`·`FAILED` 행은 자동 재실행 금지, 사람이 외부 확인 후 「재시도 허용」(행 삭제가 아니라 `retryAllowedAt` 기록 후 새 시도는 `kind+unitKey+attempt` 로) — `ponytail:` 첫 구현은 attempt 컬럼 없이 사람 확인 후 status→FAILED_CONFIRMED 전이 1회만. 외부 멱등 키 지원 여부는 Phase 0 실사.
- `PipelineOperation` + `batchId String?`(회차 실행 기록용, 선점은 FulfillWrite). kind 문자열 `REGISTER|UPLOAD_3PL|FETCH_TRACKING|CONFIRM|DISPATCH`.
- **DelBatchSource 신설 안 함, `MANUAL` 재사용**(11-15 §4 `CHANNEL_PIPELINE` 변경): 대사·재고 차감·목록·매출 무변경. N배송 재구축은 `NAVER_API` 만 지우므로 MANUAL 안전. 잠금은 **2단계부터**(Codex 2): `fulfillKey` 있는 주문은 기존 8개 라우트(주문·품목 수정·삭제·복제·매칭, 묶음 PATCH 완료·DELETE)에서 서버가 거부하고, 자동 묶음의 파일 생성·수동 인계·완료·삭제는 전용 전이만 허용(`DRAFT→HANDED_OFF`(파일 생성 = 외부로 나갔을 수 있음, 이후 수정·삭제·재생성 금지)→`SENT_TO_3PL`/`COMPLETED`). 외부 처리 여부 불명확(`HANDED_OFF`·`UNKNOWN`) 주문은 수정·재생성 금지, 복구는 사람이 위킵 확인 후 「확인됨/미등록」 중 하나를 기록하는 액션만.
- `DelOrderEvent` 없음 — PipelineOperation 로 충분, 사람 작업 타임라인 필요해지면 추가.

## 4. 단계별 흐름

1. **수집(운영 중)**: 관측·미종결 재조회가 `ChannelOrderLine` 유지. N배송(`ARRIVAL_GUARANTEE`)·로켓그로스 제외.
2. **발주확인(Q2)**: 승인 또는 `autoRegister` → 채널 쓰기 잡(네이버 confirm, 쿠팡 acknowledgement, 카페24 배송준비중 N20). 네이버·쿠팡은 IP 허용 목록 때문에 워커, 카페24는 서버. 재조회 확인된 건만 다음 단계.
3. **워크덱 배송 등록**: 후보 = `fulfill-candidates` ready ∧ `paidAt ≥ cutoverAt` 배송 단위. 서버 plan 이 키를 내려주면 워커(카페24는 서버)가 **키로 개인정보 재조회**(단계 직전 상태 재확인 겸) → 새 라우트 `POST /api/collection/channel-orders/register` → 서버가 즉시 `encryptOrderPii`. 보안(Codex 6): 기존 `resolveWorkerSpace`·`loadOwnedOperation` 재사용, operation 이 REGISTER kind·STARTED·같은 channel 이고 **서버가 plan 에서 발급한 unitKey 목록에 든 키만** 허용(교차 Space·임의 키 거부). zod strict 허용 필드 = 수취인 이름·전화·주소·우편번호·배송 메시지·품목(키·수량). 배송 메시지는 DelOrder 기존 `deliveryMessage`(평문 컬럼) 정책 그대로 저장하되 로그·에러·PipelineOperation counts 에는 PII 필드를 절대 넣지 않음(에러는 키·코드만). 암호화 실패 시 그 주문 등록 안 함·보류. 테스트: 교차 Space, 계획 밖 키, 추가 필드, 암호화 실패, 에러 로그에 PII 없음. 관측 ingest 는 PII 없이 유지. 같은 트랜잭션에서 회차 묶음 `DelBatch(MANUAL, DRAFT, "자동 <채널> <날짜> <회차>")` 에 DelOrder·DelOrderItem(별칭 매칭) 생성, 줄에 `registeredAt`·`delOrderId`.
4. **위킵 업로드(10:00·13:30)**: 워커 Playwright 로그인 → 「에이엠엘\_엑셀」. 업로드 전 (a) 같은 추적키 있으면 업로드 없이 연결 (b) 원본 번호로 사람 등록 흔적이면 `HELD`+긴급. 파일은 생성기에 `trackingKey` 필드 추가, 상품번호는 `InvLocationProductMap` 역매핑. 업로드 후 주문목록 재조회로 추적키 전건 대조.
5. **재고 차감**: 업로드 전 사전 검증(Codex 5) — 자동 대상 품목은 모두 `listingId`(채널 재고 차감 대상이면) 또는 `optionId` 매칭 + 배송 방식의 출고 위치 설정 필수, 차감 기대량(옵션·위치별 합)을 회차에 기록. 하나라도 빠지면 그 주문은 `HELD`(매핑 누락 사유). 완료 후 실제 movement 합과 기대량 대조, 불일치면 긴급 + 묶음 표시. 전건 확인 시 공용 `completeBatch(tx, batchId)`(`batches/[batchId]/route.ts` 로직 추출 + `DRAFT→COMPLETED` 조건부 갱신, 라우트도 호출). 일부만 확인되면 한 트랜잭션에서 미확인 주문을 새 묶음(상태 `UNKNOWN` 보류)으로 옮기고 원래 묶음 완료(분리·완료 원자적), 미확인은 `UNKNOWN`·자동 재업로드 금지.
6. **송장 회수(15·18·21시)**: 서버 HTTP 위킵 주문목록 조회(`wekeep-client` 로그인 재사용, 조회 함수 추가) → 추적키 매칭 → `trackingNumber`·`carrierCode`·`TRACKING_ISSUED`.
7. **채널 송장 등록**: 승인 또는 `autoDispatch` → 네이버 dispatch(부분 실패 처리), 쿠팡 송장 업로드, 카페24 shipments. 다음 관측에서 채널 `trackingNumber`/`dispatchedAt` 확인 시 `DISPATCHED`(증거=채널 값만).

## 5. 멱등성·동시성

- 등록: `registeredAt IS NULL` 조건부 갱신 + `fulfillKey` unique. 충돌=건너뜀, 고아=보류.
- 전이: `UPDATE … WHERE fulfillStatus=? AND fulfillVersion=?`, 승인 버튼도 version 전달.
- 외부 쓰기: PipelineOperation `STARTED` 먼저, lease(15분) 지나면 `UNKNOWN`·사람 확인, 자동 재시도 없음. 모든 외부 쓰기는 존재 확인 → 쓰기 → 재조회 확인.
- 네이버 쓰기는 `naverBusy` 가드 공유. 쿠팡은 기존 write-poller 큐. 워커 1개 전제. 카페24는 cron 안 채널 직렬.

## 6. 승인 게이트·화면

- 기존 channel-orders 화면에 「자동 처리」 영역: 회차별 단계 건수·보류 사유·[승인] [보류 해제/제외(사유 필수)] [수동 인계]. Space ADMIN 이상.
- 스위치 3개는 채널 설정(`app/api/channels/[channelId]/order-observe`).
- 검증 실패·이상 건은 스위치 무관 항상 승인 대기.
- Slack 은 기존 대사 리포트에 회차 요약 줄부터. Slack 승인 버튼은 나중(11-15 §7 ADMIN 검사 준수).

## 7. 실패·취소

- 등록 전 취소·클레임·상품 미매칭 → 그 주문만 보류(후보 판정 사유).
- 위킵 업로드 전 취소 → 직전 재조회로 차단·`HELD`.
- 업로드 후 취소 요청 → 미종결 재조회가 감지·Slack 긴급. 완료 묶음은 D 판정(미완료만)에 안 잡히므로 판정 추가. 위킵 취소는 사람.
- 송장 등록 전 취소 완료 → 건너뛰고 불일치 표시.
- 로그인 실패·IP 거부·위킵 화면 변경 → 재조회 대조 실패 = `FAILED`+긴급.

## 8. 혼합 주문 보호 (네이버 자동 생성 전 필수)

- 기존 orderNumber 단위 방어는 **유지**(Codex 3). 좁히는 건 「그 orderNumber 의 비 NAVER_API 등록이 전부 파이프라인(`fulfillKey` 있음) 주문이고 그 DelOrderItem 들이 판매자배송 productOrderId 로 연결돼 있을 때」만 — 이때 N배송 sync 는 연결 안 된(N배송) productOrderId 만 만든다. 그 외(사람 수동 등록·링크 없는 과거 데이터)는 지금처럼 주문 전체 보류.
- 파이프라인 DelOrderItem 에 `channelLineKey String?`(productOrderId) 추가 — 연결 근거.
- `import/mapped-file.ts` 역방향: 같은 orderNumber 에 NAVER_API(N배송) 주문이 있으면 현재처럼 건너뛰되, 자동 수집 채널(파이프라인 enabled + cutover 이후)의 엑셀 업로드 행은 아예 차단(「자동 처리 채널 — 엑셀 등록 금지」).
- 테스트: 파이프라인 선행 혼합, N배송 선행 혼합, 기존 수동 주문 + N배송, 링크 없는 과거 데이터, N배송 sync 와 register 동시 실행.

## 9. Phase 0 실사 남은 항목 (쓰기 전 게이트, 사용자 입회)

1. 네이버 발주확인·발송처리 쓰기 권한(실주문 1건).
2. 쿠팡 상품준비중·송장 업로드 API 메서드·본문 — `CoupangApiClient` body POST/PUT 필요 여부.
3. 카페24 실제 토큰 scopes `mall.write_order`, shipments API.
4. 위킵 엑셀 양식 필수 칸·주문번호 칸 길이(추적키 ~21자)·업로드 결과 화면·HTTP 업로드 가능 여부.
5. 위킵 주문목록 JSON(XHR)·엑셀 열, 송장·택배사 열.
6. 택배사 코드 매핑(위킵 CJ → CJGLS 등, 쿠팡·카페24 코드).
7. 주말 출고 여부.
8. 개인정보 재조회 필드(네이버 shippingAddress, 쿠팡 receiver, 카페24 receivers).

## 10. 첫 구현 단위: 그림자 후보 판정 (마이그레이션·PII·DelOrder·외부 쓰기 없음)

자동 등록을 켰다면 무엇을 만들었을지 보여 주고, 사람이 실제 등록한 것과 얼마나 같은지 매일 증명한다.

- 새 `src/lib/channel-orders/fulfill-candidates.ts`: 순수 함수 `planFulfillment({ units, manual, now })` — 배송 단위 묶기·추적키, `ready` 또는 보류 사유(`unmatched_product|claim|cancelled|arrival_guarantee|dispatched|registered_manual`).
- **비교 입력은 전용 로더**(Codex 1): `splitDelOrders` 는 품목 수량을 합쳐 버리므로 쓰지 않는다. `loadFulfillPreviewInputs(setting, window)` 가 판정 창(최근 7일 결제) 관측 줄과, 같은 채널·주문번호로 연결되는 DelOrder 의 **품목별(대상 listing/option × 수량) 목록 + DelOrder id** 를 읽는다. 비교 = 배송 단위별 (대상, 수량) 다중집합 일치 → `agree`, 불일치 → `mismatch`(수량 교차 A2·B1 vs A1·B2 포함), 사람 등록 없음 → `missing_manual`, 주문번호 없음·채널 미연결·기간 밖 → `unverified`.
- 지표: 분모(판정 단위 수), agree·mismatch·missing_manual·unverified 건수. 수집 실패일(그날 OBSERVE FAILED/PARTIAL 또는 게이트 unjudgeable)은 일자 기준에서 제외.
- `todo-view.ts`: `TodoView.preview` 채널별 ready·보류 사유·일치율.
- `channel-order-todo.tsx`: 읽기 전용 「자동 등록 미리보기」 영역.
- 테스트 `__tests__/fulfill-candidates.test.ts`: 분할·혼합(N배송)·취소·미매칭·사람 등록 일치/불일치·**수량 교차**·주문번호 없음(unverified)·쿠팡 박스 분리.
- 판정 대상 = 결제 후 1영업일이 지난(사람 등록이 끝났어야 할) 배송 단위만. 미리보기는 한 시점 스냅샷이라 같은 단위를 반복 집계하지 않음(고유 unitKey 기준). 일별 기록 테이블은 두지 않음 — `ponytail:` 과거 일자 재구성 불가, 필요하면 일별 결과 테이블 추가.
- `merged_manual`(쿠팡, 사람이 여러 박스를 주문번호 하나로 묶어 등록·합계 일치)은 완료 기준에서 일치로 본다 — 자동 등록은 박스별이라 구성 차이일 뿐 누락·오등록 아님.
- 완료 기준: 한 스냅샷이 수집 정상일 7일을 덮고, 그 안의 **고유 배송 단위** ≥ 30, `mismatch` 0, `unverified` 0(있으면 원인 해소 후 재시작), `missing_manual` 은 전부 사람이 실제로 미등록이었음을 확인(대사 B 와 일치).

**2단계 진입 조건(Codex 2차)**: ① 발주확인(3단계)과 재조회 확인이 먼저 — 발주확인 증거(`FulfillWrite CONFIRM SUCCEEDED` + 채널 재조회 상태)가 없는 주문은 파일 생성·위킵 인계 금지. 따라서 실제 순서는 2a 자동 DRAFT 등록(인계 금지) → 3 발주확인 → 2b 인계 허용. ② 재고 사전 검증은 `batch-outbound.ts` 의 차감 규칙과 **같은 함수**로 기대량 계산(fulfillments 또는 optionId 로 출고 옵션·수량 확정, listingId 만 있고 fulfillments 없으면 보류). ③ 혼합 주문 동시성: N배송 sync 와 register 는 같은 키 `pg_advisory_xact_lock(hash(spaceId, orderNumber))` 를 트랜잭션 안에서 잡은 뒤 상대 주문을 다시 조회하고 생성(기존 nbaesong-sync 의 트랜잭션 밖 조회를 안으로 이동).

**2단계**: 마이그레이션 §3, PII 재조회 + register 라우트(보안 §4-3), 자동 DRAFT 묶음(승인 버튼), **주문 잠금·전이(HANDED_OFF)**, 혼합 주문 보호(§8), 재고 사전 검증(§4-5). 사람은 자동 묶음에서 파일 생성(=HANDED_OFF)으로 위킵 업로드·완료 직접.
**이후**: 3 발주확인 → 4 위킵 업로드·completeBatch·isFulfillLocked → 5 송장 회수·발송처리 → 6 쿠팡 → 7 카페24 (11-15 Q13 순서).

## 10.5 Codex 리뷰 반영 (1차 2027-01-01, needs-attention 6건 high)

1. 그림자 비교 입력·기준 부족 → §10 전용 로더·품목별 다중집합·unverified·분모·최소 표본 반영.
2. MANUAL 재사용 + 4단계 잠금 → 잠금·HANDED_OFF 전이를 2단계로 당김(§3).
3. 혼합 주문 변경이 수동 등록 방어 제거 → orderNumber 방어 유지, 파이프라인 연결 주문만 좁힘(§8).
4. STARTED 기록만으로 중복 실행 못 막음 → `FulfillWrite @@unique([kind, unitKey])` 선점(§3).
5. 부분 업로드·매핑 누락 재고 차감 → 업로드 전 매핑·출고 위치 검증, 기대량 대조, 분리·완료 원자화(§4-5).
6. PII 경로 소유권·필드 → 워커 인증·operation 소유권·계획 키 한정·strict 필드·로그 금지(§4-3).

2차(2027-01-01, needs-attention, 첫 그림자 단위는 착수 가능 판정): 발주확인 선행(2a/3/2b 순서), 차감 규칙 동일 함수, advisory lock 직렬화, 고유 표본·스냅샷 기준 — §10 반영.

## 11. 검증

- 단위마다 `npm run lint`·`npm run build`·관련 jest, dev DB 통합 테스트. 운영 DB 쓰기·직접 마이그레이션 금지, develop → main 단계 릴리스.
- 1단계: 화면 브라우저 QA, 일치율 7일 기록.
- 2단계~: `completeBatch` 회귀(`batch-outbound.e2e.test.ts`), 중복 등록 동시 실행, 고아 행, lease 만료 UNKNOWN, 혼합 주문 테스트.

## 12. 롤백

- 채널 스위치 끄기 / `cutoverAt` 비우기 = 신규 자동 처리 정지. 1단계는 화면 영역만 숨김.
- 등록된 미출고 주문은 **수동 인계**(DRAFT 묶음은 MANUAL 이라 기존 화면에서 파일 생성·완료 가능). `UNKNOWN` 은 사람이 위킵 확인 후에만 인계.
- 마이그레이션은 컬럼 추가만. 이미 반영된 외부 쓰기는 되돌리지 않음.

## 13. 위험

- 개인정보 신규 조회 — 키 단위 즉시 암호화, 관측 테이블 미저장, 로그 원문 금지.
- 위킵 화면·양식 변경 — 재조회 대조 실패 = 긴급.
- 사람 병행 등록 — cutover 공지 + Q15 흔적 감시.
- 네이버 호출 한도 — naverBusy 직렬화.
- 택배사 코드 오매핑 → 송장 오등록(네이버 송장 수정 API 미확인) — 첫 실운영은 전건 승인.
