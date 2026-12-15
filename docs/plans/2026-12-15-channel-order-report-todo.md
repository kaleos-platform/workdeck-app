# 채널 주문 대사 Slack 리포트 → 「오늘 할 일」 형식

## 목표

`runReconcile`가 보내는 Slack 리포트를 A~F 기호 나열에서 사람이 처리할 일 묶음으로 바꾼다. `judge()`의 A~F 분류 결과는 바꾸지 않는다. 워커(`worker/*`)는 건드리지 않는다.

## 변경 파일 (5개)

1. `src/lib/channel-orders/reconcile.ts` — `Finding`에 표시용 선택 필드만 추가: `code?`(A 종류 구분), `productName?`, `paidAt?`, `dueAt?`, `registered?`, `channelQty?`. `judge()`의 push 지점에서 채운다. 분류 조건·push 대상 배열은 그대로.
2. `src/lib/channel-orders/reconcile-run.ts`
   - 순수 함수 `buildTodoReport({ outcomes, now, slot, prevKeys }) → { text: string | null, blocks, keys }` 추가, `formatReport` 대체.
   - `ChannelOutcome`에 `channelId` 추가(항목 키를 채널 이름 변경과 무관하게).
   - `runReconcile`: 회차 판정, 같은 날 첫 RECONCILE op 의 `counts.todoKeys` 로드, 결과 `counts.todoKeys` 저장, 발송 여부 결정.
   - `loadChannelInputs`: 관측 행 하한 `paidAt >= now-30일` → `now-90일`(아래 결정 2).
3. `src/lib/channel-orders/__tests__/reconcile.test.ts` — 기존 diagnose 출력 테스트를 새 함수로 바꾸고, 할 일 리포트 테스트 추가.
4. 이 계획 문서.

cron route(`app/api/cron/channel-orders-reconcile/route.ts`), 스키마는 변경 없음.

## 묶음 규칙

| 순서 | 묶음 제목                                 | 대상                                                                                          | 링크                                  |
| ---- | ----------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------- |
| 1    | 배송 등록 안 된 주문                      | B (같은 주문이 E 에도 있으면 뒤에 「⚠ 출고 기한 N일 지남」)                                   | `/d/seller-ops/shipping/registration` |
| 2    | 등록했지만 채널에 송장이 안 들어간 주문   | E 중 B 에 없는 것                                                                             | `/d/seller-ops/shipping/orders`       |
| 3    | 등록 수량·주문이 채널과 다른 주문         | A 중 엑셀(배송 등록) 대조로 나온 것: 「등록 N개 · 채널 M개」, 「등록했는데 채널 주문에 없음」 | `/d/seller-ops/shipping/orders`       |
| 4    | 채널에서 취소됐는데 배송 묶음에 남은 주문 | D                                                                                             | `/d/seller-ops/shipping/orders`       |
| 5    | 오래된 미처리 — 채널에서 직접 확인        | 결제 후 30일 넘은 B·E (1·2 대신 여기)                                                         | 없음                                  |

- 한 주문 = 채널 ID + `normalizeOrderNumber(orderId)` 키. 리포트 전체에서 한 번만, 1→2→3→4 중 앞 묶음에. 같은 묶음 안 중복(E·A 는 행마다 push)도 합친다.
- C, F 는 Slack 제외. PipelineOperation `counts` 의 채널별 A~F 건수는 그대로 남긴다.
- 항목 줄: `채널명 · 주문번호 · 상품명(30자 넘으면 …) · N일 전 결제 / 기한 N일 지남`. 1일 미만은 「N시간」.
- 링크는 `buildAppUrl(path + '?spaceId=' + spaceId)` — `proxy.ts` 가 페이지 GET 의 `?spaceId=` 로 Space 를 전환한다. 링크 자체는 이스케이프하지 않고, 채널명·주문번호·상품명만 `escapeMrkdwn`.
- 묶음마다 Slack section 블록 하나, 묶음당 최대 10줄 + 「외 N건」 (section 3000자 제한, 넘으면 Slack 이 메시지를 거부). `text`(알림 미리보기용)는 제목 + 묶음별 건수 요약.

## 맨 아래 줄

- 판정 불가 채널: 「수집 문제로 확인 못 한 채널: 채널명(이유 한국어), …」 한 줄. 이유 코드 → 한국어: observe_failed_recent=최근 수집 실패, cursor_lag=수집 지연, catching_up=밀린 수집 처리 중, scan_missing=전수 조회 없음, scan_incomplete=전수 조회 불완전, scan_period_short=전수 조회 기간 부족.
- 키 진단 모드 채널: 기존 진단 블록(주문번호 원문 없음)을 그대로 맨 아래에 둔다. 설정 단계 채널용이라 할 일 묶음과 섞지 않는다.

## 발송 규칙

- 회차: `now` 의 KST 시각 < 12 → 오전(전체), 아니면 오후(신규만). 정확히 09·18시인지로 비교하지 않는다(cron 지연·수동 실행).
- 오전: 할 일이 있으면 전부. 할 일 0건이고 판정된 채널이 1개 이상이면 「주문 처리 이상 없음」(판정 불가 줄이 있으면 함께). 판정된 채널이 0개면 「이상 없음」을 쓰지 않고 판정 불가 줄만.
- 오후: 같은 KST 날짜의 **가장 이른** RECONCILE op(이번 op 제외, FAILED 제외)의 `counts.todoKeys` 에 없는 할 일만. 없으면 발송하지 않는다. 기준 op 가 없거나 `todoKeys` 가 없으면(배포 당일 이전 형식) 전부 신규로 본다. 오후에 신규 할 일 없이 판정 불가만 생긴 경우는 보내지 않는다(다음 날 오전 리포트에 나옴).
- 가장 이른 op 기준인 이유: 중간 수동 실행을 기준으로 하면 그 사이 생긴 항목이 한 번도 안 나간다.
- 저장: `counts` JSON 최상위에 `todoKeys: string[]`(Slack 대상 할 일 키, 오래된 미처리 포함) 추가. 채널 이름 키(`이름(adapter)`)와 겹치지 않는다. `counts` 를 화면에 그리는 곳은 없다(grep 확인). 스키마 변경 없음.

## 에디 의도와 다르게 정한 것 (보고 대상)

1. **A 중 수집 내부 불일치는 Slack 제외**: 「전수 조회에는 있으나 관측에 없음」, 「수량 차이 관측/전수」, 「상태 범주 차이」는 등록과 무관한 수집끼리의 차이라 사람이 할 일이 아니다. C·F 처럼 건수 기록만 유지.
2. **관측 행 로드 하한 30일 → 90일**: 지금은 결제 30일 넘은 행을 아예 안 불러와서 「오래된 미처리」 묶음이 항상 비고, 30일 지난 미처리 주문이 리포트에서 조용히 사라진다. 판정 창 OR 조건 때문에 늘어나는 건 미출고 행(30~90일)뿐. 엑셀(배송 등록)은 판정 창 W(약 8일)만 보므로 오래된 주문은 등록돼 있어도 B 가 된다 — 그래서 「채널에서 직접 확인」 묶음으로 분리한다. 90일 상한은 무한 누적 방지(`ponytail:` 주석).

## 단계

1. `reconcile.ts` Finding 선택 필드 채우기.
2. `reconcile-run.ts` 순수 함수 + 발송 규칙.
3. jest: 중복 제거(B+E 같은 주문 → B 한 번 + ⚠), 묶음 순서, 0건 채널·묶음 미출력, 오전 0건 문구/판정 불가만일 때 문구, 오후 신규만·신규 없음 → null, C/F·수집 내부 A 제외, 30일 넘은 항목 분리, 긴 입력 시 블록 3000자 이내, 진단 블록 주문번호 원문 미노출(기존).
4. `tsc --noEmit`, 변경 파일 lint, 관련 jest.

## 검증

- 위 jest + 예시 출력 1개를 PR 본문에.
- 운영 실발송 확인은 머지·배포 후 다음 09시 회차 Slack 메시지로.

## 롤백

- 커밋 revert. `counts.todoKeys` 는 추가 키라 되돌려도 읽는 곳 없음. 스키마·데이터 변경 없음.

## Codex 적대적 검토 반영 (지적 5건 — 반영 5, 보류 0)

1. **주문 키**: `orderId` 정규화가 아니라 `judge()` 가 실제로 쓴 대사 키를 `Finding.key` 로 넘긴다(B·A·D=`keyOf(rule)` 그룹 키, E=`rule ? keyOf(l, rule.field) : normalizeOrderNumber(orderId)`). 중복 제거·신규 판정은 `채널ID|key`.
2. **발송 실패·잘린 항목**: `todoKeys` 대신 `reportedKeys` = **실제 메시지에 표시되고 `sendSpaceNotification` 이 true 를 돌려준** 항목 키만 저장. 실패·미설정이면 저장 안 함 → 다음 회차에 다시 신규. 묶음당 표시 상한을 넘긴 항목은 키 미저장(오후에 다시 나옴).
3. **오후 기준**: "가장 이른 op" 대신 같은 KST 날짜의 이번 op 외 모든 RECONCILE op 의 `reportedKeys` 합집합. 오전 누락·오후 다중 실행·PARTIAL 복구(그 채널 항목은 보고된 적 없으니 신규) 모두 이 규칙 하나로 처리.
4. **90일 확대 철회**: `judge`·`diagnose` 입력(30일)은 그대로. 「오래된 미처리」는 별도 조회(결제 30~90일 전, 미출고·송장 없음·취소 아님·도착보장 아님 관측 행)로 만들고 판정에는 넣지 않는다. 판정 B/E 는 30일 이내 행만 있으므로 경계에서 겹치지 않는다.
5. **길이**: 채널명 20자·주문번호 30자·상품명 30자로 자른 뒤 이스케이프, section 텍스트를 실제 길이 2800자 기준으로 나눠 여러 블록, 묶음당 최대 20건 + 「외 N건」. 진단 블록·판정 불가 줄도 같은 분할 경로. 진단 모드 채널은 오전에만 표시(오후는 할 일 신규분 전용).

(위 「변경 파일」 2번의 90일 하한 변경과 「에디 의도와 다르게 정한 것」 2번은 이 반영 4로 대체된다.)
