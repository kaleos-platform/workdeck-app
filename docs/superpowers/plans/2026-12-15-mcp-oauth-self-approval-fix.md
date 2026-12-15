# MCP OAuth 자가 승인·권한 상한 수정 계획 (제품 구조 v2 D4)

설계: `docs/superpowers/specs/2026-12-15-agent-product-v2-design.md` D4. 작성 2026-12-15.

## 목표

개인 에이전트(OAuth MCP 연결)가 만든 쓰기 제안은 **OWNER 가 그 구성원에게 준 바로 실행 범위(D8 신뢰 계정) 안일 때만** 바로 실행되고, 아니면 사람이 승인 화면에서 눌러야 실행된다. OAuth 사용자의 scope 는 **플래그와 무관하게** 현재 Space 역할 상한을 넘지 않는다.

## 현행(origin/develop 대조)

- `src/lib/mcp/auth.ts` `resolveUserPrincipal`
  - 연결 안 된 클라이언트 → `actor: user`, `scopes: ALL_SCOPES`(역할 무관, 99-101행).
  - 연결된 클라이언트(`SpaceAgent.oauthClientId`) + 구성원 → `actor: integration`, 저장 scope 그대로(역할 무관, 77-90행).
  - 요청마다 `verifyToken`(210행) 에서 다시 불린다 → 역할은 요청마다 새로 읽힌다.
- `src/lib/agent/tools/run-tool.ts` `buildToolContext`(턴 아님): `user` 면 `authenticatedUserId = actor.id`, `integration` 이면 `= requesterUserId`. 턴 자격(Hermes·Workdeck 실행기)은 `authenticatedUserId` 를 넣지 않는다.
- `src/lib/agent/actions/create.ts` `tryAutoExecute`(91-134): `user` 는 본인이 결정자로 바로 실행, `integration` 은 에이전트 scope 가 있으면 인증 구성원이 결정자로 바로 실행, `agent` 는 `writeGrants` 부여자가 결정자.
- `user` 행위자는 OAuth MCP 경로에서만 생긴다(웹 POST 는 `authenticatedUserId` 가 없어 이미 승인 대기). `integration` 은 OAuth(연결된 클라이언트) 와 `AgentToken`(`verifyAgentToken`, `kind=integration`) 두 곳에서 생긴다. 단 `AgentToken` principal 에는 `requesterUserId` 가 없어 `buildToolContext` 가 `authenticatedUserId` 를 넣지 않으므로 **지금도 바로 실행되지 않는다**(`tryAutoExecute` 의 `kind !== 'agent' && !authenticatedUserId` 분기). 그래서 `integration` 분기를 지워도 AgentToken 연동의 동작은 바뀌지 않는다 — 회귀 테스트로 고정한다(Codex 3차 1). `source` 는 Hermes 에이전트 토큰 호출도 `'MCP'` 라 구분에 못 쓴다.

## 변경

### 1. 바로 실행: `user`·`integration` 은 신뢰 계정 범위일 때만

검사는 두 곳에 둔다. 최종 판정은 **`approveAndExecute` 게이트 트랜잭션(`execute.ts` `runGate`)** 이고, `create.ts` `tryAutoExecute` 의 사전 검사는 빨리 거르는 용도다(Codex 4차 2).

**사전 검사(`create.ts` `tryAutoExecute`)** — `user`·`integration` 분기에서 결정자 구성원(`authenticatedUserId`)의 `SpaceMember.autoExecGrants[def.scope]` 가 없으면 `return {}`(승인 대기).

**최종 게이트(`execute.ts` `runGate`, autoGate.kind = user·integration)** — 지금도 결정자 `SpaceMember` 행을 `FOR UPDATE` 로 잠근다. 같은 잠금 안에서:
1. 잠근 행의 `autoExecGrants[requiredScope]` 를 다시 읽는다. 없으면 전이하지 않는다(PENDING 유지). 해제 API 는 같은 행을 `UPDATE` 하므로 이 잠금과 직렬화된다 → 해제 직후 진행 중 요청도 막힌다.
2. **하루 한도(Codex 4차 1):** 같은 트랜잭션에서 `AgentPendingAction` 중 `decidedBy = 결정자`, `autoExecuted = true`, `actorType IN (user, integration)`, `decidedAt ≥ 오늘 0시(KST)`, `status IN (APPROVED, EXECUTED, FAILED)` 건수를 센다. 한도(`AGENT_TRUSTED_DAILY_LIMIT`, 기본 50) 이상이면 전이하지 않는다. 전이(`APPROVED` + `autoExecuted`)가 같은 트랜잭션이고 구성원 행 잠금이 같은 구성원의 게이트를 줄 세우므로, 동시 요청도 한 건씩 세어진다. 진행 중(APPROVED)·실패(FAILED)도 자리로 센다(재시도는 새 제안 = 새 자리).
3. **결정자 역할(Codex 4차 3):** 지금 `deciderDenial`(게이트 전)과 게이트 안 역할 검사는 `requiredDecisionRole`(기본 ADMIN)을 요구해 MEMBER grant 가 막힌다. 규칙: autoGate.kind 가 user·integration 이고 잠근 행에 유효한 grant 가 있으면 **필요 역할이 ADMIN 일 때 grant 가 역할을 대신한다.** 필요 역할이 OWNER 인 액션(지출 `spendKrw` 등)은 grant 로 대신하지 않는다(OWNER 본인이 아니면 승인 대기). 게이트 전 `deciderDenial` 에도 같은 예외를 autoGate 일 때만 적용한다(사람 승인 경로는 무변경).
- 그대로 두는 것: 외부 작업은 게이트 안에서도 막힘(`execute.ts` `opts.autoGate && isExternalAction(pre)`), 정책 `require_approval`+autoGate 는 막힘, 알림 대상 없으면 승인 대기, `integration` 은 에이전트 scope 도 필요, `agent` 분기 무변경.
- **표시(Codex 4차 4):** 새 칸 없이 기존 `AgentPendingAction.autoExecuted = true` + `actorType IN (user, integration)` 이 "신뢰 계정 바로 실행"이다(에이전트 바로 실행은 `actorType = agent`). Slack 실행 알림 문구도 이 조건으로 붙인다.
- **부여자 강등:** grant 는 OWNER 의 회사 결정으로 보고, 부여한 OWNER 가 강등·탈퇴해도 남는다. 어느 OWNER 든 해제할 수 있다. 받은 구성원이 Space 에서 빠지면 행과 함께 사라진다.

### 1-1. 스키마·관리 API

- 마이그레이션: `SpaceMember.autoExecGrants Json @default("{}")`(추가만, 기본값 있음 → 무중단).
- `PUT /api/spaces/[spaceId]/members/[userId]/auto-exec` — **OWNER 만**(쿠키 세션, 현재 역할 재조회). body `{ scopes: Scope[] }` → `{ [scope]: { grantedBy, grantedAt } }` 로 덮어쓴다. `secret:*` 는 거부. 빈 배열 = 해제. **grant 변경과 `AdminAuditLog`(행위자, 대상, 이전·이후 scope)를 같은 트랜잭션에서 커밋**한다. 감사 쓰기가 실패하면 grant 도 롤백(Codex 4차 4). 대상 `SpaceMember` 행을 `FOR UPDATE` 로 잠그고 쓴다(게이트와 직렬화).
- 화면(구성원 설정의 토글)은 **다음 PR** — UX 변경이라 `ui-plan` 미리보기로 합의 후. 그 전까지는 지정이 없으니 모든 OAuth 제안이 승인 대기다(운영 조회: 최근 30일 바로 실행 5건, 워크덱 Space 뿐). 필요하면 배포 직후 에디 승인을 받아 API 로 에디 계정에 지정한다.

### 2. OAuth 사용자 scope 에 역할 상한 항상 적용 (`auth.ts`)

- `asUser`: `memberships` 조회에 `role` 을 더하고 `scopes: [...roleCeiling(role)]`.
- `integration`: `parseStoredScopes(bound.scopes).filter(s => roleCeiling(member.role).includes(s))`.
- `roleCeilingEnabled()` 를 보지 않는다(이 경로는 항상).

## 영향(되돌리기 전 확인할 것)

- **바로 실행이 지정제로 바뀜:** 지금 개인 에이전트 쓰기는 무조건 바로 실행된다. 바뀐 뒤에는 OWNER 가 지정한 구성원·scope 만 바로 실행되고 나머지는 승인 대기(Slack 승인 메시지·웹에서 한 번 누름).
- 배포 전 운영 확인: 완료(아래 운영 조회 결과).
- MEMBER 의 OAuth scope 에서 `secret:*` 가 빠진다(지금은 플래그 켜진 턴 경로만 빠짐). 비밀값 도구를 개인 에이전트로 쓰던 MEMBER 가 있으면 막힌다 — 의도된 변화.
- Hermes·Workdeck 실행기(턴 자격, `agent`)는 변화 없음.

## 테스트

`src/lib/agent/actions/__tests__/create-auto-execute.test.ts`
- 기존 `integration: 인증된 구성원이 결정자…`, `user(구성원 본인 세션): … 바로 실행` 두 테스트: 지정 없으면 **승인 대기**, `autoExecGrants[scope]` 있으면 바로 실행으로 나눈다.
- 지정은 있으나 다른 scope → 승인 대기. 하루 한도 도달 → 승인 대기. 외부 작업·정책 require_approval → 지정 있어도 승인 대기.
- 게이트 경합: 한도 49건 상태에서 동시 바로 실행 2건 → 1건만 실행, 1건 PENDING. 사전 검사 통과 직후 grant 해제 → 게이트에서 PENDING.
- MEMBER grant: 실제 내부 액션(예: `finance_classify_transactions`)으로 MEMBER + grant → 바로 실행, grant 없음 → PENDING, 외부 액션 → PENDING, OWNER 필요 액션(지출) → PENDING.
- 사람 승인 경로(웹·Slack)의 MEMBER 승인 거부는 그대로(`deciderDenial` 예외가 autoGate 에만 적용되는지).
- auto-exec API: 감사 쓰기 실패 주입 → grant 변경 없음.
- auto-exec API: OWNER 아니면 403, `secret:*` 포함 400, 다른 Space 구성원 404, 정상 덮어쓰기·해제.
- `agent` 바로 실행 테스트는 그대로 통과.
- 정책 `require_approval`·외부 액션 테스트 그대로.

- 새: `integration` + `actorTokenId`(AgentToken) + `authenticatedUserId` 없음 → 변경 전후 모두 승인 대기(Codex 3차 1).

승인 경계 부정 테스트(Codex 3차 2) — `app/api/agent/actions/[actionId]/route.ts`·`bulk/route.ts`
- 쿠키 세션 없이 `Authorization: Bearer <OAuth 토큰>` 만 보낸 단건·일괄 승인 → 401/403, 제안은 PENDING 유지.
- 정상 웹 세션(ADMIN)의 승인 → 실행. Slack 승인 경로는 기존 테스트가 검증된 Slack 사용자만 받는지 확인(없으면 추가).

`src/lib/mcp/__tests__/auth.test.ts`(Codex 3차 3)
- 기존 `findMany` fixture(`{ spaceId }` 만 반환)를 모두 `{ spaceId, role }` 로 고치고 scope 기대값을 역할 상한 기준으로 갱신.
- 서로 다른 역할의 Space 2개 + `x-workdeck-space-id` 헤더 → **헤더로 고른 Space 의 역할** 상한이 적용.
- 연결 안 된 MEMBER → scope 에 `secret:*` 없음, ADMIN → 전부. `AGENT_ROLE_CEILING` 미설정·`'0'` 둘 다.
- 연결된 integration + MEMBER → 저장 scope ∩ MEMBER 상한.
- 역할 ADMIN→MEMBER 변경 후 같은 토큰 재요청 → 좁아짐(모의 `spaceMember` 응답 바꿔 재호출).

검증 명령: `NODE_OPTIONS=--max-old-space-size=8192 npx tsc --noEmit`, 위 두 파일 + `run-tool.test.ts`·`write-tools-requester.test.ts` jest, 바뀐 파일만 prettier.

## 운영 조회 결과(2026-12-15, 에디 승인 읽기 전용)

최근 30일 OAuth 제안: 워크덱 Space `user` 5건 모두 본인 바로 실행, 의식주의 `integration` 17건 모두 사람 승인(바로 실행 0), 한빛인력 `user` 1건 거부. 영향 작음.

## 배포·롤백

- develop PR → release 브랜치(main 에서 cherry-pick) → main. 마이그레이션 1건(칼럼 추가), 플래그 없음.
- 롤백(Codex 3차 4): revert 하면 자가 승인·역할 우회가 **다시 열린다**. 그래서
  1. 기본은 revert 대신 수정 배포(fix-forward).
  2. 꼭 revert 해야 하면 먼저 Vercel production 에 `MCP_ALLOWED_CLIENT_IDS` 를 쓰는 클라이언트만(또는 존재하지 않는 값으로) 설정해 연결 안 된 OAuth 클라이언트를 막고 재배포한 뒤 revert 한다(연결된 integration 은 바인딩 경로라 이 값으로 안 막힌다 — 그 경우 해당 `SpaceAgent.status` 를 비활성화, 운영 DB 쓰기라 에디 승인).
  3. 배포 기간에 생긴 PENDING 제안은 그대로 둔다(정상 승인 대기). 롤백 뒤 `actorType IN ('user','integration')` PENDING 목록을 조회해 승인자에게 알린다.
  4. 롤백 후 보안 확인: 연결 안 된 OAuth 토큰으로 쓰기 제안 → 차단 또는 승인 대기인지 확인.
- 배포 뒤: 에디님 Claude 커넥터로 쓰기 제안 하나 → Slack 승인 메시지 확인 → 승인 → 실행 확인.

## 하지 않는 것

- `job_*` 위임 도구, 지식 저장소(설계 D1·D2·D4-1 — 다음 계획).
- 연결 안 된 클라이언트 거부(미결정 6).
- MEMBER 상한 표 재정의.

## Codex 검토 반영(2026-12-15 3차, 4건 모두 반영)

1. [high] integration 은 AgentToken 에서도 생김 → 지금도 바로 실행 안 됨을 코드로 확인, 회귀 테스트 추가.
2. [high] 승인 API 부정 테스트 없음 → OAuth bearer 만으로 단건·일괄 승인 거부 테스트.
3. [medium] 기존 auth fixture 에 role 없음 → fixture 갱신, 다중 Space 헤더 선택 테스트.
4. [medium] revert 가 취약점을 되살림 → fix-forward 기본, revert 전 `MCP_ALLOWED_CLIENT_IDS`·SpaceAgent 비활성화, PENDING 처리, 롤백 후 확인.

## Codex 검토 반영(2026-12-15 4차, 4건 모두 반영)

1. [high] 하루 한도 경합 → 게이트 트랜잭션 안에서 구성원 행 잠금 + APPROVED 포함 집계(전이와 같은 트랜잭션).
2. [high] 해제가 실행 직전에 반영 안 됨 → 게이트 안에서 잠근 행의 grant 재확인, 해제 API 같은 행 잠금. 부여자 강등 정책 명시.
3. [high] MEMBER grant 가 결정자 역할 검사에 막힘 → autoGate·유효 grant 일 때 ADMIN 요구를 대신, OWNER 요구 액션은 제외.
4. [medium] 감사 원자성·표시 → grant 변경과 감사 같은 트랜잭션, 기존 `autoExecuted`+`actorType` 으로 표시.

## 코드 리뷰 반영(2026-12-15, opus)

- [MEDIUM] 하루 한도가 Space 가 다른 동시 요청에서 줄 서지 않음 → 집계를 Space 단위(`spaceId` 조건)로 바꿔 잠금 단위와 맞춤. 한도는 "구성원 × Space 하루 50건".
- [LOW] 집계 인덱스 → `AgentPendingAction(spaceId, decidedBy, decidedAt)` 인덱스 추가(같은 마이그레이션).
- [LOW] 경합 테스트는 모의 count 라 직렬화를 증명하지 못함 → 단위 테스트는 경계값만, 동시 2건 경합은 배포 후 dev DB 확인 항목으로 남김.
- [LOW] auto-exec API 의 MFA 비상 해제 → 이웃 정책 변경 라우트(approval-limit)와 같은 `requireAal2({ ignoreUserFlag: true })` 유지(비상 해제는 MFA 장애 때 운영 수단).
- [질문] 받은 구성원이 강등돼도 grant 유지 → 의도. grant 는 OWNER 가 그 사람에게 준 업무 범위라 역할과 독립. OWNER 가 해제한다. MEMBER 에게도 줄 수 있는 설계와 일관.
