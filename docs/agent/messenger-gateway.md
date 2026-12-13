# 메신저 에이전트 게이트웨이 운영

Slack 에서 호출어로 SpaceAgent 를 부르는 기능이다. 설계는 `docs/superpowers/specs/2026-12-07-messenger-agent-gateway-design.md`, 계획은 `docs/superpowers/plans/2026-12-07-messenger-agent-gateway-phase1.md` 를 본다.

## 1. 흐름 요약

1. Slack 이 `app/api/slack/events` 로 이벤트를 보낸다. 서명을 확인하고, 호출어 후보가 있는 message·app_mention 을 `SlackEventInbox`(event_id unique)에 기록한 뒤 200 을 준다. 기록에 실패하면 500 을 돌려 Slack 재시도를 받는다. 재시도는 멱등 no-op 이다.
2. 발신자를 구성원으로 판정하고 에이전트를 고른다(`src/lib/agent/turns/gate.ts`, `inbound.ts`).
   - 메신저 에이전트는 `SpaceAgent.status` 만 본다. 비활성이면 응답하지 않는다.
   - `restrictMembers=true` 이고 `allowedUserIds` 가 비었으면 아무도 부를 수 없다.
   - 연결 안 된 계정에는 본인에게만 안내가 간다.
3. `AgentTurn` 을 만들고 스레드별로 줄 세운다. 같은 스레드의 새 요청은 앞 작업 뒤에 처리한다.
4. 신뢰 판정(`context.ts`). 아래는 모두 untrusted 다.
   - 요청자가 아닌 메시지가 하나라도 있다. 에이전트 자신의 이전 답장도 포함한다.
   - 첨부가 있다.
   - 스레드 이력을 읽지 못했다(권한·타임아웃·쪽수 초과). 재설치 전처럼 스레드 이력을 읽을 수 없으면 저장된 대화를 대신 넘기고(`historySource=stored`), 이 작업은 untrusted 다.
   - untrusted 이면 쓰기는 모두 승인 대기열로 가고, `secret:*`·`slack_post`·`directWrite` 도구는 막힌다.
   - 최상위 호출은 채널 이력을 넘기지 않는다. 첨부가 없으면 trusted 다.
5. 실행기가 답을 만든다. 실행기가 보는 맥락은 신뢰 판정을 거친 이번 턴 입력뿐이다. 저장된 대화는 이력을 읽을 수 없을 때 그 입력에 담겨 들어오는 것만 쓰고, 실행기가 따로 불러오지 않는다.
   - `executor=workdeck`: 서버가 직접 모델을 부른다(120초 제한).
   - `executor=hermes`: 큐에 두고 연결기가 `app/api/agent-turns/claim` 으로 가져간다. 결과는 `[turnId]/result`, 이미지는 `[turnId]/files/[fileId]` 로 주고받는다(20분 제한).
6. 답장은 outbox 로 게시한다. `replyStatus`:
   - `PENDING`: 게시 전
   - `POSTING`: 게시 중
   - `UNKNOWN`: 게시됐는지 불확실(타임아웃·5xx). 다시 게시하기 전에 스레드를 검색한다.
   - `NEEDS_REVIEW`: 검색할 수 없어 1회만 다시 게시했다. 사람이 확인한다. 최대 한 번 중복될 수 있다.
   - `POSTED`: 게시 완료
   - `FAILED`: 게시 실패
7. `app/api/cron/agent-gateway-tick`(5분마다)이 수신함·점유 만료·답장 재시도·큐 처리를 이어 돈다. 공유 마감은 280초다.
8. 정리: 수신함 `FAILED` 행은 남기고 `DONE`·`IGNORED` 는 7일 뒤 지운다. 턴은 30일 뒤 지운다. 연결된 승인이 열려 있거나 `NEEDS_REVIEW` 인 턴은 지우지 않는다(`agent-conversations-sweep`).
9. 인증: `AgentTurnCredential`(`wdk_turn_` 접두사)은 최대 30분이고 작업 종료 때 폐기한다. 에이전트에 묶인 WorkerToken 은 `src/lib/worker-auth.ts` 에서 기존 worker 경로 전부가 거부한다.

## 2. 재설치 절차와 확인

매니페스트에 scope 4개(`chat:write.customize`, `channels:history`, `groups:history`, `files:read`)와 이벤트 2개(`message.channels`, `message.groups`)가 추가됐다. 재설치 전까지는 적용되지 않는다. scope 는 줄이지 않는다.

1. Slack 앱 설정에서 매니페스트를 새 내용으로 바꾸고 저장한다. 이벤트 구독이 켜져 있는지 본다.
2. 워크덱에서 `/api/slack/oauth/install`(ADMIN)로 다시 설치한다(에디 승인 필요).
3. 설치 행의 `scope` 에 4개가 모두 있는지 확인한다.

```sql
SELECT "spaceId", scope FROM "SlackInstallation";
```

4. 비공개 채널은 앱을 초대해야 `message.groups` 가 온다.

## 3. 릴리스 노트

- 연결 안 된 계정이 부르면 본인에게만 안내가 간다.
- 호출어로 부를 수 있다. 멘션이 없어도 된다.
- 재설치 전에는 답장에 `[이름]` 접두사가 붙고, 스레드 이력·이미지는 넘기지 않는다.
- 다른 사람 글이나 첨부가 섞인 요청의 쓰기는 항상 승인을 거친다.
- 내장 봇도 이제 Slack 계정이 워크덱 계정에 연결된 사람만 쓸 수 있다.
- `SpaceAgentSetting.isActive` 는 내장 봇만 켜고 끈다. 메신저 에이전트는 `SpaceAgent.status` 로만 게이트한다.
- 라틴 문자 호출어는 접두 일치다(예: `max` 가 `maximum` 에도 걸린다). 호출어는 한글을 권장한다.
- 호출어만 부른 일반 메시지(멘션 없음)에서 미연결·권한 없음이면 안내 없이 무시한다. 멘션이면 안내한다.
- 설정 화면에서는 Hermes 연결기 설치 전까지 실행기로 `hermes` 를 고를 수 없다(서버는 runbook 용으로 받는다).

## 롤백 경고

이 릴리스를 되돌리기 전에 에이전트에 묶인 WorkerToken 을 모두 폐기한다. 이전 코드는 이 토큰을 Space 공용 worker 토큰으로 취급해 권한이 넓어진다.

```sql
UPDATE "WorkerToken" SET "revokedAt" = now() WHERE "agentId" IS NOT NULL AND "revokedAt" IS NULL;
```

Task 8(연결기) 전에는 에이전트 토큰을 발급하지 않는다.

## 4. Hermes 설정·연결기 설치

측정(`docs/agent/spikes/2026-12-hermes-relay-network.md`)으로 대안 C 로 확정했다: 운영 에밀리와 분리한 **메신저 전용 Hermes** 컨테이너 + 그 네트워크 네임스페이스를 공유하는 **연결기 사이드카**. 맥미니 Docker 가 OrbStack 이라 호스트 루프백(A)·internal 네트워크(B)는 다른 컨테이너·호스트가 닿아 탈락했다. 계획: `docs/superpowers/plans/2026-12-08-hermes-connector-netns.md`, 연결기: `worker/src/hermes-connector/README.md`.

설치 상태(2026-12-09, `~/aml` 커밋 b1e14c8):

- `emily-hermes-messenger`: 운영 에밀리와 같은 이미지, 별도 홈 `~/aml/config/hermes-messenger`(git 제외). api_server 만 켜고(127.0.0.1:8642), MCP 는 `workdeck_turn`(중계) 하나, Hermes 고유 도구·기억 없음, 페르소나 `SOUL.md` 만 읽기 전용 마운트. 슬랙 토큰 없음.
- 모델 인증: 메신저 Hermes 홈에 **별도 ChatGPT 기기 코드 로그인**(`hermes auth add openai-codex --type oauth --no-browser`). 운영 `auth.json` 공유 금지(1회용 refresh 토큰, 홈별 잠금이라 갱신 경합 시 운영 에밀리 로그아웃 위험).
- `emily-hermes-connector`: 이미지 `aml-hermes-connector`(`Dockerfile.hermes-connector`), `network_mode: service:emily-hermes-messenger`, 중계 127.0.0.1:18765, `stop_grace_period: 22m`, 상태 `~/aml/state/hermes-connector`. 비밀 `~/aml/.env.hermes-messenger`·`.env.hermes-connector`(git 제외).
- 운영 에밀리(`emily-hermes`)의 설정·크론·플랫폼 도구는 바꾸지 않았다.

운영 절차:

- 메신저 Hermes 를 재시작·재생성할 때는 항상 두 서비스를 함께: `docker compose -f docker-compose.hermes.yml up -d --no-deps --force-recreate emily-hermes-messenger emily-hermes-connector`. 연결기만 재시작은 괜찮다.
- 연결기 토큰 발급(에디 승인): `npx tsx scripts/security/worker-token.ts issue --space <spaceId> --name <이름> --agent <hermes 에이전트 id>` — 출력 토큰은 화면에 남기지 말고 `.env.hermes-connector` 에 바로 넣는다.
- 정지(drain): `docker compose ... stop emily-hermes-connector` — 진행 중 작업을 제출하고 끝난다.

연결기 계약(claim 응답):

- 응답에 `untrustedContext: boolean` 이 있다. 연결기는 `true` 인 작업을 Hermes 기본 도구(터미널·파일·웹 등) 없이 실행해야 한다(MUST). Workdeck MCP 도구만 쓴다.
- `sessionKey` 는 `wd:<agentId>:<channelId>:<threadTs>:<u|t>` 다. 마지막 `u`(untrusted)·`t`(trusted)로 세션이 갈려, trusted 작업이 untrusted Hermes 세션을 이어받지 않는다. 다만 Hermes 연결기는 이 값을 Hermes 세션으로 쓰지 않는다: 작업마다 새 세션(`session_id=turn:<turnId>`)으로 실행하고 `sessionKey` 는 로그에만 쓴다(`X-Hermes-Session-Key` 로 보내지 않음).

활성 작업이 없을 때 연결기 중계는 연결기 토큰(`wdw_`)으로 MCP 를 전달한다. Workdeck 은 이 토큰을 목록 전용으로만 받아 `initialize`·`tools/list` 는 통과시키고 `tools/call` 은 "진행 중인 작업이 없어 도구를 실행할 수 없습니다" 로 거절한다(Hermes MCP 클라이언트가 유휴 때 `workdeck_turn` 을 parked 로 내리지 않게 하려는 것). 활성 작업이 있으면 그 작업의 `wdk_turn_` 자격을 쓴다.

연결기는 에이전트당 작업 하나씩 직렬로 처리한다. 같은 Hermes 의 다른 api_server 클라이언트가 활성 작업 중에 `workdeck_turn` 을 부르면 그 작업의 자격을 쓰게 된다. 그래서 api_server 를 전용으로 둔다.

## 5. 긴급 차단

1. 에이전트를 `DISABLED` 로 바꾼다. 실행 자격 검증과 승인 재확인이 바로 막힌다.
2. 대기 중인 승인을 거절한다.
3. 연결기를 중지한다.
4. 필요하면 `RELAY_SECRET` 을 교체한다.

작업이 끝나면 실행 자격은 폐기되지만, 승인은 사람이 나중에 하므로 막히지 않는다. 그래서 1~2번이 필요하다.

## 6. 에밀리 전환 runbook

1. 에밀리 SpaceAgent 를 `executor=hermes`, `callWord=에밀리`, `restrictMembers=true`, `allowedUserIds=[상원님]` 으로 설정한다(에디 승인 필요).
2. 4절대로 메신저 전용 Hermes·연결기를 설치한다(에디 승인 필요). 2026-12-09 적용: 에밀리 `executor=hermes`·호출어 `에밀리`·허용 구성원 상원님만, 연결기 운영 주소·전용 토큰.
3. 기존 에밀리 봇이 없는 검증 채널을 등록하고 기본 에이전트를 에밀리로 둔다(에디 승인 필요).
4. 확인 항목:
   - 호출어 답장
   - 지정 안 된 구성원 거부, 미연결 계정 안내
   - 스레드 이력·이미지 전달
   - 다른 사람 글이 섞인 스레드의 쓰기 → 승인 대기
   - 본인 단독 요청의 쓰기 → writeGrants 바로 실행
   - 감사 행의 actor·requester·workId
5. 운영 채널을 하나씩 옮긴다. Workdeck 봇을 등록하고 기본 에이전트를 둔 뒤, 기존 에밀리 봇을 내보낸다(채널마다 에디 승인 필요).
6. 채널별 롤백: 기존 봇을 재초대하고 기본 에이전트·호출어를 해제한다. 전체 롤백은 에이전트 `executor=workdeck` 로 되돌리고, 연결기 drain 후 `emily-hermes-connector`·`emily-hermes-messenger` 를 내리고, 연결기 토큰 id 만 폐기한다(운영 에밀리 Hermes 는 바뀐 것이 없다).

## 7. 장애 확인

```sql
-- 수신함에서 막힌 행
SELECT * FROM "SlackEventInbox" WHERE status NOT IN ('DONE','IGNORED') ORDER BY "createdAt" DESC LIMIT 50;
-- 오래된 작업, 답장 상태
SELECT id, status, "replyStatus", "createdAt" FROM "AgentTurn"
WHERE status IN ('QUEUED','RUNNING') OR "replyStatus" IN ('UNKNOWN','NEEDS_REVIEW','FAILED')
ORDER BY "createdAt" DESC LIMIT 50;
```

- tick 크론 결과는 `/api/cron/agent-gateway-tick` 실행 기록에서 본다. 5분마다 돌아야 한다.
- 연결기 로그(구현 뒤)에서 claim·result 호출 실패를 본다.
- `NEEDS_REVIEW` 는 스레드를 직접 보고 중복 답장이 있는지 확인한다.

## 8. 남은 위험·결정 대기

- 에이전트 자신의 답장도 요청자가 아닌 메시지로 본다. 그래서 에이전트가 한 번 답한 스레드의 후속 요청은 untrusted 가 되어 쓰기가 승인 대기로 간다. 2단계에서 완화할지 판단한다.
- 최상위 호출은 이전 채널 메시지를 넘기지 않는다. 설계서는 "넘긴다"였으나 계획은 보안 때문에 0개로 정했다(에디 확인 대기).
- `NEEDS_REVIEW` 는 최대 한 번 중복될 수 있다. 이력 scope 가 없는 Space 도 같다.
- 내장 봇 경로는 수신함 재처리 때 한 번 중복될 수 있다.
- Hermes 는 MCP 요청에 run·세션 id 를 싣지 않아 run 단위 자격 바인딩은 할 수 없다. api_server 전용 키·네트워크로 줄인다.
- Task 0 측정과 Task 8 연결기가 끝나기 전에는 hermes 에이전트를 운영에 쓰지 않는다.

## 9. 에이전트 크레딧 원장(1c)

Job 이 있는 workdeck 실행기 턴의 토큰 원가를 Job 단위로 예약 → 확정 → 정산한다(`src/lib/agent/billing/credit-ledger.ts`). 기본(`AGENT_CREDIT_ENFORCE` 꺼짐)은 **그림자 모드**다: 기록·정산만 하고 막지 않으며 카드에 크레딧 줄도 보이지 않는다.

| env                                   | 의미                                                                                  | 미설정 시                                   |
| ------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------- |
| `AGENT_CREDIT_ENFORCE=1`              | 예약·추가 예약 실패 시 막는다                                                         | 그림자                                      |
| `AGENT_CREDIT_RESERVE_MICROUSD`       | Job 생성 때 예약할 금액(micro USD)                                                    | 0                                           |
| `AGENT_CREDIT_STEP_MICROUSD`          | 한 응답 상한 추정 = 추가 예약 단계 = 복구 확정(ESTIMATE) 금액                         | 0 (추가 예약·추정 없음)                     |
| `AGENT_CREDIT_MONTHLY_QUOTA_MICROUSD` | 월 포함량 기본값(`WorkspaceAiCredit.agentCreditQuotaMicroUsd` 가 있으면 그 값이 우선) | 없음 → 강제 모드에서 예약 거부(fail closed) |

**강제 모드를 켜기 전에 정할 것(미결정 4·5):** `AgentModelPrice` 행(사용하는 모델마다 입력·출력 백만 토큰당 원가), 월 포함량, 예약액, STEP. 가격표에 모델이 없으면 그림자 모드는 토큰만 기록(`priced=false`, 비용 0)하고 강제 모드는 새 Job 예약을 거부한다.

**대조:** 같은 기간 `AgentCreditEntry` COMMIT 토큰 합 = 같은 workId 의 `UsageEvent` 토큰 합(같은 트랜잭션이라 같아야 한다). 종료된 Job 의 `creditReservedMicroUsd` 합 = 0. `creditCall` 이 오래 남은 Job 은 jobs tick 이 5분 유예 뒤 ESTIMATE 로 확정한다.

**롤백:** `AGENT_CREDIT_ENFORCE` 를 끈다. 미정산 Job 이 없는 것을 확인한 뒤 코드를 되돌린다.
