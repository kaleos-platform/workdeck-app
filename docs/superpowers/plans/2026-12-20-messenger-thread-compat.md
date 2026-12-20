# 메신저 게이트웨이 스레드 호환 3건 (2026-12-20)

## 목표

운영 에밀리 게이트웨이 경로(2단계 A)를 기존 Slack 봇과 맞춘다. 12-20 운영 시험에서 찾은 차이 3건:

1. **스레드 이어 말하기가 도구 없는 칸으로 간다.** `isUntrusted`(src/lib/agent/turns/context.ts:134)가 `isBot` 메시지를 모두 "남의 글"로 센다.
   에밀리 자신의 답글·Workdeck 작업 카드도 봇 메시지라, 에밀리가 한 번 답한 스레드의 다음 요청은 항상 untrusted(메신저 Hermes, 도구 없음).
   운영 turn cmxvmq9z8001g08l3od784ahu 에서 확인.
2. **스레드 답글도 호출어가 필요하다.** `app/api/slack/events/route.ts` 가 `message` 이벤트를 `hasCallWordCandidate` 일 때만 받는다.
   기존 봇(Hermes Slack 어댑터)은 `require_mention: true` 이지만 스레드에서는 멘션 없이 이어 간다(`thread_require_mention_channels` 에 든 채널만 예외, 현재 C08QSR0UGB1 하나).
3. **Slack 이스케이프가 풀리지 않는다.** Slack 은 본문의 `&`·`<`·`>` 를 `&amp;`·`&lt;`·`&gt;` 로 보낸다. 게이트웨이가 그대로 `input.text`·`history[].text` 에 넣어 Hermes 가 `&amp;&amp;` 를 받는다(운영 turn cmxvmbqzi001708l38o2limrb 입력에서 확인).

범위 밖: 채널별 `thread_require_mention_channels` 설정(Phase B 채널 이동 때 채널 설정으로 추가), execute_code 차단(Hermes 무인 경로 정책 — 빈도 측정 뒤 판단), 다른 사람의 이어 말하기(아래 2-b).

## 설계

### 1. 스레드 신뢰 판정 — 우리 trusted 답글은 남의 글이 아니다 (에디 결정 12-20: 기존 봇과 같은 위험 수준 수용)

- 전제 정정: connector 는 작업마다 새 Hermes 세션(`turn:<id>`, 12-08 설계)을 연다. 이전 답글은 이력으로만 다음 작업에 들어간다.
  그래서 trusted 답글을 신뢰하면 그 답글에 섞인 도구 결과(노션·메일 내용)가 다음 trusted 작업(도구 있음)에 새로 들어간다.
  기존 Slack 봇도 스레드 한 세션에 도구 결과를 계속 쌓으므로 같은 수준의 위험이다 — 에디가 이 수준을 수용(호환 우선).
- `isUntrusted(i, requesterSlackUserId, trustedReplyTs: ReadonlySet<string>, botUserId: string)`:
  봇 메시지는 `trustedReplyTs.has(m.ts) && m.slackUserId === botUserId && !m.edited` 일 때만 요청자 본인 글처럼 취급. 나머지 규칙 그대로.
  - `TurnHistoryMessage` 에 `edited: boolean` 추가(`fetchThreadHistory` 가 Slack `edited` 필드로 채움). 편집된 답글은 내용이 바뀌었을 수 있어 untrusted.
  - `botUserId` = 이 Space Slack 설치의 `botUserId`. 우리 봇 토큰으로 게시한 메시지는 `user` 가 봇 사용자 id 다(`username` 덮어쓰기와 무관). 운영 배포 전 실제 이력 1건으로 `user` 값 확인.
- `trustedReplyTs` = 같은 spaceId·channelId·threadTs·**같은 agentId** 의 `AgentTurn` 중 `untrustedContext = false`, `replyStatus = 'POSTED'` 인 `replyTs`.
- **작업 카드(`cardTs`)는 신뢰하지 않는다**(Codex 지적: 카드는 다른 에이전트·untrusted 턴의 승인 설명·명령도 담고 chat.update 로 바뀐다). 카드가 있으면 그 스레드는 계속 untrusted 가 되므로,
  카드 메시지는 이력에서 **빼고**(신뢰 판정에도 안 씀) 넘긴다: `metadata.event_type === CARD_EVENT_TYPE` 이고 `user === botUserId` 인 메시지는 history 에서 제외.
  `fetchThreadHistory` 가 `include_all_metadata` 로 metadata 를 받아 판정.
- 답글 복구 경로 강화: `reply.ts` `findPostedMessage` 로 찾은 메시지는 `user === botUserId` 일 때만 채택(다른 앱이 같은 metadata 를 붙인 메시지를 replyTs 로 저장하지 않게). 카드 복구(card.ts)도 같은 함수라 함께 적용.
- untrusted 턴(메신저 Hermes)의 답글·`slack_post` 도구 게시·다른 에이전트 답글·게이트 안내는 집합에 없으므로 계속 untrusted. 한 번 섞인 스레드는 이후에도 untrusted(의도).

### 2. 스레드 이어 말하기 — 호출어 없이

- (a) 이벤트 수신(`events/route.ts`): `message` 이고 `thread_ts` 가 있으면, 호출어가 없어도 `hasAgentThread(teamId, channel, thread_ts, user)` 가 참이면 `kind = 'message'` 로 받는다.
  `hasAgentThread` = 아래 둘 중 하나:
  - 그 team 설치 Space 의 `AgentTurn` 중 같은 channelId·threadTs·`requesterSlackUserId = user`.
  - **수신함 `SlackEventInbox`** 에 같은 teamId 이고 event 의 channel 이 같고 (`event.ts = thread_ts` 또는 `event.threadTs = thread_ts`) 이며 `event.user = user` 인 행(상태 무관).
    첫 요청은 응답 전에 수신함에 동기 기록되므로, 첫 턴이 만들어지기 전에 온 빠른 답글도 놓치지 않는다(Codex 지적: 순서 경쟁).
- (b) 에이전트 선택(`inbound.ts` 3단계): `selectAgent` 가 ignore 이고 멘션이 아니며 `ev.threadTs` 가 있으면 이 순서로 찾는다.
  1. 그 스레드에서 이 요청자가 연 가장 최근 `AgentTurn` 의 agentId.
  2. 없으면(첫 턴 생성 전) 수신함에서 같은 스레드·같은 사용자의 가장 이른 이벤트에 **기존 `selectAgent` 를 그대로 다시 적용**(`text`, `isMention = event.kind === 'mention'`, 채널 기본 에이전트, agents). 결과가 `agent` 일 때만 사용(내장 봇·ignore 는 이어 가지 않음). 호출어 없는 멘션으로 시작한 스레드도 채널 기본 에이전트로 이어 간다.
     찾은 에이전트가 `agents`(ACTIVE) 에 있을 때만 이어 간다. 이후 단계(구성원 확인·`canUseAgent`·신뢰 판정·Job)는 동일하게 탄다.
- **Job 허용 Space(`jobsEnabledFor(spaceId)`)에서만** 1·2번을 켠다. Job 없는 턴은 롤백 때 `cancelJob` 으로 취소할 수 없어서다(Codex 2차). 운영 에밀리 Space 는 Job 허용.
- 다른 사람이 호출어 없이 단 답글은 지금처럼 무시한다(기존 봇은 누구 답글이든 이어 갈 수 있으나, 남의 요청 스레드에 끼어드는 실행을 막으려고 좁힌다 — 차이로 기록).
- 호출어·멘션이 있으면 지금 규칙(호출어 우선) 그대로. 봇 멘션이 든 message 는 app_mention 이 따로 오므로 지금처럼 무시.

### 4. 긴급 중단 스위치

- env `AGENT_THREAD_COMPAT_OFF=1` 이면 1·2번을 모두 끈다(신뢰 판정은 지금 규칙, 호출어 없는 스레드 답글은 무시). 3번(이스케이프)은 스위치 없이 항상 적용(신뢰 등급과 무관).
- 기본은 켜짐(env 없음). Vercel 운영 env 에 넣고 재배포하면 꺼진다.

### 3. Slack 이스케이프 풀기

- `src/lib/slack/mrkdwn.ts` 에 `unescapeSlackText(s)` 추가: `&lt;`→`<`, `&gt;`→`>`, 마지막에 `&amp;`→`&`(순서 중요, `&amp;lt;` 가 `<` 로 두 번 풀리지 않게).
- 적용: `inbound.ts` 의 `cleanText`(=`input.text`, 내장 봇 `routeAgentMessage` 포함), `fetchThreadHistory` 의 `history[].text`.
- 호출어 매칭(`matchCallWord`)·멘션 제거(`stripMention`)·이벤트 수신 판단은 원문 그대로(바꾸지 않음). `<@U…>`·`<#C…|이름>`·`<http…|라벨>` 같은 Slack 링크 문법은 이번에 바꾸지 않는다(기존과 동일).
- 저장된 대화(`loadConversation`)는 이미 우리가 쓴 평문이라 풀지 않는다.

## 변경 파일

- `src/lib/agent/turns/context.ts` (isUntrusted 인자, fetchThreadHistory 텍스트 풀기)
- `src/lib/agent/turns/inbound.ts` (trustedTs 조회, 스레드 이어 말하기 선택, cleanText 풀기)
- `src/lib/agent/turns/gate.ts` (`hasAgentThread`, 스레드 에이전트 조회 헬퍼)
- `app/api/slack/events/route.ts` (스레드 message 수신 조건)
- `src/lib/slack/mrkdwn.ts` (`unescapeSlackText`)
- 테스트: 위 파일들의 `__tests__`

## 단계

1. `unescapeSlackText` + 적용 + 테스트(`a &amp;&amp; b`, `&lt;file&gt;`, `&amp;lt;` → `&lt;`).
2. `isUntrusted` trustedReplyTs·botUserId·edited + 카드 이력 제외 + `findPostedMessage` 봇 확인 + 테스트
   (자기 trusted 답글만 → trusted / 카드는 이력에서 빠지고 판정에 영향 없음 / untrusted 턴 답글·다른 에이전트 답글·다른 봇(user 다름)·편집된 답글·다른 사람 → untrusted /
   다른 채널 같은 ts → 무관 / 같은 metadata 를 붙인 다른 앱 메시지 → 복구 채택 안 함 / 스위치 켜면 지금 규칙).
3. 스레드 이어 말하기(이벤트 수신 + 선택) + 테스트(요청자 본인 호출어 없는 답글 → 같은 에이전트 / 첫 턴 생성 전 답글(수신함만 있음) → 수신·같은 에이전트 /
   다른 사람 → 무시 / 스레드에 턴·수신함 없음 → 무시 / 다른 에이전트 호출어 → 그 에이전트 / 에이전트 비활성·권한 없음 → 무시 / 스위치 켜면 무시).
4. jest 관련 스위트, tsc, 변경 파일 eslint·prettier.

## 검증

- 프리뷰는 Slack 이벤트 URL 이 운영 고정이라 실제 Slack 으로 못 본다 → 단위 테스트 + 운영 반영 뒤 #monitor-workdeck 에서 확인:
  ① 새 스레드 요청 → 답 → 호출어 없이 이어 말하기 → 같은 trusted 칸(claimedBy macmini-emily-trusted)·도구 사용
  ② `&&` 든 명령 요청 → 턴 입력에 `&&` 원문
  ③ 다른 사람이 호출어 없이 스레드 답글 → 무시.

## 롤백 (Codex 지적 반영)

- 신뢰 등급은 턴 생성 때 저장되고 큐는 저장값으로 칸을 고른다 → 코드만 되돌려도 이미 만든 trusted 턴은 실행될 수 있다. 순서:
  1. 즉시 `AGENT_THREAD_COMPAT_OFF=1` 운영 env + 재배포(또는 revert PR).
  2. 급하면 trusted connector 정지(`docker compose -f docker-compose.hermes.yml stop emily-hermes-connector-trusted`) — 새 trusted 실행 차단, untrusted 는 계속.
  3. 배포 이후 생성된 QUEUED/RUNNING trusted 턴 중 이력에 봇 메시지가 있던 것(=이번 변경으로 trusted 가 된 것)을 조회해 카드 취소 또는 `cancelJob`.
  4. 이미 실행된 턴은 감사 로그(`AgentToolAudit`)로 외부 부작용(쓰기·제안) 확인.
- 스키마 변경 없음.

## 위험

- trusted 답글 재사용: 답글이 trusted 세션 밖으로 나가 다른 사람 턴의 이력이 되는 경우는 원래대로 untrusted 판정(다른 사람 글이 있으면 untrusted). 1번은 "요청자 + 자기 trusted 답글만" 인 스레드만 바꾼다.
- 이어 말하기 오작동: 요청자가 스레드에서 다른 사람에게 하는 말에도 에밀리가 반응할 수 있다(기존 봇과 같은 동작). 호출어 없는 답글은 이벤트 수신 때 DB 조회 1회가 늘어난다(스레드 답글만, 인덱스 사용).
- 이스케이프 풀기로 Hermes 가 `<`·`>` 를 원문으로 받는다 — 사용자가 실제로 쓴 글자이므로 의도. Slack 링크 문법은 그대로라 바뀌는 범위는 세 글자뿐.

## Codex 리뷰 반영 (12-20, needs-attention 5건 → 반영 5)

1. 복구된 replyTs 출처 미검증 → 신뢰 조건에 `user === botUserId`·미편집 추가, `findPostedMessage` 가 봇 메시지만 채택.
2. 카드 신뢰 → 카드는 신뢰하지 않고 이력에서 제외.
3. 세션 전제 오류 → 전제 정정, 도구 결과 재주입 위험을 에디에게 물어 "기존 봇과 같게" 수용(12-20).
4. 이어 말하기 순서 경쟁 → 수신함 행으로도 판정, 첫 턴 전에는 수신함 이벤트 호출어로 에이전트 결정.
5. revert 로 trusted 턴을 못 되돌림 → 긴급 중단 스위치 + 롤백 절차(커넥터 정지·대기 턴 취소·감사 확인).

## Codex 2차 리뷰 반영 (needs-attention 3건 → 반영 2, 보류 1)

1. 멘션으로 시작한 스레드의 빠른 답글 → 수신함 이벤트에 기존 selectAgent 를 그대로 재적용.
2. Job 없는 trusted 턴 롤백 불가 → 1·2번을 Job 허용 Space 로 제한.
3. 보류: 두 이벤트 POST 가 겹쳐 답글 조회가 첫 요청 수신함 기록보다 먼저 일어나는 순서 역전. 첫 요청 기록은 수 ms 안에 끝나고, 사람이 그 사이에 스레드 답글을 다는 일은 사실상 없다(스레드는 첫 메시지가 보인 뒤에야 열 수 있음). 모든 스레드 답글을 수신함에 쌓는 비용이 더 커서 잔여 위험으로 둔다. 실제로 유실되면 사용자가 호출어를 붙여 다시 보내면 된다.

## opus 코드 리뷰 반영 (12-20, MEDIUM 2·LOW 4)

- MEDIUM 수신함 전체 스캔·무정리 → 대체 조회를 최근 15분 행으로 제한(순서 경쟁용). 인덱스·정리 작업은 행이 늘 때(`ponytail:` 주석).
- MEDIUM 카드 제외가 스위치를 안 따름 → `fetchThreadHistory(..., dropCards = compat)`, 스위치 끄면 예전처럼 카드도 봇 메시지.
- LOW 신뢰 집합에 요청자 조건 없음 → `requesterSlackUserId: ev.user` 추가(남이 연 스레드의 답글은 신뢰 안 함).
- LOW 테스트 공백 → 봇 멘션 든 스레드 답글 무시, 스위치 끈 카드 판정 테스트 추가. inbound 테스트 실제 의존성으로 통과(29 suites/370).
- 확인: 봇 토큰 게시 메시지의 `user` = 봇 사용자 id(칼스 봇 실제 메시지로 확인, 12-20).
- 보류: `thread_broadcast`(채널에도 보내기) 답글은 호출어 없이 이어 가지 않음 — 기존 수신 조건 그대로, 차이로 기록. AgentTurn 조회 spaceId 미지정 — 결과는 맞고 테이블 작음.
