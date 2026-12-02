# 에이전트 의견 접수 (feedback_submit) — 트랙 B1 (2026-12-02)

배경: kaleos-ax-project `docs/plans/2026-12-02-kaleos-aml-plan-split-review.md`의 "SSOT 원칙 대조와 트랙 B 수정"이다.
- 고객사 운영 에이전트(예: 의식주의 에밀리)가 Workdeck 제품 문제를 고객 "의견 남기기"와 같은 수준으로 접수한다.
- 원칙: 데이터 원본은 Workdeck(`UserFeedback`), Slack은 기존 알림, 처리는 `/admin/feedback`.
- Kaleos의 처리 의무는 없다(고객 의견과 동일).

## 목표

1. SpaceAgent가 MCP 도구 `feedback_submit`으로 기존 `UserFeedback`에 의견을 저장한다. 승인 큐는 거치지 않는다. Workdeck 안에서 끝나는 쓰기이고, `sc_request_post`와 같은 패턴이다.
2. 기존 Slack 알림(`notifyFeedbackSlack`)과 관리자 목록·상세를 그대로 탄다. 접수자는 "에이전트 X (Space Y)"로 표시한다. 요청자는 기록하지 않는다(아래 Codex 1).
3. 관리자 목록에 출처 필터(사용자·에이전트)를 추가한다.

## 범위 밖

- 접수자에게 결과 알림, 에이전트·직원의 상태 조회 화면
- Slack 버튼 처리(B2)
- 채택·개선 작업 연결
- 첨부(에이전트 접수는 첨부 불가)
- 에밀리 지침 변경(AML Hermes 설정, 별도 승인)

## 현재 구조 (origin/develop e4de07b7)

- **모델:** `UserFeedback`(`prisma/schema.prisma:5325-5346`)
  - `userId String` 필수, `user` onDelete Cascade, `spaceId?` SetNull.
  - 인덱스 `[userId]`·`[spaceId]`·`[createdAt]`·`[status,closedAt]`.
- **사용자 접수:** `app/api/feedback/route.ts` → `src/lib/feedback/submit.ts`
  - 입력 검증은 `feedbackInputSchema`(`policy.ts:26-30`), 빈도는 `checkRateLimit`(메모리).
  - 알림은 `after(() => notifyFeedbackSlack(...))`(`submit.ts:135-146`).
  - `FeedbackNotifyInput.userEmail: string`(`notify.ts:13-22`).
- **관리자 화면:**
  - `app/admin/feedback/page.tsx:39,66`, `[id]/page.tsx:19,36`가 `user.email`을 쓴다.
  - `feedback-table.tsx:26,120,160`, `feedback-detail.tsx:38,148`이 email을 필수로 받는다(mailto).
  - 필터는 type·status(`page.tsx:14,20-22`).
- **MCP:**
  - `ToolDefinition`(`src/lib/agent/tools/types.ts:31-38`), 등록 위치는 `tools/index.ts:25-39`.
  - scope 검사는 `run-tool.ts:175-220`. scope 목록(`identity/principal.ts:7-27`)에 feedback은 없다.
  - scope가 null인 도구는 whoami·slack_post만 허용된다(`__tests__/scope-contract.test.ts:7-9`).
  - scope 부여 UI는 `src/components/integrations/agent-tokens-card.tsx:57-67`(DECK_ROWS).
- **재사용:**
  - `assertUnderRate`(`src/lib/agent/rate.ts:17-35`, ToolAuditLog 기반이라 여러 인스턴스에서 유효).
  - `describeActors`(`src/lib/agent/actions/actor-label.ts:16-61`, 에이전트·요청자 표시).

## 변경 파일

1. **`prisma/schema.prisma` + 마이그레이션**
   - `userId String?`로 바꾼다. `user` 관계는 nullable, onDelete Cascade는 유지한다(사용자 행 삭제 시 그 사용자 의견 삭제).
   - 추가 컬럼:
     - `agentId String?` + `agent SpaceAgent? @relation(onDelete: SetNull)`
     - `agentLabel String?`: 접수 시점의 에이전트 이름 스냅샷.
   - 인덱스 `[spaceId, agentLabel, createdAt]`를 추가한다(빈도 집계용).
   - SQL CHECK로 출처를 배타적으로 강제한다.
     - 사용자 접수: `userId IS NOT NULL AND agentId IS NULL AND agentLabel IS NULL`
     - 에이전트 접수: `userId IS NULL AND agentLabel IS NOT NULL AND length(btrim(agentLabel)) > 0`
     - `agentId`는 에이전트 접수에서도 null일 수 있다. SpaceAgent가 삭제돼 SetNull이 돼도 label이 남아 CHECK를 통과한다(Codex 5).
   - 기존 행은 모두 userId가 있고 agent 칸이 null이라 CHECK를 통과한다. 마이그레이션은 컬럼·CHECK 추가와 NOT NULL 해제뿐이다(migration-lint 확인).
   - SpaceAgent에 역관계를 추가한다.
2. **`src/lib/agent/identity/principal.ts`:** scope `feedback:write`를 추가한다.
   - `agent-tokens-card.tsx` DECK_ROWS에 "Workdeck 의견 보내기" 행을 추가한다(쓰기만, 읽기 없음).
   - 내장 system 에이전트의 ALL_SCOPES에는 자동으로 포함된다. system actor는 도구에서 거부한다(아래).
   - **Slack 게시 자격에서 제외한다(Codex 2):** `isDeckWriteScope`(`principal.ts`)는 `secret:`을 뺀 모든 `:write`를 업무 쓰기로 보고, `canPostSlack`이 이를 근거로 `slack_post`를 허용한다. `feedback:write`도 `secret:`처럼 업무 쓰기에서 제외한다. 계약 테스트에 "feedback:write만 가진 토큰은 slack_post 거부"를 넣는다.
3. **`src/lib/agent/tools/feedback-tools.ts`(신규) + `tools/index.ts` 등록**
   - `feedback_submit`, `mode: 'write'`, `scope: 'feedback:write'`.
   - 입력(zod):
     - `type`: FEATURE·BUG·QUESTION·OTHER(REVIEW 제외)
     - `feature`: ≤100자
     - `steps`: ≤2000
     - `expected`: ≤1000
     - `actual`: ≤1000
     - `pagePath?`: 기존 정규화 재사용
     - 그 밖에 `requesterSlackUserId`·`workId`는 runTool 공통 입력이다.
   - 서버가 템플릿으로 `body`를 만든다: "기능: …\n재현: …\n기대: …\n실제: …", 5000자 이하. 자유 본문은 받지 않는다(실데이터 혼입·지시문 혼입을 줄임).
   - 실행 조건:
     - `ctx.actor.type`은 `agent` 또는 `integration`만 허용하고, `user`·`system`은 거부한다.
     - `spaceId`와 `agentId`는 ctx에서만 정한다(입력에 없음).
     - **요청자는 기록하지 않는다(Codex 1).** `requesterSlackUserId`는 호출자가 넣는 값이라, 구성원 조회만으로는 그 사람이 실제로 요청했다는 증명이 안 된다. B1에서는 요청자 칸을 두지 않는다. 필요하면 B2에서 검증 가능한 경로(인증된 사용자 세션 등)로 추가한다.
   - **빈도(Codex 4):** 감사 로그 count 대신, 성공 접수만 세는 트랜잭션 제한을 쓴다.
     - 트랜잭션 안에서 `pg_advisory_xact_lock(hashtext('feedback:'||spaceId))`를 잡는다.
     - 같은 Space의 최근 24시간 에이전트 접수(`agentLabel IS NOT NULL`)를 센다.
     - **Space당 하루 10건**이 넘으면 거부하고, 아니면 insert한다.
     - Space 단위라 에이전트를 여러 개 만들어도 한도가 늘지 않는다. 거부된 호출은 세지 않으므로 재시도로 기간이 늘어나지 않는다.
   - 저장 뒤 `after()`로 알림을 보낸다(아래 4). 응답은 `{ id, status: 'NEW' }`. 관리 링크는 돌려주지 않는다(고객 Space에 관리자 URL 노출 방지).
4. **`src/lib/feedback/notify.ts`**
   - `userEmail: string`을 `submitter: string`(표시 문자열)로 바꾼다.
   - 사용자 접수는 email, 에이전트 접수는 `에이전트 {agentLabel} · 요청자 {이름|미확인}`이다.
   - 본문은 기존과 같은 이스케이프 경로를 쓴다(구현 때 mrkdwn 이스케이프 여부를 확인하고, 없으면 추가). `submit.ts` 호출부도 맞춘다.
5. **관리자 화면**
   - `page.tsx`·`[id]/page.tsx` 쿼리에 `agentLabel`을 넣는다.
   - 화면에 넘기는 `email: string`을 `submitter: { kind: 'user'|'agent', label, email? }`로 바꾼다.
   - `feedback-table.tsx`·`feedback-detail.tsx`에서 mailto는 사용자 접수일 때만 둔다. 에이전트 접수는 "에이전트" 배지와 Space를 보여 준다.
   - 출처 필터 `?source=user|agent`를 추가한다(`agentId`나 `agentLabel`이 not null이면 agent).
6. **테스트**
   - 도구: actor 종류별 허용·거부, scope 없으면 거부, Space는 ctx에서만, 빈도 제한, body 템플릿·길이.
   - 마이그레이션 후 CHECK: 둘 다 null이면 실패.
   - notify 표시 문자열.
   - 관리자 목록 출처 필터·표시(기존 `feedback-table.test.tsx` 갱신).
   - 사용자 접수 회귀(`app/api/feedback/__tests__/route.test.ts`).
   - scope 계약 테스트 통과.

## 단계 (2회 배포, Codex 3)

**배포 1 — 읽기 호환:**
1. 스키마·마이그레이션(nullable·에이전트 칸·CHECK).
2. 관리자 목록·상세·notify가 `user`가 null인 행(에이전트 접수)을 읽고 표시하도록 바꾼다(email → submitter). 출처 필터도 넣는다.
3. **scope 인식만 먼저 넣는다(2차 Codex 1).** `feedback:write`를 `principal.ts`의 scope 목록에 추가한다. 이렇게 해야 저장된 scope를 읽는 `parseStoredScopes`가 이 값을 알 수 없는 값으로 보고 인증을 실패시키지 않는다. Slack 게시 자격 제외도 이때 넣는다.
   - 부여 UI(DECK_ROWS)와 도구는 배포 2에서 넣는다. 배포 1에서도 Space 관리자 API(`agents` POST/PATCH, MFA)로는 저장될 수 있지만, 도구도 Slack 자격도 없어 효과가 없다(코드 리뷰 LOW).
   - 배포 2에서 `agent-tokens-card.tsx:257`의 자체 쓰기 판정은 `isDeckWriteScope`로 바꿔, `feedback:write`가 "업무 쓰기 바로 실행" 안내에 섞이지 않게 한다(코드 리뷰 LOW).
   - 배포 2에서 `submitterOf` 단위 테스트(user null·label null 방어, 이메일 없는 사용자)를 추가한다(코드 리뷰 LOW).
   - 회귀 테스트: `feedback:write`가 저장된 에이전트가 기존 도구를 정상 인증·사용하는지.
4. 이 시점에는 에이전트 접수 경로가 없다. 기존 사용자 접수 회귀 테스트와 null 행 표시 테스트(fixture)를 통과해야 한다.
5. develop → release → main으로 배포한다.

**배포 2 — 쓰기:** 배포 1이 운영에 나간 뒤에 한다.
1. scope 부여 UI·도구·트랜잭션 빈도 제한 + 테스트(TDD). scope 인식과 Slack 자격 제외는 배포 1에 이미 있다.
   - **요청자 메타 무시(2차 Codex 2):** MCP 라우트는 `requesterSlackUserId`를 `withRequester`로 해석하고, `runTool`은 실행 전에 그 값을 ToolAuditLog에 쓴다. 의견 테이블에 요청자를 안 남겨도 감사 로그에는 위조 가능한 요청자가 남는다.
     - `ToolDefinition`에 `ignoreRequester?: true`를 추가한다. `runTool`은 이 도구에 대해 감사 행을 쓰기 전에 ctx의 `requesterUserId`·`requesterSlackUserId`를 비운다. `feedback_submit`에 지정한다.
     - 통합 테스트: 다른 구성원의 Slack ID를 넘겨도 감사 로그와 의견 행에 요청자가 남지 않는지.
2. develop → release → main으로 배포한다.
3. 롤백은 배포 2만 되돌린다. 배포 1의 화면은 null 행을 계속 읽을 수 있어 깨지지 않는다. 배포 1의 scope 인식이 남으므로 `feedback:write`가 저장된 에이전트도 기존 도구를 계속 쓸 수 있다. 접수만 막으려면 배포 2를 되돌리지 않고 scope 회수만으로 충분하다.
4. preview(dev DB)에서 확인한다.
   - QA Space의 테스트 SpaceAgent 토큰에 `feedback:write`를 부여한다.
   - MCP로 1건 접수한다.
   - dev Slack 웹훅이 있으면 알림을, 없으면 로그를 본다.
   - `/admin/feedback`에서 출처 필터·상세 표시·상태 변경을 확인한다.
5. 위 2회 배포 순서를 지킨다.
6. 운영 적용:
   - Kaleos 운영자가 의식주의 Space의 에밀리 토큰에 `feedback:write`를 부여한다. 고객 Space 설정 변경이므로 에디 승인이 필요하다.
   - 에밀리 지침 변경은 별도로 한다.

## 위험·대응

- **고객 에이전트의 대량·저품질 접수:** 하루 10건 제한, 구조화 입력, 처리 의무 없음. 즉시 중단은 scope 회수나 토큰 폐기로 한다.
- **프롬프트 주입:** 본문은 데이터로만 저장한다. React 텍스트 렌더링, Slack 이스케이프를 쓴다. 이후 Kaleos 에이전트가 의견을 읽어 처리할 때는 본문을 지시로 따르지 않는다는 규칙을 그 도구·지침에 둔다(이번 범위는 접수뿐).
- **개인정보:** 자유 본문과 첨부를 받지 않고, 입력 설명에 "실제 주문번호·고객 정보·매출 수치 금지"를 넣는다. 강제 검출은 하지 않는다.
- **userId nullable로 기존 코드 깨짐:** 조사한 사용처(관리자 2화면·컴포넌트 2개·notify·탈퇴 정리)를 모두 바꾼다. 탈퇴 정리는 null 행을 건드리지 않아 영향이 없다. 타입 검사로 누락을 잡는다.
- **Space 경계:** 저장 Space는 ctx만 쓴다. 관리자 화면은 Kaleos 운영자(FEEDBACK 권한) 전용이다.

## 검증

- jest: 도구·notify·관리자·사용자 접수 회귀·scope 계약
  - feedback:write 단독 토큰의 slack_post 거부
  - 동시 접수 11건 → 10건만 저장(트랜잭션 제한). 에이전트 2개가 같은 Space에서 합산되는지
  - 거부 후 재시도가 한도를 늘리지 않는지
  - 마이그레이션 통합: 사용자 행·에이전트 행 CHECK, 출처 혼합 행 거부, SpaceAgent 삭제 시 SetNull + label 유지로 삭제 성공
  - null user 행을 배포 1 화면이 렌더링하는지
- `tsc`
- migration-lint
- preview에서 4단계 시나리오(캡처)
- 운영: 에밀리 첫 접수 1건이 `/admin/feedback`(출처=에이전트)과 Slack 알림에 나타나는지

## 롤백

- **쓰기 중단:** scope 회수 또는 배포 2 revert. 배포 1 화면은 남아 있어, 이미 저장된 에이전트 행을 계속 보고 처리할 수 있다.
- **배포 1 revert 금지:** 에이전트 행이 하나라도 있으면 구 화면이 `user.email`에서 깨진다. 배포 1을 되돌려야 하면 먼저 에이전트 행을 보존 처리한다. 예: 별도 테이블로 옮기거나 DONE 처리 후 export. 이 절차는 실제 필요 시 계획한다.
- NOT NULL 복원은 하지 않는다.
- **구 인스턴스 혼재:** 배포 2는 배포 1이 전부 나간 뒤에 하므로, 새 행을 구 화면이 읽는 구간이 없다.

## Codex 적대적 검토

1차(2026-12-02) needs-attention, 지적 5건(high 4·medium 1) — 전부 반영.

1. requester가 호출자 제공 Slack ID라 위조 가능 → B1에서 요청자 미기록
2. feedback:write가 `isDeckWriteScope` 경유로 slack_post 권한까지 부여 → 업무 쓰기에서 제외 + 계약 테스트
3. 코드 revert 시 null user 행 때문에 구 관리자 화면 장애 → 배포 1(읽기 호환)·배포 2(쓰기) 분리, 배포 1 revert 금지 명시
4. 감사 로그 count는 원자적 상한이 아님·actor별이라 우회 가능 → advisory lock 트랜잭션, 성공 건만, Space 단위 하루 10건
5. CHECK가 label 없는 에이전트 행 허용 → 삭제 시 SetNull이 CHECK 위반 → 출처 배타 CHECK(에이전트 행은 비어 있지 않은 label 필수)

2차(2026-12-02) needs-attention, 지적 2건(high) — 전부 반영. 반영 후 3차 검토는 하지 않았다(지적 범위가 롤백 호환·감사 메타로 국한, 구현 후 코드 리뷰로 확인).

1. 배포 2 롤백 시 `parseStoredScopes`가 모르는 scope로 인증 실패 → scope 인식은 배포 1에 선반영, 회귀 테스트
2. 공통 감사 로그에 위조 가능한 요청자 기록 → `ToolDefinition.ignoreRequester`로 runTool이 감사 전 요청자 메타 제거, 통합 테스트
