# 관측에서 사라진 미종결 줄도 REFRESH 대상에 (2026-12-23)

## 배경

쿠팡 주문 5105094778818(결제 12-22 11:54 KST)이 12-23 02:35 이후 OBSERVE(ACCEPT·INSTRUCT만 읽음)에서 사라졌다.
쿠팡에서 운송장이 입력돼 상태가 바뀐 것인데, `ChannelOrderLine` 은 마지막 본 INSTRUCT·송장 없음으로 남아
대조에서 E(출고 지연)로 계속 뜬다. 원인: `startRefresh`(`src/lib/channel-orders/operations.ts`)가
`paidAt < now-3일`(REFRESH_MIN_AGE_DAYS)인 줄만 대상 → 결제 3일 안에 상태가 바뀐 주문은 최대 3일간 낡은 값.
운영 로그상 REFRESH 는 하루 1회(워커 cron `10 8 * * *`)·대상 0건.

## 목표

결제 3일 미만이라도 "최근 관측 목록에서 빠진" 미종결 줄을 REFRESH 대상에 넣어 쿠팡 단건 재조회(`{orderId}/ordersheets`)로 최신 상태를 적재한다.

## 코드 대조(확인한 사실)

- 쿠팡 OBSERVE 는 상태 6종(ACCEPT·INSTRUCT·DEPARTURE·DELIVERING·FINAL_DELIVERY·NONE_TRACKING)+취소 목록을 읽는다(`COUPANG_STATUSES` — 처음 배경 설명의 "ACCEPT·INSTRUCT만"은 틀림). 창 1일, 겹침 8일(`ADAPTER_WINDOW.coupang`): 매 실행이 커서−8일 ~ now 를 다시 읽는다. 상태가 ACCEPT·INSTRUCT 인 주문은 매번 다시 보여 `lastSeenAt` 이 갱신(`ingest.ts` 의 touch/update) → 목록에서 빠진 줄만 `lastSeenAt` 이 멈춘다.
- OBSERVE operation 은 `plannedFrom`(첫 창 시작)·`plannedThrough`(마지막 창 끝)·`startedAt` 을 저장한다(`startObserve`). 성공 마감은 `finishObserve` 가 `SUCCEEDED` 로 기록. → "마지막 성공 OBSERVE" 는 `PipelineOperation(kind=OBSERVE,status=SUCCEEDED)` 최신 1건으로 구한다. **스키마 변경 없음.**
- 줄의 `lastSeenAt` 은 ingest 시각(= op.startedAt 이후)이므로, 마지막 성공 OBSERVE 가 그 줄을 봤다면 `lastSeenAt >= op.startedAt`. 못 봤다면 `lastSeenAt < op.startedAt`.
- REFRESH 는 observeLease 를 공유(`takeLease`) → OBSERVE 와 동시 실행 없음. 대상은 `counts.orders` 에 남고 `finishRefresh` 가 그 목록 안의 취소 신고만 반영 → 취소 신고 검증은 그대로(대상이 늘어도 "계획 목록에 있는 주문만" 규칙 유지).
- REFRESH 호출은 워커 `refreshCoupang`: 주문 1건 = API 1회, 최대 `REFRESH_MAX_ORDERS`(200), 전체 14분 예산(`REFRESH_BUDGET_MS`), 429·5xx 는 전체 중단.
- 스케줄: 워커 `index.ts` 의 `cron.schedule('10 8 * * *', REFRESH)` 하나뿐. 서버 plan/start route 는 워커가 부를 때만 동작(Vercel cron 없음).
- cafe24 의 `runCafe24Refresh` 도 `startRefresh` 를 쓴다(결제일 KST 창 목록 재조회) — 사라진 줄 규칙은 쿠팡에만 적용해 기존 동작 유지.

## 변경 파일

1. `src/lib/channel-orders/types.ts` — 상수 `REFRESH_VANISH_COOLDOWN_MS = 4시간` 추가, 주석 갱신.
2. `src/lib/channel-orders/operations.ts`
   - 순수 함수 `pickRefreshOrders(lines, now, vanish)` 추출·export(선별·정렬·상한). 테스트 가능.
   - `startRefresh`: 마지막 성공 OBSERVE 1건 조회 → `vanish = {from: plannedFrom, to: plannedThrough, since: startedAt}`; DB 는 미종결·결제 90일 이내 줄만 읽고, 3~90일 또는 사라진 줄(`paidAt ∈ [from,to]`, `lastSeenAt < since` 그리고 쿨다운 밖) 판정은 `pickRefreshOrders`(JS)에서 한다. 성공 OBSERVE 가 없으면 사라진 줄 조건은 끈다(= 기존 동작).
   - 정렬: 사라진 줄 주문 → 결제 30일 이내 → 30~90일, 각 구간 `lastSeenAt` 오래된 순(안정 정렬). 상한 200 유지.
   - `counts` 에 `vanishedOrders` 수 기록(운영 관측용, JSON 이라 스키마 변경 없음).
3. `src/lib/channel-orders/__tests__/pick-refresh.test.ts`(신규, DB 불필요 단위 테스트) + `operations.e2e.test.ts` REFRESH describe 에 사라진 줄 케이스(dev DB 있을 때만 실행).
4. `worker/src/index.ts` — REFRESH cron 을 하루 2회로: `10 8 * * *` 유지 + `10 17 * * *` 추가(17:30 일일 수집·18:00 대사 전, 14분 예산이라 17:24 이전 종료). 주석 갱신.

## 관측 창 밖 오판 방지

- 사라진 줄 판정은 마지막 성공 OBSERVE 가 실제로 읽은 기간(`plannedFrom`+1일 ~ `plannedThrough`)에 결제일이 든 줄에만 적용. 창 밖(오래된) 줄은 안 보이는 게 정상이므로 기존 3~90일 규칙만 따른다.
- 마지막 성공 OBSERVE 가 오래전이면(실패 연속) 그 이후 못 본 줄이 많아질 수 있으나 상한 200·정렬로 제한되고, 재조회가 맞는 동작이다.
- 시작 경계 여유는 두지 않는다(구현은 `plannedFrom` 그대로). 생성일·결제일 차이로 생기는 오탐은 API 1회 비용뿐.

## 취소 신고·쿠팡 호출량

- 호출량: 대상 상한 200/회는 그대로. 새 대상은 보통 하루 수 건(상태가 바뀐 신규 주문). 하루 2회 실행으로 최악 400회/일 — 기존 1회 200회의 2배. 재조회가 본 줄은 `lastSeenAt` 이 갱신돼 사라진 줄에서 빠지므로 같은 주문이 같은 날 반복 호출되지 않는다(두 번째 실행은 나머지 순번).
- 취소 신고: 400 「취소 또는 반품」→ 취소 표식은 기존대로 대상 목록 검증을 거친다. 결제 3일 안 취소 주문도 사라진 줄로 잡혀 빨리 표식이 붙는다(원하는 방향). 표식 줄은 `unresolvedWhere` 에서 제외돼 다시 대상이 되지 않는다.

## 단계(TDD)

1. `pick-refresh.test.ts` 실패 테스트: 사라진 줄 포함 / 관측 창 밖 제외 / 이미 본 줄(lastSeenAt≥since) 제외 / 송장·취소 줄 제외 / 정렬(사라진 먼저)·상한 200 / vanish 없음이면 기존 동작.
2. `pickRefreshOrders` 구현, `startRefresh` 연결, cron 추가.
3. 검증: tsc, eslint, jest(경로 → 전체, e2e 제외), worker jest.

## 검증

- 위 단위 테스트 + 기존 `todo-view/reconcile` 테스트 통과, `tsc --noEmit`, eslint, worker 테스트.
- e2e 는 로컬 dev DB 없음 → 실행 불가, 코드만 추가하고 PR 에 "미실행" 명시.
- 운영 확인: 머지 후 REFRESH 로그의 `counts.vanishedOrders` 와 5105094778818 줄의 trackingNumber 갱신 확인.

## 롤백

- `git revert`(스키마·데이터 변경 없음). 즉시 완화: 워커 cron 한 줄 제거로 2회 실행 원복, `startRefresh` 의 vanish 조건만 끄려면 `pickRefreshOrders` 호출의 vanish 를 null 로.

## Codex 리뷰 반영 (구현 전)

1. **[high] OBSERVE 가 6종 상태를 읽는다 — 이 주문이 왜 빠졌는지 미확인.** 운영 DB 접근 금지라 원인 재현 불가. 반영: 계획의 전제 문구 정정. 이 변경은 원인과 무관한 안전망("마지막 성공 OBSERVE 가 읽었어야 할 창의 미종결 줄이 안 보이면 단건 재조회")이므로 유지하고, 근본 원인(왜 목록에서 빠졌나)은 PR·보고에 미확인으로 명시, 배포 후 `counts.vanishedOrders` 와 해당 주문 갱신 결과로 확인.
2. **[high] 재조회 반복.** 반영: 사라진 줄 조건에 쿨다운 `lastSeenAt < now − REFRESH_VANISH_COOLDOWN_MS(4시간)` 추가(= 방금 REFRESH 가 본 줄은 제외). 사라진 줄은 결제 3일 미만에만 적용(그 이상은 기존 규칙이 이미 포함) → 한 주문당 하루 최대 2회·최대 3일. 기존 3~90일 대상은 사라진 줄 뒤에 오되 사라진 줄은 3일 미만 소수라 밀림 영향 작음(상한 200 유지). 테스트에 쿨다운 케이스.
3. **[high] 호출량·429.** 확인: `client.ts` 는 전역 1.3초 간격·429 재시도 3회. 200건 ≈ 4.3분(+재시도)이라 14분 예산 안 — 17:10 실행은 17:24 전 종료, 17:30 일일 수집과 `coupangOrdersBusy` 로 직렬. 50건 배치 중 중단 시 미적재분 유실은 기존 동작(변경 아님, 다음 실행이 같은 주문을 다시 읽음). 단계 활성화: cron 추가는 별도 줄이라 문제 시 그 줄만 제거. 증가량은 사라진 줄 수(하루 한 자릿수 예상)만큼.
4. **[high] 취소 표식 범위.** 표식은 기존 메커니즘(400 「취소 또는 반품」=전량 취소, 계획 목록 소속 검증) 그대로. 대상 확대로 결제 3일 미만 주문에도 적용됨을 PR 에 명시. 복구: `claimStatus='REFRESH_CANCEL_400' AND rawHash=''` 줄이 표식 줄(다음 실데이터 적재가 덮음) — 잘못 표식된 줄은 그 값으로 찾아 `claimStatus=NULL`. 롤백(revert)은 이미 단 표식을 되돌리지 않으므로 이 쿼리를 롤백 절차에 포함.
5. **[high] Prisma OR 결합·cafe24.** 반영: 날짜 조건 `OR` 는 `AND:[{OR:[...]}]` 로 감싸 `unresolvedWhere` 의 최상위 OR 과 충돌 안 하게. cafe24 는 기존 선택 규칙 유지(사라진 줄 조건은 `adapter==='coupang'` 일 때만). 로컬엔 `.env.local` 없지만 메인 체크아웃의 dev DB(운영 아님)로 e2e 실행해 Prisma 필터·채널 분리·취소 신고 허용 목록을 검증한다.

## 남는 위험

- 404·구조 이상으로 건너뛴 주문은 결제 3일 동안 하루 2회 다시 선정되고, 그때마다 REFRESH 가 `api_error`(FAILED)로 마감될 수 있다.
- 상점(storeKey) 변경 직후엔 옛 상점의 줄이 사라진 줄로 잡혀 재조회될 수 있다(조회는 읽기 전용이라 오류로 건너뛸 뿐).
