# 에이전트 코디네이터 — 설계 (2026-12-13)

## 의도

메신저 게이트웨이(`docs/superpowers/specs/2026-12-07-messenger-agent-gateway-design.md`, 런북 `docs/agent/messenger-gateway.md`)는 "Slack 메시지 1건 = 에이전트 작업 1건"을 만들었다. 이 문서는 그 위에 **작업(Job) + 코디네이터 + 하위 세션** 구조를 얹는다. Slack 은 창일 뿐이고, 작업·세션·승인·기억·크레딧의 기준은 Workdeck 서버(DB)다.

결정 원본: kaleos-ax-project `docs/plans/2026-12-12-agent-coordinator-decisions.md`(Q1~Q13, 가격1). 이 문서에서 "Qn"은 그 표의 행을 가리킨다.

## 목표 / 비목표 / 실패 조건

**목표**

1. 요청 하나를 Workdeck 작업(Job)으로 받고, 진행·취소·승인을 한 화면(Slack 작업 카드)에서 본다(Q2·Q7).
2. Space 마다 코디네이터 1명이 요청을 받아 전문 에이전트에게 맡긴다(Q3). 2단계부터 여러 하위 세션으로 나눠 병렬 실행한다(Q9·Q10).
3. 하위 세션은 요청자보다 큰 권한을 갖지 않는다(Q8).
4. 동시에 일해도 서로의 쓰기를 덮어쓰지 않는다(Q5).
5. 크레딧을 토큰 원가로 계산하고 Job 단위로 예약→확정한다(가격1).
6. 승인 전에 Space 규칙으로 걸러낸다. LLM 은 쓰지 않는다(Q13).
7. 클라우드형·호스트형·VM형 고객이 같은 제품을 쓴다(Q11).

**비목표(이 설계 전체)**

- 고객용 실행기에 터미널·임의 코드 실행을 넣지 않는다(게이트웨이 설계 3단계 원칙 유지).
- 정책 검사에 LLM 판단을 넣지 않는다(Q13: 이후 단계).
- 개인 에이전트가 승인하는 기능은 만들지 않는다.
- Slack 외 메신저(게이트웨이 설계 4단계 그대로).

**실패 조건(돌아가도 실패)**

- 하위 세션이 요청자의 역할로는 할 수 없는 일을 한다.
- 두 세션(또는 세션과 사람)이 같은 대상을 고쳤는데 나중 것이 앞의 것을 말없이 덮어쓴다.
- 크레딧이 실제 원가와 무관하게 깎이거나, 실패·취소한 Job 의 예약이 풀리지 않는다.
- 정책 위반 제안이 승인 대기열에 올라간다.
- Job 상태의 기준이 Workdeck 밖(Hermes 세션, Slack 메시지)에 있다.

## 고객 유형과 3계층

|                    | ① 클라우드형              | ② 호스트형(예: 의식주의 에밀리)                                                      | ③ VM형(예정)                          |
| ------------------ | ------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------- |
| 1층 24시간 운영    | Workdeck 클라우드 감시    | 고객 맥미니 Hermes 상주 에이전트 + 클라우드 감시                                     | Workdeck VM 의 Hermes + 클라우드 감시 |
| 2층 코디네이터     | Workdeck 코디네이터(서버) | Hermes 상주 에이전트가 MCP 로 Job 을 만든다. 장애 시 Workdeck 코디네이터가 축소 운영 | ②와 같음                              |
| 3층 실행           | Workdeck 실행기 풀        | Hermes 스킬(claim 프로토콜) + Workdeck 실행기                                        | ②와 같음, 브라우저 로그인 인계 필요   |
| 모델 비용          | 플랜 크레딧 또는 BYOK     | 고객 명의 모델 인증(Workdeck 원가 0)                                                 | 미결정(아래 목록)                     |
| Job·승인·기억 기준 | Workdeck                  | Workdeck                                                                             | Workdeck                              |

- 세 유형 모두 Slack 입구는 Workdeck 게이트웨이 하나다(Q11: Hermes 자체 Slack 연결은 정리한다. 운영 전환은 별도 계획·승인).
- 개인 에이전트(사용자의 Claude·ChatGPT 등) MCP 연동은 세 유형 공통이다.

## 구조도

```
  Slack 스레드          개인 에이전트(MCP OAuth)      워크덱 작업 화면(3단계)
      |                         |                              |
      v                         v                              v
 /api/slack/events      /api/mcp/[transport]             (경로 미정)
 (서명·수신함·발신자 판정)   (verifyToken, 작업 생성·조회만)
      |                         |                              |
      +------------+------------+--------------+---------------+
                   v                           |
        +--------------------------------------+-----------------------+
        |                Workdeck 서버 (상태의 기준)                    |
        |                                                              |
        |   AgentJob ---1:N---> AgentTurn(하위 세션) --1:1--> 턴 자격     |
        |      |                    |                    (wdk_turn_)     |
        |      |  코디네이터          |  실행 대기열(스레드 직렬, 2단계 확장)  |
        |      |  (1단계: 규칙 라우팅) |                                   |
        |      v                    v                                   |
        |   작업 카드 발신함     도구 호출 runTool --> 제안 AgentPendingAction |
        |   (chat.update)        (scope = 역할 ∩ 에이전트)   | 기준 버전       |
        |                                                 v               |
        |   크레딧 원장 <-- 토큰 사용량        정책 검사기(규칙) --> 반려/승인/바로 실행 |
        |   (예약→확정)                                                    |
        |   에이전트 기억(3단계)   클라우드 감시(별도 트랙)                     |
        +----------+-------------------------------+----------------------+
                   |                               ^
        Workdeck 실행기(프로세스 안,                  | claim / result (인바운드 없음)
        2단계: 실행기 풀·병렬)                        |
                                         +---------+----------+
                                         | 외부 실행기 연결기     |
                                         | Hermes(맥미니·VM)    |
                                         | 이후: 다른 실행기      |
                                         +--------------------+
```

## 용어

- **Job(작업):** 요청 하나. 요청자·출처(Slack 스레드, MCP, 웹)·상태·담당 에이전트·크레딧 예약을 가진다. 한 Slack 스레드에 Job 이 여러 개 있을 수 있다(Q2).
- **하위 세션:** Job 안에서 전문 에이전트 하나가 한 번 실행되는 단위. 지금의 `AgentTurn` 행이 그대로 하위 세션이 된다.
- **코디네이터:** Job 을 받아 어떤 전문 에이전트에게 맡길지 정하는 주체. Space 당 1(Q3).
- **전문 에이전트:** 페르소나·도구 scope·모델이 따로인 `SpaceAgent`(kind=agent).
- **제안:** 쓰기 요청. 지금의 `AgentPendingAction`. 여기에 **기준 버전**을 더한다(Q5).

## 데이터 모델 스케치

이름은 방향이다. 1단계에 만드는 것은 1단계 계획(`docs/superpowers/plans/2026-12-13-agent-coordinator-stage1.md`)이 확정한다.

| 모델                     | 단계 | 내용                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------ | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AgentJob`(신규)         | 1    | `spaceId`, `requesterUserId`, `origin`(slack\|mcp\|web), 출처 좌표(`channelId`·`threadTs`·`messageTs`), `status`(QUEUED·RUNNING·DONE·FAILED·CANCELED), `assignedAgentId`(코디네이터 신원 칸은 미결정 3), 카드 발신함(`cardTs`·`cardStatus`·`stateVersion`·`cardRenderedVersion`·`cardApprovalCount`·`cardLeaseId`), 크레딧(`creditYearMonth`·남은 예약 `creditReservedMicroUsd`·`creditUsedMicroUsd`·`creditSettledAt`), 시각들 |
| `AgentTurn`              | 1    | `jobId String?` 추가(확장만). 하위 세션 = 이 행. `workId`(unique)는 그대로 둬서 감사·사용량·제안의 기존 연결을 깨지 않는다                                                                                                                                                                                                                                                                                                      |
| `AgentTurnCredential`    | 1    | 변경 없음. 하위 세션마다 하나(이미 그렇다). 검증 때 Job 취소 여부와 요청자 역할을 다시 본다                                                                                                                                                                                                                                                                                                                                     |
| `AgentPendingAction`     | 1    | `baseVersion String?` 추가. 서버가 제안 생성 때 계산해 넣는다                                                                                                                                                                                                                                                                                                                                                                   |
| `AgentPolicyRule`(신규)  | 1    | `spaceId`, `kind`, `params Json`, `enabled`. 규칙 기반 검사기 입력                                                                                                                                                                                                                                                                                                                                                              |
| `AgentCreditEntry`(신규) | 1    | 원장. `jobId`, `turnId?`, `kind`(RESERVE·TOPUP·COMMIT·RELEASE), `yearMonth`, `amountMicroUsd`, 토큰 수, `model`, `idempotencyKey`(unique)                                                                                                                                                                                                                                                                                       |
| `AgentModelPrice`(신규)  | 1    | 모델별 입력·출력 토큰 원가(운영 데이터). 값이 없으면 원장은 기록만 한다                                                                                                                                                                                                                                                                                                                                                         |
| `WorkspaceAiCredit`      | 1    | 월 에이전트 크레딧 칸 3개(`agentCreditQuotaMicroUsd`·`agentCreditUsedMicroUsd`·`agentCreditReservedMicroUsd`) 추가. 기존 이미지·텍스트 칸은 그대로                                                                                                                                                                                                                                                                              |
| 하위 세션 계획           | 2    | Job 의 분해 계획(하위 세션 목록·예상 크레딧). Q9 자동/확인 분기 입력                                                                                                                                                                                                                                                                                                                                                            |
| `AgentMemory`(신규)      | 3    | 두 층(Q4): ① Job 맥락(Job 에 붙은 요약·결과), ② Space+에이전트 기억(사람이 작업 화면에서 고칠 수 있음). 실행기는 무상태, 세션 시작 때 필요한 만큼 주입                                                                                                                                                                                                                                                                          |

현행 근거:

- `AgentTurn` 은 메시지마다 한 행이다: `prisma/schema.prisma` `model AgentTurn` 의 `@@unique([spaceId, channelId, messageTs])`, `workId @unique`.
- 감사·사용량·제안은 이미 `workId` 로 이어진다: `ToolAuditLog.workId`, `UsageEvent.workId`, `AgentPendingAction.workId`. Job 단위 집계는 `turn.workId → turn.jobId` 로 묶는다. 새 연결 칸을 감사 표에 더하지 않는다.
- 크레딧 두 단계 패턴은 이미 있다: `src/lib/ai/credit.ts` `reserveTextCredit`·`commitTextCredit`·`refundTextCredit`(조건부 UPDATE 로 초과 예약을 막는다).

## 권한 모델

**하위 세션 권한 = 요청자 Space 역할의 상한 ∩ 에이전트 도구 scope ∩ 신뢰 판정(Q8).**

- 지금은 에이전트 scope 와 신뢰 판정만 본다: `src/lib/agent/identity/turn-credential.ts` `turnPrincipalOf` → `turnScopes(agent.scopes, untrusted)`. 요청자 역할은 보지 않는다.
- 역할은 `SpaceMember.role`(OWNER·ADMIN·MEMBER, `src/lib/auth/roles.ts` `hasRole`)뿐이고, 역할→scope 표는 아직 어디에도 없다. 구성원 본인의 MCP 세션도 역할과 상관없이 `ALL_SCOPES` 를 받는다(`src/lib/mcp/auth.ts` `resolveUserPrincipal` 의 `asUser`).
- 그래서 1단계에 **역할 상한표**를 새로 둔다(값은 미결정 목록, 1단계 계획의 제안값은 MEMBER 에서 `secret:*` 제외).
- **바로 실행도 교집합을 따른다.** 지금 작업 자격의 바로 실행은 결정자를 `writeGrants[scope].userId`(쓰기 권한을 준 관리자)로 잡는다(`src/lib/agent/actions/create.ts` `tryAutoExecute`, `src/lib/agent/actions/execute.ts` `approveAndExecute` 의 `autoGate`). 요청자가 MEMBER 여도 관리자 명의로 바로 실행된다. 1단계부터 요청자 역할이 그 액션의 승인 역할(`requiredDecisionRole`)에 못 미치면 바로 실행하지 않고 승인 대기로 둔다.
- **세션마다 자격:** 하위 세션마다 `wdk_turn_` 자격을 발급한다. 이미 `issueTurnCredential` 이 작업마다 하나를 만들고 `finishTurn`·`expireOne` 이 폐기한다(`src/lib/agent/turns/queue.ts`). 위임(코디네이터→전문 에이전트)해도 요청자는 Job 의 요청자로 고정된다.
- **역할 변경·취소 반영(도구 호출마다):** 지금 MCP 경로는 `verifyTurnCredential` 이 호출마다 턴 상태를 보지만, 프로세스 안 workdeck 실행기는 `runWorkdeckTurn` 이 principal 을 한 번 만들어 루프 내내 쓴다(`src/lib/agent/llm/agent-loop.ts` 가 같은 `args.ctx` 로 `runTool` 을 부른다). 그래서 공통 관문 `src/lib/agent/tools/run-tool.ts` `runTool` 에서 턴 id(`McpToolContext.turnId`, 신규)로 턴·Job·에이전트 상태와 요청자 역할을 도구 호출마다 다시 읽고 scope 를 다시 교차한다. 두 실행기가 같은 규칙을 따르고, 남는 창은 이미 실행 중인 도구 호출 하나다. 바로 실행은 `autoGate` 트랜잭션이 자격·턴 행을 잠그고 다시 확인한다.
- **개인 에이전트(MCP OAuth):** 사용자 대리. 작업 생성·조회만, 승인 불가. 감사에 "개인 에이전트 경유"를 남긴다(아래 절).

## 동시성·충돌 모델

- **읽기:** 제한 없이 병렬(Q5).
- **쓰기:** 모든 쓰기는 제안(`AgentPendingAction`)이다. 제안 생성 때 서버가 대상의 **기준 버전**을 계산해 저장하고, 반영(승인 실행·바로 실행) 때 대상 쓰기와 같은 문장(조건부 `updateMany`)이나 같은 트랜잭션(행 잠금) 안에서 다시 확인해 다르면 반영하지 않는다. 버전 확인은 부수효과(예: 재분류의 분류 규칙 학습)보다 먼저 한다.
- **불일치 결과:** 승인 게이트를 이미 지난 뒤라(`src/lib/agent/actions/execute.ts` `approveAndExecute` 는 PENDING→APPROVED 전이 뒤 `def.execute` 를 부르고, 예외는 `fail()` 로 FAILED 가 된다) 상태는 FAILED, 사유는 "다시 확인 필요: 제안 이후 대상이 바뀌었습니다"다. 아무것도 반영되지 않았으므로 같은 갱신에서 멱등 키를 풀어 같은 내용을 다시 제안할 수 있게 한다(지금은 FAILED 면 `retryableAfterFailure` 액션만 키를 푼다, `src/lib/agent/actions/create.ts` `NEVER_EXECUTED`).
- **선례:** `seller-hub.stock.adjust`(`src/lib/agent/actions/seller-hub.ts`)가 이미 같은 일을 한다. 제안 파라미터에 `expectedUpdatedAt` 를 넣고, `validateCreate` 에서 확인하고, `execute` 트랜잭션 안에서 잠금 뒤 다시 확인한다. 이 설계는 그 방식을 **서버가 계산한 버전**으로 일반화한다(모델이 버전을 빼먹거나 꾸밀 수 없게).
- **외부 대상**(메타·구글 광고 등)은 로컬 버전이 없다. 외부 상태를 버전으로 쓸지는 미결정이다.
- **실행 대기열:** 지금은 스레드 단위로 직렬이다(`queue.ts` `lockThread`·`claimTurn`: 스레드에 RUNNING 이 있으면 다음을 시작하지 않는다). 1단계는 이 규칙을 그대로 둔다(Job 하나 = 하위 세션 하나). 2단계 병렬 하위 세션은 잠금 키를 스레드에서 Job 으로 바꿔야 한다(위험 목록).
- **잠금 순서:** 모든 트랜잭션은 스레드 advisory lock → AgentJob → AgentTurn → AgentTurnCredential → 에이전트·토큰·구성원 → 크레딧 칸 순서로만 잠근다. 지금 `execute.ts` `autoGate` 는 에이전트 → 자격, `queue.ts` `finishTurn`·`expireOne` 은 턴 → 자격 순서라, Job·턴 잠금을 더할 때 이 순서로 맞추고 교착·직렬화 실패는 짧게 재시도한다(1단계 계획 "잠금 순서 규약").
- **진행 중 호출과 정산:** 모델 호출 전에 호출 상태를 내구성 있게 남기고, 응답 커밋·오류 확정·복구 확정(유예 뒤 추정 금액으로 사용 처리)으로만 지운다. 상태가 남아 있는 동안 Job 의 예약은 시간과 상관없이 반환하지 않는다. 취소는 예약을 반환하지 않는다.
- **게이트와 쓰기:** 지금 `approveAndExecute` 는 게이트 트랜잭션이 끝난 뒤 트랜잭션 밖에서 `def.execute` 를 부른다. 작업 자격의 바로 실행은 게이트와 쓰기를 한 트랜잭션에서 끝낼 수 있는 내부 액션(`executeInTx`)에만 허용한다. 외부 쓰기는 사람 승인으로만 실행되고, Job 취소는 이미 승인된 외부 쓰기를 멈추지 않는다(카드에 "결과 확인").
- **응답별 사용량:** Job 과 상관없이 모든 LLM 루프가 응답마다 멱등 키로 `UsageEvent` 를 남긴다(1단계 1a). 원장은 그 트랜잭션에 덧붙는다(1c).
- **Job 정리 크론:** 복구·정산·카드 갱신·승인 건수 재조정은 기존 `agent-gateway-tick` 과 분리한 크론에서 단계별 시간 몫·최소 처리량·순환 커서로 돈다.
- **Hermes 연결기:** 에이전트당 한 번에 작업 하나(`worker/src/hermes-connector/index.ts` `runLoop` 가 `runOnce` 를 하나씩 돈다). 동시 처리는 2단계(Q6).

## 정책 검사기(Q13)

- **위치(두 번):** ① 제안 때 `src/lib/agent/actions/create.ts` `createPendingAction` 안, `validateCreate` 뒤·INSERT 앞. 모든 제안 경로(MCP, 내장 실행기, 연동 계정, 개인 에이전트)가 이 함수를 지난다. ② 반영 때 `src/lib/agent/actions/execute.ts` `approveAndExecute` 의 사전 확인(`assertDeckWritable` 옆). 승인은 최대 72시간 뒤에 올 수 있어(`create.ts` `DEFAULT_TTL_HOURS`) 저녁에 낸 광고 제안이 밤에 승인·실행되는 것을 막는다. 위반이면 BLOCKED 로 PENDING 을 유지한다(구독 만료 가드와 같은 방식). 제안 뒤 추가된 규칙도 여기서 걸린다.
- **결과:** 위반 = 즉시 반려 + 사유(제안 행을 만들지 않는다. 도구 호출의 감사 행 `ToolAuditLog` 에 오류로 남는다). 통과 = "자동 허용" 또는 "승인 필요"로 분류한다.
- **불변식:** 검사기는 반려하거나 승인 필요로 **올릴** 수만 있다. `external`·`tryAutoExecute` 가 승인으로 보낸 것을 자동 허용으로 **내리지** 못한다.
- **빈틈:** `directWrite: true` 도구는 `createPendingAction` 을 지나지 않고 바로 실행한다. 지금 세 개다: `slack_post`(`src/lib/agent/tools/slack-tools.ts`), 판매 콘텐츠 작성 요청(`src/lib/agent/tools/sales-content-tools.ts`), 의견 접수(`src/lib/agent/tools/feedback-tools.ts`). `src/lib/agent/tools/run-tool.ts` `runTool` 은 이들을 신뢰 판정으로만 막는다. 1단계 검사 대상 밖이다(위험 목록).
- **규칙 종류(Space 별):** 금액 한도, 야간(21~08 KST) 광고 금지(대상 액션 유형을 규칙 파라미터로 둔다. 같은 광고 업무라도 `coupang-ads.analysis.trigger` 는 광고 변경이 아니다), 금지어, 할인율 상한, 수신 대상 수. 1단계는 지금 걸릴 대상이 있는 앞의 세 개만 켠다(1단계 계획 Task 3).

## Slack 작업 카드(Q7)

- Job 이 생기면 Workdeck 봇이 스레드에 카드를 하나 올리고, 이후 상태가 바뀔 때 **같은 메시지**를 `chat.update` 로 고친다. 기존 패턴: `src/lib/slack/client.ts` `chatUpdate`, `src/lib/slack/sync-decision.ts`(승인 메시지 갱신).
- 내용: 상태(접수·진행 중·승인 대기 n건·완료·실패·취소), 담당 에이전트, 하위 세션 진행(2단계부터 여러 줄), 크레딧 사용(확정 뒤), [취소] 버튼. 승인은 기존 승인 메시지·웹 승인 화면을 그대로 쓰고 카드에는 건수와 링크만 둔다(승인 경로를 늘리지 않는다).
- 에이전트 답장은 지금처럼 따로 게시한다(`src/lib/agent/turns/reply.ts` `deliverReply`). 카드는 답장을 대신하지 않는다.
- 첫 게시는 답장과 같은 문제(게시됐는지 모름)가 있어 답장 발신함 방식(메타데이터로 찾아보고 다시 게시)을 그대로 쓴다. `chat.update` 는 조건부 갱신이 없어 늦게 끝난 오래된 갱신이 최신 내용을 덮을 수 있다. 그래서 점유 id 조건부로만 완료를 기록하고, 점유를 잃은 늦은 완료·애매한 결과는 렌더 버전을 더럽혀 다음 tick 이 최신 상태 전체를 다시 보낸다(결국 최신 상태로 수렴). 승인 대기 건수는 상태 전이 신호에 기대지 않고 tick 이 실제 대기 수와 비교해 맞춘다(최대 5분 지연). 갱신 횟수는 상태 전이와 재조정 때뿐이라 Slack 호출 한도 안이다.

## 코디네이터 위치(유형별, Q3 보완·Q11)

- **클라우드형:** Workdeck 서버가 코디네이터다. 1단계는 LLM 없이 기존 선택 규칙을 그대로 쓴다: 호출어 > (멘션) 채널 기본 에이전트(`src/lib/agent/turns/gate.ts` `selectAgent`). 2단계에서 분해·라우팅에 모델을 쓴다.
- **호스트형·VM형:** Hermes 상주 에이전트(에밀리)가 코디네이터 역할을 하고, Workdeck MCP 도구로 Job·하위 세션을 만든다. Job·승인·기억의 기준은 여전히 Workdeck 이다. 호스트가 죽으면(연결기 heartbeat 끊김) Workdeck 코디네이터가 규칙 라우팅으로 축소 운영한다.
- MCP 의 Job 생성 도구는 1단계에 만들지 않는다(출시 단계 미결정).

## 외부 실행기(claim 프로토콜)

- 지금 계약을 그대로 쓴다: `GET /api/agent-turns/claim`(`app/api/agent-turns/claim/route.ts`, `claimHermesTurn`), 결과 `POST [turnId]/result`, 첨부 `[turnId]/files/[fileId]`. 인바운드 포트 없음. 연결기 토큰은 에이전트에 묶인 `WorkerToken`.
- claim 응답에 Job 정보(`jobId`)를 더한다. 실행기는 무상태이고, 필요한 맥락은 claim 응답으로만 받는다.
- 결과 제출은 지금 사용량을 싣지 않는다(`app/api/agent-turns/[turnId]/result/route.ts` `parseResult` 는 `text`·`error` 만 읽는다). 호스트형 Hermes 는 고객 명의 모델이라 Workdeck 원가가 0 이므로 1단계 원장은 workdeck 실행기만 센다.
- 이후 다른 실행기(예: Muse 류)는 같은 claim API 로 붙인다. 작업별 임시 자격, 결과는 Workdeck 에 저장. 사설망·파일 큐·vault 반환 방식은 기각(결정 기록 "한조 노트 검토 반영").

## 개인 에이전트(MCP OAuth)

- 이미 있는 것: Supabase Auth OAuth, 클라이언트 허용 목록(`MCP_ALLOWED_CLIENT_IDS`), 연동 계정 바인딩(`SpaceAgent.oauthClientId`, `src/lib/mcp/auth.ts` `resolveUserPrincipal`).
- 규칙: 사용자 대리, 작업 생성·조회만, 승인 불가, 정책 검사 동일 적용, 감사에 대리 경로 표기.
- **현행 위험:** 바인딩 안 된 OAuth 사용자는 `actor: user` + `ALL_SCOPES` 이고, `tryAutoExecute` 는 `kind === 'user'` 의 바로 실행을 허용한다(역할 검사는 `approveAndExecute` 가 한다). 그래서 지금도 ADMIN 의 개인 에이전트는 내부 쓰기를 사실상 스스로 승인할 수 있다. "승인 불가" 규칙을 지키려면 이 경로를 막아야 한다(개인 에이전트 단계에서 처리, 미결정 목록).

## 클라우드 감시와 선택형 호스트 수집기(Q12, 별도 트랙)

- Workdeck 클라우드 감시: 규칙 점검은 무비용(Job·턴 정체, 카드·답장 발신함 실패, 크론 실패, 토큰 만료일). 이상이 있을 때만 LLM 요약. Space 별 채널·아침 브리프. 조치는 제안만.
- 선택형 호스트 에이전트: 맥미니·제공 VM·고객 서버 공통으로 상태만 Workdeck 에 보낸다. 맥미니 없는 고객도 같은 제품.
- 이 설계의 Job·원장·카드 상태가 감시의 입력이 된다. 구현 계획은 따로 쓴다.

## 단계 계획(Q10)

| 단계 | 범위                                                                                                                                                                                                                       | 운영 확인                                                                                         |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 1    | 셋으로 나눠 배포: 1a 안전(응답별 사용량 기록, 권한 교집합·도구 호출 재검증, 기준 버전, 정책 검사기) → 1b 작업(Job·원자적 생성/claim/취소, 카드, 취소 버튼, 코디네이터 1명 라우팅) → 1c 과금(토큰 원가 원장, 그림자 → 강제) | 묶음마다: 1a 에밀리 요청자 역할 확인 뒤 역할 상한 켬, 1b 검증 Space 허용 목록, 1c 1주 그림자 대조 |
| 2    | Workdeck 실행기 풀(무상태, Space 별 동시 세션 한도), 병렬 하위 세션, 자동 분해(Q9: 예상 크레딧·하위 세션 수 기준 자동/카드 확인, 실제가 예상 2배 넘으면 멈춤), 연결기 동시 처리                                            | 분해 Job 의 크레딧 예상 대비 실제                                                                 |
| 3    | 에이전트 기억 두 층, BYOK, 워크덱 작업 화면(목록·기억 수정·이력)                                                                                                                                                           | 기억 주입 후 답변 품질·비용                                                                       |

## 현행 AgentTurn 모델에서의 이전

1. 확장만 하는 마이그레이션: `AgentJob` 신규, `AgentTurn.jobId` nullable. 기존 행은 `jobId=null` 로 그대로 동작한다.
2. 기능 플래그가 켜진 Space 에서만 새 턴이 Job 을 갖는다. 꺼진 Space 는 지금 경로 그대로다.
3. Job 없는 턴(`jobId=null`)은 정리 규칙(`queue.ts` `purgeableTurnIds`, 30일)대로 사라진다. 과거 턴을 Job 으로 채워 넣지 않는다.
4. 내장 봇 경로(`routeAgentMessage`)는 1단계에 Job 으로 감싸지 않는다.
5. 2단계 전에 정할 것: 같은 메시지에서 하위 세션 여러 개를 만들려면 `@@unique([spaceId, channelId, messageTs])` 를 Job 쪽으로 옮겨야 한다.

## 위험

- **스레드 직렬 잠금:** `lockThread` 가 스레드 전체를 직렬로 묶어 2단계 병렬 하위 세션과 맞지 않는다. 키를 Job 으로 바꾸면 "같은 스레드의 새 요청은 앞 작업 뒤에" 규칙(게이트웨이 설계 결정 10)을 Job 순서로 다시 정의해야 한다.
- **메시지 unique:** 위 이전 5번.
- **정책 검사 빈틈:** `directWrite` 도구(`slack_post` 포함 세 개)는 검사기를 지나지 않는다.
- **기준 버전 오탐:** `updatedAt` 기준은 무관한 칸이 바뀌어도 "다시 확인 필요"가 된다. 안전한 쪽 오류라 받아들이고, 오탐이 잦은 액션은 의미 있는 칸만으로 버전을 만든다.
- **취소의 한계:** 이미 보낸 모델 호출 하나와 실행 중인 도구 호출 하나는 끝까지 간다. 그 뒤 도구 호출은 `runTool` 재검증(프로세스 안)과 `verifyTurnCredential`(외부 실행기)이 막고, 루프는 다음 응답 뒤 멈추며, 늦게 온 결과는 버린다. 취소와 자격 발급은 같은 스레드 잠금으로 직렬화한다(지금 `queue.ts` `claimTurn` 은 잠금 트랜잭션이 끝난 뒤 `issueTurnCredential` 을 불러 그 사이 취소가 끼어들 수 있으므로 1단계에서 트랜잭션 안으로 옮긴다).
- **크레딧 가격 미정:** 가격표가 없으면 원장은 기록만 한다(차단 안 함). 차단을 켜기 전에 가격·플랜 포함량을 정해야 한다.
- **과금 누락:** 지금 `runAgentLoop` 는 사용량을 지역 변수에 누적해 정상 반환 때만 돌려주므로, 중간 실패 시 이미 낸 비용이 사라진다. 1단계 원장은 응답마다 원장·`UsageEvent` 를 한 트랜잭션으로 기록해 이를 막는다. 남는 위험은 DB 기록 실패와 응답 전 중단된 호출이다.
- **원장 규칙:** 예약은 Job·턴 생성과 한 트랜잭션, 커밋 때 예약에서 사용으로 원자적 이동, 청구 월 = 예약 월, 실제가 예약을 넘으면 다음 호출 전 추가 예약(강제 모드에서 실패하면 중단).
- **개인 에이전트의 사실상 자기 승인:** 위 절.

## 미결정

1. 역할 상한표의 최종 값(1단계 제안값: OWNER·ADMIN 전체, MEMBER 는 `secret:*` 제외).
2. Q3 "전문 에이전트는 기본 직접 호출 안 함"과 지금의 호출어 직접 지정의 관계 — 호출어를 코디네이터 힌트로만 볼지, 직접 호출을 계속 허용할지.
3. 코디네이터가 별도 `SpaceAgent` 행(이름·아이콘·페르소나)을 가질지, Workdeck 봇 자체로 둘지.
4. 크레딧 단위(고객에게 보이는 이름·환산), 플랜별 월 포함량, 모델별 원가 값, 초과 시 동작(차단/추가 구매).
5. 예약 금액 산정 방식(1단계 제안: 실행기·모델별 고정 상한. 2단계: 분해 계획의 예상값).
6. 외부 대상(광고 플랫폼 등) 쓰기의 기준 버전 — 외부 상태 조회값을 버전으로 쓸지, 제외할지.
7. 할인율 상한·수신 대상 수 규칙을 걸 대상 액션(지금은 해당 액션이 없다). 문의 답장은 본문 대신 `bodySha256` 만 파라미터에 있어 금지어 검사를 어떻게 할지.
8. `directWrite` 도구·`slack_post` 를 정책 검사에 넣을지.
9. 개인 에이전트 MCP Job 생성·조회 도구의 출시 단계, 그리고 `kind === 'user'` 바로 실행을 개인 에이전트 경로에서 막는 방식.
10. 호스트형에서 Hermes 상주 에이전트가 만든 Job 과 Workdeck 코디네이터 축소 운영의 전환 기준(heartbeat 끊김 몇 분).
11. VM형의 모델 비용 부담 주체와 브라우저 로그인 인계 방식.
12. Job 단위 하위 세션 수 플랜 한도와 Space 기준 예상 크레딧(Q9 값).
13. 2단계 Job 순서 규칙(같은 스레드의 Job 끼리 직렬로 둘지).
14. 클라우드 감시의 알림 채널 구조(Space 별 채널을 새로 만들지, 기존 승인 채널을 쓸지).
15. 정책 규칙 관리 화면의 출시 단계(1단계는 운영자 스크립트 `scripts/agent/policy-rule.ts`).
16. 작업 자격 바로 실행에 `executeInTx` 를 붙일 다음 내부 액션과 순서(1단계 1a 는 재분류·공고 초안 수정 둘만. 나머지 내부 액션은 그동안 승인 대기).

## 참고(이 문서가 근거로 연 코드)

- `prisma/schema.prisma`: `AgentTurn`, `AgentTurnCredential`, `AgentConversation`, `SpaceAgent`(@@map `SpaceAgentIdentity`), `AgentPendingAction`, `ToolAuditLog`, `UsageEvent`, `WorkspaceAiCredit`, `BillingDeckProduct`, `SpaceSubscription`, `SubscriptionItem`, `SpaceMember`, `FinTransaction.updatedAt`, `HiringPosting.updatedAt`, `Space.approvalLimitKrw`
- `src/lib/agent/turns/{types,queue,gate,inbound,reply,workdeck-executor}.ts`
- `src/lib/agent/identity/{turn-credential,principal}.ts`, `src/lib/auth/roles.ts`
- `src/lib/agent/actions/{create,execute,decision-policy,types,finance,seller-hub,recruiting}.ts`
- `src/lib/agent/tools/run-tool.ts`, `app/api/mcp/[transport]/route.ts`, `src/lib/mcp/auth.ts`
- `src/lib/ai/credit.ts`, `src/lib/agent/llm/usage.ts`
- `app/api/agent-turns/claim/route.ts`, `app/api/agent-turns/[turnId]/result/route.ts`, `worker/src/hermes-connector/index.ts`
- `src/lib/slack/client.ts`, `src/lib/slack/sync-decision.ts`, `app/api/slack/interactive/route.ts`
- `vercel.json`(`/api/cron/agent-gateway-tick` 5분), `.github/workflows/db-security.yml`, `src/lib/__tests__/migration-rls-lint.test.ts`
