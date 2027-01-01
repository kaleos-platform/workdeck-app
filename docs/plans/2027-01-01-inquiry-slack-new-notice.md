# 문의 접수 Slack 「새 문의」 알림 + 승인 카드 스레드

## 목표

문의가 들어오면 Slack 문의 채널에서 **무슨 문의인지 바로** 알 수 있게 한다.

- 현재: AI 초안이 있으면 「🔔 에이전트 승인 요청」 카드만 나간다. 이 카드에는 고객 원문이 없다.
  초안이 없으면 「📩 새 문의」 카드가 나가지만 본문은 300자뿐이고, 계정·화면 정보가 없다.
- 에디 결정(01-01):
  - 문의마다 「💬 새 문의」 메시지를 먼저 보낸다. 초안 승인 카드는 그 메시지의 **스레드 댓글**로 단다.
  - 이메일은 지금처럼 가린다(`k***@`).
  - 원문은 최대 1,500자까지 보여 준다. 넘치면 `…`를 붙이고 「웹에서 보기」로 안내한다.

## 메시지 형태 (루트)

```
💬 새 문의
보낸 사람  홍길동 · k***@gmail.com
계정       워크덱 테스트 (작업 공간: 의식주의)   ← 서명 확인된 서비스 안 문의만
화면       /d/inquiry                           ← 서비스 안 문의에 page 가 있을 때만
폼 · 브랜드 · 분류   의견 남기기 · 공통 · 사용자 피드백
────
(고객 원문, 최대 1,500자)
[웹에서 보기]
```

- 분류: 초안이 있는 경로에서는 AI 분류가 정해진 뒤 게시하므로 분류가 들어간다. 초안이 없거나 AI가 꺼진 경로에서는 「미분류」다.
- 계정 줄: 고객 문맥(`decryptInquiryCustomerContext`)의 `account`만 쓴다. `accountId`·`uid`는 Slack에 내보내지 않는다.
- **첨부 수는 넣지 않는다.** 사진은 접수 응답 뒤(최대 10분 허가)에 올라와서, 게시 시점의 0장이 틀린 정보가 된다. 필요하면 나중에 업로드 완료 시 `chat.update`로 붙인다.

## 변경 파일

1. `src/lib/inquiry/notify.ts`
   - `postInquiryNoDraft` → `postInquiryNew`로 이름을 바꾸고 위 형태로 블록을 바꾼다.
   - 본문 상한 `BODY_PREVIEW_CHARS` 300 → 1,500. 자르기 전에 `maskSensitive`를 적용한다. Slack section text 3,000자 한도 안이다(mrkdwn 이스케이프 후에도 안전하도록 이스케이프 뒤 길이로 자른다).
   - 선점(claim)·멱등(`notifiedAt || slackMessageTs`)·tombstone 로직은 그대로 둔다. 좌표는 지금처럼 `conv.slackChannelId/slackMessageTs`에 저장한다. 이것이 루트 메시지 좌표가 된다.
   - 새 헬퍼 `inquiryThreadOf(conversationId, spaceId)`: 파기 안 됐고 `slackMessageTs`가 있으면 `{ channelId, ts }`를, 아니면 null을 돌려준다.
2. `src/lib/inquiry/ai-triage.ts` `saveDraftAndPropose`
   - 트랜잭션 뒤, `proposeInquiryReply` **전에** `await postInquiryNew(ctx.id, { final: false })`를 부른다. 실패해도 진행한다. 보류면 `{ final: true }`로 게시하고 끝낸다(아래 상태 규칙).
   - 이후 기존 "action 좌표로 `notifiedAt` 채우기"는 `notifiedAt: null`일 때만 동작하므로 그대로 둔다. 루트가 실패하고 카드만 성공한 경우의 안전망이다.
   - 초안 없는 경로·실패 경로의 `postInquiryNoDraft` 호출은 이름만 바꾼다.
3. 승인 카드 스레드
   - `src/lib/agent/actions/types`(ActionDefinition)에 선택 필드를 추가한다: `slackThread?: (params, ctx) => Promise<{ channelId: string; ts: string } | null>`.
   - `decision-policy.ts`에 `slackThreadOf(action)`를 추가한다. 정의가 없거나 예외면 null이다.
   - `notify-pending-action.ts`: 채널을 정한 뒤 `slackThreadOf`가 **같은 채널**의 좌표를 주면 `thread_ts`를 붙여 게시한다. 채널이 다르면 붙이지 않는다. 스레드 댓글의 `ts`를 action 좌표로 저장하므로 `chat.update`(승인·거부 동기화)와 파기 tombstone이 그대로 동작한다.
   - `inquiry.ts` `inquiryReplySend`에 `slackThread: (p, ctx) => inquiryThreadOf(p.conversationId, ctx.spaceId)`를 추가한다.
   - 승인 카드 상세 블록은 그대로 둔다. 원문은 루트에 있으므로 중복하지 않는다.
4. `src/lib/inquiry/triage-sweep.ts`
   - 4단계: action이 있고 카드가 Slack에 없으면, 루트가 없을 때 `postInquiryNew(id, { final: false })`를 먼저 부른 뒤 `notifyPendingAction`을 부른다(카드가 스레드로 붙음). 시도권 선점은 지금처럼 카드 쪽만 쓴다.
   - 3.5단계: 재제안 전에 루트가 없으면 같은 방식으로 루트를 먼저 올린다.
   - 상태 필터에 `ON_HOLD`(최근 1일)를 더한다.
5. `src/components/inquiry/inquiry-settings.tsx`: 문의 알림 채널 설명 문구 한 줄. 「새 문의가 오면 이 채널에 원문과 함께 알려요. AI 답장 초안은 그 메시지의 댓글로 달려요.」
6. 테스트: `src/lib/inquiry/__tests__/notify*.test.ts`, `ai-triage`, `triage-sweep`, `notify-pending-action` 관련 테스트.
   - 루트 블록: 가린 이메일, 계정·화면 줄은 있을 때만, 1,500자 자르기, `accountId`·`uid` 미노출.
   - 초안 경로 호출 순서: 루트 → 제안. 보류여도 루트를 게시한다.
   - `thread_ts`: 같은 채널이면 붙고, 다른 채널이면 붙지 않는다. 좌표가 없거나 파기됐으면 최상위로 게시한다.
   - sweep: 루트 실패 뒤 재시도에서 루트 → 카드 순서. 중복 게시가 없다.
   - 상태 조합: 루트 성공+카드 실패 → 재시도 시 카드만 스레드로 게시. 루트 실패+카드 성공 → `notifiedAt` 채움, 재게시 없음. `final: true`인데 루트가 이미 있음 → 게시 없이 `notifiedAt`만 채움.
   - 좌표 저장 경합(0건) → tombstone 생성.
   - 보류: 루트 게시, 승인 요청 없음. sweep이 `ON_HOLD` 1일 내 건 루트를 재시도하고 1일 지난 건은 건너뜀.
   - 본문·계정명 속 이메일·전화번호가 `***`로 가려짐.

## 상태 규칙 (Codex 검토 반영)

- `slackMessageTs`(대화) = 루트가 게시됐다는 표시. `notifiedAt` = **마지막 알림**(초안 있는 경로는 승인 카드, 없는 경로는 루트)이 나갔다는 표시. 지금의 뜻을 그대로 유지하므로 sweep 3.5·4단계의 `notifiedAt: null` 조회는 바뀌지 않는다.
- `postInquiryNew(id, { final })`
  - `final: false`(초안 경로의 루트): `notifyAttempts`를 쓰지 않고 `notifiedAt`도 채우지 않는다. 카드 재시도 예산(3회)을 빼앗지 않기 위해서다. 좌표 저장은 `where: { id, rawPurgedAt: null, slackMessageTs: null }`로 한다.
  - `final: true`(초안 없는 경로·실패 폴백·보류): 지금처럼 시도권을 선점한다. 루트가 이미 있으면(`slackMessageTs` 있음) 새로 게시하지 않고 `notifiedAt`만 채운 뒤 ok를 돌려준다. 지금 코드는 `already_notified`로 끝나 3.5단계 폴백이 매번 헛돈다.
- **중복 게시 정리:** 좌표 저장이 0건이면(파기됐거나 다른 실행이 먼저 루트를 저장함) 방금 올린 메시지를 tombstone에 넣는다. 기존 tombstone 처리가 그 메시지를 덮어써서 중복 루트가 남지 않는다. 동시 실행은 지금도 접수 직후 `after()`와 5분 지난 건만 도는 sweep으로 갈린다. 게시 중 잠금(lease) 칼럼은 마이그레이션이 필요해 넣지 않는다.
- **루트 실패, 카드 성공:** 카드가 최상위로 나가고(지금과 같음) `notifiedAt`이 채워져 루트는 다시 시도하지 않는다. 카드에 AI 요약이 있어 문의를 놓치지는 않는다. 허용한다.
- **루트 성공, 제안·카드 실패:** `notifiedAt`이 null로 남아 3.5·4단계가 지금처럼 재시도한다. 재시도한 카드는 루트의 스레드로 붙는다.
- **보류(`held`):** 트랜잭션 뒤 `postInquiryNew(id, { final: true })`를 부른다. sweep 4단계 상태 필터에 `ON_HOLD`를 더하되, 배포 전에 쌓인 보류 건에 늦은 알림이 가지 않도록 `ON_HOLD`는 최근 1일 접수분만 본다. `ON_HOLD`에는 action이 없으므로 루트만 게시한다(승인 요청은 만들지 않음).
- 스팸 의심·폼 시간당 상한은 지금처럼 `isNotifyEligible`로 제외한다.

## 개인정보 (Codex 검토 반영)

- 원문 미리보기와 계정명에 `maskSensitive`(`src/lib/billing/card-fail-message.ts`, 이메일·6자리 이상 숫자열 → `***`)를 적용한다. 고객이 본문에 남긴 이메일·전화번호는 Slack에 안 나가고 웹에서만 보인다. 같은 헬퍼를 재사용한다(새 규칙을 만들지 않음).
- 계정명·작업 공간명 표시는 에디 결정(01-01, "가림 유지 + 계정명·작업 공간 표시")이다. `accountId`·`uid`는 내보내지 않는다.
- 파기: 루트는 대화 좌표, 스레드 카드는 action 좌표로 기존 `retention.ts`가 덮어쓴다. 좌표 저장 실패 때 메시지를 놓치는 문제는 지금도 있는 한계라 이번 범위에서는 고치지 않는다. 위 중복 정리로 새로 생기는 좌표 유실은 막는다.

## 범위 밖

- 알림 켜기/끄기 설정 토글(채널 선택은 이미 있음), 첨부 수 갱신, 답장 발송·해결 시 루트 메시지 갱신, 매일 「답장 대기」 알림.

## 위험과 대응

- **원문이 Slack에 더 많이 남는다(300 → 1,500자):** 기존 보관 기간 파기가 `conv` 좌표와 action 좌표를 모두 지운다(`retention.ts`). 스레드 댓글도 action 좌표라 함께 지워진다. 루트를 먼저 지워도 댓글은 좌표로 따로 지운다.
- **스레드 좌표가 파기 중인 대화를 가리킴:** `inquiryThreadOf`는 `rawPurgedAt`이면 null을 돌려준다. 게시와 파기가 겹치면 기존 tombstone 규칙을 따른다.
- **채널이 바뀜(inquiry 채널을 나중에 지정):** 채널이 다르면 스레드를 쓰지 않는다. Slack `thread_ts`는 같은 채널이어야 한다.
- **같은 문의에 알림 2개:** 루트와 카드는 스레드로 묶이므로 채널에는 1개만 보인다. 루트가 실패하면 카드가 최상위로 나간다(지금과 같음).

## 검증

- jest: 위 테스트와 inquiry·agent·slack 관련 스위트 전체. tsc·lint·build.
- 로컬: Slack 봇 토큰이 없어 실제 게시는 못 한다. `postMessage` 모킹 테스트로 블록 JSON을 검증한다.
- 운영: 배포 뒤 에디 승인을 받아 「의견 남기기」로 테스트 문의를 1건 넣는다. Slack 채널에서 루트와 스레드 카드를 확인(에디 화면 또는 Slack 연결이 살아 있으면 직접)하고, 테스트 문의는 해결 처리한다.

## 롤백

- 코드만 바뀐다. 스키마 변경은 없다. main revert 후 재배포한다.
- 이미 스레드로 달린 카드는 그대로 둬도 승인·거부가 동작한다(좌표가 action에 있다).
- 이미 Slack에 올라간 루트 원문은 revert해도 회수되지 않는다. 좌표가 대화에 있으니 기존 보관 기간 파기 때 함께 덮어쓰인다. 즉시 지워야 하면 해당 문의를 삭제(파기 경로)한다.

## Codex 검토 (01-01)

지적 5건 — 반영 4, 부분 반영 1.

- 상태 결합(high): 반영. `final` 구분으로 루트가 `notifiedAt`·시도 횟수를 쓰지 않는다.
- 동시 중복 게시(high): 부분 반영. 저장 경합 시 tombstone으로 중복을 정리한다. 게시 중 잠금 칼럼은 마이그레이션 부담에 비해 경합 창(after 대 5분 뒤 sweep)이 좁아 넣지 않는다.
- 본문·계정명 PII(high): 반영. `maskSensitive`를 적용한다. 계정명 표시는 에디 결정.
- 파기 완전성(high): 반영. 새로 생기는 좌표 유실을 막고, 롤백 절차를 적었다. 기존 좌표 저장 실패 한계는 범위 밖.
- 보류 재시도(medium): 반영. sweep에 `ON_HOLD`(1일)를 추가한다.
