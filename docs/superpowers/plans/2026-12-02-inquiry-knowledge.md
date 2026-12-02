# 문의 관리 응대 지식(KMS) 1차 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 공개 FAQ·내부 지식을 항목 테이블로 옮겨 「응대 지식」 화면에서 관리하고, AI가 답하지 못한 접수 문의를 「답 못한 질문」으로 모아 [답변 추가]로 잇는다.

**Architecture:** 새 `InquiryKnowledgeItem` 테이블(공통 brandId=null + 브랜드 항목 합침)을 `src/lib/inquiry/knowledge.ts` 하나가 읽고 프롬프트용 텍스트로 조립한다. 대화창 FAQ·AI 초안·초안 경고는 모두 이 조립 텍스트를 근거로 쓴다. 답 못한 질문은 새 저장 없이 기존 문의(`aiMeta.intakeReason` 추가, 초안 `missingInfo`)에서 파생하고, 처리 표시는 `InquiryConversation.knowledgeGapHandledAt` 하나다.

**Tech Stack:** Next.js 16 App Router, Prisma 7, PostgreSQL(Supabase, RLS), zod, shadcn/ui, jest.

**Spec:** `docs/superpowers/specs/2026-12-02-inquiry-knowledge-design.md` · 시안 `docs/design/plans/inquiry-kms/plan.md`

## Global Constraints

- 항목 질문 ≤200자, 답변 ≤2,000자. Space당 항목 ≤300개.
- 공개 항목 합계(공통 + 그 브랜드, 조립 텍스트 기준) ≤10,000자. 내부 항목 합계(공통 + 그 브랜드) ≤20,000자. 공통 항목을 바꿀 때는 Space의 모든 브랜드(+공통만) 조합을 검사한다.
- 고객 유래 텍스트(AI 요약·확인 필요)는 편집 창 입력칸에 자동으로 채우지 않는다. 출처 블록(읽기 전용)에만 보인다. 질문·답변 칸은 빈칸으로 연다.
- 상한 검사는 「변경 후 합계 > 상한 AND 변경 후 합계 > 변경 전 합계」일 때만 막는다(이전 데이터가 이미 넘었어도 줄이는 편집은 허용).
- 공개 항목: 주민번호 형태(`/\d{6}-?\d{7}/`) → 400 차단. 이메일·전화번호(`EMAIL_RE`·`PHONE_RE`) → `confirmContacts !== true`면 422 `{ code: 'CONTACTS_CONFIRM', contacts: string[] }`.
- `intakeReason` 허용값: `unknown` · `low_confidence` · `unavailable`. 그 밖의 값은 버린다(저장 안 함).
- 화면·API 권한: `resolveDeckContext(INQUIRY_DECK_ID)` + `assertRole(role, 'ADMIN')`. 쓰기(POST·PATCH·DELETE, gap 처리 변경)는 `resolveDeckContext(INQUIRY_DECK_ID, { write: true })`(구독 만료 쓰기 차단, brand-settings PUT과 같음). `brandId`는 `isSpaceBrand(spaceId, brandId)`로 확인(없으면 404).
- 답 못한 질문 목록에 고객 원문·연락처·FAQ 대화 원문을 내보내지 않는다. 내보내는 값: id, brandId, category, summary, createdAt, reason(`FAQ_UNANSWERED`|`MISSING_INFO`), missingInfo.
- 마이그레이션: schema diff + `migrate deploy`(memory `reference_migrate_shadow_bypass`), RLS는 같은 SQL 파일 안. `prisma db push`·운영 직접 SQL 금지.
- 문구: 사이드바 「응대 지식」, 탭 「항목」·「답 못한 질문」, 구분 배지 「공개 FAQ」·「내부 지식」, 사용 횟수 없음은 「—」.
- 빌드·tsc·pre-push는 `NODE_OPTIONS=--max-old-space-size=8192`.

## Review Focus

1. 공통 항목 하나를 늘렸더니 어떤 브랜드의 공개 합계가 10,000자를 넘는 경우 — 저장이 막혀야 한다(Task 4 테스트).
2. 이미 FAQ 답을 받은 뒤(`answered`) 다시 물어 접수로 넘어간 대화 — 마지막 FAQ 결과의 사유가 저장돼야 한다(Task 3 테스트).
3. 인용문이 두 항목 경계에 걸치는 경우 — 어떤 항목도 세지 않는다(Task 2 테스트).
4. 같은 문의에서 [무시] 후 [되돌리기], 그리고 그 문의의 원문이 파기된 경우 — 목록에서 빠져야 한다(Task 4 테스트).
5. 브랜드 항목만 있고 공통 항목이 없는 브랜드, 반대로 공통만 있는 브랜드 — 둘 다 합쳐진 결과가 쓰인다(Task 2 테스트).

---

### Task 1: 스키마·마이그레이션

**Files:**

- Modify: `prisma/schema.prisma` (InquiryConversation, Space·Brand 역관계, 새 enum·model)
- Create: `prisma/migrations/20261202100000_inquiry_knowledge_items/migration.sql`

**Interfaces:**

- Produces: `prisma.inquiryKnowledgeItem`, enum `InquiryKnowledgeVisibility { PUBLIC INTERNAL }`, `InquiryConversation.knowledgeGapAt: DateTime?`(답 못한 질문이 된 시각, 인덱스 `[spaceId, knowledgeGapAt]`), `InquiryConversation.knowledgeGapHandledAt: DateTime?`. 모델 필드는 spec「데이터 모델」 그대로(`sourceConversation` 관계 onDelete SetNull, `createdById String?` 관계 없음).

- [ ] **Step 1:** schema.prisma 수정 후 `npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script`로 SQL 생성(이 저장소의 우회 절차는 memory `reference_migrate_shadow_bypass`). 생성 SQL 뒤에 붙인다:

```sql
ALTER TABLE "InquiryKnowledgeItem" ENABLE ROW LEVEL SECURITY;

INSERT INTO "InquiryKnowledgeItem" ("id","spaceId","brandId","visibility","question","answer","createdAt","updatedAt")
SELECT 'kmig_' || md5(random()::text || "id" || 'P'), "spaceId", "brandId", 'PUBLIC', '기존 공개 FAQ', "publicFaqMd", now(), now()
FROM "InquiryBrandSetting" WHERE length(btrim("publicFaqMd")) > 0;

INSERT INTO "InquiryKnowledgeItem" ("id","spaceId","brandId","visibility","question","answer","createdAt","updatedAt")
SELECT 'kmig_' || md5(random()::text || "id" || 'I'), "spaceId", "brandId", 'INTERNAL', '기존 응대 지식', "knowledgeMd", now(), now()
FROM "InquiryBrandSetting" WHERE length(btrim("knowledgeMd")) > 0;
```

-- 기존 초안의 확인 필요 → 답 못한 질문 표시(원문 파기·스팸 제외)
UPDATE "InquiryConversation" c SET "knowledgeGapAt" = c."createdAt"
WHERE c."rawPurgedAt" IS NULL AND c."status" <> 'SPAM_SUSPECTED' AND EXISTS (
SELECT 1 FROM "InquiryMessage" m WHERE m."conversationId" = c."id" AND m."direction" = 'OUTBOUND_DRAFT'
AND jsonb_typeof(m."aiMeta"->'missingInfo') = 'array' AND jsonb_array_length(m."aiMeta"->'missingInfo') > 0);

```

자르지 않고 옮긴다(`left()` 없음). 옮긴 항목은 2,000자·합계 상한을 넘을 수 있고, 줄이는 편집은 허용 규칙으로 막히지 않는다. 화면은 2,000자 초과 항목에 「나눠 주세요」 안내만 띄운다. 이전 전 dev DB에서 `SELECT "spaceId","brandId",length("publicFaqMd"),length("knowledgeMd") FROM "InquiryBrandSetting"`로 대상과 길이를 확인해 PR 본문에 적는다(운영은 AML 전부 빈칸 — 인계 문서 확인).

- [ ] **Step 2:** dev DB에 `npx prisma migrate deploy` → `npx prisma generate`. Expected: 적용 1건, `npm run typecheck`가 이 단계에선 기존 코드 오류 없음.
- [ ] **Step 3:** `node scripts/migration-lint*`(저장소 lint 스크립트, `package.json` 확인)로 RLS 검사 통과 확인.
- [ ] **Step 4:** Commit `✨ feat: 응대 지식 항목 테이블·답 못한 질문 처리 표시 추가`

### Task 2: 지식 로더·조립·사용 횟수 (`knowledge.ts`)

**Files:**
- Create: `src/lib/inquiry/knowledge.ts`
- Test: `src/lib/inquiry/__tests__/knowledge.test.ts`

**Interfaces:**
- Produces:
  - `type KnowledgeItemLite = { id: string; brandId: string | null; visibility: 'PUBLIC' | 'INTERNAL'; question: string; answer: string }`
  - `loadKnowledgeItems(spaceId: string, brandId: string | null): Promise<KnowledgeItemLite[]>` — `brandId` 일치 또는 null 항목 전부, 정렬 `brandId nulls first, createdAt asc`.
  - `assembleKnowledge(items: KnowledgeItemLite[]): string` — 항목마다 `### ${question}\n${answer}`, 항목 사이 `\n\n`. 빈 배열 → `''`.
  - `knowledgeTexts(items): { publicMd: string; internalMd: string; allMd: string }` — allMd = 내부 + 공개 조립(내부 먼저).
  - `itemsContainingQuotes(items: KnowledgeItemLite[], quotes: string[]): string[]` — 공개 항목 중 어떤 인용문(`norm` 후) 전체를 자기 `norm(question + ' ' + answer)` 안에 포함하는 항목 id들(중복 없음).
  - `recordKnowledgeUse(ids: string[], now: Date): Promise<void>` — `updateMany` `useCount: { increment: 1 }, lastUsedAt: now`. 실패는 로그만(답변 흐름을 막지 않음).
  - `KNOWLEDGE_LIMITS = { question: 200, answer: 2000, publicTotal: 10000, internalTotal: 20000, perSpace: 300 }`
  - `knowledgeTotalsOk(items: KnowledgeItemLite[], brandIds: (string|null)[]): { ok: true } | { ok: false; brandId: string | null; visibility: 'PUBLIC'|'INTERNAL'; length: number }` — 각 brandId(null=공통만)에 대해 공통+그 브랜드 항목 조립 길이를 상한과 비교.
  - `norm`은 `chat-answer.ts`의 것과 같아야 한다 → `chat-answer.ts`의 `norm`을 이 파일로 옮겨 export하고 chat-answer가 import.

- [ ] **Step 1: 실패 테스트**
  - `assembleKnowledge` 두 항목 → `'### Q1\nA1\n\n### Q2\nA2'`.
  - `itemsContainingQuotes`: 인용 「결제 확인 후 3~7일 안에 받으실 수 있어요」가 항목 A에만 있으면 `[A]`; 인용이 A 끝 + B 머리줄에 걸치면 `[]`; INTERNAL 항목 안 인용은 무시.
  - `knowledgeTotalsOk`: 공통 공개 6,000자 + 브랜드X 공개 4,500자 → brandIds `[null,'X']`에서 `{ ok:false, brandId:'X', visibility:'PUBLIC' }`; 공통만 9,000자 → ok.
  - `loadKnowledgeItems`(prisma mock): where가 `{ spaceId, OR: [{ brandId }, { brandId: null }] }`, brandId=null이면 `{ spaceId, brandId: null }`.
- [ ] **Step 2:** `npx jest src/lib/inquiry/__tests__/knowledge.test.ts` → FAIL(모듈 없음).
- [ ] **Step 3:** 구현.
- [ ] **Step 4:** 같은 명령 PASS.
- [ ] **Step 5:** Commit `✨ feat: 응대 지식 항목 로더·조립·사용 횟수`

### Task 3: AI 경로를 항목 기반으로 전환 + 접수 사유 저장

**Files:**
- Modify: `src/lib/inquiry/chat-answer.ts:48,203-260` (faqMd 출처, 사용 기록)
- Modify: `src/lib/inquiry/ai-triage.ts:32,63,247-275,364-369` (brand 컨텍스트에 `knowledgeMd` 대신 조립 텍스트)
- Modify: `src/lib/inquiry/conversation-ops.ts:147-165`
- Modify: `src/lib/inquiry/brand-setting.ts:24-36` (select에서 `knowledgeMd`·`publicFaqMd` 제거)
- Modify: `src/components/inquiry/chat/chat-machine.ts` (ChatState에 `lastIntakeReason: string | null`, `faqResult` intake 분기에서 기록, `buildSubmission`의 `chat`에 `intakeReason`)
- Modify: `src/lib/inquiry/submit.ts:59-74,233,301-312`
- Test: 기존 `chat-answer.test.ts`, `ai-triage.test.ts`, `conversation-ops.test.ts`, `submit.test.ts`, `chat-machine.test.ts`, `followup.test.ts`(brand-setting mock 형태 바뀜) 갱신

**Interfaces:**
- Consumes: Task 2 `loadKnowledgeItems`, `knowledgeTexts`, `itemsContainingQuotes`, `recordKnowledgeUse`, `norm`.
- Produces: 접수 시 intakeReason이 허용값이면 같은 트랜잭션에서 `knowledgeGapAt = now`. ai-triage `saveDraftAndPropose`와 conversation-ops 초안 저장에서 새 초안 `missingInfo`가 비어 있지 않으면 `knowledgeGapAt`이 null일 때 now로, 비어 있고 INBOUND intakeReason도 없으면 null로. `aiMeta.intakeReason?: 'unknown'|'low_confidence'|'unavailable'`, `aiMeta.chatId`(faqTurns가 없어도 대화형 접수면 저장). 함수 시그니처 변경: `parseChatMeta(raw) → { chatId; faqTurns; intakeReason: IntakeGapReason | null } | null`. ai-triage `TriagePromptInput.brand`는 `{ knowledgeMd: string; replyTemplateMd; signatureMd }`를 유지하되 `knowledgeMd`에 `knowledgeTexts(items).allMd`를 넣는다(프롬프트·경고 코드 변경 최소화). `linkKnowledgeOf`도 같은 값.

- [ ] **Step 1: 실패 테스트**
  - chat-answer: 공개 항목 2개를 mock → 프롬프트 `[공개 FAQ]`에 조립 텍스트가 들어감; INTERNAL 항목 문장은 프롬프트에 없음; 답 성공 시 `recordKnowledgeUse`가 인용 포함 항목 id로 1회 호출; 공개 항목 0개 → `intake('unavailable')`.
  - ai-triage: 내부 「견적은 100개 이상 개당 3,000원」+공개 항목 → 프롬프트에 둘 다 포함, 초안의 `3,000원`은 경고 없음.
  - conversation-ops: 공개 항목에만 있는 금액도 경고 없음.
  - chat-machine: `faqResult` intake `low_confidence` → `buildSubmission(s).chat.intakeReason === 'low_confidence'`; 그 뒤 다른 질문이 answer여도 마지막 intake 사유 유지 안 함(answer면 null로 리셋); `pii` 사유 → 전송 값 `null`.
  - submit: `chat: { chatId, faqTurns: [], intakeReason: 'unknown' }` → INBOUND aiMeta에 `{ chatId, intakeReason: 'unknown' }`; `intakeReason: 'pii'`·`'x'` → aiMeta에 intakeReason 없음; 스팸이면 둘 다 없음. 같은 chatId 중복 접수 규칙(:286-298)은 faqTurns에만 적용 유지.
- [ ] **Step 2:** `npx jest src/lib/inquiry src/components/inquiry/__tests__/chat-machine.test.ts` → 새 테스트 FAIL.
- [ ] **Step 3:** 구현. 항목 로딩은 IP·Space·폼 예산 예약(`reserve…`) **뒤로** 옮기고 `visibility: 'PUBLIC'`만, `select: { id, question, answer }`만 조회한다(제한 초과 요청은 항목을 읽지 않음 — 테스트: RATE_LIMITED일 때 `inquiryKnowledgeItem.findMany` 미호출). 공개 항목 0개 판정(`unavailable`)도 예약 뒤 — 예약 1회 소모는 감수한다. 사용 기록 쓰기는 FAQ 답 성공 때만이라 기존 일일 예산(Space 500)으로 상한이 있다. `decide()`는 그대로 두고 `answerChatQuestion`에서 answer일 때 `verdict.quotes`로 `itemsContainingQuotes` → `recordKnowledgeUse`(`incrementChatStat` 옆). `brand-setting.ts`는 FAQ·지식 칼럼을 더 읽지 않는다.
- [ ] **Step 4:** 같은 명령 PASS + `npm run typecheck`.
- [ ] **Step 5:** Commit `♻️ refactor: 대화창·AI 초안 근거를 응대 지식 항목으로 전환`

### Task 4: 응대 지식·답 못한 질문 API

**Files:**
- Create: `app/api/d/inquiry/knowledge/route.ts` (GET 목록, POST 생성)
- Create: `app/api/d/inquiry/knowledge/[id]/route.ts` (PATCH, DELETE)
- Create: `app/api/d/inquiry/knowledge/gaps/route.ts` (GET)
- Create: `app/api/d/inquiry/knowledge/gaps/[conversationId]/route.ts` (PATCH `{ handled: boolean }`)
- Create: `src/lib/inquiry/knowledge-gaps.ts`
- Modify: `src/lib/validations/inquiry.ts` (항목 스키마 추가, `updateBrandSettingSchema`에서 `knowledgeMd`·`publicFaqMd` 제거)
- Modify: `app/api/d/inquiry/brand-settings/route.ts` (두 필드 select·upsert 제거)
- Test: `app/api/d/inquiry/knowledge/__tests__/route.test.ts`, `src/lib/inquiry/__tests__/knowledge-gaps.test.ts`, 기존 brand-settings·validations 테스트 갱신

**Interfaces:**
- Consumes: Task 2 `KNOWLEDGE_LIMITS`, `knowledgeTotalsOk`; ai-triage `hasPii` 구성요소(`EMAIL_RE`, `PHONE_RE` — export 필요 시 추가).
- Produces:
  - `knowledgeItemInputSchema = z.object({ visibility: z.enum(['PUBLIC','INTERNAL']), brandId: z.string().min(1).max(64).nullable(), question: z.string().trim().min(1).max(200), answer: z.string().trim().min(1).max(2000), sourceConversationId: z.string().min(1).max(64).optional(), confirmContacts: z.boolean().optional() })`
  - GET `/api/d/inquiry/knowledge` → `{ items: Array<KnowledgeItemLite & { useCount: number; lastUsedAt: string|null; updatedAt: string; sourceConversationId: string|null }>, gapCount: number, nearLimit: Array<{ brandId: string|null; length: number }> }` (nearLimit = 공개 합계 ≥8,000자인 조합). 필터는 화면에서(항목 ≤300).
  - `listKnowledgeGaps(spaceId: string): Promise<KnowledgeGap[]>`, `type KnowledgeGap = { conversationId: string; brandId: string|null; category: string|null; summary: string|null; createdAt: string; reason: 'FAQ_UNANSWERED'|'MISSING_INFO'; missingInfo: string[] }`. `listKnowledgeGaps(spaceId, page)` 50개 offset. DB 조건: `spaceId`, `knowledgeGapAt not null`, `knowledgeGapHandledAt null`, `rawPurgedAt null`, `status ≠ SPAM_SUSPECTED`, `knowledgeGapAt desc`. 사유: INBOUND `aiMeta.intakeReason` 허용값이면 FAQ_UNANSWERED, 아니면 MISSING_INFO. missingInfo는 최신 OUTBOUND_DRAFT의 `missingInfoOf`. 응답 `{ gaps, total }`.
  - GET gaps `?page=` → `{ gaps: KnowledgeGap[]; total: number }`. PATCH gaps/[conversationId] `{ handled: true|false }` → `knowledgeGapHandledAt = now|null`, 다른 Space 문의는 404.
  - POST/PATCH 처리 순서: zod → `isSpaceBrand` → 공개면 주민번호 400 / 연락처 422(`CONTACTS_CONFIRM`) → 트랜잭션 안에서 `pg_advisory_xact_lock(hashtext('inquiry-knowledge:'||spaceId))` 후 Space 항목 전부 읽어 개수(POST만, 300) + `knowledgeTotalsOk`를 변경 전·후 항목 목록 둘 다로 계산(검사 대상 brandId: 공통 항목이 변경 전 또는 후에 관련되면 Space의 모든 브랜드 + null, 아니면 [null, 변경 전 brandId, 변경 후 brandId]). POST·PATCH·DELETE 모두 같은 락 → 쓰기 → `sourceConversationId`가 있으면 같은 Space 문의인지 확인 후 `knowledgeGapHandledAt = now`. 상한 초과는 409 `{ code: 'KNOWLEDGE_TOTAL', brandId, visibility, length }`.

- [ ] **Step 1: 실패 테스트**
  - 비관리자 403, 다른 Space 브랜드 404.
  - 공개 답변 `문의: 010-1234-5678` → 422 `CONTACTS_CONFIRM`, `confirmContacts:true`면 201. `900101-1234567` → 400. 내부 항목은 둘 다 통과.
  - 공통 공개 6,000자 있는 상태에서 브랜드X 공개 4,500자 POST → 409 `KNOWLEDGE_TOTAL`.
  - 301번째 항목 → 409.
  - PATCH로 공개 항목을 브랜드X → 공통으로 옮겨 브랜드Y 합계가 넘음 → 409. 이미 12,000자인 이전 항목을 11,000자로 줄이는 PATCH → 200.
  - 쓰기 차단 Space(`resolveDeckContext` write 거부 mock) → POST·PATCH·DELETE·gaps PATCH 모두 거부.
  - 통합(dev DB, memory `reference_prisma7_jest_integration`): 합계 9,000자 상태에서 1,500자 공개 POST 2개를 `Promise.all` → 정확히 1개만 201.
  - gaps: 오래된(`knowledgeGapAt` 과거) 미처리 문의가 최신 문의 250건 뒤에 있어도 page 6에 나타남(DB 조건 테스트).
  - `sourceConversationId`로 POST → 그 문의 `knowledgeGapHandledAt` 설정, 다른 Space 문의 id면 404.
  - gaps: intakeReason `unknown` 문의 → FAQ_UNANSWERED; 초안 missingInfo 2개 → MISSING_INFO; rawPurgedAt·스팸·handled → 제외; 응답 객체 키가 정확히 KnowledgeGap 키뿐(원문·연락처 없음).
  - PATCH gaps handled false → null로 복구.
  - brand-settings PUT에 `publicFaqMd`가 와도 저장하지 않음(zod strip).
- [ ] **Step 2:** `npx jest app/api/d/inquiry src/lib/inquiry src/lib/validations` → 새 테스트 FAIL.
- [ ] **Step 3:** 구현.
- [ ] **Step 4:** PASS + typecheck.
- [ ] **Step 5:** Commit `✨ feat: 응대 지식 항목·답 못한 질문 API`

### Task 5: 응대 지식 화면 + 사이드바 + 브랜드별 응대 탭 정리

**Files:**
- Modify: `src/lib/deck-routes.ts:187` 다음에 `export const INQUIRY_KNOWLEDGE_PATH = \`${INQUIRY_BASE_PATH}/knowledge\``
- Modify: `src/components/layout/sidebar.tsx:763-787` (폼 관리와 응대 설정 사이 `RailLink`, 아이콘 `BookOpen`, canAdmin; 문의함 isActive 제외 목록에 knowledge 추가)
- Create: `app/d/inquiry/knowledge/page.tsx` (settings/page.tsx와 같은 가드·머리글 「응대 지식」, 부제 「고객 대화창 AI는 공개 FAQ로만 답하고, 답장 초안은 둘 다 씁니다」)
- Create: `src/components/inquiry/inquiry-knowledge.tsx` (`?tab=items|gaps` Tabs, 데이터 로드)
- Create: `src/components/inquiry/inquiry-knowledge-items.tsx`, `inquiry-knowledge-gaps.tsx`, `inquiry-knowledge-editor.tsx`
- Modify: `src/components/inquiry/inquiry-settings-brand.tsx:244-250,343-350` (두 Textarea 제거 → 「공개 FAQ와 응대 지식은 응대 지식 화면에서 관리합니다」 + `Link` 「응대 지식 열기」), 저장 payload에서 두 필드 제거
- Test: `src/components/inquiry/__tests__/inquiry-knowledge.test.tsx`, `inquiry-settings-brand.test.tsx` 갱신

**Interfaces:**
- Consumes: Task 4 API 응답 형태, `getInquiryConversationPath`.
- Produces: 없음(최종 화면).

화면 규칙은 시안 plan.md ①~⑭: 표(질문+답변 첫 줄 `line-clamp-1 text-muted-foreground`, 구분 Badge, 브랜드, 사용, 최근 사용) 행 전체 클릭, `sm` 미만 행 목록; 공개 합계 경고는 `nearLimit` 있을 때만 amber Alert; 빈 상태 문구 「아직 응대 지식이 없습니다」 + 「고객 대화창 AI는 여기 공개 FAQ로만 답합니다. 비어 있으면 모든 질문이 바로 접수로 넘어갑니다.」 + [첫 FAQ 추가] + 「답 못한 질문 보기」; 답 못한 질문 행: 사유 Badge(「FAQ 답 없음」/「확인 필요 N건」), 분류·브랜드·접수일, 요약, 확인 필요 목록, [답변 추가](default)·[무시](ghost, 토스트 「목록에서 뺐습니다」 + [되돌리기] 5초 → PATCH handled:false)·「문의 보기」 링크; 빈 상태 「AI가 답하지 못한 질문이 없습니다」. 편집 창: Dialog, 상단 출처 블록(요약·확인 필요·문의 보기), 질문·답변 칸은 빈칸으로 연다(요약을 복사하지 않음), 구분 RadioGroup 가로(기본값: FAQ_UNANSWERED/새 항목=PUBLIC, MISSING_INFO=INTERNAL), 브랜드 Select(「공통 (모든 브랜드)」+브랜드), 질문 Input(200), 답변 Textarea(2000, 글자 수), 422면 「고객 연락처가 아니라 회사 대표 연락처입니다」 Checkbox 노출 후 재저장, 409 KNOWLEDGE_TOTAL 문구 「{브랜드} 고객이 보는 공개 FAQ가 {n}자로 10,000자를 넘습니다. 다른 항목을 줄여 주세요」, 입력 중 닫기 → AlertDialog 「저장하지 않고 닫을까요?」, 삭제 → AlertDialog 확인. 브랜드 목록은 기존 `/api/d/inquiry/brands`.

- [ ] **Step 1: 실패 테스트** (RTL, fetch mock)
  - 항목 0개 → 빈 상태 문구와 [첫 FAQ 추가] 표시.
  - 구분 Select 「내부 지식」 → 공개 행 숨김; 내부 행 사용 칸 「—」.
  - gaps 탭 [답변 추가](FAQ_UNANSWERED) → Dialog 출처 블록에 요약 표시, 질문·답변 Input 값은 빈 문자열, 구분 「공개 FAQ」 선택됨; MISSING_INFO → 「내부 지식」.
  - 저장 422 → 확인 Checkbox 노출, 체크 후 재요청 body에 `confirmContacts: true`.
  - 입력 후 취소 → 확인창 「저장하지 않고 닫을까요?」.
  - [무시] → PATCH handled:true, 행 사라짐, [되돌리기] → PATCH handled:false.
  - inquiry-settings-brand: 「공개 FAQ」 Textarea 없음, 「응대 지식 열기」 링크 href `/d/inquiry/knowledge`.
- [ ] **Step 2:** `npx jest src/components/inquiry` → 새 테스트 FAIL.
- [ ] **Step 3:** 구현(`workdeck-ui` 스킬 + DESIGN.md).
- [ ] **Step 4:** PASS + `npx eslint <changed>` + typecheck.
- [ ] **Step 5:** 라이브 작업대(`workdeck-ui` 「완료 전 자가 확인」, 브라우저 조작은 Codex 위임)로 데스크톱·390px 캡처·axe serious/critical 0.
- [ ] **Step 6:** Commit `✨ feat: 응대 지식 화면·답 못한 질문 목록`

### Task 6: 문서·전체 검증

**Files:**
- Modify: `DESIGN.md` §8 결정 한 줄, `CONTEXT.md` 문의 관리 절(응대 지식 항목·합침 규칙·답 못한 질문 정의)

- [ ] **Step 1:** 문서 갱신.
- [ ] **Step 2:** `npm run lint && npm run typecheck && npx jest src/lib/inquiry src/components/inquiry app/api/d/inquiry --runInBand && npm run build` 전부 통과.
- [ ] **Step 3:** Commit `📝 docs: 응대 지식 결정 기록`

## 배포 순서

- 배포 동안 운영자가 「브랜드별 응대」의 FAQ·지식 칸을 저장하지 않는다(시범 Space는 AML 하나, 편집자는 에디뿐 — 릴리스 공지로 충분). 배포 직후 AML 응대 지식 화면이 비어 있는지 확인(운영 옛 칸이 전부 빈칸이었으므로 이전 0건이 정상).

## 롤백

- 코드: develop/main 커밋 revert. 옛 `publicFaqMd`·`knowledgeMd` 컬럼은 남아 있으므로 revert하면 이전 동작으로 돌아간다(배포 뒤 새로 넣은 항목은 옛 칸에 없으므로 revert 전 내용을 옛 칸에 다시 넣어야 함 — 운영 입력 전이면 영향 없음).
- 스키마: 새 테이블·컬럼은 남겨도 무해. 지울 때는 새 마이그레이션으로.

## Codex 리뷰 반영 (2026-12-02, 지적 7건 — 반영 6, 보류 1)

- 고객 유래 요약이 공개 FAQ로 새는 경로 → 입력칸 자동 채움 제거, 출처 블록 읽기 전용(반영). 기본 구분은 FAQ 답 없음=공개 유지: 운영자가 직접 쓴 글이고 연락처 확인·주민번호 차단이 그대로 걸린다.
- 배포 중 구버전 쓰기 누락 → 보류: 운영 옛 칸이 전부 빈칸이고 편집자가 에디 한 명이라 이중 쓰기 비용이 위험보다 크다. 배포 순서 절에 운영 절차로 남김.
- 이전 SQL 상한·잘림 → `left()` 제거, 줄이는 편집 허용 규칙, 이전 전 길이 확인(반영).
- 공개 경로 조회가 예산 예약 전 → 예약 뒤 공개 필드만 조회(반영).
- 쓰기 API `{ write: true }` 누락 → 반영.
- 최근 200건 자름 → `knowledgeGapAt` 컬럼 + DB 조건 페이지네이션(반영).
- 상한 락 동시성·PATCH 이동 → 모든 쓰기 같은 락, 변경 전·후 계산, dev DB 동시 POST 통합 테스트(반영).

## 검증(배포 후)

- develop 미리보기 sha 확인 후 dev QA Space에서: 공개 항목 2개 입력 → 「[QA] 문의 UI 확인」 대화창에서 FAQ 답변 → 사용 횟수 1 증가 확인; FAQ 밖 질문으로 접수 → 답 못한 질문에 「FAQ 답 없음」 표시 → [답변 추가] 저장 → 목록에서 빠짐.
- 운영: 배포 후 AML 응대 지식 화면 열람(읽기 전용 확인), 미닝랩 FAQ 8문항 입력은 에디 승인 후 별도.
```
