# 어드민 운영자 메뉴별 권한 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 운영자 계정마다 어드민 메뉴별 접근 권한(켜기/끄기)을 어드민 화면 `/admin/operators`에서 부여·회수한다.

**Architecture:** `User.platformRole = OPERATOR`는 "운영자인가"로 유지하고, `User.adminPermissions AdminPermission[]`(Prisma enum 배열)에 메뉴 권한을 둔다. `requireOperator()`가 이미 하는 User 조회 한 번에 권한까지 읽어 `requireAdminPermission(p)`로 판정한다(없으면 404 은닉, MFA 정책 그대로). 이력은 기존 `AdminAuditLog`.

**Tech Stack:** Next.js 16 App Router, Prisma 7(PostgreSQL), Supabase Auth, shadcn/ui, jest.

**Spec:** 이 문서의 "결정 사항" + 와이어프레임 `docs/design/plans/admin-operator-permissions/`(plan.md ①~⑥, 에디 승인 2026-11-29).

## 결정 사항 (에디·관리 세션 합의)

- 권한 단위 = 메뉴별 켜기/끄기(읽기/쓰기 구분 없음). 역할 묶음 없음.
- 저장 = `User.adminPermissions` enum 배열(방법 A). 별도 테이블 없음, 이력은 `AdminAuditLog`.
- 운영자 추가 = 이미 가입된 계정을 이메일로 찾아 지정 + 권한 선택. 첫 어드민 접속 때 기존 정책대로 MFA(aal2) 등록 강제.
- 권한 관리 자체 = `OPERATORS` 권한. 기존 운영자 2명(hello@workdeck.work, eddy.sangwon@gmail.com)은 migration에서 전체 12개.
- 가드(서버에서 강제, UI는 잠금 표시만):
  1. `platformRole` 해제 시 `adminPermissions`도 비운다(+ DB CHECK 제약으로 불변식 보장).
  2. 자기 자신의 `OPERATORS` 회수·자기 운영자 해제 금지.
  3. `OPERATORS` 보유 운영자가 0명이 되는 변경 금지(동시 요청 경합 포함).
  4. 권한 상승 금지: actor는 **자기가 가진 권한만** 남에게 줄 수 있다. 자기 자신의 권한은 **빼기만** 가능(추가 불가). → `OPERATORS`만 가진 계정은 아무 메뉴 권한도 만들어 낼 수 없다.
  5. 운영자 추가는 대상 계정에 **이미 verified TOTP가 등록된 경우에만**(미등록이면 "먼저 워크덱 계정 설정에서 2단계 인증을 등록해야 합니다"). 조회 실패(null)도 거부.
  6. 잠금 획득 후 같은 트랜잭션에서 actor의 현재 `OPERATOR`+`OPERATORS`를 재조회, 없으면 404로 중단(회수된 actor의 대기 요청 차단).
- 화면 = 운영자 목록 표(이메일·이름·2단계 인증 등록 여부·권한 요약·「권한 수정」) + 권한 수정 Dialog(Checkbox 12개, 저장 시 일괄 반영) + 운영자 추가 Dialog + 해제 AlertDialog.
- 대시보드(`/admin`)·계정 설정(`/admin/account`, `POST /api/admin/account/audit`)은 운영자 전원. 대시보드 섹션 카드는 권한 있는 것만. 지표 카드(MetricCards)는 전원(집계 수치만, 개별 데이터 아님 — 구현자 판단 아닌 확정).
- 상단 네비는 권한 있는 메뉴만. 권한 없는 메뉴 URL·API 직접 호출은 404.
- Slack Sentry 버튼(`src/lib/sentry/slack-approve.ts` authorize)은 `OPERATOR` + `ERRORS` 권한 + verified TOTP 등록(웹 aal2를 볼 수 없는 경로라 최소한 등록 여부를 본다, 조회 실패 시 거부).
- `scripts/grant-operator.mjs`는 비상용으로 유지: `grant`는 전체 권한까지 부여(잠김 복구 경로), `revoke`는 권한도 비움. 두 명령 모두 같은 DB 트랜잭션에서 `AdminAuditLog`(action `operator.grant.cli`/`operator.revoke.cli`, actorUserId=대상 id(FK 없음), meta `{ via: 'cli', reason, osUser }`)를 쓰고, `--reason` 필수. `revoke`는 마지막 `OPERATORS` 보유자면 `--force` 없이는 거부.

## 권한 키 ↔ 화면·API 대응 (정본: `src/lib/admin/permissions.ts`)

| enum               | 라벨        | 페이지                                                                    | API                                                                  |
| ------------------ | ----------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| USERS              | 사용자      | `/admin/users`, `/admin/users/[id]`                                       | `api/admin/users/**`                                                 |
| SUBSCRIPTIONS      | 구독 현황   | `/admin/subscriptions`                                                    | `api/admin/subscriptions/**`                                         |
| BILLING            | 결제        | `/admin/billing`, `/admin/billing/[spaceId]`                              | `api/admin/billing/**`, `api/admin/spaces/**`(결제 상세의 초대 카드) |
| DECKS              | 업무 관리   | `/admin/decks`                                                            | (없음)                                                               |
| LEADS              | 도입 신청   | `/admin/leads`                                                            | `api/admin/leads/**`                                                 |
| FEEDBACK           | 의견        | `/admin/feedback`, `/admin/feedback/[id]`                                 | `api/admin/feedback/**`                                              |
| TEMPLATES          | 템플릿      | `/admin/templates`, `/admin/templates/[id]`, `/admin/hiring-upload-sweep` | `api/admin/hiring-templates/**`                                      |
| OPENING_MIGRATIONS | 오프닝 이전 | `/admin/opening-migrations`                                               | `api/admin/opening-migrations/**`                                    |
| INTEGRATIONS       | 플랫폼 연동 | `/admin/integrations`                                                     | `api/admin/platform/**`                                              |
| RECOVERY           | 복구 관리   | `/admin/recovery`                                                         | `api/admin/recovery-key`                                             |
| ERRORS             | 오류        | `/admin/errors`                                                           | `api/admin/errors/**` + Slack Sentry 버튼                            |
| OPERATORS          | 운영자 권한 | `/admin/operators`                                                        | `api/admin/operators/**`                                             |
| (운영자 전원)      | —           | `/admin`, `/admin/account`                                                | `api/admin/account/audit`                                            |

`api/admin/platform/google/callback`은 OAuth 콜백이지만 지금도 `requireOperator()`를 거치므로 INTEGRATIONS로 같이 막는다.

## Global Constraints

- 스키마 변경은 `npx prisma migrate dev --name admin_operator_permissions`. shadow DB가 `storage.buckets`로 막히면 memory `reference_migrate_shadow_bypass` 절차(migrate diff로 손수 migration.sql + dev DB `migrate deploy`). `db push`·운영 DB 직접 SQL 금지.
- 비운영자·권한 없음 → 404(`{ message: 'Not Found' }`), MFA 미충족 → 403 `MFA_REQUIRED`. 기존 응답 모양을 바꾸지 않는다.
- 변경성 작업은 상태 변경과 같은 transaction 안에서 `writeAuditLog(..., tx)`.
- 클라이언트의 변경 요청은 기존 어드민 패턴 `fetchWithMfa`(`src/lib/auth/mfa-client.ts`) 사용.
- UI는 `DESIGN.md`·`workdeck-ui` 스킬, shadcn 컴포넌트(`Table`, `Dialog`, `AlertDialog`, `Checkbox`, `Badge`, `Button`, `Input`).
- 문구는 한국어, 화면 제목 「운영자 권한」.

## Review Focus

1. 동시에 두 운영자가 서로의 `OPERATORS`를 회수(또는 해제) → 둘 다 성공해 보유자 0명이 되면 안 된다(트랜잭션 안 재검사 + 행 잠금).
2. 권한 회수 직후 대상자의 열린 탭에서 API 호출 → 다음 요청부터 404(세션 캐시 없이 매 요청 DB 조회 유지).
3. 비운영자 이메일에 PATCH/DELETE(`/api/admin/operators/[id]`) → 404, 일반 사용자의 `adminPermissions`가 생기면 안 된다.
4. 요청 본문에 enum 밖 값·중복·빈 배열 → 400(Zod), 빈 배열은 허용(운영자이되 대시보드만).
5. 새 어드민 API·페이지를 추가하면서 가드를 빠뜨림 → 커버리지 테스트가 실패해야 한다.

---

### Task 1: 스키마·migration·권한 상수·CLI

**Files:**

- Modify: `prisma/schema.prisma` (enum `AdminPermission` 추가, `User.adminPermissions AdminPermission[] @default([])`)
- Create: `prisma/migrations/<ts>_admin_operator_permissions/migration.sql`
- Create: `src/lib/admin/permissions.ts`
- Modify: `scripts/grant-operator.mjs`
- Test: `src/lib/admin/__tests__/permissions.test.ts`

**Interfaces:**

- Produces: `ADMIN_PERMISSIONS: readonly { key: AdminPermission; label: string; href: string }[]`(표의 순서·라벨·대표 href, `server-only` 아님 — 클라이언트에서도 import), `ALL_ADMIN_PERMISSIONS: AdminPermission[]`, `adminPermissionLabel(key): string`. `AdminPermission` 타입은 `@/generated/prisma/client`에서 re-export.

- [ ] **Step 1:** 테스트 — `ADMIN_PERMISSIONS`의 key 집합이 Prisma enum 값 12개와 정확히 같고 중복 없음, href가 모두 `/admin/`로 시작.
- [ ] **Step 2:** `npx prisma migrate dev --create-only --name admin_operator_permissions`로 **적용 전에** 파일만 만든다. schema에 enum(USERS, SUBSCRIPTIONS, BILLING, DECKS, LEADS, FEEDBACK, TEMPLATES, OPENING_MIGRATIONS, INTEGRATIONS, RECOVERY, ERRORS, OPERATORS)과 칼럼 추가 → migrate dev. migration.sql 끝에 손으로 추가:
  - `UPDATE "User" SET "adminPermissions" = ARRAY[...12개]::"AdminPermission"[] WHERE "platformRole" = 'OPERATOR';`
  - `ALTER TABLE "User" ADD CONSTRAINT "User_adminPermissions_operator_only" CHECK ("platformRole" IS NOT NULL OR cardinality("adminPermissions") = 0);`
  - 편집 후 `npx prisma migrate dev`로 적용(shadow 막히면 우회 절차의 `migrate deploy`). dev DB에서 운영자 권한 12개·CHECK 존재(`\d "User"` 또는 `pg_constraint`) 확인.
- [ ] **Step 3:** `permissions.ts` 구현 → 테스트 통과.
- [ ] **Step 4:** `grant-operator.mjs`: `grant`는 `adminPermissions`를 enum 전체로, `revoke`는 `'{}'`로 함께 UPDATE. "결정 사항"의 CLI 규칙(트랜잭션+감사 로그, `--reason` 필수, `revoke` 마지막 보유자 `--force`)을 적용. `list`에 권한 출력. 머리 주석의 "UI에 만들지 않는다" 문구를 "UI(`/admin/operators`)가 기본, 이 스크립트는 잠김 복구용"으로 바꾼다.
- [ ] **Step 5:** dev DB에서 `node scripts/grant-operator.mjs list`로 기존 운영자 권한 12개 확인. 커밋.

### Task 2: 권한 가드

**Files:**

- Modify: `src/lib/admin/auth.ts`
- Test: `src/lib/admin/__tests__/require-admin-permission.test.ts` (기존 `require-operator-mfa.test.ts` mock 패턴 재사용)

**Interfaces:**

- Consumes: Task 1의 `AdminPermission`.
- Produces:
  - `OperatorContext = { id: string; email: string; permissions: AdminPermission[] }` (기존 타입 확장)
  - `requireOperator()` — 동작 동일, `user.permissions` 추가(select에 `adminPermissions`).
  - `requireAdminPermission(permission: AdminPermission): Promise<RequireOperatorResult>` — `requireOperator()` 결과가 ok여도 권한 없으면 `{ ok: false, reason: 'NOT_OPERATOR', response: 404 }`. 판정 순서: 비운영자 404 → 권한 없음 404 → MFA 403(권한 없는 사람에게 MFA 안내로 메뉴 존재를 알리지 않음).

- [ ] **Step 1:** 실패 테스트: (a) 권한 있음+aal2 → ok, permissions 포함 (b) OPERATOR인데 권한 없음 → 404 (c) 권한 없음+aal1 → 404(403 아님) (d) 권한 있음+aal1 → 403 MFA_REQUIRED (e) 비운영자인데 DB에 권한 값 있음(가정상 불가) → 404.
- [ ] **Step 2:** 구현 → 통과. 커밋.

### Task 3: 모든 어드민 페이지·API에 권한 적용 + 커버리지 테스트

**Files:**

- Modify: `app/api/admin/**/route.ts` 30개(위 표대로 `requireOperator()` → `requireAdminPermission('X')`, `account/audit`만 그대로)
- Modify: `app/admin/**/page.tsx` 전부(표대로). 지금 가드가 없는 `users/page.tsx`, `users/[id]/page.tsx`, `subscriptions/page.tsx`, `billing/page.tsx`, `billing/[spaceId]/page.tsx`에도 페이지 가드 추가(MFA면 `redirect(mfaStepUpPath('<경로>'))`, 그 외 `notFound()` — 기존 decks 페이지 패턴).
- Modify: `src/lib/admin/opening-migrations.ts` 주석("requireAdminPermission('OPENING_MIGRATIONS')")
- Test: `src/lib/admin/__tests__/admin-guard-coverage.test.ts`

**Interfaces:**

- Consumes: Task 2 `requireAdminPermission`, Task 1 표.

- [ ] **Step 1:** 커버리지 테스트(파일 시스템 정적 검사, `fs` + glob 없이 재귀 readdir):
  - `app/api/admin` 아래 모든 `route.ts`와 `app/admin` 아래 모든 `page.tsx`를 모은다.
  - 경로 prefix → 기대 권한 매핑(위 표를 테스트 안 상수로)으로, 파일 본문에 `requireAdminPermission('<기대값>')`가 있어야 한다.
  - 예외 목록 정확히 3개(`app/admin/page.tsx`, `app/admin/account/page.tsx`, `app/api/admin/account/audit/route.ts`)는 `requireOperator()`가 있어야 한다.
  - 매핑에 없는 새 파일이 나오면 실패("권한 매핑에 추가하세요").
  - 모든 export된 HTTP 핸들러(GET/POST/PATCH/PUT/DELETE) 수 ≤ 가드 호출 수(핸들러 하나만 가드하고 다른 핸들러를 빠뜨리는 경우 탐지).
- [ ] **Step 2:** 실패 확인 → 파일 일괄 수정 → 통과.
- [ ] **Step 3:** 기존 route 테스트 중 `requireOperator`를 mock하던 것들을 `requireAdminPermission`으로 갱신(`grep -rl "requireOperator" app src --include=*.test.ts*`). 전체 `npx jest` 통과. 커밋.

### Task 4: 네비·대시보드 필터

**Files:**

- Modify: `app/admin/layout.tsx`(하드코딩 `NAV_ITEMS` → 대시보드 + `ADMIN_PERMISSIONS` 중 `result.user.permissions`에 있는 것)
- Modify: `app/admin/page.tsx`(`SECTIONS`에 permission 키를 달고 보유 권한만 렌더, 「운영자 권한」 카드 추가)
- Test: `app/admin/__tests__/layout-nav.test.tsx` 또는 순수 함수 `visibleAdminNav(permissions)`를 `permissions.ts`에 두고 단위 테스트

**Interfaces:**

- Produces: `visibleAdminNav(permissions: AdminPermission[]): { href: string; label: string }[]`(첫 항목 대시보드 고정).

- [ ] **Step 1:** 테스트: 권한 `[USERS, ERRORS]` → [대시보드, 사용자, 오류] 순서, 빈 배열 → [대시보드].
- [ ] **Step 2:** 구현, layout·page 연결. 커밋.

### Task 5: Slack Sentry 버튼 = ERRORS 권한

**Files:**

- Modify: `src/lib/sentry/slack-approve.ts:42-46`(select에 `adminPermissions`, `platformRole === 'OPERATOR' && adminPermissions.includes('ERRORS')`가 아니면 `` `오류 권한이 있는 운영자만 ${verb}할 수 있습니다.` ``; 이어서 `getVerifiedTotpUserIds([userId])`가 null이거나 미포함이면 `` `2단계 인증을 등록한 운영자만 ${verb}할 수 있습니다.` ``), 주석 55행 갱신
- Test: `src/lib/sentry/__tests__/slack-approve.test.ts`

- [ ] **Step 1:** 테스트: 기존 "운영자만" 기대 문구 갱신 + 새 케이스 "OPERATOR인데 ERRORS 없음 → 거부", "OPERATOR+ERRORS+TOTP → 통과", "TOTP 미등록 → 거부", "TOTP 조회 null → 거부". 기존 OPERATOR mock 반환값에 `adminPermissions: ['ERRORS']` 추가.
- [ ] **Step 2:** 구현 → 통과. 커밋.

### Task 6: 운영자 관리 서버 로직·API

**Files:**

- Create: `src/lib/admin/operators.ts`
- Create: `app/api/admin/operators/route.ts`(GET 목록, POST 추가)
- Create: `app/api/admin/operators/[id]/route.ts`(PATCH 권한 변경, DELETE 해제)
- Create: `src/lib/validations/admin-operators.ts`(Zod)
- Test: `src/lib/admin/__tests__/operators.test.ts`, `app/api/admin/operators/__tests__/route.test.ts`

**Interfaces:**

- Consumes: `requireAdminPermission('OPERATORS')`, `writeAuditLog(..., tx)`.
- Produces:
  - `listOperators(): Promise<{ id; email; name: string | null; permissions: AdminPermission[]; mfaEnrolled: boolean }[]>` — 이메일순. `mfaEnrolled`는 Supabase `auth.mfa_factors`의 verified totp 존재(기존 `src/lib/admin/mfa-status.ts` 재사용).
  - `addOperator(actorId, { email, permissions }): Promise<Result>` — 이메일 대소문자 무시 조회. 없으면 `NOT_FOUND`("가입된 계정이 없습니다"), 이미 운영자면 `ALREADY_OPERATOR`(409), verified TOTP 없음/조회 실패면 `MFA_NOT_ENROLLED`(409). `platformRole='OPERATOR'`, 권한 설정, 감사 `operator.grant` meta `{ email, permissions }`.
  - `updateOperatorPermissions(actorId, targetId, permissions): Promise<Result>` — 대상이 운영자 아니면 `NOT_FOUND`. actor=target이고 `OPERATORS`를 빼면 `SELF_LOCKOUT`(409). 감사 `operator.permissions.update` meta `{ before, after }`.
  - `revokeOperator(actorId, targetId): Promise<Result>` — actor=target이면 `SELF_LOCKOUT`. `platformRole=null`, `adminPermissions=[]`. 감사 `operator.revoke` meta `{ before }`.
  - 세 변경 함수 공통: `prisma.$transaction` 안에서 먼저 `SELECT id FROM "User" WHERE "platformRole"='OPERATOR' FOR UPDATE`($queryRaw)로 운영자 행을 잠근다 → **actor 재조회**(OPERATOR+OPERATORS 아니면 `NOT_FOUND`) → **권한 상승 검사**(새 권한 집합 ⊆ actor 권한, 아니면 `ESCALATION`(403); 대상=자기 자신이면 새 집합 ⊆ 기존 집합) → 변경 → 변경 후 `OPERATORS` 보유 운영자 수가 0이면 `LAST_OPERATORS_HOLDER`(409)로 롤백.
  - 남의 권한 중 actor가 갖지 않은 권한을 **빼는 것**은 허용(회수는 상승이 아님). 판정은 "추가되는 권한 ⊆ actor 권한".
  - Zod: `permissions: z.array(z.enum(ALL)).max(12)` → 중복 제거, `email: z.string().trim().email()`.
  - 에러 문구(화면에 그대로): ESCALATION "내가 가진 권한만 줄 수 있습니다", MFA_NOT_ENROLLED "먼저 워크덱 계정 설정에서 2단계 인증을 등록해야 합니다", SELF_LOCKOUT "자기 자신의 운영자 권한 관리 권한은 회수할 수 없습니다", LAST_OPERATORS_HOLDER "운영자 권한 관리 권한을 가진 사람이 최소 1명 있어야 합니다".

- [ ] **Step 1:** lib 테스트(prisma mock): 추가 성공/없는 이메일/이미 운영자/TOTP 미등록/TOTP 조회 null, 내가 없는 권한을 남에게 추가 → ESCALATION, 자기 권한 추가 → ESCALATION, 내가 없는 권한을 남에게서 빼기 → 성공, 트랜잭션 안 actor 재조회 실패 → NOT_FOUND, 자기 OPERATORS 회수 거부, 자기 해제 거부, 마지막 보유자 회수·해제 거부(트랜잭션 후 count 0 → throw/롤백), 타인 권한 변경 성공 시 감사 로그 before/after, 비운영자 대상 PATCH/DELETE → NOT_FOUND.
- [ ] **Step 2:** route 테스트: 가드 실패 시 404 그대로, Zod 실패 400(enum 밖 값), 결과 코드 → HTTP 상태(NOT_FOUND 404, 나머지 409).
- [ ] **Step 3:** 구현 → 통과.
- [ ] **Step 4:** dev DB 실제 동시성 확인 스크립트(1회, 커밋 안 함): (a) 두 운영자가 서로의 OPERATORS를 `Promise.all`로 동시 회수 → 하나만 성공 (b) 운영자 3명(A·B·C 모두 OPERATORS)에서 A→B 회수와 B→C 회수를 동시에 → B의 요청은 실패(재조회). 결과를 PR 본문에 적는다. 커밋.

### Task 7: 운영자 권한 화면

**Files:**

- Create: `app/admin/operators/page.tsx`(서버, `requireAdminPermission('OPERATORS')` + `listOperators()` + 현재 사용자 id 전달)
- Create: `src/components/admin/operators-table.tsx`(클라이언트: 표, 권한 수정 Dialog, 추가 Dialog, 해제 AlertDialog)
- Test: `src/components/admin/__tests__/operators-table.test.tsx`

**Interfaces:**

- Consumes: `ADMIN_PERMISSIONS`, `/api/admin/operators` API(Task 6), `fetchWithMfa`.
- Produces: 와이어프레임 ①~⑥.

- [ ] **Step 1:** 컴포넌트 테스트: 권한 12개면 「전체(12)」, 일부면 라벨 Badge(4개 초과 시 「외 N」); 내 행의 Dialog에서 「운영자 권한」 Checkbox disabled + 이유 문구; `OPERATORS` 보유자가 1명뿐이면 그 사람 Checkbox disabled; 내 행에는 「운영자 해제」 버튼 없음; 내가 갖지 않은 권한 중 대상에게 없는 것은 Checkbox disabled("내가 가진 권한만 줄 수 있습니다"); 내 행은 체크된 것만 해제 가능(빈 칸 disabled); 추가 Dialog도 내 권한만 선택 가능; 저장 시 PATCH 본문이 체크된 key 배열.
- [ ] **Step 2:** 구현(서버 응답 오류 문구는 그대로 표시, 저장 후 `router.refresh()`). 통과. 커밋.

### Task 8: 검증

- [ ] `npx jest` 전체, `npx tsc --noEmit`, `npm run lint`, `npm run build` 통과.
- [ ] 라이브 작업대(로컬 어드민 QA: memory `project_admin_users_role_column` — 3개 URL env 동일 + `ADMIN_REQUIRE_MFA=false`)에서 dev DB 테스트 운영자 2명으로: 권한 일부만 준 계정의 네비·직접 URL 404·API 404, 권한 수정·추가·해제, 자기 잠금 차단 문구. 캡처를 관리 세션 보고에 첨부(로컬 `/tmp`만).
- [ ] `/security-review` → 지적 반영 → develop PR.

## 롤백

- 코드 revert는 **제한 운영자를 전체 관리자로 승격**시킨다(이전 코드는 OPERATOR=전체). 그래서 revert 전에 먼저: `node scripts/grant-operator.mjs list`로 권한 12개 미만인 운영자를 확인하고 `revoke --reason rollback`으로 해제한 뒤 revert한다. 가능하면 revert 대신 전방 수정.
- 스키마: 칼럼·enum·CHECK는 남아도 이전 코드에 무해(읽지 않음). 정리가 필요하면 새 migration으로 DROP(운영 직접 SQL 금지).
- 운영 잠김(모든 OPERATORS 보유자 손실) 시: `node scripts/grant-operator.mjs grant <email>`이 전체 권한까지 복구.

## Codex 리뷰 반영

Codex 리뷰(2026-11-29 adversarial, 보안 관점): 지적 6건 — 반영 6, 보류 0.

1. [high] OPERATORS 보유자가 자기·타인에게 전체 권한 부여 가능 → 결정 4(가진 권한만 부여, 자기 권한은 빼기만) + ESCALATION 테스트.
2. [high] MFA 미등록 계정 즉시 활성화·Slack 경로 aal2 없음 → 결정 5(추가 시 verified TOTP 필수) + Slack도 TOTP 등록 검사.
3. [high] 잠금 대기 중 actor 권한 회수 경합 → 결정 6(잠금 후 actor 재조회) + 3인 동시성 시나리오.
4. [high] revert 시 제한 운영자 전체 승격 → 롤백 절차에 선(先) 해제 단계.
5. [medium] CLI 감사·마지막 보유자 우회 → CLI 감사 로그·`--reason`·`--force`.
6. [medium] migrate dev 후 SQL 덧붙이면 dev DB 미적용 → `--create-only`로 만들고 편집 후 적용.
