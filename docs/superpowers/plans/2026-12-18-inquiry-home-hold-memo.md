# 문의 덱 현황 대시보드·문의함 필터·보류·내부 메모 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Codex 리뷰(12-18): 지적 5건 — 반영 5**

- [high] 보류↔승인 요청 생성 경합 → 보류를 대화 행 `FOR UPDATE` 트랜잭션으로, 보류 시 `replyCycle` 증가(보류 전 action은 출처 무관 실행 불가), action INSERT 직전 같은 잠금으로 재확인(`lockCreate`), 실제 dev DB 교차 테스트(Task 2).
- [high] 롤백 순서·새 주소 → 롤백 PR(데이터 마이그레이션 + 옛 문의함 복원 + `/home`·`/inbox` 호환 리다이렉트)과 사후 확인 쿼리(「롤백」 절).
- [high] MEMBER에게 지식 부족 집계 노출 → `knowledgeGaps`는 ADMIN 이상만(MEMBER null), 브랜드 선택 시 "전체 브랜드 기준" 표기, 권한·브랜드 테스트(Task 6·7).
- [high] 장기 보류 중 원문 파기 → 보관 정책은 그대로, 보류 배너에 원문 보관 기한 표시, 파기 뒤엔 안내 + 발송 비활성(Task 2·5).
- [medium] 30일 행 메모리 집계 → 일별·중앙값을 DB raw 집계로, `[spaceId, repliedAt]` 인덱스 추가, dev DB `EXPLAIN` 확인(Task 1·6).

**Goal:** 문의 덱 첫 화면을 "지금 처리할 일" 현황(`/d/inquiry/home`)으로 바꾸고, 문의함(`/d/inquiry/inbox`)에 진행 중·전체 필터와 보류 상태·내부 메모를 더한다(1차 PR, 사진 첨부 제외).

**Architecture:** DB는 `InquiryConversationStatus.ON_HOLD` + `holdReason`·`heldAt`·`internalMemo` 3컬럼만 더한다(추가형 마이그레이션 1개). 보류·해제·메모는 기존 `conversation-ops.ts` 패턴(조건부 `updateMany`, `OpResult`)을 따르고, 에이전트 답장 게이트는 승인 요청의 `source`로 보류 중 웹 답장만 통과시킨다. 현황은 집계 API 하나(`GET /api/d/inquiry/overview`)를 클라이언트 컴포넌트가 불러 그린다(브랜드 Select·다시 불러오기 때문에 클라이언트 조회).

**Tech Stack:** Next.js 16 App Router, Prisma 7(PostgreSQL), zod, shadcn/ui(new-york), Tailwind v4, recharts 3(이미 설치), jest 30 + Testing Library.

**Spec:**

- `docs/superpowers/specs/2026-12-18-inquiry-home-dashboard-design.md` (전체)
- `docs/superpowers/specs/2026-12-18-inquiry-attach-hold-design.md` — §5.6 보류, §5.7 내부 메모, §7-1·§7-6만. §5.1~5.5(사진 첨부)는 2차 PR
- 화면 계획(승인됨): `docs/design/plans/inquiry-home/plan.md`(①~⑨), `docs/design/plans/inquiry-attach-hold/plan.md`(④⑤⑥⑧ 적용, ③은 2차, ⑦은 inquiry-home ⑤로 대체)

## Global Constraints

- DB 변경은 `npx prisma migrate dev --name <작업명>`만. `prisma db push`·운영 DB 직접 SQL 금지(`docs/rules/02-architecture.md` §4). 마이그레이션 파일은 반드시 커밋.
- 모든 집계·조회는 `spaceId` 범위 + 선택한 `brandId`(있을 때). 대기 목록은 요약·고객 이름만 — 기존 목록 API 수준을 넘는 개인정보를 싣지 않는다.
- 내부 메모는 고객 화면·메일·AI 초안 입력에 넣지 않는다(직원 상세·PATCH에서만).
- 보류 사유 1~200자(필수), 내부 메모 0~2000자(빈 문자열은 null).
- 기간 30일 고정, 모바일 차트 14일. 새 차트 라이브러리 추가 금지(recharts 사용).
- 주의 색(amber)은 24시간 넘게 기다린 문의에만, 색만이 아니라 `AlertTriangle` 아이콘 + 글자 "24시간 넘음"을 함께. 상태 색은 DESIGN.md §2.2(`dark:` 짝 필수).
- 숫자는 `tabular-nums`. 모바일 칩·링크 높이 44px 이상(`min-h-11`).
- 현황 페이지의 primary CTA는 빈 상태의 「문의 폼 만들기」 하나뿐.
- 화면 문구는 화면 계획 기준(예: "처리할 문의 N건", "지금 처리할 문의가 없어요", "아직 접수된 문의가 없어요", 「문의함에서 모두 보기」, 「응대 지식 보기」, 「다시 불러오기」, 「보류 해제」).
- 코드 주석·문서는 한국어, 식별자는 영어. 커밋은 `이모지 + type: 한국어 설명`.
- CI에 jest가 없다 — 각 태스크의 관련 jest를 직접 돌린다.

## Review Focus

1. **보류 직전에 검증을 통과한 승인 요청이 보류 뒤 생성되거나, 보류 전 Slack 승인 요청을 보류 뒤 누름** → 실행 가능한 action이 남지 않고 발송되지 않는다(행 잠금 + `replyCycle` 증가 + 생성 시 재확인). Task 2 실제 DB 테스트.
2. **AI 분석이 진행 중일 때 보류** → 분석이 끝나도 ON_HOLD 유지, 초안은 저장하되 승인 요청(Slack 카드)은 만들지 않는다. Task 2 테스트.
3. **KST 자정 경계** → `now=2026-12-18T15:30:00Z`(KST 12-19 00:30)에서 `2026-12-18T14:59Z` 접수는 "오늘"이 아니고 `15:01Z`는 오늘이다. Task 6 테스트.
4. **선택한 브랜드엔 문의가 0건이지만 Space엔 있음** → 페이지 전체 빈 상태("아직 접수된 문의가 없어요")가 아니라 0으로 채운 현황을 보인다(`hasAny`는 브랜드 무관). Task 6·7 테스트.
5. **`?from=`에 외부 주소(`//evil.com`, `https://evil.com`, `/d/finance`)** → 문의함으로 대체. Task 4 테스트.

---

## 파일 구조 (요약)

| 파일                                                                                                                                        | 책임                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `prisma/schema.prisma`, `prisma/migrations/<ts>_inquiry_on_hold_memo/`                                                                      | ON_HOLD·보류·메모 컬럼                                                                |
| `src/lib/inquiry/conversation-ops.ts`                                                                                                       | `holdConversation`·`unholdConversation`·`setInternalMemo`, resolve/recovery 보류 정리 |
| `src/lib/inquiry/reply-sent.ts`                                                                                                             | 답장 성공 시 보류 필드 비우기                                                         |
| `src/lib/inquiry/ai-triage.ts`                                                                                                              | 보류 중 분석 완료 시 승인 요청 생략                                                   |
| `src/lib/agent/actions/{types,create,execute,inquiry}.ts`                                                                                   | `ctx.source`로 보류 중 WEB 답장만 통과                                                |
| `src/lib/inquiry/overview.ts` (신규)                                                                                                        | 현황 집계(순수 계산 + 로더)                                                           |
| `app/api/d/inquiry/conversations/[id]/{hold,unhold}/route.ts` (신규), `[id]/route.ts`, `conversations/route.ts`, `overview/route.ts` (신규) | API                                                                                   |
| `src/components/inquiry/inquiry-status.tsx`                                                                                                 | 상태 라벨·문의함 탭·대기 시간 포맷                                                    |
| `src/components/inquiry/inquiry-inbox.tsx`, `inquiry-draft-panel.tsx`, `inquiry-detail.tsx`, `inquiry-delete-button.tsx`                    | 화면 수정                                                                             |
| `src/components/inquiry/inquiry-internal-memo.tsx`, `inquiry-home.tsx`, `inquiry-wait-list.tsx`, `inquiry-daily-chart.tsx` (신규)           | 메모·현황 화면                                                                        |
| `app/d/inquiry/{page,home/page,inbox/page}.tsx`, `src/lib/deck-routes.ts`, `src/lib/deck-meta.ts`, `src/components/layout/sidebar.tsx`      | 주소·내비                                                                             |

---

### Task 1: 스키마 — ON_HOLD·보류·메모 컬럼

**Files:**

- Modify: `prisma/schema.prisma:5692-5698`(enum), `prisma/schema.prisma:5851-`(InquiryConversation)
- Create: `prisma/migrations/<timestamp>_inquiry_on_hold_memo/migration.sql`

**Interfaces:**

- Produces: `InquiryConversationStatus` 값 `ON_HOLD`; `InquiryConversation.holdReason String?`, `heldAt DateTime?`, `internalMemo String?`(생성된 클라이언트 타입); `@@index([spaceId, repliedAt])`.

**결정:** `closedAt`은 1차에 넣지 않는다. 읽는 곳이 첨부 30일 삭제 cron뿐인데 첨부는 2차에 생긴다. 2차 마이그레이션에서 컬럼 추가 + `REPLIED·RESOLVED_NO_REPLY` 행을 `COALESCE("repliedAt","lastHandledAt")`로 채우고, 설정 지점(§7-6)도 2차에서 넣는다. 인덱스는 `@@index([spaceId, repliedAt])` 하나를 추가한다(현황의 30일 답장·중앙값 집계용, Task 6). 문의함 `OPEN` 조회는 기존 `@@index([spaceId, status, createdAt])`를 쓴다.

- [ ] **Step 1: 스키마 편집** — enum에서 `DRAFT_READY` 다음 줄에 `ON_HOLD`. 모델의 `resolvedNote` 아래에 주석과 함께 `holdReason String? // 보류 사유(1~200자)`, `heldAt DateTime?`, `internalMemo String? // 직원 전용 메모(2000자), 고객·메일·AI 입력 금지`, 인덱스 목록에 `@@index([spaceId, repliedAt])`.
- [ ] **Step 2: 마이그레이션 생성** — `npx prisma migrate dev --name inquiry_on_hold_memo`.
  - shadow DB에서 `P3006/P1014 storage.buckets` 오류가 나면 우회: `git show HEAD:prisma/schema.prisma > /tmp/prev.prisma && npx prisma migrate diff --from-schema /tmp/prev.prisma --to-schema prisma/schema.prisma --script` 출력을 `prisma/migrations/20261218120000_inquiry_on_hold_memo/migration.sql`(최신 `20261216120000`보다 뒤)에 저장 → `npx prisma migrate deploy` → `npx prisma generate`. 라이브 DB 기준 diff(`--from-config-datasource`)는 쓰지 않는다(공유 dev DB의 다른 브랜치 객체 DROP이 섞인다).
- [ ] **Step 3: 확인** — `grep -iE "DROP" prisma/migrations/*_inquiry_on_hold_memo/migration.sql` → 0건. SQL은 `ALTER TYPE "InquiryConversationStatus" ADD VALUE 'ON_HOLD';` + `ALTER TABLE "InquiryConversation" ADD COLUMN` 3개 + `CREATE INDEX "InquiryConversation_spaceId_repliedAt_idx"`뿐이어야 한다(같은 마이그레이션에서 ON_HOLD를 기본값·인덱스 조건으로 쓰지 않는다 — PG는 같은 트랜잭션에서 새 enum 값 사용 불가). `npx tsc --noEmit` 통과.
- [ ] **Step 4: 개발 서버 재시작 안내** — 생성 클라이언트가 바뀌었으므로 3220 포트 dev 서버는 재시작해야 새 컬럼을 읽는다.
- [ ] **Step 5: Commit** — `git add prisma/schema.prisma prisma/migrations/*_inquiry_on_hold_memo src/generated/prisma` / `🗃️ feat: 문의 보류 상태·내부 메모 컬럼 추가`

---

### Task 2: 보류·해제 서버 + 답장 게이트(행 잠금 직렬화)

**Files:**

- Modify: `src/lib/inquiry/conversation-ops.ts` (보류 함수 추가, `resolveWithoutReply`:59-83, `recoverUnknownSend` MARK_SENT:299)
- Modify: `src/lib/inquiry/reply-sent.ts:29`
- Modify: `src/lib/inquiry/ai-triage.ts` `saveDraftAndPropose`(:425-487)와 그 호출부
- Modify: `src/lib/agent/actions/types.ts`(ActionExecContext·ActionDefinition), `create.ts:257,300-323`, `execute.ts:349-372`·`:459-515`, `inquiry.ts:68,79-118,277-296,341-`
- Modify: `src/lib/inquiry/retention.ts:66-75`(기준일 계산 추출)
- Modify: `src/lib/validations/inquiry.ts:217`
- Modify: `app/api/d/inquiry/conversations/[id]/route.ts` GET(select·`conversation` 객체)
- Create: `app/api/d/inquiry/conversations/[id]/hold/route.ts`, `.../unhold/route.ts`
- Test: `src/lib/inquiry/__tests__/conversation-ops.test.ts`, `reply-sent.test.ts`(신규), `ai-triage.test.ts`, `pending-reminder.test.ts`, `triage-sweep.test.ts`, `retention.test.ts`, `src/lib/agent/actions/__tests__/inquiry-reply-action.test.ts`, `app/api/d/inquiry/conversations/[id]/__tests__/route.test.ts`, `src/lib/inquiry/__tests__/hold-concurrency.e2e.test.ts`(신규, 실제 dev DB)

**Interfaces:**

- Consumes: Task 1 컬럼·enum.
- Produces:
  - `holdConversation(spaceId: string, id: string, userId: string, reason: string): Promise<OpResult>`
  - `unholdConversation(spaceId: string, id: string): Promise<OpResult>`
  - `holdConversationSchema = z.object({ reason: z.string().trim().min(1).max(200) })`
  - `POST /api/d/inquiry/conversations/[id]/hold` body `{ reason }` → `{ ok: true }`; `POST .../unhold` → `{ ok: true }` (둘 다 `resolveDeckContext(INQUIRY_DECK_ID, { write: true })`, MEMBER 이상)
  - `ActionExecContext.source?: PendingActionDraft['source']`
  - `ActionDefinition.lockCreate?: (tx: Prisma.TransactionClient, ctx: ActionExecContext, params: TParams, meta: { skipNotify: boolean }) => Promise<void>` — 정의돼 있으면 `create.ts`가 action INSERT를 `prisma.$transaction` 안에서 이 함수 다음에 실행한다(없는 액션은 지금과 같음)
  - `rawRetentionDeadline(row: { lastHandledAt: Date | null; createdAt: Date }, months: number): Date` (`retention.ts`, `isPurgeEligible` expire 분기가 같은 함수를 쓴다)
  - 상세 GET `conversation`에 `holdReason: string | null`, `heldAt: string | null`, `rawRetentionUntil: string | null`(파기됐으면 null; `getInquirySettings`의 `rawRetentionMonths`를 `normalizeRetentionMonths`로)

**직렬화 설계(Codex 지적 1):**

- **보류 = 대화 행 잠금 트랜잭션 하나.** `prisma.$transaction`에서 `tx.$queryRaw\`SELECT status, "sendState" FROM "InquiryConversation" WHERE id = ${id} AND "spaceId" = ${spaceId} FOR UPDATE\`` → 상태(`NEEDS_REPLY·DRAFT_READY`)·`sendState IDLE`확인 →`update { status: 'ON_HOLD', holdReason, heldAt: now, replyCycle: { increment: 1 } }`.
- **"보류 전에 만든 승인 요청은 source와 무관하게 실행 불가"는 `replyCycle` 증가로 보장한다.** 조정자 지시의 `action.createdAt > heldAt` 비교 대신 같은 효과의 기존 장치(reopen이 쓰는 응대 주기)를 쓴다 — 서버리스 인스턴스 간 시계 차이로 정상 발송이 막히거나 새는 경우가 없다. 보류 전 action은 `params.replyCycle`이 옛 값이라 `assertDraftMatches`와 실행 게이트(`replyCycle` 조건)에서 모두 실패한다.
- **PENDING 거절은 같은 트랜잭션에 넣지 않는다.** `rejectPendingReplies`는 `decideAction`이 자기 트랜잭션·Slack 동기화를 가지므로 바깥 tx에 묶을 수 없다. 그래서 커밋 직후 실행한다(`reopenConversation`과 같은 순서). 실패해도 위 replyCycle 때문에 실행은 불가능하고, 거절은 Slack 카드 정리용이다. 이미 게이트를 통과해 발송 중이면 `sendState ≠ IDLE`이라 보류가 409로 거절된다.
- **승인 요청 생성 시점 재확인(잠금 안).** 문의 답장 정의에 `lockCreate`: 같은 `FOR UPDATE`로 대화를 읽어 `replyCycle !== params.replyCycle` → `ToolUserError('응대 주기가 바뀌었습니다')`, `BLOCKED_STATUS` → 기존 문구, `ON_HOLD`이면 `ctx.source === 'WEB' && meta.skipNotify`(= 웹에서 전문 확인 후 즉시 승인하는 `sendWebReply` 경로)일 때만 통과, 아니면 `ToolUserError('보류 중인 문의는 웹에서 직접 보낼 때만 답장할 수 있습니다')`. 초안 다시 만들기(WEB이지만 Slack 알림)·분석(SYSTEM)·MCP는 보류 중 생성 불가.
- **실행 게이트:** ON_HOLD는 `ctx.source === 'WEB'`일 때만 `status.in`에 들어간다(`replyCycle` 조건은 기존 그대로라 보류 이후 생성분만 남는다).
- **분석 완료와 보류:** `saveDraftAndPropose` 트랜잭션의 첫 조건부 `updateMany`가 행 잠금을 잡으므로, 같은 tx 안에서 status를 읽어 ON_HOLD면 초안만 저장하고 제안을 건너뛴다. 초안이 보류보다 먼저 커밋되고 제안이 뒤에 오면 `lockCreate`가 거절한다 — 호출부는 이때 대화가 ON_HOLD면 오류를 삼키고 `triageState`를 FAILED로 만들지 않는다.

**그 밖의 결정:**

- §5.6 "ON_HOLD를 차단 목록에"와 §7-1 "WEB만 통과"의 충돌은 위처럼 §7-1을 따른다. `source`는 `create.ts`(`draft.source`)와 `execute.ts` 두 빌더(select에 `source: true`)에서 채운다(`ActionExecContext = {` 생성 지점은 이 셋뿐 — 확인함).
- 보류 중 「답장 없이 완료」는 허용하고 보류 필드를 비운다.
- 초안 다시 만들기는 `ai-triage.ts:585`가 이미 막는다 → 테스트만.
- **원문 보관 정책은 바꾸지 않는다(Codex 지적 4, 개인정보 우선).** 보류는 `lastHandledAt`을 건드리지 않는다. 대신 상세가 보관 기한을 보여 준다(Task 5).

- [ ] **Step 1: 실패 테스트(단위, prisma mock)**
  - `conversation-ops.test.ts`: `holdConversation — $transaction 안에서 FOR UPDATE 조회 후 update data { status: 'ON_HOLD', holdReason: '결제 내역 확인 대기', heldAt: Date, replyCycle: { increment: 1 } }, 커밋 뒤 rejectPendingReplies 호출`; `lastHandledAt` 키 없음; REPLIED·`sendState SENDING` → 409, update 없음. `unholdConversation — where status ON_HOLD, data { status: 'NEEDS_REPLY', holdReason: null, heldAt: null }`, count 0 → 409. `resolveWithoutReply — ON_HOLD 허용, 보류 필드 null`. `recoverUnknownSend MARK_SENT — 보류 필드 null`. `sendWebReply — ON_HOLD에서도 진행, 초안 tx는 NEEDS_REPLY만 DRAFT_READY로`.
  - `reply-sent.test.ts`(신규): 대화 갱신 `data`에 `holdReason: null, heldAt: null`.
  - `ai-triage.test.ts`: 분석 완료 tx에서 status ON_HOLD → 초안 create는 되고 `proposeInquiryReply` 미호출(Review Focus 2); propose가 ToolUserError를 던지고 대화가 ON_HOLD → `triageState` FAILED로 바꾸지 않음; `regenerateDraft` ON_HOLD → `'지금은 초안을 다시 만들 수 없습니다'`.
  - `inquiry-reply-action.test.ts`: `lockCreate` — ON_HOLD + WEB + skipNotify 통과; ON_HOLD + WEB + skipNotify false(다시 만들기) 거절; ON_HOLD + SYSTEM/MCP 거절; replyCycle 불일치 거절. 실행 — ON_HOLD + WEB이면 게이트 `status.in`에 ON_HOLD, SYSTEM이면 ToolUserError·발송 없음.
  - `retention.test.ts`: `rawRetentionDeadline({ lastHandledAt: null, createdAt: 2026-01-10 }, 12)`가 2027-01-10, 기존 expire 판정 테스트 그대로 통과.
  - `pending-reminder.test.ts`: `where.status.in`이 정확히 `['NEEDS_REPLY','DRAFT_READY']`. `triage-sweep.test.ts`: 만료 초안 되돌리기가 ON_HOLD를 건드리지 않음.
  - 상세 GET: `holdReason`·`heldAt`·`rawRetentionUntil`(파기 행은 null) 포함.
- [ ] **Step 2: 실패 테스트(실제 DB, Review Focus 1)** — `hold-concurrency.e2e.test.ts`, `submit-concurrency.e2e.test.ts`와 같은 준비(`.env.local`, 테스트 Space·deckInstance·form 생성, `afterAll` 정리). 발송 모듈(`sendInquiryReply`·`sendInquiryReplyViaWorkdeck`)과 Slack 알림은 `jest.mock`으로 호출 횟수만 센다.
  - (a) **validate → hold → create 교차:** 문의 답장 정의의 `validateCreate`를 `jest.spyOn`으로 감싸 원래 검증 뒤 `await holdConversation(...)`을 실행하게 한 다음 `proposeInquiryReply`(source SYSTEM) 호출 → ToolUserError, 대화의 PENDING action 0건, 대화 ON_HOLD·replyCycle +1.
  - (b) **보류 전 action 승인:** 보류 전에 PENDING action 생성 → `holdConversation` → `rejectPendingReplies`를 일부러 막은 상태(spy로 no-op)에서 `decideAction(userId, actionId, 'approve')` → 실행 실패, 발송 mock 0회.
  - (c) **보류 중 웹 발송:** ON_HOLD에서 `sendWebReply` → 발송 mock 1회, 대화 REPLIED·보류 필드 null.
  - 실행: `npx jest --config jest.config.e2e.ts src/lib/inquiry/__tests__/hold-concurrency.e2e.test.ts --runInBand`(dev DB 직결이 EAGAIN이면 memory `reference_devdb_ipv6_pooler`의 pooler URL로 `DATABASE_URL` 덮어쓰기). 일반 `npx jest`에서는 `*.e2e.test.ts`가 제외된다.
- [ ] **Step 3: 실패 확인** — `npx jest src/lib/inquiry/__tests__/conversation-ops.test.ts src/lib/inquiry/__tests__/reply-sent.test.ts src/lib/inquiry/__tests__/ai-triage.test.ts src/lib/inquiry/__tests__/retention.test.ts src/lib/agent/actions/__tests__/inquiry-reply-action.test.ts "app/api/d/inquiry/conversations/\[id\]/__tests__/route.test.ts"` → 새 테스트 FAIL. e2e도 FAIL.
- [ ] **Step 4: 구현** — 위 설계대로. 라우트 2개는 `resolve/route.ts`를 본뜬다(검증 실패 문구 `'보류 이유를 1~200자로 입력해 주세요'`). 보류 실패 문구: `'보류할 수 없는 상태입니다'`, 해제 실패 `'보류 중인 문의가 아닙니다'`.
- [ ] **Step 5: 통과 확인** — Step 3 명령 + `npx jest src/lib/inquiry/__tests__/pending-reminder.test.ts src/lib/inquiry/__tests__/triage-sweep.test.ts src/lib/agent/actions` + e2e 명령 → PASS.
- [ ] **Step 6: Commit** — `✨ feat: 문의 보류·해제와 행 잠금 기반 답장 게이트`

---

### Task 3: 내부 메모 (PATCH + 상세 칸)

**Files:**

- Modify: `src/lib/validations/inquiry.ts:216`, `src/lib/inquiry/conversation-ops.ts`, `app/api/d/inquiry/conversations/[id]/route.ts`(PATCH·GET)
- Modify: `src/components/inquiry/inquiry-detail.tsx`(aside :205-)
- Create: `src/components/inquiry/inquiry-internal-memo.tsx`
- Test: `app/api/d/inquiry/conversations/[id]/__tests__/route.test.ts`, `src/components/inquiry/__tests__/inquiry-internal-memo.test.tsx`(신규), `inquiry-detail.test.tsx`

**Interfaces:**

- Consumes: Task 1 `internalMemo`.
- Produces:
  - `updateConversationSchema = z.object({ category: z.string().min(1).max(40).optional(), internalMemo: z.string().max(2000).optional() }).refine((v) => v.category !== undefined || v.internalMemo !== undefined)` — `updateConversationCategorySchema`를 대체(사용처는 PATCH 하나).
  - `setInternalMemo(spaceId: string, id: string, memo: string | null): Promise<OpResult>`
  - 상세 GET `conversation.internalMemo: string | null`
  - `InquiryInternalMemo({ id, initial }: { id: string; initial: string | null })`

- [ ] **Step 1: 실패 테스트**
  - 라우트: `PATCH { internalMemo: '  ' } → setInternalMemo(…, null)`; `{ internalMemo: 'a'.repeat(2001) } → 400`; `{} → 400`; `{ category: 'x' }`는 기존대로 `setCategory`.
  - 상세 GET: `conversation.internalMemo` 포함.
  - 컴포넌트: 라벨 "내부 메모"와 안내 "고객에게는 보이지 않습니다"; 내용이 처음 값과 같으면 「저장」 disabled; 입력 후 저장 → `fetch('/api/d/inquiry/conversations/c1', { method: 'PATCH', body: '{"internalMemo":"확인 중"}' })`, 성공 toast "메모를 저장했습니다"; 실패 시 "메모를 저장하지 못했습니다" 표시. `Textarea maxLength={2000}`.
- [ ] **Step 2: 실패 확인** — `npx jest "app/api/d/inquiry/conversations/\[id\]/__tests__/route.test.ts" src/components/inquiry/__tests__/inquiry-internal-memo.test.tsx` → FAIL.
- [ ] **Step 3: 구현** — PATCH는 `category`가 있으면 `setCategory`, `internalMemo`가 있으면 `setInternalMemo(… , v.trim() === '' ? null : v)`(내부 공백은 보존). 검증 실패 문구 `'입력값을 확인해 주세요'`(기존 `'분류를 선택해 주세요'`를 단언하는 테스트가 있으면 갱신). 컴포넌트는 `inquiry-detail.tsx` aside의 첫 블록으로 넣는다(「같은 이메일의 이전 문의」 위). 메모는 AI·메일 경로가 명시 select라 자동으로 빠진다 — 목록 API·`ai-triage` `loadContext` select에 추가하지 않는다.
- [ ] **Step 4: 통과 확인** — Step 2 명령 + `npx jest src/components/inquiry/__tests__/inquiry-detail.test.tsx` → PASS.
- [ ] **Step 5: Commit** — `✨ feat: 문의 상세 내부 메모`

---

### Task 4: 상태 모듈 + 문의함 필터(진행 중·전체·보류)

**Files:**

- Modify: `src/components/inquiry/inquiry-status.tsx`, `src/lib/validations/inquiry.ts`
- Modify: `app/api/d/inquiry/conversations/route.ts`
- Modify: `src/components/inquiry/inquiry-inbox.tsx`
- Modify: `src/lib/deck-routes.ts:185-195`
- Test: `app/api/d/inquiry/conversations/__tests__/route.test.ts`, `src/components/inquiry/__tests__/inquiry-inbox.test.tsx`, `src/lib/__tests__/deck-routes-inquiry.test.ts`(신규), `src/components/inquiry/__tests__/inquiry-status.test.ts`(신규)

**Interfaces:**

- Consumes: Task 1 enum, Task 2 `holdReason`.
- Produces:
  - `type InquiryStatus = 'NEEDS_REPLY' | 'DRAFT_READY' | 'ON_HOLD' | 'REPLIED' | 'RESOLVED_NO_REPLY' | 'SPAM_SUSPECTED'`
  - `INQUIRY_STATUS_LABELS: Record<InquiryStatus, string>` — 보류 라벨 `'보류'`. `InquiryStatusBadge`가 이걸 쓴다.
  - `type InquiryInboxFilter = InquiryStatus | 'OPEN' | 'ALL'`
  - `INQUIRY_INBOX_TABS: { value: InquiryInboxFilter; label: string; group: 'open' | 'closed' }[]` = 진행 중(OPEN)·답장 필요·초안 준비·보류 | 답장 완료·처리 완료·전체(ALL). 스팸 의심은 목록에 없다.
  - `INQUIRY_OPEN_STATUSES = ['NEEDS_REPLY', 'DRAFT_READY', 'ON_HOLD'] as const` — `src/lib/validations/inquiry.ts`에 둔다(목록 API·집계·화면이 함께 import, UI 파일을 서버 lib가 import하지 않게)
  - `formatInquiryWait(ms: number): string`
  - `INQUIRY_HOME_PATH = '/d/inquiry/home'`(값만 추가, 사용은 Task 7·8)
  - `getInquiryConversationPath(id: string, from?: string): string` — `from`이 있으면 `?from=<encodeURIComponent>`
  - `safeInquiryReturnPath(from: unknown): string` — `'/d/inquiry/'` 또는 `'/d/inquiry?'`로 시작하고 `//`·`\\` 없을 때만 그대로(Task 8 전까지 문의함이 `/d/inquiry`라서 후자도 허용), 아니면 `INQUIRY_INBOX_PATH`(recruiting `safeRecruitingReturnPath`와 같은 규칙)
  - 목록 API: `status`에 `ON_HOLD`·`OPEN`·`ALL` 허용, 행에 `holdReason`, `counts`에 `OPEN`·`ALL` 추가

**결정:** ON_HOLD 배지는 무채색 outline(`variant="outline"`, 색 클래스 없음) — amber(답장 필요)·blue(초안)·emerald·red가 이미 쓰이고 DESIGN.md가 다른 색조를 금한다.

- [ ] **Step 1: 실패 테스트**
  - `inquiry-status.test.ts`: `formatInquiryWait(5*60e3) === '5분'`, `(3*3600e3) === '3시간'`, `(26*3600e3) === '1일 2시간'`, `(48*3600e3) === '2일'`, `(0) === '1분 미만'`.
  - `deck-routes-inquiry.test.ts`: `getInquiryConversationPath('c1', '/d/inquiry/inbox?status=ON_HOLD') === '/d/inquiry/c/c1?from=%2Fd%2Finquiry%2Finbox%3Fstatus%3DON_HOLD'`; `safeInquiryReturnPath`가 `'/d/inquiry/home'`·`'/d/inquiry/inbox?status=ALL'`은 통과, `'//evil.com'`·`'https://evil.com'`·`'/d/finance'`·`'/d/inquiry/\\x'`·`undefined`는 `INQUIRY_INBOX_PATH`(Review Focus 5).
  - 목록 API: `status=OPEN → where.status = { in: ['NEEDS_REPLY','DRAFT_READY','ON_HOLD'] }, orderBy [{createdAt:'asc'},{id:'asc'}]`; `status=ALL → where.status = { not: 'SPAM_SUSPECTED' }, orderBy desc`; `status=ON_HOLD` 허용; `counts.OPEN === NEEDS_REPLY+DRAFT_READY+ON_HOLD`, `counts.ALL === 스팸 제외 합`; 행에 `holdReason`.
  - 문의함: (a) 파라미터 없으면 요청 URL에 `status=OPEN`; (b) Select에서 「보류」 선택 → `replace('/d/inquiry/inbox?status=ON_HOLD')`(기존 SPAM 단언을 이걸로 교체); (c) 오른쪽 「스팸 의심 N」 버튼(링크 모양) 클릭 → `replace('/d/inquiry/inbox?status=SPAM_SUSPECTED')`; (d) `?category=k1` 딥링크 → 요청 URL에 `category=k1`; (e) ON_HOLD 행에 holdReason 한 줄 표시; (f) 진행 중 상태 행의 왼쪽 칸은 대기 시간(`formatInquiryWait`), 종결 행은 접수 시각; (g) `useSearchParams`가 `status=ON_HOLD`일 때 행 링크 href가 정확히 `/d/inquiry/c/c1?from=%2Fd%2Finquiry%2Finbox%3Fstatus%3DON_HOLD`. 이 테스트 파일의 `usePathname` mock은 `'/d/inquiry/inbox'`로 바꾼다(Task 8 뒤 실제 주소).
- [ ] **Step 2: 실패 확인** — `npx jest app/api/d/inquiry/conversations/__tests__/route.test.ts src/components/inquiry/__tests__/inquiry-inbox.test.tsx src/components/inquiry/__tests__/inquiry-status.test.ts src/lib/__tests__/deck-routes-inquiry.test.ts` → FAIL.
- [ ] **Step 3: 구현**
  - `inquiry-status.tsx`: `INQUIRY_STATUS_TABS` 제거 → 위 Produces로 교체.
  - 목록 API: zod enum 확장, `OPEN`·`ALL`을 where/orderBy로 변환, select에 `holdReason`, 응답 `counts`에 두 합계.
  - 문의함: 기본 `'OPEN'`. 데스크톱 `TabsList`에 open 그룹 뒤 `<span aria-hidden className="mx-1 h-4 w-px self-center bg-border" />`, 오른쪽 끝에 muted 텍스트 버튼 「스팸 의심 N」(`setParam({ status: 'SPAM_SUSPECTED' })`). 모바일 `Select`는 탭 7개 + 스팸 의심. 탭 건수는 `counts[value]`. 왼쪽 열 머리글 `'대기·접수'`. 스팸 화면(`isSpamTab`) 동작은 그대로.
- [ ] **Step 4: 통과 확인** — Step 2 명령 → PASS.
- [ ] **Step 5: Commit** — `✨ feat: 문의함 진행 중·전체·보류 필터와 대기 시간`

---

### Task 5: 상세 보류 화면(⑤ 팝업·⑥ 배너)

**Files:**

- Modify: `src/components/inquiry/inquiry-draft-panel.tsx`(`DraftConversation`:55, statusText ~505, 버튼 줄 :682-709, 다이얼로그 :810-)
- Test: `src/components/inquiry/__tests__/inquiry-draft-panel.test.tsx`

**Interfaces:**

- Consumes: Task 2 hold/unhold API·`holdReason`/`heldAt`/`rawRetentionUntil`, Task 4 `InquiryStatus`(ON_HOLD).
- Produces: `DraftConversation.holdReason: string | null`, `heldAt: string | null`, `rawPurgedAt: string | null`, `rawRetentionUntil: string | null`.

- [ ] **Step 1: 실패 테스트**
  - NEEDS_REPLY: 「보류」 버튼 → 다이얼로그 제목 "보류", "이유 \*" 입력(`maxLength=200`), 빈 값이면 확인 버튼 disabled, "결제 확인 대기" 입력 후 확인 → `fetch('/api/d/inquiry/conversations/c1/hold', POST, body {"reason":"결제 확인 대기"})`, toast "보류했습니다", `onChanged` 호출.
  - ON_HOLD: 편집기 위 배너에 "보류 중"·사유·`formatInquiryDateTime(heldAt)`; 「보류 해제」 → `/unhold` POST; 「초안 다시 만들기」·「보류」 버튼 없음; 「발송」은 본문이 있으면 enabled; 「답장 없이 완료」 있음; 배너에 "원문 보관 기한"과 `rawRetentionUntil` 날짜.
  - ON_HOLD + `rawPurgedAt` 있음: 배너 문구 "원문이 보관 기한이 지나 파기되어 답장할 수 없어요 — 「답장 없이 완료」로 정리하세요", 「발송」 disabled, 「답장 없이 완료」는 사용 가능.
- [ ] **Step 2: 실패 확인** — `npx jest src/components/inquiry/__tests__/inquiry-draft-panel.test.tsx` → FAIL.
- [ ] **Step 3: 구현** — 다이얼로그는 기존 「답장 없이 완료」 다이얼로그와 같은 구조(설명: "답장을 바로 할 수 없는 문의를 따로 둡니다. 무엇을 기다리는지 남겨 주세요."). 배너는 `Alert`(`PauseCircle` 아이콘, 무채색) + outline sm 「보류 해제」. 「보류」 버튼은 ghost, 「답장 없이 완료」 앞. ON_HOLD statusText: `'보류 중 — 직접 쓴 답장만 보낼 수 있습니다'`.
- [ ] **Step 4: 통과 확인** — Step 2 명령 → PASS.
- [ ] **Step 5: Commit** — `✨ feat: 문의 상세 보류 팝업·배너`

---

### Task 6: 현황 집계 API

**Files:**

- Create: `src/lib/inquiry/overview.ts`, `app/api/d/inquiry/overview/route.ts`
- Test: `src/lib/inquiry/__tests__/overview.test.ts`, `app/api/d/inquiry/overview/__tests__/route.test.ts`

**Interfaces:**

- Consumes: Task 4 `INQUIRY_OPEN_STATUSES`, Task 1 `@@index([spaceId, repliedAt])`, `decryptInquiryContact`, `countKnowledgeGaps`, `getInquirySettings`, `formatDateToYmdKst`·`parseYmdDateKst`, `hasRole`.
- Produces:

```ts
export type InquiryOverview = {
  hasAny: boolean // Space 전체(브랜드 무관·스팸 포함) 문의가 하나라도 있는가
  counts: {
    needsReply: number
    draftReady: number
    onHold: number
    spam: number
    open: number
    over24h: number
    today: number
  }
  oldest: {
    id: string
    status: 'NEEDS_REPLY' | 'DRAFT_READY' | 'ON_HOLD'
    summary: string | null
    name: string | null
    createdAt: string
  }[] // 5건
  last30: {
    received: number
    replied: number
    medianFirstReplyMs: number | null
    daily: { date: string; received: number }[]
  } // daily 30칸, 마지막=KST 오늘
  topCategories: { key: string; label: string; count: number }[] // 최대 5
  knowledgeGaps: number | null // ADMIN 이상만 숫자, MEMBER는 null. Space 전체 기준(브랜드 무관)
}
export function last30Since(now: Date): Date
export function fillDaily(
  rows: { day: string; n: number }[],
  now: Date
): InquiryOverview['last30']['daily']
export async function getInquiryOverview(
  spaceId: string,
  brandId: string | null,
  now: Date,
  opts: { includeKnowledgeGaps: boolean }
): Promise<InquiryOverview>
```

- `GET /api/d/inquiry/overview?brandId=` → `InquiryOverview` (`resolveDeckContext(INQUIRY_DECK_ID)`, MEMBER 이상, `brandId: z.string().max(64).optional()`, 잘못된 쿼리 400, `includeKnowledgeGaps: hasRole(role, 'ADMIN')`).

**데이터 정의(스펙 §3 기준):**

- 공통 where: `spaceId` + (brandId 있으면) `brandId`. `hasAny`만 브랜드 무관. 다른 Space의 brandId는 `spaceId` 조건 때문에 0건으로 끝난다(저장소에 브랜드 소유 확인 helper가 없고 목록 API도 같은 방식 — 404 대신 무시).
- 30일 시작점은 모든 30일 집계(접수·답장·분류 상위)가 공유: `last30Since(now) = KST 오늘 0시 − 29일`. 일별 막대 합 = "접수 N건". 스펙의 롤링 `now − 30d`와 하루 미만 차이.
- `over24h`: 진행 중 3상태 && `createdAt <= now − 24h`. `today`: 스팸 제외 && `createdAt >= parseYmdDateKst(formatDateToYmdKst(now))`(`getTodayStrKst`는 `Date.now()`를 읽어 쓰지 않는다).
- **DB에서 집계한다(Codex 지적 5) — 30일 행을 findMany로 가져오지 않는다.**
  - 상태 건수: `groupBy status`; over24h·today: `count`.
  - 일별 접수(raw): `SELECT to_char((("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Seoul')::date, 'YYYY-MM-DD') AS day, count(*)::int AS n … WHERE "spaceId" = $1 AND status <> 'SPAM_SUSPECTED' AND "createdAt" >= $since [AND "brandId" = $b] GROUP BY 1`. `createdAt`은 tz 없는 UTC 값이라 `AT TIME ZONE 'UTC'`를 먼저 붙여야 KST 날짜가 맞다(바로 `'Asia/Seoul'`만 쓰면 9시간 어긋남). `received = Σn`, `fillDaily`가 빈 날을 0으로 채운다.
  - 답장·중앙값(raw): `SELECT count(*)::int AS n, percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM ("repliedAt" - "createdAt"))) * 1000 AS ms … WHERE "spaceId" = $1 AND "repliedAt" >= $since [AND "brandId" = $b]`. 코드 주석: "repliedAt은 마지막 답장 시각이라 첫 답장의 근사값". `n = 0`이면 `medianFirstReplyMs: null`.
  - 브랜드 조건은 `Prisma.sql`/`Prisma.empty` 조각으로 붙인다(문자열 연결 금지).
  - 분류 상위: `groupBy category`(스팸 제외·since 이후·not null), `_count` 내림차순 take 5, 라벨은 `getInquirySettings` 이름(없으면 key).
  - `oldest`: 진행 중 3상태 `createdAt asc, id asc` take 5, 이름은 `decryptInquiryContact`로 이름만.
  - `knowledgeGaps`(raw, 기존 `countKnowledgeGaps`): `opts.includeKnowledgeGaps`일 때만 실행, 아니면 null. 응대 지식 화면과 같은 미처리 누적이라 스펙의 "30일"·브랜드 범위와 다르다 — 화면에서 "전체 브랜드 기준"을 밝힌다(Task 7).

- [ ] **Step 1: 실패 테스트** (`now = new Date('2026-12-18T15:30:00Z')`, KST 12-19 00:30)
  - `last30Since(now).toISOString() === '2026-11-19T15:00:00.000Z'`.
  - `fillDaily([{ day: '2026-11-20', n: 1 }, { day: '2026-12-19', n: 2 }], now)` → `length 30`, `[0] = { date: '2026-11-20', received: 1 }`, `.at(-1) = { date: '2026-12-19', received: 2 }`, 나머지 0.
  - `getInquiryOverview`(prisma mock): `today` count의 `createdAt.gte`가 `2026-12-18T15:00:00.000Z`(Review Focus 3); `over24h`가 `status in INQUIRY_OPEN_STATUSES` + `createdAt.lte = 2026-12-17T15:30Z`; `received`가 일별 raw 결과 합과 같음; 중앙값 raw `{ n: 0, ms: null }` → `replied 0, medianFirstReplyMs null`; brandId 지정 시 groupBy·count·findMany where와 raw 쿼리 값 목록 모두에 brandId, `hasAny` 조회엔 없음(Review Focus 4); `includeKnowledgeGaps:false` → `knowledgeGaps === null`이고 지식 공백 raw 쿼리 미실행; `oldest`에 연락처 암호문·이메일 키 없음.
  - 라우트: 컨텍스트 오류 그대로; `brandId` 65자 → 400; MEMBER → `getInquiryOverview(…, { includeKnowledgeGaps: false })`, 응답 `knowledgeGaps: null`; ADMIN → true; 다른 Space의 brandId → 200, 모든 where에 `spaceId` 포함(무시 처리).
- [ ] **Step 2: 실패 확인** — `npx jest src/lib/inquiry/__tests__/overview.test.ts app/api/d/inquiry/overview` → FAIL.
- [ ] **Step 3: 구현** — 쿼리는 `Promise.all`로 병렬. 파일 상단 `import 'server-only'`.
- [ ] **Step 4: 통과 확인** — Step 2 명령 → PASS.
- [ ] **Step 5: 실행 계획 확인** — dev DB에서 raw 3개(일별·중앙값·지식 공백)를 `EXPLAIN (ANALYZE, BUFFERS)`로 돌려(읽기 전용, `npx prisma db execute` 대신 node 스크립트 `prisma.$queryRawUnsafe('EXPLAIN …')`, 커밋 안 함) 일별·중앙값이 `spaceId` 인덱스(`[spaceId,status,createdAt]`·`[spaceId,repliedAt]`)를 타는지와 실행 시간을 PR 설명에 적는다. Seq Scan이면 원인을 적고 인덱스를 조정한다.
- [ ] **Step 6: Commit** — `✨ feat: 문의 현황 집계 API`

---

### Task 7: 현황 화면 컴포넌트(①②③④⑧)

**Files:**

- Create: `src/components/inquiry/inquiry-home.tsx`, `inquiry-wait-list.tsx`, `inquiry-daily-chart.tsx`
- Test: `src/components/inquiry/__tests__/inquiry-home.test.tsx`, `inquiry-daily-chart.test.ts`

**Interfaces:**

- Consumes: Task 6 `InquiryOverview`·API, Task 4 `formatInquiryWait`·`InquiryStatusBadge`·`getInquiryConversationPath`·`INQUIRY_HOME_PATH`, `INQUIRY_INBOX_PATH`·`INQUIRY_FORM_NEW_PATH`·`INQUIRY_KNOWLEDGE_PATH`, `/api/d/inquiry/brands`.
- Produces:
  - `InquiryHome({ canAdmin }: { canAdmin: boolean })` — `'use client'`, `?brandId=`를 URL로 유지.
  - `InquiryWaitList({ rows, now }: { rows: InquiryOverview['oldest']; now: number })`
  - `InquiryDailyChart({ days }: { days: InquiryOverview['last30']['daily'] })`
  - `dailyChartSummary(days): string` — 예 `'최근 30일 접수 12건, 가장 많은 날 12월 3일 4건'`(0건이면 `'최근 30일 접수 0건'`)

**결정:**

- 칩 링크(모두 `INQUIRY_INBOX_PATH` + `brandId` 유지): 답장 필요 → `?status=NEEDS_REPLY`, 초안 준비 → `DRAFT_READY`, 보류 → `ON_HOLD`, 24시간 넘게 대기 → `OPEN`(오래된 순이라 위에 모인다), 오늘 접수 → `ALL`(최신순), 스팸 의심 → `SPAM_SUSPECTED`. 새 필터(기간·24h)는 만들지 않는다.
- 분류 행 링크: `?status=ALL&category=<key>` — 30일 건수와 목록 범위가 다를 수 있음은 감수(문의함엔 기간 필터가 없다).
- 「문의 폼 만들기」(`/forms/new`)·「응대 지식 보기」(`/knowledge`)는 ADMIN 전용 화면이라 `canAdmin`일 때만 보인다. MEMBER의 빈 상태는 문구만.
- 응대 지식 부족 줄은 `knowledgeGaps !== null`일 때만 그린다(MEMBER는 서버가 null). 브랜드를 고른 상태면 줄 끝에 "(전체 브랜드 기준)"을 붙인다. 테스트: `knowledgeGaps:null` → 줄 없음, brandId 선택 + 숫자 → "전체 브랜드 기준" 표시.
- 막대 폭 = `min(wait / 72h, 1) × 100%`(최소 2%). 24시간 초과 → `bg-amber-500 dark:bg-amber-400` + `AlertTriangle` + "24시간 넘음"(`text-amber-700 dark:text-amber-400`), 그 외 `bg-primary`.
- 차트: recharts `BarChart`(접수 1계열), X축 7일 간격 라벨(`M/D`), `Tooltip`. 모바일 14일은 `sm:hidden` 컨테이너에 `days.slice(-14)`, 데스크톱 30일은 `hidden sm:block` — CSS로 고른다. 래퍼 `role="img"` + `aria-label={dailyChartSummary(days)}`.
- 스켈레톤: `src/components/ui`에 Skeleton이 없다 — 새 primitive를 만들지 않고 `animate-pulse rounded-md bg-muted` div로 구역 모양만 잡는다.
- 브랜드 Select는 브랜드가 2개 이상일 때만, 모든 구역에 적용.

- [ ] **Step 1: 실패 테스트** (`fetch` mock, `next/navigation` mock, `InquiryDailyChart`는 `jest.mock`으로 대체 — recharts는 jsdom에서 그리지 않는다)
  - 제목 "처리할 문의 7건"; 칩 `getByRole('link', { name: /답장 필요/ })` href `${INQUIRY_INBOX_PATH}?status=NEEDS_REPLY`, "24시간 넘게 대기" href `?status=OPEN`, "오늘 접수" href `?status=ALL`.
  - 대기 목록: 26시간 대기 행에 "24시간 넘음", 2시간 행엔 없음; 행 링크 href가 `getInquiryConversationPath(id, INQUIRY_HOME_PATH)`; rows 빈 배열 → "지금 처리할 문의가 없어요"; 「문의함에서 모두 보기」 href `?status=OPEN`.
  - 분류 행 링크 href `?status=ALL&category=k1`.
  - `hasAny:false` + `canAdmin` → "아직 접수된 문의가 없어요" + 링크 「문의 폼 만들기」 href `INQUIRY_FORM_NEW_PATH`; `canAdmin:false` → 링크 없음.
  - `hasAny:true`이고 모든 수가 0 → 빈 페이지 문구 없음(Review Focus 4).
  - overview 응답 500 → 오류 한 줄 + 「다시 불러오기」 클릭 시 overview fetch 2회째.
  - brands 1개 → "브랜드" combobox 없음, 2개 → 있음.
  - `inquiry-daily-chart.test.ts`: `dailyChartSummary` 위 예시 문자열, 0건 문자열.
- [ ] **Step 2: 실패 확인** — `npx jest src/components/inquiry/__tests__/inquiry-home.test.tsx src/components/inquiry/__tests__/inquiry-daily-chart.test.ts` → FAIL.
- [ ] **Step 3: 구현** — 구역 순서 ①→②→③→④, 카드 그리드 없이 섹션 + `divide-y` 목록(화면 계획 "조용하게"). ③ 문장 예: "최근 30일 접수 42건 · 답장 38건 · 첫 답장까지 중앙값 3시간"(중앙값 null이면 "—"). 칩은 `Button variant="outline" size="sm" asChild` + `min-h-11 sm:min-h-8`.
- [ ] **Step 4: 통과 확인** — Step 2 명령 → PASS.
- [ ] **Step 5: Commit** — `✨ feat: 문의 현황 대시보드 화면`

---

### Task 8: 주소·내비·돌아가기

**Files:**

- Modify: `src/lib/deck-routes.ts:186`(`INQUIRY_INBOX_PATH` 값), `src/lib/deck-meta.ts:86`
- Modify: `app/d/inquiry/page.tsx`(리다이렉트로 교체)
- Create: `app/d/inquiry/inbox/page.tsx`(현 `page.tsx` 내용 이동), `app/d/inquiry/home/page.tsx`
- Modify: `src/components/layout/sidebar.tsx:770-830`
- Modify: `app/d/inquiry/c/[id]/page.tsx`, `src/components/inquiry/inquiry-detail.tsx:82-88`, `src/components/inquiry/inquiry-delete-button.tsx:18,50`
- Test: `src/components/layout/__tests__/sidebar-inquiry-nav.test.tsx`(신규), `app/d/inquiry/__tests__/page.test.ts`(신규), `src/components/inquiry/__tests__/inquiry-detail.test.tsx`

**Interfaces:**

- Consumes: Task 4 `INQUIRY_HOME_PATH`·`safeInquiryReturnPath`, Task 7 `InquiryHome`.
- Produces: `INQUIRY_INBOX_PATH = '/d/inquiry/inbox'`; `InquiryDetail({ id, from }: { id: string; from?: string })`.

- [ ] **Step 1: 실패 테스트**
  - `/d/inquiry` 페이지: 쿼리 없음 → `redirect('/d/inquiry/home')`; `{ status: 'REPLIED', category: 'k1' }` → `redirect('/d/inquiry/inbox?status=REPLIED&category=k1')`(쿼리 전체를 그대로 넘긴다). `next/navigation` `redirect` mock.
  - 사이드바(variant `'inquiry'`, ADMIN): 링크 순서 현황 → 문의함 → 폼 관리 → 응대 지식 → 응대 설정; pathname `/d/inquiry/c/x`면 문의함 active, `/d/inquiry/home`이면 현황 active. MEMBER면 현황·문의함만.
  - 상세: `from='/d/inquiry/home'` → 「목록으로」 href `/d/inquiry/home`; `from='/d/inquiry/inbox?status=ON_HOLD'` → 그대로; `from='//evil.com'`·없음 → `INQUIRY_INBOX_PATH`.
- [ ] **Step 2: 실패 확인** — `npx jest app/d/inquiry/__tests__/page.test.ts src/components/layout/__tests__/sidebar-inquiry-nav.test.tsx src/components/inquiry/__tests__/inquiry-detail.test.tsx` → FAIL.
- [ ] **Step 3: 구현**
  - `app/d/inquiry/page.tsx`: `searchParams` 키가 하나라도 있으면 inbox로 같은 쿼리, 없으면 home(`app/d/recruiting/page.tsx` 패턴).
  - `home/page.tsx`: 서버 컴포넌트에서 `resolveDeckContext(INQUIRY_DECK_ID)` → 오류면 `redirect('/my-deck')`, `canAdmin = hasRole(role, 'ADMIN')`, 제목 "문의 현황" + `<InquiryHome canAdmin={canAdmin} />`.
  - 사이드바: 「현황」(`LayoutDashboard`, active `pathname === INQUIRY_HOME_PATH`)을 맨 앞, 문의함 active = `pathname.startsWith(INQUIRY_INBOX_PATH) || pathname.startsWith('/d/inquiry/c/')`.
  - `deck-meta.ts` href → `INQUIRY_HOME_PATH`.
  - 상세 페이지가 `searchParams.from`을 받아 `InquiryDetail`에 넘기고, 뒤로 버튼 문구 「목록으로」, href `safeInquiryReturnPath(from)`.
  - 삭제 후 이동은 `INQUIRY_INBOX_PATH`(상수 값 변경으로 자동). `pending-reminder.ts`의 `/d/inquiry` 링크는 리다이렉트로 현황에 닿으므로 그대로 둔다.
- [ ] **Step 4: 통과 확인** — Step 2 명령 + `npx jest src/components/layout/__tests__` → PASS.
- [ ] **Step 5: Commit** — `✨ feat: 문의 덱 현황·문의함 주소 분리와 사이드바 순서`

---

### Task 9: 검증

- [ ] **Step 1: 정적 검사** — `npx tsc --noEmit` → 오류 0. `npm run lint` → 오류 0.
- [ ] **Step 2: 관련 jest** — `npx jest src/components/inquiry src/lib/inquiry app/api/d/inquiry app/d/inquiry src/lib/agent/actions/__tests__/inquiry src/components/layout/__tests__ src/lib/__tests__/deck-routes-inquiry.test.ts` → 전부 PASS(`.skip`/`.only` 없음 확인: `grep -rn "\.only(\|\.skip(" <변경 테스트>` 0건).
- [ ] **Step 2-1: 실제 DB 동시성 테스트** — `npx jest --config jest.config.e2e.ts src/lib/inquiry/__tests__/hold-concurrency.e2e.test.ts --runInBand` → PASS.
- [ ] **Step 3: 빌드** — `npm run build` (run_in_background) → 성공.
- [ ] **Step 4: 실화면 확인** — dev 서버 `http://127.0.0.1:3220`(Task 1 뒤 재시작). 브라우저 조작은 Codex(`codex exec`)에 맡기고 Claude는 캡처를 열어 판정한다. 확인 항목:
  - `/d/inquiry` → `/d/inquiry/home`, `/d/inquiry?status=REPLIED` → 문의함 「답장 완료」 탭.
  - 현황 칩 6개 링크·건수가 문의함 탭 건수와 맞음, 24시간 넘은 행의 amber 막대·아이콘·글자.
  - 문의 하나 보류(사유 입력) → 보류 탭·현황 보류 칩 +1, 행 아래 사유 → 상세 배너 → 해제 → 답장 필요로 복귀.
  - 보류 상태에서 웹 답장 발송 → 답장 완료, 배너 사라짐(테스트 계정·테스트 수신 주소로만).
  - 수동 경합 확인: 승인 요청(Slack 카드)이 있는 문의를 보류 → 그 Slack 카드가 거절로 바뀌고, 카드를 눌러도 발송되지 않음(테스트 Space의 승인 채널).
  - 내부 메모 저장 후 새로고침해도 유지.
  - 현황에서 연 상세 「목록으로」 → 현황, 문의함 「보류」 탭에서 연 상세 → 같은 탭.
  - 390px 폭: 문의함 Select 하나, 현황 차트 14일, 칩 높이 44px 이상.
- [ ] **Step 5: 마무리 점검** — 변경 파일에 TODO·스텁 없음, 마이그레이션 SQL DROP 0건.

---

## 검증 (요약)

`tsc`·`lint`·관련 jest·`build` 통과 + 3220 dev 서버 실화면 확인(Codex 조작, Claude 판정). 보류 게이트·KST 경계·브랜드 빈 상태·`from` 안전성은 위 Review Focus 테스트로 고정한다.

## 롤백

- **(a) 우선: 정방향 수정.** 문제가 국소적이면 고쳐서 다시 배포한다. 마이그레이션은 추가형(enum 값 1개 + nullable 컬럼 3개 + 인덱스 1개)이라 그대로 둬도 옛 코드에 해가 없다.
- **(b) 전체 롤백 = 롤백 PR(단순 revert 아님).** 내용:
  1. 새 Prisma 마이그레이션 `UPDATE "InquiryConversation" SET status = 'NEEDS_REPLY' WHERE status = 'ON_HOLD';`(우회 절차로 파일 생성, 운영 DB 직접 SQL 금지). enum 값·컬럼은 남긴다(PG enum 값 삭제는 타입 재생성이 필요해 사실상 불가).
  2. 옛 문의함을 `/d/inquiry`에 복원(현재 `page.tsx`·`INQUIRY_INBOX_PATH = INQUIRY_BASE_PATH`·사이드바·deck-meta).
  3. 호환 페이지 `app/d/inquiry/home/page.tsx`·`app/d/inquiry/inbox/page.tsx` — `/d/inquiry`로 리다이렉트, `?status`는 유지하되 `OPEN`·`ALL`·`ON_HOLD`면 버린다(나머지 쿼리는 유지). 새 주소 북마크·Slack 링크가 깨지지 않게.
  4. 상세 `?from=`은 옛 코드가 무시하므로 처리 불필요.
- **배포 순서:** Vercel `buildCommand`의 `prisma migrate deploy`가 새 빌드가 트래픽을 받기 전에 UPDATE를 실행하고, 배포 전환은 원자적이다. 남는 구간은 이미 진행 중인 옛(신버전) 서버리스 요청뿐(요청 단위) — 그 사이 보류가 새로 쓰일 수 있다.
- **사후 확인:** 롤백 배포 뒤 `SELECT count(*) FROM "InquiryConversation" WHERE status = 'ON_HOLD'` = 0을 확인한다. Claude는 운영 DB에 직접 붙지 않고, 에디가 승인한 운영 조회 경로(memory `reference_prod_db_access`)로 에디가 실행하거나 실행을 승인한다. 0이 아니면(전환 구간의 잔여 쓰기) 같은 UPDATE를 담은 마이그레이션을 한 번 더 배포한다.

## 이번에 하지 않음

사진 첨부(스펙 §5.1~5.5)·`closedAt`·첨부 정리 cron(2차 PR), 기간 선택·담당자별 지표·실시간 갱신, 문의함 기간/24h 필터, 응대 지식 부족 건수의 30일·브랜드 범위화.
