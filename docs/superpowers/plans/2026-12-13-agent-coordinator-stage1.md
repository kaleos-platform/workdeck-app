# 에이전트 코디네이터 1단계 — 구현 계획 (2026-12-13, Codex 리뷰 반영판)

설계: `docs/superpowers/specs/2026-12-13-agent-coordinator-design.md`. 결정 원본: kaleos-ax-project `docs/plans/2026-12-12-agent-coordinator-decisions.md` Q10. Codex adversarial review(needs-attention, 8건) 반영 내역은 끝 절에 있다.

## 목표

메신저 게이트웨이의 "Slack 메시지 1건 = AgentTurn 1건" 위에 다음을 얹는다.

1. Job 객체가 기존 AgentTurn 을 감싼다.
2. Slack 작업 카드를 같은 메시지 갱신으로 보여 준다(취소 버튼 포함).
3. 쓰기는 제안 + 기준 버전 확인으로 반영한다.
4. 하위 세션 권한 = 요청자 역할 상한 ∩ 에이전트 scope. 도구를 부를 때마다 다시 확인한다.
5. 토큰 원가 기준 크레딧 원장으로 Job 단위 예약→확정한다. 기존 한도는 그대로 둔다.
6. 규칙 기반 정책 검사기를 둔다.

코디네이터는 전문 에이전트 1명에게 라우팅만 한다.

## 불변식(구현·테스트가 지켜야 할 것)

- **I1 취소:** Job 이 CANCELED 가 된 뒤에는 그 Job 의 어떤 턴도 도구를 실행하거나 바로 실행을 열지 못한다. 진행 중이던 도구 호출 하나는 끝까지 갈 수 있다.
- **I2 권한:** 턴의 모든 도구 호출(MCP·프로세스 안 공통)은 호출 시점의 요청자 역할·에이전트 상태·턴 상태로 계산한 scope 로 검사한다.
- **I3 과금:** 받은 모델 응답마다 사용량이 정확히 한 번 원장과 `UsageEvent` 에 남는다. 루프가 실패·취소돼도 마찬가지다.
- **I4 예약:** Job 의 `used + reservedRemaining` 은 언제나 그 Job 이 그 달(예약 월) 칸에서 차지하는 양과 같다. 종료된 Job 의 남은 예약은 0 이다.
- **I5 중간 상태:** Job 이 있으면 예약과 턴이 함께 있고(같은 트랜잭션에서 생성), 비종료 Job 은 기한 안에 종료된다.
- **I6 카드:** 카드는 결국 DB 의 최신 상태로 수렴한다. 오래된 갱신이 늦게 도착해도 다음 tick 이 최신 상태로 다시 덮는다. 대상이 아무리 많아도 모든 카드가 순환하며 검사된다.
- **I7 진행 중 호출:** 보냈지만 결과가 정해지지 않은 모델 호출이 있는 동안 그 Job 의 예약은 정산(반환)되지 않는다.

## 잠금 순서 규약(Codex 2차 1)

모든 트랜잭션은 아래 순서로만 잠근다. 앞 단계가 필요 없으면 건너뛸 수 있지만 거꾸로 가지 않는다.

```
0. 스레드 advisory lock(`queue.ts` `lockThread`)          — claim·cancel·reapExpired
1. AgentJob 행(FOR UPDATE)
2. AgentTurn 행(FOR UPDATE 또는 조건부 UPDATE)
3. AgentTurnCredential 행
4. SpaceAgentIdentity → AgentToken → SpaceMember(기존 autoGate 순서 그대로)
5. WorkspaceAiCredit 행(크레딧 칸)
6. 도메인 행(FinTransaction·HiringPosting·FinClassRule 등, 작업 자격 바로 실행의 executeInTx 안)
```

- 잠글 대상 id 는 잠그기 전에 잠금 없이 읽는다(`AgentTurn.jobId`, `AgentTurnCredential.turnId` 는 생성 뒤 바뀌지 않는다).
- 경로별 순서:
  - `claimTurn`: 0 → 1 → 2 → 3(발급)
  - `cancelJob`: 0 → 1 → 2 → 3(폐기)
  - `finishTurn`·`expireOne`: 1 → 2 → 3. 지금은 2 → 3 이고, Job 갱신을 2 뒤에 하면 1 이 2 뒤로 가므로 jobId 를 먼저 읽어 1 을 앞에 둔다.
  - `autoGate`(작업 자격): 1 → 2 → 3 → 4. 지금은 4(에이전트) → 3 이다. 작업 자격 경로만 1·2·3 을 앞으로 옮긴다. AgentToken 경로는 지금 순서(에이전트 → 토큰 → 구성원)를 유지하는데, 1~3 을 잡지 않아 충돌하지 않는다.
  - `commitResponse`·`beginCall`·`endCall`·`settleJob`: 1 → 5
  - `createJobWithTurn`: 1(새 행) → 5(예약) → 2(새 행)
- **재시도 규약:** 위 트랜잭션은 `src/lib/concurrency.ts` 에 새로 둘 `withTxRetry(fn, { attempts: 3 })` 로 감싼다.
  - 재시도 대상: Prisma `P2034`(쓰기 충돌·교착. 선례 `src/lib/billing/subscription-admin.ts`), raw 쿼리 오류 `P2010` 중 `meta.code` 가 `40P01`(교착)·`40001`(직렬화 실패)인 경우.
  - 대기: 20~100ms 무작위.
  - 모든 단계가 멱등(조건부 전이·멱등 키)이라 다시 실행해도 안전하다. 3회 실패하면 예외를 그대로 올리고, tick 이 이어받는다.

## 범위 밖(2·3단계)

- 병렬 하위 세션, 자동 분해, 실행기 풀, Space 별 동시 세션 한도, Hermes 연결기 동시 처리, 실제/예상 2배 정지(2단계).
- 에이전트 기억, BYOK, 워크덱 작업 화면, 정책 규칙 관리 화면(3단계).
- MCP 로 Job 생성·조회(개인 에이전트), 내장 봇 경로의 Job 화, LLM 코디네이터·LLM 정책 검사, 클라우드 감시.
- 할인율 상한·수신 대상 수 규칙(걸 대상 액션이 아직 없다. 설계 미결정 7).

## 현행 기준점(이 계획이 연 코드)

- 큐: `src/lib/agent/turns/queue.ts`
  - `createTurn`(전역 `prisma`, P2002 면 기존 행 재조회)
  - `claimTurn`: `lockThread` 트랜잭션 안에서 QUEUED→RUNNING 하고, **트랜잭션이 끝난 뒤** `issueTurnCredential` 을 부른다. 실패하면 `finishTurn` 으로 닫는다.
  - `finishTurn`(트랜잭션에서 DONE/FAILED + `revokeTurnCredential(tx)`), `expireOne`, `reapExpired`, `claimHermesTurn`, `purgeableTurnIds`
- 자격: `src/lib/agent/identity/turn-credential.ts`
  - `issueTurnCredential`: 전역 `prisma.agentTurnCredential.create` 를 쓰고 tx 인자가 없다.
  - `turnPrincipalOf` → `turnScopes(agent.scopes, untrusted)`
  - `verifyTurnCredential`: MCP 경로에서 호출마다 턴 RUNNING·에이전트 ACTIVE 를 본다.
- 실행: `src/lib/agent/turns/workdeck-executor.ts`
  - `runWorkdeckTurn`: `turnPrincipalOf` 로 principal 을 한 번 만든다 → `checkAndIncrementUsage` → `runAgentLoop` → 정상 반환 때만 `recordTokens`. 루프 예외는 `{ok:false}` 로 바뀌고 사용량은 기록되지 않는다.
  - `runAndFinishTurn`
- 루프: `src/lib/agent/llm/agent-loop.ts` `runAgentLoop`: 최대 8회 `client.messages.create` 를 부르고, `inputTokens`·`outputTokens` 를 지역 변수에 누적한다. 정상 반환 때만 돌려주고, 도구는 `runTool(def, args.ctx, ...)` 로 부른다.
- 도구 관문: `src/lib/agent/tools/run-tool.ts`
  - `runTool`: `ctx.scopes` 와 `ctx.untrustedContext`·`directWrite` 만 본다.
  - `buildToolContext`: `principal.turn` 에서 workId·요청자만 옮기고, 턴 id 는 옮기지 않는다.
  - 문맥 타입: `src/lib/agent/tools/types.ts` `McpToolContext`
- directWrite 도구: `src/lib/agent/tools/slack-tools.ts`(`slack_post`), `sales-content-tools.ts`, `feedback-tools.ts`.
- 제안: `src/lib/agent/actions/create.ts` `createPendingAction`·`tryAutoExecute`
- 실행: `src/lib/agent/actions/execute.ts` `approveAndExecute`
  - `autoGate` 트랜잭션은 에이전트·자격(`AgentTurnCredential` `revokedAt`·`expiresAt`)·결정자 행을 `FOR UPDATE` 로 잠근다. 턴·Job 상태는 보지 않는다.
  - `fail()` 이 있고, `expirePendingActions` 는 조건부 updateMany 만 한다.
- 재분류: `src/lib/agent/actions/finance.ts` `reclassify.execute`(findFirst → `learnRule` → `finTransaction.update`, 트랜잭션 없음), `src/lib/finance/classify.ts` `learnRule`(자체 `prisma.$transaction` 으로 `finClassRule` upsert. 호출처 셋: finance.ts, `app/api/finance/staging/[id]/route.ts`, `app/api/finance/transactions/[id]/route.ts`).
- 기준 버전 선례: `src/lib/agent/actions/seller-hub.ts` `stockAdjust`(`expectedUpdatedAt`, execute 트랜잭션 안 재확인).
- 크레딧: `src/lib/ai/credit.ts` `reserveTextCredit`·`commitTextCredit`·`refundTextCredit`(조건부 UPDATE), `currentYearMonth`(UTC). 일일 한도는 `src/lib/agent/llm/usage.ts` `checkAndIncrementUsage`·`recordTokens`.
- Slack
  - `src/lib/agent/turns/reply.ts`: `deliverReply`(점유 조건 `replyStatus`+`replyLeaseUntil`, `LEASE_MS` 60초), `findPostedReply`, `classifyPostError`
  - `src/lib/slack/client.ts` `chatUpdate`
  - `src/lib/slack/sync-decision.ts` `syncSlackDecision`: `slackMessageTs` 가 없으면 바로 반환하고, 실패는 삼킨다.
  - `app/api/slack/interactive/route.ts`
- 크론: `vercel.json` `/api/cron/agent-gateway-tick`(5분), `app/api/cron/agent-gateway-tick/route.ts`.
- 마이그레이션 규칙
  - CLAUDE.md: `npx prisma migrate dev --name <작업명>`, 운영 DB 직접 SQL 금지.
  - `src/lib/__tests__/migration-rls-lint.test.ts`: 새 테이블마다 `ENABLE ROW LEVEL SECURITY`, GRANT 금지.
  - CI `.github/workflows/db-security.yml`
- 테스트: `*.test.ts` 는 `npx jest`, `*.e2e.test.ts` 는 `npx jest -c jest.config.e2e.ts`(dev DB 필요).

## 1단계를 셋으로 나눈다(리뷰 뒤 범위 증가)

| 묶음    | Task                                                                      | 성격                                  | 배포 조건                                |
| ------- | ------------------------------------------------------------------------- | ------------------------------------- | ---------------------------------------- |
| 1a 안전 | 0 응답별 사용량 기록, 1 권한·도구 호출 재검증, 2 기준 버전, 3 정책 검사기 | Job 없이도 쓸모 있는 보안·정확성 강화 | 독립 배포. 메신저 게이트웨이 전체에 적용 |
| 1b 작업 | 4 Job·원자적 생성/claim/취소, 5 수신 연결, 6 카드, 7 취소 버튼            | 사용자에게 보이는 기능                | 1a 뒤. Space 허용 목록으로 켬            |
| 1c 과금 | 8 크레딧 원장                                                             | 돈                                    | 1b 운영 확인 뒤. 그림자 → 강제           |

각 묶음은 따로 develop PR 이 되고, 묶음마다 Codex 리뷰와 운영 확인을 거친다(Task 9).

## 기능 플래그

플래그는 env `=== '1'` 방식이다(선례 `src/lib/worker-auth.ts` `WORKER_LEGACY_KEY_ENABLED`).

| 플래그                                                   | 기본 | 켜면                                                                         |
| -------------------------------------------------------- | ---- | ---------------------------------------------------------------------------- |
| `AGENT_ROLE_CEILING`                                     | 꺼짐 | Task 1 역할 상한(도구 호출 재검증의 역할 교차, 바로 실행 요청자 역할 확인)   |
| `AGENT_JOBS_ENABLED` + `AGENT_JOBS_SPACE_IDS`(쉼표 목록) | 꺼짐 | 목록 Space 의 새 메신저 턴이 Job 을 갖는다                                   |
| `AGENT_CREDIT_ENFORCE`                                   | 꺼짐 | 예약·추가 예약 실패 시 막는다. 꺼져 있으면 기록만(그림자 모드)               |
| `AGENT_POLICY_DISABLED`                                  | 꺼짐 | 정책 검사 비상 정지. 평소에는 규칙 행이 없으면 검사기가 아무것도 하지 않는다 |

- **플래그는 "새 Job 생성"만 막는다.** 이미 생긴 Job 의 상태 동기화·카드·취소·정산·복구는 `jobId` 존재로 분기한다. 그래서 플래그를 꺼도 진행 중 Job 이 고아가 되지 않는다(Codex 5).
- 턴 상태·Job 취소 재검증(Task 1 의 비역할 부분)은 플래그 없이 항상 돈다(fail closed).
- 기준 버전(Task 2)은 플래그가 없다. `baseVersion` 이 null 인 기존 제안은 확인을 건너뛴다.

## 작업 순서

```
[1a] Task 0 응답별 사용량 -+
     Task 1 권한·재검증 ---+
     Task 2 기준 버전 -----+--> Task 9-1 (1a 운영 확인)
     Task 3 정책 검사기 ---+
[1b] Task 4 Job·원자화 --> Task 5 수신 연결 --> Task 6 카드 --> Task 7 취소 버튼 --> Task 9-2
[1c] Task 8 크레딧 원장(Task 0 의 기록 함수와 Task 4 의 생성 트랜잭션 위에) --> Task 9-3
```

- 1a 의 네 Task 는 서로 독립이다. 마이그레이션은 하나씩 만들고 이름 시각이 겹치지 않게 한다.
- Task 4 는 Task 1 의 `McpToolContext.turnId` 재검증 위에서 Job 취소 검사를 더한다(1a 먼저).
- 각 Task 는 sonnet 서브에이전트 하나 분량이다. TDD: 실패 테스트 → 구현 → 통과 → `npm run typecheck`·`npx eslint <바꾼 파일>`(prettier 는 바꾼 파일만).

---

## Task 0. 응답별 사용량 기록(모든 LLM 루프) [1a] (Codex 2차 3)

**왜:** `src/lib/agent/llm/agent-loop.ts` `runAgentLoop` 은 응답마다 받은 사용량을 지역 변수에 누적하고, 정상 반환 때만 돌려준다. 호출자 두 곳(`src/lib/agent/turns/workdeck-executor.ts` `runWorkdeckTurn`, `src/lib/agent/router.ts` 내장 봇)은 그 뒤에야 `recordTokens` 를 부른다. 그래서 중간에 실패하면 이미 낸 비용이 기록되지 않는다. 이 문제는 Job 과 상관없이 지금도 있으므로, Job·원장보다 먼저 고친다.

**변경**

1. 마이그레이션 `npx prisma migrate dev --name usage_event_idempotency`: `UsageEvent.idempotencyKey TEXT NULL UNIQUE`(확장만, 기존 테이블이라 RLS 문 없음).
2. `runAgentLoop`: 선택 인자 `onUsage?: (u: { index, inputTokens, outputTokens, model }) => Promise<'continue' | 'stop'>`.
   - `messages.create` 응답을 받을 때마다, 도구 실행 전에 부른다. 'stop' 이면 도구를 실행하지 않고 "작업이 끝났거나 크레딧이 부족해 멈췄습니다"를 반환한다.
   - 기존 누적 반환값은 그대로 둔다.
3. `src/lib/agent/llm/usage.ts` `recordResponseUsage(tx?, { spaceId, idempotencyKey, model, actor, requesterUserId, workId, inputTokens, outputTokens })`(신규)
   - 한 트랜잭션에서 `UsageEvent` 를 키와 함께 **먼저** INSERT 하고, 이어서 `agentLlmUsage` 일일 토큰을 증가시킨다.
   - 같은 키가 P2002 면 아무것도 하지 않는다.
   - Task 8 이 같은 tx 안에 원장 처리를 덧붙일 수 있게 tx 를 받는다.
4. 두 호출자가 모두 `onUsage` 로 `recordResponseUsage` 를 부르고, 끝의 `recordTokens` 호출은 지운다.
   - 키: 턴은 `turn:<turnId>:resp:<i>`, 내장 봇은 `work:<workId>:resp:<i>`(`systemToolContext` 의 workId).
   - 턴 콜백은 기록 뒤 턴이 RUNNING 이 아니면 'stop' 을 돌려준다(취소·기한 대응).
   - `recordTokens` 는 다른 호출자가 없으면 지운다.
5. 배포 경계: 한 루프는 한 프로세스 안에서 처음부터 끝까지 돈다. 그래서 옛 인스턴스는 끝에 한 번, 새 인스턴스는 응답마다 기록하고, 한 턴이 두 방식으로 이중 기록되지 않는다.

**테스트(먼저)**

- `src/lib/agent/llm/__tests__/agent-loop.test.ts`(신규, Anthropic 클라이언트 mock)
  - `onUsage` 가 응답마다 불린다.
  - 'stop' 이면 도구를 실행하지 않는다.
  - 인자가 없으면 동작이 같다.
  - 두 번째 호출이 throw 해도 첫 응답의 `onUsage` 는 이미 불렸다.
- `src/lib/agent/llm/__tests__/usage.e2e.test.ts`(신규): 같은 키 두 번 → `UsageEvent` 1행, 일일 토큰 1회 증가.
- `src/lib/agent/turns/__tests__/workdeck-executor.test.ts`: 응답 2개 뒤 루프 예외 → `recordResponseUsage` 2회, 결과는 실패. 턴이 FAILED 로 바뀌면 'stop'.
- `src/lib/agent/__tests__/`(router 테스트가 있으면 그 파일, 없으면 `router-usage.test.ts` 신규): 내장 봇도 응답별로 기록한다.

**검증**

```
npx jest src/lib/agent/llm src/lib/agent/turns src/lib/agent/__tests__
npx jest -c jest.config.e2e.ts src/lib/agent/llm
```

**롤백:** 코드 되돌리기. 칼럼은 nullable 이라 남긴다.

---

## Task 1. 하위 세션 권한 교집합 + 도구 호출마다 재검증 [1a]

**왜**

- 지금 작업 principal 은 에이전트 scope 와 신뢰 판정만 본다(`turnPrincipalOf`).
- 바로 실행은 쓰기 권한을 준 관리자(`writeGrants[scope].userId`)를 결정자로 잡는다. 그래서 MEMBER 요청자가 ADMIN 승인이 필요한 내부 쓰기를 바로 실행시킬 수 있다.
- 프로세스 안 실행기는 principal 을 한 번 만들어 루프 내내 쓴다. 그래서 실행 중 강등·제거·취소 뒤에도 읽기와 `directWrite` 도구가 계속 돈다(Codex 2).

**변경**

1. `src/lib/agent/identity/principal.ts`: `ROLE_SCOPE_CEILING: Record<Role, readonly Scope[]>` 와 `roleCeiling(role)`. 제안값: OWNER·ADMIN = `ALL_SCOPES`, MEMBER = `secret:*` 를 뺀 전부(설계 미결정 1).
2. `src/lib/agent/identity/turn-credential.ts`
   - `turnScopesFor({ agentScopes, untrusted, requesterRole })` 하나로 교집합을 계산한다. 플래그가 꺼져 있으면 역할 교차를 하지 않는다. role 이 null 이면 빈 배열이다.
   - `turnPrincipalOf` 와 `verifyTurnCredential` 이 이 함수를 쓴다. `verifyTurnCredential` 은 요청자 `SpaceMember` 를 읽고, 구성원이 아니면 null 이다(fail closed).
3. `src/lib/agent/tools/types.ts` `McpToolContext` 에 `turnId?: string`. `src/lib/agent/tools/run-tool.ts` `buildToolContext` 가 `principal.turn.id` 를 옮긴다.
4. `src/lib/agent/tools/run-tool.ts` `runTool`: `ctx.turnId` 가 있으면 scope 검사 **앞에서** `revalidateTurnScopes(ctx)`(신규, `turn-credential.ts`)를 부른다.
   - 쿼리 한 번으로 읽는다: 턴 status·deadlineAt·agentId·untrustedContext, 에이전트 status·scopes, 요청자 역할. Task 4 에서 Job status 를 더한다.
   - 턴이 RUNNING 이 아니거나 기한이 지났거나, 에이전트가 ACTIVE 가 아니거나, 요청자가 구성원이 아니면 거부한다(`ToolUserError('작업이 끝났거나 권한이 바뀌어 도구를 실행할 수 없습니다')`). 감사는 기존 거부 경로와 같이 `outcome:'denied'` 다.
   - 통과하면 `ctx = { ...ctx, scopes: turnScopesFor(...) }` 로 바꿔 끼운 뒤 기존 scope 검사·`directWrite` 검사를 한다. 이렇게 하면 MCP·프로세스 안 실행기가 같은 관문을 지난다.
5. `src/lib/agent/turns/workdeck-executor.ts` `runWorkdeckTurn`: 시작 principal 도 역할을 반영해 만든다(모델에 보이는 도구 목록 `buildAnthropicTools` 를 줄이기 위해서다. 강제는 4번이 한다).
6. `src/lib/agent/actions/execute.ts` `approveAndExecute`
   - `pre` select 에 `requesterUserId` 를 더한다.
   - `autoGate.tokenId` 가 `turn:` 이면 잠금 순서 규약대로 처리한다.
     - 자격의 `turnId`(Task 4 뒤에는 턴의 `jobId` 도)를 잠금 없이 먼저 읽는다.
     - 게이트 트랜잭션에서 (Job →) 턴 → 자격 → 에이전트 → 구성원 순으로 잠근다.
     - 턴 status=RUNNING 을 본다. Task 4 뒤에는 Job status≠CANCELED 도 본다.
     - 트랜잭션은 `withTxRetry` 로 감싼다.
   - 플래그가 켜져 있으면 요청자 `SpaceMember` 도 잠그고 `hasRole(requesterRole, requiredRole)` 을 확인한다.
   - 하나라도 아니면 `open=false`(PENDING 유지).
7. **게이트와 실제 쓰기를 한 트랜잭션에(Codex 3차 1)**
   - 문제: 지금 `approveAndExecute` 는 게이트 트랜잭션(APPROVED 전이)을 끝낸 뒤 감사 행을 만들고, 트랜잭션 밖에서 `def.execute(ctx, parsed)` 를 부른다. 그래서 게이트를 통과한 직후 취소·강등·자격 폐기가 끝나도 쓰기가 실행된다.
   - 1a 결정: 범위를 줄이는 안을 택한다. **작업 자격(`turn:`)의 바로 실행은 "트랜잭션 실행"을 선언한 내부 액션에만 허용한다.**
     - `src/lib/agent/actions/types.ts` `ActionDefinition` 에 `executeInTx?: (tx, ctx, params) => Promise<unknown>` 를 더한다.
     - 작업 자격 autoGate 이고 `def.executeInTx` 가 있으면, 게이트 트랜잭션 안에서 잠금(Job → 턴 → 자격 → 에이전트 → 구성원)·검증·APPROVED 전이·`executeInTx`·EXECUTED 기록을 모두 끝낸다. 도메인 행 잠금은 잠금 순서 6단계(맨 뒤)다.
     - 감사 행은 지금처럼 실행 전에 만든다(`startToolAudit`, 별도 커넥션). 트랜잭션이 롤백되면 `finishToolAudit` 을 error 로 기록한다.
     - 롤백 뒤 제안 정리(Codex 4차): `executeInTx` 오류로 게이트 트랜잭션이 롤백되면 APPROVED 전이도 함께 사라져 행이 PENDING 으로 남는다. 롤백 직후 별도 조건부 갱신 `updateMany({ where: { id, status: 'PENDING' }, data: { status: 'FAILED', error } })` 로 닫는다. 오류가 `StaleBaseVersionError` 이면 같은 갱신에서 `idempotencyKey: null` 로 멱등 키를 풀어 재제안을 허용한다. 이 정리 갱신이 실패하면 로그만 남기고, `agent-actions-expire` 크론이 만료로 닫는다(최대 72시간 PENDING, 재제안은 그때까지 막힘을 릴리스 노트에 적는다).
     - 테스트(실제 DB): 작업 자격 바로 실행 중 기준 버전 불일치 → 제안 FAILED·멱등 키 null → 같은 파라미터 재제안이 새 PENDING 으로 생성된다. 일반 오류(stale 아님)는 FAILED 이고 멱등 키는 유지된다.
     - 작업 자격 autoGate 인데 `executeInTx` 가 없으면 `open=false` 로 둬 승인 대기로 보낸다.
     - 1a 의 `executeInTx` 액션은 Task 2 에서 트랜잭션으로 바꾸는 둘이다: `finance.transaction.reclassify`(`learn:false` 일 때만 내부), `recruiting.posting.update_draft`.
   - 영향(릴리스 노트): 작업 자격에서 지금 바로 실행되던 다른 내부 액션은 1a 뒤 승인 대기로 바뀐다. `seller-hub.reorder.plan.create`, `seller-hub.keywords.update`, `recruiting.posting.create_draft`, `sales-content.setup.apply`, `coupang-ads.analysis.trigger` 다(`external` 이 없거나 false 인 액션, `src/lib/agent/actions/*.ts`). 이후 액션별로 `executeInTx` 를 붙여 되돌린다(후속, 미결정 16).
   - 장기 토큰(`AgentToken`)·연동 계정·구성원 본인 세션의 바로 실행은 지금 경로 그대로 둔다. 이 경로에는 Job 취소가 없다.
   - **외부 쓰기:** 작업 자격에서는 바로 실행되지 않는다(`approveAndExecute` 가 `autoGate && isExternalAction` 이면 BLOCKED). 사람이 승인해 실행한다. 그래서 EXECUTING 상태는 1단계에 만들지 않는다.
   - **취소의 뜻:** Job 취소는 사람이 이미 승인해 APPROVED·실행 중이거나 끝난 외부 쓰기를 되돌리거나 멈추지 않는다. 카드는 그 액션을 "결과 확인"(승인 화면 링크)으로 보여 준다. 아직 PENDING 인 제안은 승인 대기로 남아 사람이 판단한다.

**테스트(먼저)**

- `src/lib/agent/identity/__tests__/principal.test.ts`: `roleCeiling`.
- `src/lib/agent/identity/__tests__/turn-credential.test.ts`
  - `turnScopesFor` 조합.
  - 구성원 아님 → null.
  - 플래그 꺼짐 → 역할 교차 없음.
- `src/lib/agent/tools/__tests__/run-tool-turn-revalidate.e2e.test.ts`(신규)
  - 같은 ctx 로 첫 호출은 통과한다.
  - 요청자를 MEMBER 로 강등하면 `secret:read` 도구가 거부된다(플래그 켬).
  - 구성원에서 제거하면 읽기 도구가 거부된다.
  - 턴을 FAILED 로 바꾸면 `slack_post`(directWrite)가 거부된다.
  - 감사 행은 `denied` 다.
- `src/lib/agent/actions/__tests__/execute-auto-gate.test.ts`
  - 작업 자격 + MEMBER 요청자 + ADMIN 필요 액션 → BLOCKED.
  - ADMIN 요청자 → 실행.
  - 턴이 RUNNING 이 아니면 BLOCKED.
- `src/lib/agent/actions/__tests__/untrusted-turn.e2e.test.ts` 회귀.
- `src/lib/agent/actions/__tests__/execute-auto-gate-tx.e2e.test.ts`(신규, Codex 3차 1, 실제 DB)
  - 작업 자격으로 `finance.transaction.reclassify`(`learn:false`)를 바로 실행한다.
  - 테스트 훅이 게이트 트랜잭션 안 APPROVED 전이 직후·`executeInTx` 직전에 멈춘다.
  - 그 사이 다른 커넥션에서 턴을 FAILED 로 바꾸고 자격을 폐기하는 트랜잭션(1b 뒤에는 `cancelJob`)을 시작하면, 잠금을 기다린다.
  - 훅을 풀면 결과는 둘 중 하나의 직렬 순서다: 쓰기 실행이 커밋된 뒤 취소가 성공하거나, (순서를 바꾼 회차에서) 취소가 먼저면 게이트가 열리지 않고 PENDING·거래 그대로.
  - 게이트 통과 뒤 취소가 끝났는데 쓰기가 실행되는 순서는 나오지 않는다.
  - `executeInTx` 가 없는 내부 액션(`seller-hub.keywords.update`)을 작업 자격으로 제안하면 PENDING 이다.

**마이그레이션:** 없음.

**검증**

```
npx jest src/lib/agent/identity src/lib/agent/tools src/lib/agent/actions/__tests__/execute-auto-gate.test.ts src/lib/agent/turns
npx jest -c jest.config.e2e.ts src/lib/agent/tools/__tests__/run-tool-turn-revalidate.e2e.test.ts src/lib/agent/actions/__tests__/untrusted-turn.e2e.test.ts
```

**롤백:** `AGENT_ROLE_CEILING` 을 끄면 역할 교차가 멈춘다. 턴 상태 재검증은 남긴다. 되돌려야 하면 코드 되돌리기다.

**운영 주의:** 켜기 전에 메신저 에이전트를 쓰는 요청자의 역할을 확인한다(에밀리 허용 구성원 포함, Task 9). 도구 호출마다 DB 왕복이 하나 늘어난다(인덱스 조회, 턴당 도구 호출 수십 회 이하).

---

## Task 2. 쓰기 = 제안 + 기준 버전 확인 [1a]

**대상 액션(최소 2개)**

- `finance.transaction.reclassify`: `learn:false` 면 바로 실행되는 내부 쓰기다. 대상은 거래 한 행이다.
- `recruiting.posting.update_draft`: 내부 쓰기다. 대상은 공고 한 행(`HiringPosting.updatedAt`)이다.

**왜 이 둘인가**

- 둘 다 쓰기 권한이 있으면 승인 없이 바로 실행될 수 있어 덮어쓰기가 실제로 난다.
- 한 행이라 버전 정의가 분명하다.
- `seller-hub.stock.adjust` 는 이미 같은 확인을 한다(선례, 변경 없음).
- `seller-hub.keywords.update` 는 실행 때 현재 값에 add/remove 를 다시 적용하는 병합 방식이다.
- 외부 대상은 미결정 6.

**변경**

1. 마이그레이션 `npx prisma migrate dev --name agent_action_base_version`: `AgentPendingAction.baseVersion TEXT NULL`(기존 테이블이라 RLS 문 없음).
2. `src/lib/agent/actions/types.ts`
   - `ActionDefinition.captureBaseVersion?: (ctx, params) => Promise<string | null>`
   - `ActionExecContext.baseVersion?: string | null`
3. `src/lib/agent/actions/create.ts` `createPendingAction`: `snapshot` 뒤에 `captureBaseVersion` 을 부른다. 실패하면 생성을 거부하고, 결과를 `baseVersion` 에 저장한다.
4. `src/lib/agent/tools/errors.ts`: `StaleBaseVersionError`("다시 확인 필요: 제안 이후 대상이 바뀌었습니다. 현재 상태를 보고 다시 제안해 주세요").
5. `src/lib/agent/actions/execute.ts`
   - 게이트 뒤 select 에 `baseVersion` 을 더하고 `ctx.baseVersion` 에 싣는다.
   - `def.execute` 가 `StaleBaseVersionError` 를 던지면 `fail()` 과 같은 갱신에서 `idempotencyKey: null` 도 쓴다. 반영된 것이 없으므로 다시 제안할 수 있다.
6. `src/lib/finance/classify.ts` `learnRule`: 마지막 선택 인자 `tx?: Prisma.TransactionClient` 를 더한다.
   - tx 가 오면 자체 `$transaction` 없이 그 tx 로 `finCategory` 조회·`finClassRule` upsert 를 한다.
   - 없으면 지금 그대로다. 다른 호출처 둘(`app/api/finance/staging/[id]/route.ts`, `app/api/finance/transactions/[id]/route.ts`)은 바뀌지 않는다.
7. `src/lib/agent/actions/finance.ts` `reclassify`(Codex 6)
   - 버전 = `{categoryId, classStatus, isTransfer, matchedRuleId}` JSON. 실행이 쓰거나 판단에 쓰는 칸 전부다. `updatedAt` 은 무관한 갱신에도 바뀌어 쓰지 않는다.
   - 본문을 `executeInTx(tx, ctx, params)` 로 두고, `execute` 는 `prisma.$transaction(tx => executeInTx(tx, ...))` 로 감싼다. 사람 승인 경로는 `execute`, 작업 자격 바로 실행은 게이트 트랜잭션 안에서 `executeInTx` 를 쓴다(Task 1-7).
     - ① `SELECT ... FROM "FinTransaction" WHERE id=$1 AND "spaceId"=$2 FOR UPDATE` 로 행을 잠그고 4칸을 읽는다.
     - ② `ctx.baseVersion` 이 있고 다르면 `StaleBaseVersionError`.
     - ③ `learn!==false` 면 `learnRule(..., tx)`.
     - ④ `tx.finTransaction.update` 로 categoryId·classStatus·isTransfer·matchedRuleId 를 한 번에 쓴다.
   - 학습 실패면 트랜잭션 전체가 롤백되어 거래도 그대로다. 잠금 중에는 다른 재분류가 끼어들 수 없다.
   - `baseVersion` 이 null 인 기존 제안은 ②만 건너뛴다.
8. `src/lib/agent/actions/recruiting.ts` `updateDraft`
   - 버전 = `updatedAt.toISOString()`.
   - 기존 `hiringPosting.updateMany` where 에 `updatedAt` 을 더한다. 같은 트랜잭션 안 첫 문장이라 원자적이다.
   - 기존 트랜잭션 본문을 `executeInTx` 로 꺼낸다(재분류와 같은 방식).
   - count≠1 이면 발행 여부를 읽어 기존 문구 또는 Stale.

**테스트(먼저)**

- `src/lib/agent/actions/__tests__/finance-actions.e2e.test.ts`(실제 DB)
  - 제안 뒤 분류 변경 → FAILED·Stale, 규칙이 생기지 않는다, 다시 제안할 수 있다.
  - `matchedRuleId`·`isTransfer` 만 바뀐 경우도 Stale.
  - `learnRule` 이 throw 하도록 만든 경우(존재하지 않는 categoryId 를 tx 안에서 삭제하는 등) 거래가 바뀌지 않는다.
  - 두 실행을 `Promise.all` 로 동시에 돌리면 하나만 성공하고 나머지는 Stale. 최종 `matchedRuleId` 는 성공한 쪽 규칙이다.
  - 변경이 없으면 실행된다.
- `src/lib/finance/__tests__/classify.test.ts`에 tx 인자 경로를 더하고, 기존 경로 회귀를 확인한다.
- `src/lib/agent/actions/__tests__/recruiting-actions.test.ts`: `updatedAt` 불일치 → Stale, 발행됨 → 기존 문구.
- `src/lib/agent/actions/__tests__/create-auto-execute.test.ts`: 바로 실행 경로에서도 Stale 이면 FAILED 응답.
- `src/lib/agent/actions/__tests__/stock-adjust-action.e2e.test.ts` 회귀.

**검증**

```
npx jest src/lib/agent/actions src/lib/finance src/lib/__tests__/migration-rls-lint.test.ts
npx jest -c jest.config.e2e.ts src/lib/agent/actions/__tests__/finance-actions.e2e.test.ts
```

**롤백:** 코드 되돌리기. 칼럼은 nullable 이라 남긴다.

---

## Task 3. 규칙 기반 정책 검사기 [1a]

**변경**

1. 마이그레이션 `npx prisma migrate dev --name agent_policy_rule`: `AgentPolicyRule`.
   - 칼럼: `id`, `spaceId`(Space Cascade), `kind TEXT`, `params JSONB`, `effect TEXT`(`reject`|`require_approval`, 기본 `reject`), `enabled BOOLEAN DEFAULT true`, `createdById`, 시각들.
   - `@@index([spaceId, enabled])`.
   - `ENABLE ROW LEVEL SECURITY`, GRANT 없음.
2. `src/lib/agent/policy/check.ts`(신규, 파일 하나)
   - `evaluatePolicy(rules, input, now)` 는 순수 함수다. `input = { actionType, spendKrw: number|null|undefined, params }`.
   - 반환은 `reject|require_approval|pass` 와 사유다.
   - `checkPolicy(spaceId, def, params)` 는 규칙을 읽어 평가한다. `AGENT_POLICY_DISABLED==='1'` 이거나 규칙이 없으면 pass.
3. 1단계 규칙 종류(지금 걸릴 대상이 있는 것만)
   - `amount_max_krw` `{ maxKrw }`: `def.spendKrw(params)`(메타 광고 예산 액션, `src/lib/agent/actions/meta-ads.ts`)가 초과면 위반. 해석 불가(`spendKrwOf` 가 undefined)도 위반이다.
   - `ads_quiet_hours` `{ startHour: 21, endHour: 8, actionTypePrefixes: string[] }`: actionType 접두어가 맞고 KST 시각이 구간 안이면 위반.
     - 등록 스크립트 기본 접두어: `meta-ads.`(`` `meta-ads.${name}` ``), `google-marketing.`, `coupang-ads.execution.`
     - deckKey 로 고르지 않는다. `coupang-ads.analysis.trigger` 는 광고 변경이 아니다.
   - `banned_words` `{ words: string[] }`: params 안 모든 문자열 값(깊이 탐색, 대소문자 무시). 판매 콘텐츠 발행(`postPublishParams` 의 title·body·tags)이 주 대상이다. 문의 답장은 `bodySha256` 만 있어 걸리지 않는다(미결정 7).
   - 저장 때 zod 로 검증하고, 모르는 kind 는 거부한다.
4. `src/lib/agent/actions/create.ts` `createPendingAction`
   - `validateCreate` 뒤·INSERT 앞에서 검사한다.
   - reject 면 `ToolUserError("정책 위반: <사유>")` 를 던지고 행을 만들지 않는다. 감사는 도구 호출의 `ToolAuditLog` 다.
   - `require_approval` 이면 `tryAutoExecute` 를 건너뛴다. 검사기는 승인으로 올리기만 하고 내리지 않는다.
5. `src/lib/agent/actions/execute.ts` `approveAndExecute`
   - 사전 확인(`assertDeckWritable` 옆)에서 다시 검사한다. reject 면 BLOCKED, PENDING 유지.
   - 이유: 승인이 최대 72시간 뒤에 올 수 있다(`DEFAULT_TTL_HOURS`). 제안 뒤 추가된 규칙도 이때 걸린다.
6. 규칙 등록: `scripts/agent/policy-rule.ts`(신규, `scripts/security/worker-token.ts` 처럼 운영자가 실행) `list|add|disable --space <id>`.

**테스트(먼저)**

- `src/lib/agent/policy/__tests__/check.test.ts`(순수)
  - 금액 초과/이하/해석 불가.
  - 야간 경계: 20:59 통과, 21:00 위반, 07:59 위반, 08:00 통과(UTC 서버 기준 계산).
  - 접두어 밖 액션은 무관.
  - 중첩 금지어.
  - 비활성 규칙, 비상 정지.
- `src/lib/agent/actions/__tests__/create-auto-execute.test.ts`: `require_approval` → PENDING, reject → INSERT 없음.
- `src/lib/agent/actions/__tests__/execute-forbidden.test.ts`: 승인 시점 야간 위반 → BLOCKED·PENDING, 낮 재승인 → 실행.

**검증**

```
npx jest src/lib/agent/policy src/lib/agent/actions src/lib/__tests__/migration-rls-lint.test.ts
```

**롤백:** `AGENT_POLICY_DISABLED=1`. 테이블은 남긴다.

---

## Task 4. Job 스키마, 원자적 생성·claim·취소 [1b]

**새 테이블로 하는 이유(AgentTurn 확장이 아니라)**

- `AgentTurn` 은 메시지마다 한 행이다(`@@unique([spaceId, channelId, messageTs])`, `workId @unique`). 2단계에서는 Job 하나에 하위 세션이 여러 개 생긴다(Q2).
- AgentTurn 에 넣으면 Job 정보가 중복되고, 카드·크레딧처럼 Job 에 하나뿐인 상태를 둘 곳이 없다.
- 감사·사용량·제안은 이미 `workId` 로 턴에 붙어 있어 `jobId` 하나로 집계가 된다.

**변경**

1. 마이그레이션 `npx prisma migrate dev --name agent_job`
   - `AgentJob`
     - 기본: `id`, `spaceId`(Cascade), `requesterUserId`, `origin`(`slack`), `channelId`, `threadTs`, `messageTs`
     - 상태: `status`(QUEUED·RUNNING·DONE·FAILED·CANCELED), `assignedAgentId`(Cascade), `canceledById`, `createdAt`, `finishedAt`
     - 카드(Task 6): `stateVersion INT DEFAULT 1`, `cardStatus TEXT DEFAULT 'PENDING'`, `cardTs`, `cardRenderedVersion INT DEFAULT 0`, `cardApprovalCount INT DEFAULT 0`, `cardLeaseId`, `cardLeaseUntil`, `cardAttempts INT DEFAULT 0`, `cardDirtyAt TIMESTAMP NULL`(갱신이 필요해진 시각), `cardReconciledAt TIMESTAMP NULL`(승인 건수를 마지막으로 검사한 시각)
     - 크레딧(Task 8): `creditYearMonth TEXT NULL`, `creditReservedMicroUsd BIGINT DEFAULT 0`(남은 예약), `creditUsedMicroUsd BIGINT DEFAULT 0`, `creditCall JSONB NULL`(진행 중 모델 호출 `{index, turnId, deadlineAt}`), `creditSettledAt TIMESTAMP NULL`. 1b 에서 미리 만들어 두고 1c 가 채운다.
     - 인덱스: `@@unique([spaceId, channelId, messageTs])`, `@@index([cardStatus, cardLeaseUntil])`, `@@index([cardDirtyAt])`, `@@index([cardReconciledAt])`, `@@index([status, createdAt])`, `@@index([finishedAt, creditSettledAt])`
   - `AgentTurn.jobId TEXT NULL` + FK(SetNull) + 인덱스.
   - 새 테이블 `AgentJob` 에 `ENABLE ROW LEVEL SECURITY`(`jobId` 는 칼럼이라 해당 없음).
2. `src/lib/agent/jobs/job.ts`(신규)
   - `jobsEnabledFor(spaceId)`.
   - `createJobWithTurn(input)`(Codex 5): 같은 메시지 Job 을 먼저 조회해 있으면 그 Job 과 턴을 돌려준다. 없으면 **한 트랜잭션**에서 처리한다.
     - ① `AgentJob` INSERT
     - ② (Task 8 이 채움) 예약 훅
     - ③ `AgentTurn` INSERT(`jobId`)
     - 트랜잭션이 P2002 로 실패하면 재조회한다. 인터랙티브 트랜잭션 안의 P2002 는 트랜잭션을 깨므로 트랜잭션 안에서 잡지 않는다.
     - 그래서 "Job 은 있는데 턴이 없다"는 상태가 생기지 않는다.
   - `setJobStatus(tx, jobId, status)`: 조건부 전이로 `stateVersion+1`, `cardDirtyAt = COALESCE(cardDirtyAt, now)` 을 쓰고, 종료 상태면 `finishedAt` 을 쓴다. 종료 상태는 다시 바꾸지 않는다.
3. `src/lib/agent/identity/turn-credential.ts` `issueTurnCredential(turn, tx?)`: tx 인자를 더한다.
4. `src/lib/agent/turns/queue.ts`(Codex 1)
   - `lockThread` 를 export 한다.
   - `claimTurn`: `issueTurnCredential` 을 **스레드 잠금 트랜잭션 안**, RUNNING 전환 직후로 옮긴다. 같은 트랜잭션에서 턴에 jobId 가 있으면 Job 을 행 잠금으로 읽어, CANCELED 면 전환하지 않고 null 을 돌려준다(턴은 취소 쪽이 이미 FAILED 로 바꿨거나 바꿀 것이다).
   - 자격 발급 실패는 트랜잭션 전체를 롤백해 턴이 QUEUED 로 남는다. 반복 실패는 기존 기한 정리(`reapExpired`)가 FAILED 로 닫는다. 기존 "트랜잭션 밖 발급 실패 → finishTurn" 분기는 지운다.
   - `finishTurn`·`expireOne`: jobId 를 잠금 없이 먼저 읽고, 있으면 트랜잭션 첫 문장에서 Job 을 `FOR UPDATE` 로 잠근다. 그다음 턴 전이 → 자격 폐기 → `setJobStatus`(DONE/FAILED) 순서다(잠금 순서 1→2→3).
   - `claimTurn` 은 스레드 잠금 뒤 Job → 턴 → 자격 순서로 처리하고 Job 을 RUNNING 으로 바꾼다.
   - 네 함수(claim·finish·expire·cancel)는 모두 `withTxRetry` 로 감싼다.
5. `cancelJob(jobId, byUserId)`(`job.ts`)는 Job 의 스레드 키로 **같은 `lockThread`** 를 잡은 트랜잭션에서 처리한다.
   - Job CANCELED(조건: 비종료).
   - 그 Job 의 QUEUED·RUNNING 턴을 FAILED(`error='canceled'`, 답장 "요청자가 취소했습니다").
   - `revokeTurnCredential(turnId, tx)`.
   - claim 과 같은 잠금이라 둘은 직렬이다. 취소가 먼저면 claim 은 QUEUED 를 못 찾고, claim 이 먼저면 취소가 방금 발급된 자격을 폐기한다. 그 사이에 자격이 남는 순서는 없다.
6. Task 1 의 `revalidateTurnScopes` 쿼리에 Job status 를 더한다(CANCELED 면 거부). `autoGate` 의 턴 행 잠금에 Job status≠CANCELED 확인을 더한다(I1).
7. 복구 작업(I5): Task 6 의 새 크론 `/api/cron/agent-jobs-tick` 의 첫 단계 `recoverJobs()`(비종료 Job 을 `createdAt` 오래된 순으로 처리)로 둔다.
   - 비종료인데 모든 턴이 종료된 Job → 턴 상태로 맞춘다.
   - 비종료인데 턴이 없는 Job(생성 트랜잭션 도입 전 데이터나 수동 정리 대비) → FAILED.
   - Job 정리는 `app/api/cron/agent-conversations-sweep` 에 "종료 30일 + 남은 턴 없음" 조건으로 더한다.

**테스트(먼저)**

- `src/lib/agent/jobs/__tests__/job.e2e.test.ts`
  - 생성 멱등(같은 메시지 두 번 → 한 Job·한 턴).
  - 생성 트랜잭션 ③에서 실패를 주입하면 Job 도 남지 않는다.
  - 전이·stateVersion.
  - 종료 뒤 전이 무시.
- `src/lib/agent/jobs/__tests__/cancel-race.e2e.test.ts`(신규, Codex 1)
  - `claimTurn` 과 `cancelJob` 을 `Promise.all` 로 50회 반복한다.
  - 매 회 확인: Job 이 CANCELED 면 그 턴의 `AgentTurnCredential` 은 없거나 `revokedAt` 이 있다. 턴은 FAILED 다.
  - 추가로 claim 트랜잭션 안 자격 발급 직전에 훅으로 취소를 시도하면, 취소가 잠금을 기다렸다가 발급된 자격을 폐기한다.
- `src/lib/agent/jobs/__tests__/lock-order.e2e.test.ts`(신규, Codex 2차 1, 실제 DB)
  - 같은 턴에 대해 `approveAndExecute`(autoGate, 작업 자격) · `cancelJob` · `finishTurn` · `expireOne`(기한을 지난 값으로 맞춤)을 동시에 30회 돌린다.
  - 매 회 모두 예외 없이 끝난다(재시도 포함).
  - 결과는 직렬 순서 하나와 같다: 취소가 이기면 액션 PENDING·자격 폐기, autoGate 가 이기면 쓰기까지 커밋된 EXECUTED 뒤 취소(Task 1-7 로 게이트와 쓰기가 한 트랜잭션).
  - Postgres `deadlock_detected` 로그가 남아도 `withTxRetry` 가 흡수한다. 테스트는 재시도 횟수를 기록해 3회 안에 끝남을 단언한다.
- `src/lib/__tests__/concurrency.test.ts`(있으면 추가, 없으면 신규): `withTxRetry` 가 P2034·40P01 은 재시도하고 다른 오류는 바로 올린다.
- `src/lib/agent/actions/__tests__/execute-auto-gate.test.ts`: 자격은 살아 있고 Job 은 CANCELED(직접 갱신으로 재현) → BLOCKED.
- `src/lib/agent/turns/__tests__/queue.e2e.test.ts`
  - jobId 턴의 claim/finish/expire 가 Job 을 바꾼다.
  - 자격 발급 실패 시 턴이 QUEUED 로 남는다.
  - jobId 없는 턴은 그대로다.
- `src/lib/agent/turns/__tests__/schema-messenger.e2e.test.ts`: RLS.

**검증**

```
npx jest src/lib/__tests__/migration-rls-lint.test.ts src/lib/agent/turns src/lib/agent/identity
npx jest -c jest.config.e2e.ts src/lib/agent/jobs src/lib/agent/turns/__tests__/queue.e2e.test.ts
```

**롤백:** 플래그를 끈다(새 Job 만 멈추고 진행 중 Job 은 끝까지 처리된다). 코드 되돌리기는 Task 9 의 롤백 절차를 따른다.

---

## Task 5. 수신 연결(코디네이터 = 1명 라우팅)과 claim 응답 [1b]

**변경**

1. `src/lib/agent/turns/inbound.ts` `handleInbound` 9단계: `jobsEnabledFor(spaceId)` 면 `createTurn` 대신 `createJobWithTurn` 을 쓴다.
   - 코디네이터 판단은 기존 `selectAgent` 결과(호출어 > 멘션의 채널 기본)다. LLM 은 쓰지 않는다.
   - 내장 봇은 Job 을 만들지 않는다.
2. `src/lib/agent/identity/turn-credential.ts` `verifyTurnCredential`: select 에 Job status 를 더한다. CANCELED 면 null.
3. `app/api/agent-turns/claim/route.ts`: 응답 `turn` 에 `jobId` 를 더한다. 연결기 `worker/src/hermes-connector/workdeck-client.ts` 는 응답을 `ClaimedTurn` 으로 캐스팅만 하므로 변경이 없다.

**테스트(먼저)**

- `src/lib/agent/turns/__tests__/inbound.test.ts`: 플래그·목록 Space → Job+턴, 목록 밖·내장 봇 → 없음.
- `src/lib/agent/identity/__tests__/turn-credential.test.ts`: 취소된 Job → null.
- `app/api/agent-turns/__tests__/routes.test.ts`: `jobId`.

**검증**

```
npx jest src/lib/agent/turns src/lib/agent/identity app/api/agent-turns
```

**롤백:** 플래그를 끈다.

---

## Task 6. Slack 작업 카드 [1b]

**변경**

1. `src/lib/agent/turns/reply.ts`: `findPostedReply` 의 메타데이터 비교를 `(eventType, key, value)` 로 일반화한다. 기존 호출은 그대로 둔다.
2. `src/lib/agent/jobs/card.ts`(신규)
   - `renderJobCard(job, agentName, approvalCount, credit)` 는 순수 함수다.
     - 내용: 상태, 담당 에이전트, "승인 대기 n건"과 웹 승인 링크, 크레딧(그림자면 "기록만").
     - 비종료 상태에만 [취소] 버튼(`action_id: 'job_cancel'`, `value: jobId`). 멘션 무력화는 `stripMassMentions` 를 쓴다.
   - `deliverJobCard(jobId, deadline)`. 순서 규약(Codex 7, I6):
     - **점유:** `cardLeaseId`(무작위)·`cardLeaseUntil` 을 조건부로 기록한다. `deliverReply` 와 같은 방식이고 `LEASE_MS` 도 같은 60초다.
     - **렌더는 점유 뒤 DB 를 다시 읽어서 한다.** 보낼 때마다 그 시점의 최신 상태 전체를 보낸다. `chat.update` 는 메시지 전체를 바꾸므로 같은 내용을 다시 보내도 안전하다.
     - **첫 게시:** `cardTs` 가 없으면 `chat.postMessage`(메타데이터 `workdeck_job_card`/`job_id`)를 보낸다. 결과가 애매하면 UNKNOWN 으로 두고, 다음에 일반화한 찾기로 확인한다.
     - **갱신:** `cardTs` 가 있으면 `chatUpdate` 를 보낸다.
     - **완료 기록:** Slack 호출이 끝나면 `WHERE id AND cardLeaseId = 내 것` 조건으로만 `cardRenderedVersion = 렌더한 버전`, `cardApprovalCount = 렌더한 건수` 를 쓰고 점유를 푼다.
     - **늦은 완료:** 조건이 0행이면(내 점유가 만료돼 다른 작업자가 가져갔다) 내 오래된 내용이 최신 갱신을 덮었을 수 있다. 그래서 `cardRenderedVersion = 0`, `cardDirtyAt = now` 로 더럽힌다(조건 없이). 다음 tick 이 최신 상태로 다시 보낸다.
     - 애매한 결과(타임아웃·5xx)도 같은 방식으로 더럽혀 다시 보내게 한다.
     - 시도 5회를 넘기면 FAILED. 카드 실패는 작업·답장에 영향을 주지 않는다.
3. 승인 건수 맞추기(Codex 8, 2차 4)
   - 새 크론의 `reconcileJobCards()` 가 권위 있는 경로다.
   - 대상: `cardStatus='POSTED'` 이고 (비종료이거나 종료 72시간 이내) 인 Job.
   - **순환 커서:** `ORDER BY cardReconciledAt ASC NULLS FIRST, id LIMIT 50` 으로 고르고, 검사한 행마다 `cardReconciledAt = now` 를 쓴다. 이렇게 해 대상 전체를 오래된 검사 순서로 돌아가며 본다. N 건이면 최대 ⌈N/50⌉ 번의 실행 뒤 모두 한 번씩 검사된다.
   - 그룹 쿼리 하나로 현재 승인 대기 수를 센다(`AgentPendingAction.workId ∈ 그 Job 턴들의 workId`, `status='PENDING'`, `expiresAt > now`). `cardApprovalCount` 와 다르면 `stateVersion+1`.
   - 만료(`expirePendingActions`)·Slack 메시지 없는 제안(`syncSlackDecision` 이 일찍 반환하는 경우)·취소 뒤 생긴 제안이 모두 이 경로로 반영된다. 지연은 최대 5분이다.
   - `syncSlackDecision` 에는 훅을 걸지 않는다.
   - 즉시성을 위해 `createPendingAction` 끝에서 workId 가 Job 턴의 것이면 `stateVersion+1` 을 최선 노력으로 시도한다. 실패해도 reconcile 이 맞춘다.
4. 호출 지점
   - `inbound.ts`: Job 생성 직후.
   - `runAndFinishTurn`: `deliverReply` 뒤.
   - 카드 갱신이 필요해지는 곳(`setJobStatus`, reconcile 의 버전 증가, 늦은 완료로 더럽힘)은 모두 `cardDirtyAt` 을 채운다. 완료 기록 때 렌더한 버전이 최신이면 `cardDirtyAt = null`.
5. **새 크론** `app/api/cron/agent-jobs-tick/route.ts` + `vercel.json` `crons` 에 `{ "path": "/api/cron/agent-jobs-tick", "schedule": "*/5 * * * *" }`(Codex 2차 4)
   - **실행 시간(Codex 3차 2):** `vercel.json` `functions` 에 `"app/api/cron/agent-jobs-tick/route.ts": { "maxDuration": 300 }` 을 더한다. 선례는 같은 파일의 `app/api/cron/agent-gateway-tick/route.ts` 300초다. 예산 280초는 이 300초 안에서 20초 여유를 둔 값이다.
   - 단계별 Slack 호출은 `client.ts` 기본 5초 타임아웃을 쓴다. 단계는 남은 시간이 6초(`reply.ts` `CALL_NEEDS_MS` 와 같은 값) 미만이면 새 항목을 시작하지 않는다.
   - 기존 `agent-gateway-tick` 은 수신함·답글 다음에 멈춘 스레드 재개(`drainThread`, 작업 하나에 최대 150초)를 돌아 예산을 다 쓸 수 있다. 그래서 Job 정리는 별도 크론으로 떼어 기존 tick 의 예산과 섞지 않는다. `withCronRun` 을 쓴다.
   - 전체 예산 280초를 단계별로 나눈다. 각 단계의 deadline = `min(단계 시작 + 몫 + 앞 단계가 남긴 시간, 전체 끝)`.
     - 단계와 몫: ① `recoverJobs` 40초 → ② `settleJobs`(Task 8, 1c 전에는 건너뜀) 60초 → ③ `deliverDirtyCards` 120초 → ④ `reconcileJobCards` 60초.
   - **최소 처리량:** 각 단계는 앞 단계가 시간을 넘겼더라도 최소 5건(④는 50건 조회 1회)을 처리한 뒤 deadline 을 본다. 한 단계의 backlog 가 다음 단계를 굶기지 않는다.
   - 단계별 순서:
     - ① `createdAt` 오래된 순
     - ② `finishedAt` 오래된 순(정산되면 빠진다)
     - ③ `cardDirtyAt` 오래된 순. 실패는 `cardAttempts+1` 하고 5회면 FAILED 로 빠진다. 점유 중인 행은 건너뛴다.
     - ④ 위 커서
   - 모두 처리하면 대상에서 빠지거나 커서가 움직이므로, 같은 행만 반복하는 일이 없다.
   - 반환값에 단계별 처리 수·남은 수(count)를 남겨 `withCronRun` 기록에서 backlog 를 볼 수 있게 한다.

**테스트(먼저)**

- `src/lib/agent/jobs/__tests__/card.test.ts`: 상태별 렌더, 종료 상태에는 버튼 없음, 승인 건수, 멘션 무력화.
- `src/lib/agent/jobs/__tests__/card.e2e.test.ts`
  - 첫 게시.
  - 애매 → UNKNOWN → 찾기 성공이면 다시 게시하지 않는다.
  - 버전이 오르면 update 1회, 같으면 0회.
  - **역순 완료**(Codex 7):
    - 작업자 A 가 v2 로 점유해 지연된 `chatUpdate` 를 보낸다(가짜 Slack 이 지연 응답).
    - 점유가 만료된 뒤 작업자 B 가 v3 로 점유해 먼저 완료한다.
    - A 가 마지막에 완료한다.
    - A 의 완료 기록은 0행 → `cardRenderedVersion=0` 이 된다. 다음 tick 의 `chatUpdate` 내용이 v3 상태다(가짜 Slack 의 마지막 본문이 v3).
  - **승인 건수:** Slack 좌표 없는 제안 추가, 만료, 취소 뒤 제안 생성 → reconcile 한 번 뒤 `stateVersion` 증가·카드 건수 일치.
- `app/api/cron/agent-jobs-tick/__tests__/route.e2e.test.ts`(신규, Codex 2차 4)
  - **50건 초과:** 대상 Job 130건 → 크론 3회 실행 뒤 130건 모두 `cardReconciledAt` 이 채워진다. 4회째는 가장 오래 검사 안 된 것부터 고른다.
  - **backlog:** 더러운 카드 200건과 느린 가짜 Slack(호출당 2초) → ③이 몫을 다 써도 ④가 최소 50건을 검사한다. 미정산 Job 도 ②에서 최소 5건 정산된다.
  - **기한:** 각 단계가 자기 deadline 뒤에는 새 항목을 시작하지 않는다(가짜 시계).
  - **앞 단계 소진(Codex 3차 2):** ① `recoverJobs` 가 항목마다 20초 걸리도록 만들어 280초를 넘기려 할 때도, ②③④ 가 각각 최소 처리량(5건/5건/50건 조회)을 실행하고 전체가 300초 안에 끝난다.
  - `vercel.json` 검사(단위 테스트, `src/lib/__tests__/vercel-config.test.ts` 신규 또는 기존 설정 테스트): `functions['app/api/cron/agent-jobs-tick/route.ts'].maxDuration === 300` 이고 cron 경로가 있다.
- `src/lib/agent/turns/__tests__/reply.test.ts`·`reply.e2e.test.ts` 회귀.

**검증**

```
npx jest src/lib/agent/jobs src/lib/agent/turns
npx jest -c jest.config.e2e.ts src/lib/agent/jobs src/lib/agent/turns/__tests__/reply.e2e.test.ts
```

**롤백:** 플래그를 끄면 새 카드가 생기지 않는다. 진행 중 Job 의 카드는 끝까지 갱신된다. 새 크론은 대상이 없으면 바로 끝난다.

---

## Task 7. 카드 취소 버튼 [1b]

**변경**

1. `app/api/slack/interactive/route.ts`: `job_cancel` 분기를 승인 분기 앞에 둔다.
   - 테넌트 가드는 승인 분기와 같다.
   - `resolveSlackMember` 로 누른 사람을 판정한다. 요청자 본인이거나 `hasRole(role,'ADMIN')` 일 때만 허용하고, 아니면 ephemeral 로 거절한다.
   - 허용이면 `cancelJob`(Task 4)을 부른다.
2. 취소 뒤의 남은 실행
   - **외부 실행기:** 자격 폐기 + `verifyTurnCredential` CANCELED 검사로 이후 도구 호출이 막힌다. 늦은 결과는 `finishTurn` 의 RUNNING 조건에 걸려 버려진다.
   - **프로세스 안 실행기:** Task 1·4 의 `runTool` 재검증으로 다음 도구 호출부터 거부된다. 이미 실행 중인 도구 호출 하나와, 이미 보낸 모델 호출 하나는 끝까지 간다. 루프는 모델 응답 뒤 Task 8 의 `onUsage` 가 턴 종료를 보고 멈춘다.
   - 취소 전에 생긴 제안은 승인 대기로 남고, 카드 건수로 보인다(거절은 사람이 한다).
   - 크레딧은 Task 8 의 정산이 맡는다.

**테스트(먼저)**

- `app/api/slack/interactive/__tests__/route.test.ts`: 요청자·ADMIN 허용, 다른 MEMBER 거절, 다른 team 거절, 종료 Job no-op.
- `src/lib/agent/jobs/__tests__/job.e2e.test.ts`: 취소 → 턴 FAILED·자격 폐기, 이후 `finishTurn` false, 같은 ctx 의 `runTool` 거부.

**검증**

```
npx jest app/api/slack/interactive
npx jest -c jest.config.e2e.ts src/lib/agent/jobs
```

**롤백:** 분기 제거.

---

## Task 8. 토큰 원가 크레딧 원장 [1c]

**원칙**

- 기존 한도는 그대로 돈다. `checkAndIncrementUsage`, `WorkspaceAiCredit` 의 이미지·텍스트 칸은 바꾸지 않는다.
- 원장 대상은 Job 이 있는 workdeck 실행기 턴뿐이다. Hermes 결과 제출에는 사용량이 없고(`app/api/agent-turns/[turnId]/result/route.ts` `parseResult`), 호스트형은 고객 명의 모델이라 원가가 0 이다.
- **청구 월 = 예약 월**(Codex 4). Job 의 예약·사용·정산은 모두 `AgentJob.creditYearMonth` 칸에 반영한다. 자정을 넘는 Job(최대 약 2.5분)은 이전 달 비용이 된다.

**변경**

1. 마이그레이션 `npx prisma migrate dev --name agent_credit_ledger`
   - `AgentCreditEntry`
     - 칼럼: `id`, `spaceId`, `jobId`, `turnId?`, `kind`(RESERVE|TOPUP|COMMIT|ESTIMATE|RELEASE), `yearMonth`, `amountMicroUsd BIGINT`, `inputTokens`, `outputTokens`, `model?`, `priced BOOLEAN`, `late BOOLEAN DEFAULT false`, `idempotencyKey UNIQUE`, `createdAt`
     - 인덱스: `@@index([jobId])`, `@@index([spaceId, createdAt])`
   - `AgentModelPrice`: `model PK`, 입력·출력 백만 토큰당 원가(micro USD), `updatedAt`. 행은 넣지 않는다(미결정 4).
   - `WorkspaceAiCredit` 에 칸 셋: `agentCreditQuotaMicroUsd BIGINT NULL`(null = env `AGENT_CREDIT_MONTHLY_QUOTA_MICROUSD`), `agentCreditUsedMicroUsd BIGINT DEFAULT 0`, `agentCreditReservedMicroUsd BIGINT DEFAULT 0`.
   - 새 테이블 두 개에 `ENABLE ROW LEVEL SECURITY`.
2. `src/lib/agent/billing/credit-ledger.ts`(신규)
   - **공통 멱등 규칙:** 원장 행 INSERT 를 **먼저** 하고, 칸 UPDATE 를 같은 트랜잭션에서 한다. 같은 키로 다시 오면 INSERT 가 P2002 로 실패해 롤백되고 칸은 그대로다.
   - `reserveInTx(tx, job, amount)`: Task 4 `createJobWithTurn` ② 자리에서 같은 트랜잭션으로 부른다(Codex 5).
     - `creditYearMonth = currentYearMonth()`.
     - 그림자 모드: 무조건 `reserved += amount`.
     - 강제 모드: `UPDATE ... WHERE used + reserved + amount <= quota` 가 0행이면 `AgentCreditExceededError`. 이 경우 생성 트랜잭션이 롤백되어 Job·턴이 없다. inbound 는 "이번 달 에이전트 크레딧을 모두 썼습니다"를 본인에게 ephemeral 로 안내한다(`postGateNotice`).
     - 금액 = env `AGENT_CREDIT_RESERVE_MICROUSD`(미결정 5).
     - 키 `job:<id>:reserve`.
   - **호출 상태(Codex 2차 2, 3차 3):** `AgentJob` 에 `creditCall JSONB NULL` = `{ index, turnId, deadlineAt }` 을 둔다. 시간은 상태를 지우지 않는다. 상태를 지우는 것은 커밋·호출 오류 확정·복구 확정 셋뿐이다.
   - `beginCall(job, turnId, index)`: 모델 호출 **직전**에 부른다.
     - Job 행 잠금 → Job 이 종료 상태면 'stop'(호출하지 않음).
     - `creditCall = { index, turnId, deadlineAt: now + 남은 호출 예산 }`.
     - 이 기록이 커밋된 뒤에만 호출을 보낸다. 그래서 응답을 받기 전부터 기록이 끝날 때까지 상태가 내구성 있게 남는다.
   - `endCall(job, index)`: SDK 가 오류를 돌려주어 응답이 없다고 확정된 호출에 부른다. `creditCall` 의 index 가 같을 때만 `null` 로 지운다.
     - 응답을 받았으면 반드시 `commitResponse` 로 간다. `endCall` 로 가지 않는다.
     - 응답 전 abort 된 호출의 청구 여부는 알 수 없다. 이 호출은 기록하지 않는다(남는 위험 6).
   - `commitResponse(turnId, i, usage)`: 모델 응답 하나. Task 0 `recordResponseUsage` 와 **같은 트랜잭션**에서 처리한다. 잠금은 Job(1) → 크레딧 칸(5) 순서다.
     - ① 원장 COMMIT 행 INSERT(키 `turn:<id>:resp:<i>`)
     - ② Task 0 의 `UsageEvent`·일일 집계
     - ③ `creditCall` 의 index 가 같으면 `null`
     - ④ **예약에서 사용으로 이동:** `move = LEAST(cost, job.creditReservedMicroUsd)` 를 Job 행 잠금 뒤 계산한다. 예약 월 칸에서 `used += cost`, `reserved -= move`. Job 은 `creditUsedMicroUsd += cost`, `creditReservedMicroUsd -= move`. 그래서 같은 비용이 used 와 reserved 에 동시에 남지 않는다(I4).
     - 원가 = 가격표. 가격이 없으면 `priced=false`, cost 0. 강제 모드는 예약 전 사전 확인(가격 행 없으면 예약 거부)이 막는다.
   - `ensureHeadroom(job)`: **초과 규칙**(Codex 4). 다음 모델 호출 전에 남은 예약이 `AGENT_CREDIT_STEP_MICROUSD`(한 응답 상한 추정) 미만이면 TOPUP 으로 한 단계 추가 예약을 시도한다(조건부 UPDATE, 키 `job:<id>:topup:<n>`).
     - 강제 모드에서 실패하면 다음 호출을 하지 않는다.
     - 따라서 최대 초과는 마지막 응답 하나(`MAX_TOKENS` 상한)다.
     - 그림자 모드는 막지 않는다.
   - `settleJob(jobId)`: Job 잠금 뒤 다음 조건을 모두 확인하고 정산한다.
     - 조건: Job 이 종료 상태이고 `creditCall IS NULL` 이다(I7). 상태가 남아 있으면 시간이 얼마나 지났든 정산하지 않고 다음 크론으로 미룬다.
     - 정산: 남은 `creditReservedMicroUsd` 를 예약 월 칸에서 빼고 0 으로 만든 뒤, RELEASE 행을 쓰고 `creditSettledAt` 을 기록한다. 키 `job:<id>:settle`.
     - 취소는 정산하지 않는다. 취소 뒤 늦게 온 응답은 예약이 남아 있는 동안 `commitResponse` 가 예약에서 사용으로 옮긴다. 그래서 반환된 한도를 다른 Job 이 가져간 뒤 사용량이 추가되는 순서가 생기지 않는다.
     - **복구 확정(새 크론 ① `recoverJobs`):** `creditCall.deadlineAt + 5분` 이 지났는데 상태가 남아 있으면, 프로세스가 죽었거나 커밋이 매우 늦은 경우다.
       - 이때 예약을 그냥 돌려주지 않는다. 대신 추정 커밋을 한다. 원장에 `ESTIMATE` 행(키 `turn:<id>:resp:<i>:est`, 금액 = `AGENT_CREDIT_STEP_MICROUSD`, 한 응답 상한 추정)을 쓰고, 예약에서 사용으로 옮긴 뒤 `creditCall = null` 로 둔다.
       - 그러면 정산이 남은 예약만 반환한다. 그 응답 몫은 이미 사용으로 잡혀 있어, 반환된 한도를 다른 Job 이 가져가도 합계가 한도를 넘지 않는다.
     - **추정 뒤 실제 커밋이 오면:** 같은 Job 잠금 아래 `ESTIMATE` 행을 찾아 차액만 반영한다(`used += cost - 추정`, 원장 `COMMIT` 행에 `late=true`).
       - 실제가 추정보다 작으면 돌려주고, 크면 차액만큼 초과될 수 있다. 응답이 추정 상한을 넘고 동시에 커밋이 5분 넘게 늦어야 생기는 경우다. 모니터링 대상으로 남긴다(남는 위험 6).
       - 이 경로는 테스트로 고정한다.
     - 1단계는 Job 하나에 턴 하나이고 호출이 순차라 진행 중 호출은 최대 하나다. 칸 하나로 충분하다. 2단계 병렬 하위 세션에서는 카운터로 바꾼다.
   - **1c 이전에 생긴 Job(전환 경로, Codex 2차 3):** `creditYearMonth` 가 null 이고 RESERVE 행이 없는 Job 이다.
     - `commitResponse` 가 그런 Job 을 만나면, 같은 트랜잭션에서 `creditYearMonth = currentYearMonth()` 를 정하고 예약 없이 `used += cost`(move=0)만 한다.
     - `settleJob` 은 남은 예약이 0 이라 RELEASE 0 으로 `creditSettledAt` 만 쓴다.
     - 이 경로가 있어도 1c 배포 전에 Job 플래그를 잠깐 꺼서 비종료 Job 0건으로 드레인하는 것을 기본 절차로 한다(Task 9-3).
3. `src/lib/agent/llm/agent-loop.ts` `runAgentLoop`: Task 0 의 `onUsage` 에 더해 선택 인자 `beforeCall?: () => Promise<'continue' | 'stop'>` 와 `afterCallError?: () => Promise<void>` 를 둔다. `messages.create` 직전·예외 때 부르는 훅이다.
4. `src/lib/agent/turns/workdeck-executor.ts` `runWorkdeckTurn`: jobId 턴이면 다음 훅을 건다.
   - `beforeCall`: `ensureHeadroom` → `beginCall`.
   - `onUsage`: `commitResponse`(Task 0 기록 포함) → 턴 상태 확인(RUNNING 아니면 'stop').
   - `afterCallError`: `endCall`.
   - jobId 없는 턴은 Task 0 의 기록만 한다.
5. 정산·복구 호출
   - `runAndFinishTurn` 끝(루프가 끝나 진행 중 호출이 없음)에서 `settleJob` 을 최선 노력으로 부른다.
   - 새 크론 ② 단계가 "종료됐는데 `creditSettledAt` 이 null" 인 Job 을 `finishedAt` 오래된 순으로 정산한다. `creditCall` 이 남아 있으면 건너뛰고, ① 단계의 복구 확정이 정리한 뒤 정산한다. Task 4 `recoverJobs` 가 종료시킨 Job 도 여기서 정산된다.
6. **남는 위험(받아들임):** 모델 응답을 받았는데 DB 기록 트랜잭션이 실패하면(DB 장애) 그 응답은 기록되지 않는다. 오류 로그에 턴·토큰 수를 남겨 수동 대조한다. 요청을 보냈지만 응답 전에 중단(abort)된 호출은 Anthropic 청구 여부를 알 수 없어 기록하지 않는다.

**테스트(먼저)**

- `src/lib/agent/billing/__tests__/credit-ledger.test.ts`(순수): 원가 계산(올림), move 계산.
- `src/lib/agent/billing/__tests__/credit-ledger.e2e.test.ts`
  - 예약 → 응답 3개 커밋 → 정산 뒤 칸 `reserved` 0, `used` = 원가 합. 각 시점에서 I4 가 성립한다.
  - 같은 키 재호출은 반영되지 않는다(커밋·정산 각각).
  - **월 경계:** 말일 예약, 다음 달 커밋·정산 → 모두 예약 월 칸에 반영되고 새 달 칸은 0.
  - **동시성:** 한도 근처에서 예약 두 건과 커밋 하나가 동시에 와도 `used + reserved <= quota`(강제 모드).
  - **초과:** 예약 소진 뒤 TOPUP 성공이면 계속, 실패면 'stop'(강제), 그림자면 계속.
  - **중간 장애:** 응답 2개 커밋 뒤 루프 예외 → 원장 2행, `UsageEvent` 2행. 정산 뒤 남은 예약 0.
  - **취소:** 커밋 중 턴이 FAILED 면 'stop'. 정산된다.
  - **취소 직후 경합(Codex 2차 2):**
    - Job A 가 `beginCall` 뒤 호출 중(가짜 클라이언트 지연)에 취소된다.
    - ① `settleJob(A)` 는 `creditCall` 때문에 건너뛴다.
    - ② 강제 모드에서 남은 한도가 A 의 예약만큼일 때 Job B 의 예약은 실패한다.
    - ③ A 의 늦은 응답 `commitResponse` 가 예약에서 사용으로 옮긴다.
    - ④ 다음 정산이 남은 예약을 반환한다.
    - 모든 시점에서 `used + reserved <= quota`.
  - **커밋 지연(Codex 3차 3):**
    - 응답을 받은 뒤 `commitResponse` 직전에 훅으로 멈춘다.
    - 그 상태에서 `deadlineAt` 을 지나게 가짜 시계를 돌려도, 5분 유예 전에는 `settleJob` 이 건너뛰고 Job B 예약이 실패한다(강제 모드, 한도 = A 예약).
    - 훅을 풀면 커밋 → 정산 → B 예약이 성공한다.
    - 모든 시점에서 `used + reserved <= quota`.
  - **복구 확정:** 5분 유예를 넘기면 `recoverJobs` 가 ESTIMATE 커밋 → 정산.
    - 그 뒤 실제 커밋이 오면 차액만 반영한다(추정보다 작으면 used 감소).
    - 추정 커밋과 실제 커밋이 동시에 와도 Job 잠금으로 직렬이고, 이중 계산이 없다.
  - **잠금 순서:** `commitResponse` 와 `settleJob` 을 동시에 50회 → 교착 없이(재시도 포함) 끝나고 I4 성립.
  - **전환(Codex 2차 3):** RESERVE 없는 Job(1c 이전 생성)에 커밋·정산 → `creditYearMonth` 가 정해지고 used 만 증가, RELEASE 0.
  - **배포 경계:** 옛 방식(끝에 한 번 기록)으로 시작해 끝난 턴과 새 방식 턴이 섞여도, 같은 턴의 `UsageEvent` 는 한쪽 방식으로만 생긴다(키가 있는 행과 없는 행이 한 턴에 같이 없다).
  - 가격 없는 모델: 그림자 = `priced=false`, 강제 = 예약 거부.
- `src/lib/agent/llm/__tests__/agent-loop.test.ts`(신규, Anthropic 클라이언트 mock)
  - `onUsage` 가 응답마다 불린다.
  - 'stop' 이면 도구를 실행하지 않는다.
  - 인자가 없으면 동작이 같다.
- `src/lib/agent/turns/__tests__/workdeck-executor.test.ts`: jobId 턴은 `recordTokens` 를 부르지 않고 `onUsage` 경로를 쓴다. jobId 없는 턴은 지금 그대로다.
- `src/lib/agent/jobs/__tests__/job.e2e.test.ts`: 강제 모드 예약 실패 → Job·턴 없음.

**검증**

```
npx jest src/lib/agent/billing src/lib/agent/llm src/lib/agent/turns src/lib/__tests__/migration-rls-lint.test.ts
npx jest -c jest.config.e2e.ts src/lib/agent/billing src/lib/agent/jobs
```

그림자 운영 대조: 같은 기간 원장 COMMIT 토큰 합 = 같은 workId 들의 `UsageEvent` 토큰 합. 이 둘은 같은 트랜잭션이라 같아야 하고, 다르면 버그다. 종료 Job 의 `creditReservedMicroUsd` 합 = 0.

**롤백:** `AGENT_CREDIT_ENFORCE` 를 끈다(그림자). 코드를 되돌리면 새 칸을 읽는 코드가 없어져 남은 `reserved` 값은 무해하다. 그래도 Task 9 절차대로 정산 뒤 되돌린다.

---

## Task 9. 운영 확인·전환·롤백

1. `docs/agent/messenger-gateway.md` 에 절을 더한다.
   - Job·카드·취소·플래그 표·정책 규칙 스크립트.
   - 장애 확인: 카드 FAILED·UNKNOWN, 비종료 Job, 미정산 Job.
   - 릴리스 노트: 역할 상한, 정책 반려, "다시 확인 필요", 실행 중 권한 회수.
2. 묶음별 운영 확인(각 단계 에디 승인)
   - **9-1 [1a]** 배포. `AGENT_ROLE_CEILING` 은 끈 채, 정책 규칙도 없는 채로 둔다.
     - 사용량 기록 확인: 배포 다음 날 `UsageEvent` 의 `idempotencyKey` 있는 행 수가 응답 수와 맞고, 같은 workId 에 키 없는 행이 섞이지 않는다.
     - 기준 버전 확인: 재분류 동시 변경 → "다시 확인 필요".
     - 턴 재검증 확인: 검증 채널에서 실행 중 턴을 tick 으로 만료시키면 다음 도구 호출이 거부된다.
     - **에밀리 경로**: 에밀리 허용 구성원(상원님)의 Space 역할을 운영 화면에서 확인한다.
       - MEMBER 면 켠 뒤 바로 실행 쓰기가 승인 대기로 바뀐다는 점을 태이님·상원님께 미리 알린다(에디 경유).
       - 그다음 `AGENT_ROLE_CEILING=1`.
       - 켠 뒤 에밀리 채널에서 읽기 1건·쓰기 1건이 기대대로(읽기 성공, 쓰기는 역할에 맞게 바로 실행 또는 승인 대기) 동작하는지 감사 행으로 본다.
     - 금지어 규칙 하나를 검증 Space 에 등록해 반려 사유를 확인한 뒤 지운다.
   - **9-2 [1b]** 검증 Space 하나(기존 에밀리 봇 없는 새 채널, 런북 6절)를 `AGENT_JOBS_SPACE_IDS` 에 넣고 `AGENT_JOBS_ENABLED=1`.
     - 확인: 카드 게시·갱신, 취소(요청자·ADMIN 허용·다른 MEMBER 거절), Hermes 실행 중 취소 → 늦은 결과 버림, 승인 대기 건수 5분 내 반영.
     - **에밀리(Hermes) 채널**은 검증 Space 확인 뒤 따로 승인받아 목록에 넣는다. claim 응답에 `jobId` 만 더해져 연결기 재배포는 필요 없다.
   - **9-3 [1c]** 원장 배포 순서(Codex 2차 3):
     1. `AGENT_JOBS_ENABLED=0` 으로 새 Job 을 멈춘다.
     2. 비종료 Job 0건을 확인한다(`scripts/agent/job-status.ts`, 최대 약 50분).
     3. 1c 를 배포한다(그림자).
     4. `AGENT_JOBS_ENABLED=1` 로 다시 켠다.
     - 드레인을 못 하고 배포하면 Task 8 의 전환 경로가 1c 이전 Job 을 처리한다.
     - 1주 대조(Task 8) 뒤, 가격표·월 포함량이 정해지면(미결정 4·5) `AGENT_CREDIT_ENFORCE=1`.
     - 9-1 에서 Task 0 이 먼저 나가 있으므로, 1b 운영 기간의 실패 루프 사용량도 `UsageEvent` 에 남아 있다.
3. **롤백 절차(미완료 Job·예약 처리)**
   - **플래그만 끄기:** `AGENT_JOBS_ENABLED=0`.
     - 새 Job 이 멈춘다. 진행 중 Job 은 기존 코드 경로(jobId 기준)로 끝나고 카드·정산도 마무리된다.
     - 30분(`QUEUED_TTL_MS`) + 20분(Hermes 실행 한도) 뒤 비종료 Job 0건을 확인한다.
   - **코드 되돌리기 전:** 위 플래그 끄기 → 비종료 Job 0건, 미정산 Job 0건을 확인한다(`scripts/agent/job-status.ts`(신규, 읽기 전용 집계): 비종료 수, `creditSettledAt` null 수, 카드 FAILED 수).
     - 남아 있으면 tick 이 처리할 때까지 기다린다. 운영 DB 직접 SQL 은 쓰지 않는다.
     - 그다음 되돌린다. 되돌린 코드는 `AgentJob`·새 칸을 읽지 않는다. 남은 행은 무해하다.
   - **1a 되돌리기:** `AGENT_ROLE_CEILING=0` → 필요하면 코드 되돌리기. 기준 버전·정책은 코드 되돌리기 / `AGENT_POLICY_DISABLED=1`.
   - 메신저 게이트웨이 기존 롤백 경고(에이전트 WorkerToken 폐기)는 그대로 유효하다.

## 전체 검증(묶음별 머지 전)

```
npm run typecheck
npx jest
npx jest src/lib/__tests__/migration-rls-lint.test.ts
npx jest -c jest.config.e2e.ts src/lib/agent
```

- CI `DB security regression` 이 통과해야 한다.
- 바꾼 파일에 `test.skip`·`.only`·TODO 가 없어야 한다.

## 미결정(구현 전 또는 플래그 켜기 전에 정할 것)

설계 문서 미결정 목록 중 1단계에 걸리는 것:

- 1(역할 상한 값): `AGENT_ROLE_CEILING` 켜기 전.
- 4·5(크레딧 단위·포함량·원가·예약액·추가 예약 단계액): `AGENT_CREDIT_ENFORCE` 켜기 전.
- 6(외부 대상 기준 버전): 1단계 대상 밖.
- 7·8(할인율·수신 대상 수·문의 본문 금지어·directWrite 정책 검사): 1단계 대상 밖.
- 2·3(호출어 직접 지정과 코디네이터, 코디네이터 신원): 기존 선택 규칙 유지, 카드는 Workdeck 봇 이름.
- 15(정책 규칙 관리 화면): 1단계는 운영자 스크립트.
- 16(작업 자격 바로 실행에 `executeInTx` 를 붙일 다음 내부 액션과 순서): 1a 는 재분류·공고 초안 수정 둘만.

## Codex 리뷰 반영 (2026-12-13, needs-attention, 지적 8건 — 반영 8, 보류 0)

1. [critical] 취소·자격 발급 경합 — 반영. `issueTurnCredential` 을 `claimTurn` 의 스레드 잠금 트랜잭션 안으로 옮기고, `cancelJob` 이 같은 `lockThread` 를 잡는다. `autoGate` 가 턴 행을 잠그고 RUNNING·Job≠CANCELED 를 확인한다. 경합 테스트 `cancel-race.e2e.test.ts` 추가(Task 4).
2. [high] 프로세스 안 실행기의 캐시된 권한 — 반영. `McpToolContext.turnId` 를 두고, `runTool` 이 도구 호출마다 턴·Job·에이전트·요청자 역할을 다시 읽어 scope 를 다시 교차한다. 강등 뒤 읽기 거부·종료 뒤 directWrite 거부 테스트 추가(Task 1·4).
3. [high] 실패 루프 사용량·COMMIT 누락 — 반영. `runAgentLoop` 에 응답별 `onUsage` 를 두고, 응답마다 원장 행·`UsageEvent`·일일 집계를 한 트랜잭션에 멱등 키 `turn:<id>:resp:<i>` 로 기록한다. DB 기록 자체가 실패하는 경우와 응답 전 중단은 남는 위험으로 적었다(Task 8-6).
4. [high] 예약·확정 이중 계산, 월 경계, 실제가 예약 초과 — 반영. 커밋 때 `LEAST(cost, 남은 예약)` 만큼 예약을 사용으로 원자적으로 옮긴다. 청구 월은 예약 월로 고정한다. 초과 규칙 = 다음 호출 전 TOPUP, 강제 모드에서 실패하면 중단(최대 초과 = 응답 하나).
5. [high] Job·예약·턴 사이 장애 — 반영. `createJobWithTurn` 이 셋을 한 트랜잭션으로 만든다. `recoverJobs`·미정산 정산을 tick 에 두었다. 플래그는 새 Job 만 막고 진행 중 Job 은 끝까지 처리·정산한다. 롤백 전 드레인 절차를 Task 9 에 넣었다.
6. [high] 재분류 부분 반영 — 반영. 행 잠금(`FOR UPDATE`) 트랜잭션 안에서 버전 확인 → `learnRule(tx)` → 4칸 한 번에 갱신 순서로 한다. 버전에 `isTransfer`·`matchedRuleId` 를 포함한다. `learnRule` 에 선택 tx 인자를 더해도 다른 호출처 둘은 그대로다. 실제 DB 경합·학습 실패 테스트 추가.
7. [high] 카드 역순 갱신 — 반영. 점유 id 조건부 완료 기록을 하고, 점유를 잃은 늦은 완료와 애매한 결과는 `cardRenderedVersion=0` 으로 더럽혀 다음 tick 이 최신 상태로 다시 덮는다. 렌더는 항상 점유 뒤 최신 DB 로 한다. 역순 완료 테스트 추가.
8. [medium] 승인 건수 신호 누락 — 반영(크론 재조정 방식). tick 의 `reconcileJobCards` 가 실제 승인 대기 수(만료 제외)와 `cardApprovalCount` 를 비교해 버전을 올린다. `syncSlackDecision` 훅은 쓰지 않는다(좌표 없으면 일찍 반환하기 때문). 지연은 최대 5분이고, 즉시성은 `createPendingAction` 의 최선 노력 신호로 보완한다. 원자적 연결 대신 이 방식을 고른 이유는 제안 상태 전이 지점이 생성·결정·만료·자동 반려로 흩어져 있어서다.

## Codex 2차 리뷰 반영 (2026-12-13, needs-attention, 지적 4건 — 반영 4, 보류 0)

1. [high] 잠금 순서 역전 — 반영. 공통 순서를 정했다: 스레드 잠금 → Job → 턴 → 자격 → 에이전트·토큰·구성원 → 크레딧 칸. 지금 autoGate 는 에이전트 → 자격 순서이고 finishTurn·expireOne 은 턴 → 자격 순서다. 작업 자격 경로의 autoGate 와 finish·expire·claim·cancel 을 이 순서로 맞춘다. `withTxRetry`(P2034, P2010 의 40P01·40001, 3회) 재시도 규약을 두고, 실제 DB 동시 실행 테스트 `lock-order.e2e.test.ts` 를 넣었다.
2. [high] 늦은 응답 전에 예약 반환 — 반영. `creditHoldUntil`(beginCall/commit/endCall)로 진행 중 호출을 표시한다. `settleJob` 은 hold 가 비었거나 만료됐을 때만 정산한다. 취소는 정산하지 않는다. 커밋과 정산은 Job 잠금으로 직렬이다. hold 만료 뒤 늦은 커밋은 `late=true` 로 기록한다. 취소 직후 신규 예약 경합 테스트를 넣었다.
3. [high] 응답별 기록이 Job·1c 에 묶임 — 반영. 1a 에 Task 0 을 새로 두었다. `runAgentLoop` 의 `onUsage` + `recordResponseUsage`(`UsageEvent.idempotencyKey`)로 실행기 턴과 내장 봇 모두 응답마다 기록한다. 1c 는 같은 트랜잭션에 원장을 덧붙인다. 1c 배포 전 드레인 절차와, RESERVE 없는 Job 의 전환 경로를 정했고 배포 경계 테스트를 넣었다.
4. [high] 재조정 50건 고정으로 굶주림 — 반영. `cardReconciledAt` 순환 커서와 `cardDirtyAt` FIFO 를 쓴다. Job 정리를 새 크론 `/api/cron/agent-jobs-tick` 으로 떼어 기존 tick 의 `drainThread` 예산과 분리했다. 280초를 단계별 몫(40/60/120/60초, 남은 시간 이월)과 단계별 최소 처리량으로 나눴다. 130건 순환·backlog 테스트를 넣었다.

## Codex 3차 리뷰 반영 (2026-12-13, needs-attention, 지적 3건 — 반영 3, 보류 0)

1. [high, 1a 차단] 게이트 뒤 트랜잭션 밖 실행 — 반영(범위를 줄이는 안). 작업 자격의 바로 실행은 `executeInTx` 를 선언한 내부 액션에만 허용하고, 게이트 잠금·검증·전이·쓰기·EXECUTED 기록을 한 트랜잭션에서 끝낸다(1a 대상: 재분류 `learn:false`, 공고 초안 수정). 나머지 내부 액션은 작업 자격에서 승인 대기로 바뀐다(릴리스 노트, 미결정 16). 외부 쓰기는 작업 자격에서 바로 실행되지 않으므로 EXECUTING 상태는 만들지 않는다. 취소는 이미 승인된 외부 쓰기를 멈추지 않고 "결과 확인"으로 보여 준다. 게이트 직후 멈춤 + 취소 경합 테스트 `execute-auto-gate-tx.e2e.test.ts` 를 추가했다(Task 1-7).
2. [high, 1b 전] 새 크론 실행 시간 — 반영. `vercel.json` `functions` 에 `agent-jobs-tick` `maxDuration: 300`(선례 `agent-gateway-tick`)을 넣고, 단계별 6초 시작 조건을 두었다. 앞 단계가 예산을 소진하는 통합 테스트와 설정 검사 테스트를 추가했다(Task 6-5).
3. [high, 1c 전] hold 만료가 기록 완료를 보장하지 않음 — 반영. 시간 기반 `creditHoldUntil` 을 `creditCall` 상태로 바꿨다. 호출 전에 내구성 있게 기록하고, 커밋·오류 확정·복구 확정으로만 지운다. 정산은 상태가 있으면 시간과 상관없이 기다린다. 5분 유예 뒤 복구는 예약 반환이 아니라 ESTIMATE 추정 커밋으로 확정하고, 늦은 실제 커밋은 차액만 반영한다. 커밋 지연 경합 테스트를 추가했다(Task 8). 2차 반영 2번의 `creditHoldUntil`·`late` 정산 서술은 이것으로 대체한다.

## Codex 4차 리뷰 반영

- [high, 1a] executeInTx 롤백 뒤 PENDING 고착 — 반영. 롤백 직후 조건부 갱신으로 FAILED, stale 이면 idempotencyKey 해제, 실제 DB 재제안 테스트 추가(Task 1 7절).
- 1b 착수 전 조건: 단계별 최소 처리량과 300초 제한이 동시에 성립하는지 검증(Task 9 운영 확인).
- 1c 착수 전 조건: creditCall 복구 확정(ESTIMATE)과 늦은 실제 커밋의 경합 검증.

## 1a 코드 리뷰 반영 (2026-12-13)

opus 코드 리뷰(막는 문제 2·중요 3·사소 6)와 Codex 적대적 리뷰 2회(1차 high 3, 2차 high 2·medium 1)를 반영했다.

- 반영: 운영 풀 max=1 교착(트랜잭션 안 전역 prisma 제거, 감사 행을 게이트 트랜잭션 전에 생성, pool=1 e2e), executeInTx 액션은 플래그와 무관하게 게이트 트랜잭션 안에서 실행, snapshot·기준 버전을 RepeatableRead 트랜잭션 한 번으로 읽기(ABA 제거), 해석 불가 정책 규칙 fail closed, 사용량 기록 실패 시 1회 재시도 후 턴 실패, 감사 행 denied 마무리, 테스트 env 복원.
- 보류(알려진 한계): `AGENT_ROLE_CEILING` 꺼짐 상태에서 executeInTx 가 없는 턴 자동 액션 5종(seller-hub.reorder.plan.create, seller-hub.keywords.update, sales-content.setup.apply, coupang-ads.analysis.trigger, recruiting.posting.create_draft)은 게이트 커밋 뒤 실행 직전에 턴·자격을 재확인하지만, 재확인과 쓰기 사이 짧은 경합은 남는다. 1a 이전부터 있던 경로이고(이번에 좁아짐), 플래그를 켜면 이 5종은 BLOCKED(승인 대기)로 바뀌어 사라진다. 플래그 켜기 결정 때 함께 닫는다.
- 보류: UsageEvent 고유 인덱스 CONCURRENTLY(배포 전 표 크기 확인), banned_words 검사 범위를 본문 필드로 좁히기(정책 규칙 실사용 전).
- 플래그와 무관한 동작 변경(릴리스 노트): 턴 도구 호출마다 턴 RUNNING·마감 전·에이전트 ACTIVE·요청자 멤버 재검증(호출당 DB 왕복 1회 추가), 턴 경로 게이트가 AgentTurn 을 잠그고 withTxRetry 로 감싼다.

## 1b 코드 리뷰 반영 (2026-12-13)

Task 4·5, Task 6·7 각각 opus 코드 리뷰와 Codex 적대적 리뷰(총 4회)를 거쳤다.

- 반영: claim catch 를 자격 발급 실패로 좁힘, 종료 Job claim 거부, Job 턴의 비-executeInTx 자동 실행 차단, 고아 Job 복구를 스레드·Job 잠금으로 직렬화, 대화 기록을 DONE 전이 트랜잭션에서 저장(실패 시 1회 재시도 후 기록 없이 DONE)·appendConversation 행 잠금으로 갱신 유실 방지, 카드 POSTING 상태(게시 중 중단 복구)·검색 불가 스레드 1회 미룬 뒤 게시, Slack 응답 본문 읽기 시간 제한, 취소 버튼 즉시 응답 후 after() 처리·실패 시 ephemeral 안내·취소 답글 즉시 전달, 크론 295초 상한과 후속 단계 시간 예약, reconcile SKIP LOCKED, 적체 수 보고.
- 보류: 크론 항목 실행 중 강제 중단(Codex 4차). 항목 시작 전 검사만 하므로 DB 잠금 대기가 길면 함수가 플랫폼 제한(300초)으로 끊길 수 있다. recoverOne 은 Prisma 대화형 트랜잭션 기본 timeout(5초)으로 묶이고, 끊긴 실행은 카드 리스 만료·멱등 처리로 다음 5분 실행이 이어받는다. 운영 크론 기록에서 300초 초과가 보이면 statement_timeout 을 붙인다.
- 보류: 취소 요청의 내구성 큐(Codex 4차). after() 처리 중 프로세스가 죽으면 취소가 유실될 수 있으나, 사용자는 카드가 그대로라 다시 누를 수 있다. 오류는 ephemeral 로 알린다.
- 보류: 마이그레이션의 AgentTurn 인덱스·FK 생성 잠금(표가 작다, 한가한 시간 배포).

## 1c 코드 리뷰 반영 (2026-12-13)

opus 1회(blocking 1·important 3·nit 5)와 Codex 2회(1차 high 4, 2차 high 1)를 거쳤다.

- 반영: beginCall 을 한 Job 잠금으로 합침(종료·정산 Job 은 stop, 필요 시 TOPUP, creditCall 기록 — 종료 Job 예약 누수 제거), 강제 모드에서 STEP·RESERVE 설정 누락 fail-closed(reason config), 원장이 만드는 월 칸이 ensureCreditRow 의 env 포함량을 따름, tick 정산·복구를 예산 순회로 옮기고 항목별 오류 격리, 복구 후보는 유예 조건을 SQL 에서 LIMIT 앞에 적용, endCall 실패 1회 재시도·로그, 가격·설정 미비 안내 분리, 예약 흔적 없는 고아 Job 도 예약.
- 보류: 계속 실패하는 정산·복구 항목이 후보 앞자리를 점유(Codex 2차). 뒤 Job 이 막히려면 101건 이상 지속 실패하거나 실패 항목이 단계 예산을 소진해야 한다. 실패는 jobId 와 함께 로그에 남는다. 운영 로그에 반복 실패가 보이면 실패 항목에 재시도 시각을 둔다.
- 보류: tick 항목별 timeout 없음(멈춘 DB 호출이 그 단계 나머지를 늦춤, 다음 실행이 이어받음).
- 강제 켜기 전 운영 설정: AgentModelPrice 행(사용 모델 전부), 월 포함량(WorkspaceAiCredit.agentCreditQuotaMicroUsd 또는 AGENT_CREDIT_MONTHLY_QUOTA_MICROUSD), AGENT_CREDIT_RESERVE_MICROUSD, AGENT_CREDIT_STEP_MICROUSD(양수 필수), 관찰 모드 1주 대조(원장 COMMIT 토큰 = UsageEvent 토큰, 종료 Job 예약 0).
