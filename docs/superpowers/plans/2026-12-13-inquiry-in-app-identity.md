# 서비스 안 문의하기 → 워크덱 문의 덱 이전 (1단계) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 문의 덱에 다음 세 기능을 추가하고, 워크덱 앱의 「의견 남기기」를 「워크덱」 Space 문의 대화창으로 옮긴다.
- 「열기 API + 로그인 고객 확인(회원 ID 서명)」
- 「미답변 재알림」

**Architecture:**
- 신원 확인은 고객 서버가 폼별 비밀키로 HMAC 서명한 값으로 한다.
  - 서명값 형식: `base64url(payload).base64url(sig)`
  - 전달 경로: `embed.js`가 postMessage로 iframe 패널에 넘긴다.
  - 검증: `submitInquiry`가 검증하고 대화에 확인 정보를 붙인다.
- 워크덱 앱은 고객과 같은 경로를 쓴다.
  - 사이드바 → `/api/inquiry-identity` → `WorkdeckInquiry.identify()` → `open()`
- 에이전트 `feedback_submit`은 신뢰 경로 `submitTrustedInquiry`로 같은 폼에 접수한다.

**Tech Stack:** Next.js 16 app router, Prisma 7, Jest(jsdom 포함), node `crypto`, 기존 `encryptField`/`encryptPii`/`inquiryHmac`.

**Spec:** `docs/superpowers/specs/2026-12-13-inquiry-in-app-identity-design.md`

## Global Constraints

- 스키마 변경은 `npx prisma migrate dev --name inquiry_in_app_identity`만 쓴다. `db push`와 운영 직접 SQL은 쓰지 않는다. 새 칸은 모두 nullable이거나 기본값이 있다.
- 서명값은 URL·localStorage·로그에 남기지 않는다. 폼 비밀키는 발급 응답에서 한 번만 내보낸다.
- 검증되지 않은 연락처는 저장하지 않되 접수는 막지 않는다: 서명값이 왔는데 무효면 서버는 `IDENTITY_INVALID`(행 없음)를 돌려주고, 대화창이 이름·이메일을 직접 받고 동의를 다시 받아 서명값 없이 접수한다. 서명값이 없으면 일반 문의다. 예외는 `identityRequired=true` 폼뿐이다.
- 기존 홈페이지 launcher·삽입형 폼 동작과 공개 API 무인증 원칙은 그대로다.
- 암호화 규칙:
  - 폼 비밀키는 `encryptField('space-secret', …)`
  - 고객 정보 JSON은 `encryptPii`
  - 회원 연결값은 `inquiryHmac(`${spaceId}:signed:${uid}`)`
- 원문 보관 기간 만료·고객 삭제 요청 때 `customerContextEnc/Iv`와 `customerKeyHash`를 null로 바꾼다. 기존 `contactEmailHash` 규칙과 같다.
- 서명 payload 제한:

  | 항목 | 규칙 |
  |---|---|
  | `v` | 1 |
  | `uid` | 필수, 1~100자 |
  | `email` | 선택 |
  | `name` | 선택, ≤100자 |
  | `account` / `accountId` | 선택, ≤100자 |
  | `page` | 선택, ≤300자, 쿼리 없음 |
  | `iat` / `exp` | epoch 초. `exp - iat ≤ 3600`, 시계 오차 60초 허용 |
  | 서명값 전체 | ≤2048자 |

- 워크덱 앱 서명값 유효 기간은 10분이다. 미답변 재알림 cron은 `20 0 * * *`다.
- 커밋 메시지는 저장소 관례(이모지 + Conventional Commit, 한국어)를 따르고, 끝에 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`를 붙인다.

## Review Focus

1. **다른 폼의 키로 서명한 값**이 오면 확인되지 않은 일반 문의가 돼야 한다. 검증은 그 폼의 키로만 한다. → Task 3 테스트
2. **키를 다시 발급하면** 옛 키로 서명한 값은 바로 무효여야 한다. → Task 2 테스트
3. **부모 창이 아닌 곳에서 온 identify 메시지**(다른 iframe·다른 창)는 무시해야 한다. → Task 4 테스트
4. **이메일 대문자·공백**은 정규화돼야 하고, 형식이 틀린 이메일이 든 서명값은 통째로 무효(일반 문의)여야 한다. → Task 1·3 테스트
5. **홈페이지 launcher**가 지금처럼 동작해야 한다. 열기 API 추가가 떠 있는 버튼·Esc·close 메시지를 깨면 안 된다. → Task 4 테스트

---

### Task 1: 서명 형식 코어

**Files:**
- Create: `src/lib/inquiry/identity-claims.ts` (클라이언트 안전: 스키마·디코드, node crypto 없음)
- Create: `src/lib/inquiry/identity.ts` (서버: 서명·검증)
- Test: `src/lib/inquiry/__tests__/identity.test.ts`

**Interfaces:**
- Produces:
  - `identityClaimsSchema`: zod
  - `type IdentityClaims = { v: 1; uid: string; email?: string; name?: string; account?: string; accountId?: string; page?: string; iat: number; exp: number }`
  - `decodeIdentityClaims(token: string): IdentityClaims | null`: 서명 확인 없이 payload만 읽는다. 화면 표시용.
  - `signInquiryIdentity(claims: IdentityClaims, secret: string): string`
  - `verifyInquiryIdentity(token: string, secret: string, nowMs: number): { ok: true; claims: IdentityClaims } | { ok: false; reason: 'format' | 'signature' | 'expired' | 'not_yet_valid' | 'lifetime' | 'claims' }`
  - `generateIdentitySecret(): string`: 32바이트 랜덤, base64url
- 이메일은 스키마에서 `trim().toLowerCase()`한 뒤 `z.email()`로 검사한다.

- [x] **Step 1: 실패 테스트 작성** — `identity.test.ts`
  - `sign→verify 왕복이면 ok와 claims를 돌려준다`
  - `서명 한 글자를 바꾸면 reason 'signature'`
  - `다른 secret이면 'signature'`
  - `exp가 now-61초면 'expired', now-59초면 ok(오차 60초)`
  - `iat가 now+61초면 'not_yet_valid'`
  - `exp-iat=3601이면 'lifetime'`
  - `2049자면 'format'`, `점이 없거나 3조각이면 'format'`, `payload가 JSON이 아니면 'format'`
  - `uid가 없으면 'claims'`, `email이 'not-an-email'이면 'claims'`
  - `email ' A@B.CO '는 claims.email === 'a@b.co'`
  - `decodeIdentityClaims는 서명이 틀려도 payload를 돌려주고, 형식이 깨지면 null`
- [x] **Step 2: 실행해 실패 확인** — `npx jest src/lib/inquiry/__tests__/identity.test.ts` → Expected: FAIL (모듈 없음)
- [x] **Step 3: 구현** — HMAC-SHA256(secret, payloadPart)과 `crypto.timingSafeEqual`을 쓴다. 길이가 다르면 바로 `'signature'`를 돌려준다. 실패 사유 외에는 아무것도 로그에 남기지 않는다.
- [x] **Step 4: 통과 확인** — 같은 명령 → Expected: PASS
- [x] **Step 5: 커밋** — `✨ feat(inquiry): 로그인 고객 확인 서명 형식`

### Task 2: 스키마 + 폼 고객 확인 키 발급 API·설정 화면

**Files:**
- Modify: `prisma/schema.prisma`
  - `model InquiryForm`에 `identitySecretEnc String?`, `identitySecretIv String?`, `identityRequired Boolean @default(false)`
  - `model InquiryConversation`에 `identityVerifiedAt DateTime?`, `customerContextEnc String?`, `customerContextIv String?`, `requesterSpaceId String?`, `customerKeyHash String?`, `@@index([spaceId, customerKeyHash, createdAt])`, `@@index([requesterSpaceId, source, createdAt])`
- Create: `prisma/migrations/<ts>_inquiry_in_app_identity/` (migrate dev가 만든다)
- Create: `app/api/d/inquiry/forms/[id]/identity-key/route.ts`
- Modify: `src/components/inquiry/inquiry-form-editor.tsx` (「로그인 고객 확인」 구역)
- Test: `app/api/d/inquiry/forms/[id]/identity-key/__tests__/route.test.ts`, `src/components/inquiry/__tests__/inquiry-form-editor.test.tsx`

**Interfaces:**
- Consumes: `generateIdentitySecret()` (Task 1)
- Produces:
  - `loadFormIdentitySecret(formId: string): Promise<string | null>` in `src/lib/inquiry/identity.ts`. `decryptField('space-secret', …)`로 복호화하고, 없으면 null.
  - API (권한은 같은 폴더의 `app/api/d/inquiry/forms/[id]/route.ts` PATCH와 같은 가드, 같은 Space 폼만):
    - `POST` → `{ secret }`: 새 키 저장. 이 응답에서만 원문을 내보낸다.
    - `DELETE` → 키·required 해제
    - `PATCH { required: boolean }`: 키가 없는데 `required: true`면 400
  - 폼 GET/목록 응답에는 `identityEnabled: boolean`과 `identityRequired`만 넣는다. 비밀키는 넣지 않는다.

- [ ] **Step 1: migration** — schema를 고치고 `npx prisma migrate dev --name inquiry_in_app_identity`를 실행한다. shadow DB 오류가 나면 memory `reference_migrate_shadow_bypass` 방법을 쓴다. Expected: 새 migration 폴더, `npx prisma generate` 성공
- [x] **Step 2: 실패 테스트 작성** — route 테스트
  - `POST는 secret을 한 번 돌려주고 DB에는 암호문만 있다`
  - `POST를 다시 하면 이전 secret으로 서명한 값을 verifyInquiryIdentity(loadFormIdentitySecret 값)가 'signature'로 거부한다`
  - `다른 Space 폼이면 404`
  - `권한 없는 역할이면 403`
  - `키 없이 PATCH required:true면 400`
  - `DELETE 후 loadFormIdentitySecret은 null`
  - 폼 편집기 테스트
    - `키가 없으면 「키 발급」 버튼, 발급 후 키를 한 번 보여 주고 「다시 발급」·「키 삭제」·「로그인 확인 필수」 토글이 보인다`
    - `새로고침(재렌더) 후에는 키 원문이 보이지 않는다`
- [x] **Step 3: 실행해 실패 확인** — `npx jest app/api/d/inquiry/forms src/components/inquiry/__tests__/inquiry-form-editor.test.tsx` → Expected: FAIL
- [x] **Step 4: 구현**
  - 설정 구역에 서버 서명 예시(Node 10줄)와 `identify` 호출 예시 코드 블록을 넣는다.
  - 예시는 `signInquiryIdentity`와 같은 형식이다: payload JSON → base64url, HMAC-SHA256 → base64url.
  - 문구: 「회원 고유 ID(uid)는 필수, 이름·이메일을 넣으면 고객이 입력하지 않아도 됩니다」
- [x] **Step 5: 통과 확인** — 같은 명령 → Expected: PASS
- [x] **Step 6: 커밋** — `✨ feat(inquiry): 문의 폼 로그인 고객 확인 키 발급`

### Task 3: 접수 시 서명 검증·확인 정보 저장·파기

**Files:**
- Modify: `src/lib/validations/inquiry.ts:93` (`publicInquirySubmissionSchema`에 `identity: z.string().max(2048).optional()`)
- Modify: `src/lib/inquiry/submit.ts` (`submitInquiry`, `SubmitResult`)
- Modify: `app/api/inquiry-public/forms/[formUuid]/submissions/route.ts` (`IDENTITY_REQUIRED` → 401 「로그인 후 문의해 주세요」, `IDENTITY_INVALID` → 409 「계정 확인이 만료됐습니다」)
- Modify: `src/lib/inquiry/retention.ts:210-225` (expire와 고객 삭제 요청 경로 모두 `customerContextEnc/Iv`, `customerKeyHash`를 null로)
- Test: `src/lib/inquiry/__tests__/submit.test.ts`, `src/lib/inquiry/__tests__/retention.test.ts` (기존 파일에 추가)

**Interfaces:**
- Consumes: `verifyInquiryIdentity`, `loadFormIdentitySecret` (Task 1·2)
- Produces:
  - `SubmitResult`의 실패 사유에 `'IDENTITY_REQUIRED' | 'IDENTITY_INVALID'` 추가
  - **[Codex 반영] 서명값이 왔는데 검증에 실패하면 행을 만들지 않고 `IDENTITY_INVALID`를 돌려준다.** 서명값이 없을 때만 일반 문의로 받는다. 대화창은 이 응답을 받으면 이름·이메일을 직접 받고 동의를 다시 받은 뒤 서명값 없이 다시 접수한다(Task 4). 그래서 검증되지 않은 payload의 연락처가 저장되지 않고, 접수 자체도 막히지 않는다.
  - **[Codex 반영] 공개 접수는 `source === 'agent'`를 null로 바꿔 저장한다(예약 출처).** 에이전트 출처는 신뢰 경로만 기록한다.
  - 내부 helper `identityColumns(spaceId: string, claims: IdentityClaims, now: Date): { identityVerifiedAt: Date; customerContextEnc: string; customerContextIv: string; customerKeyHash: string }` (export — Task 8이 같은 형태로 쓴다)

- [x] **Step 1: 실패 테스트 작성** (submit.test.ts)
  - `키가 있는 폼 + 유효 서명(email·name 포함) → contact는 서명값으로 덮어쓰고(입력 'x@evil.co' 무시) identityVerifiedAt·customerKeyHash 저장, customerContext 복호화하면 {uid, account, accountId, page}`
  - `유효 서명에 email이 없으면 contact는 입력값, identityVerifiedAt은 저장`
  - `다른 폼의 키로 서명 → {ok:false, reason:'IDENTITY_INVALID'}, 행 생성 없음`
  - `만료 서명 → IDENTITY_INVALID, 행 생성 없음`
  - `서명값 없이 접수 → 일반 문의(identityVerifiedAt null)`
  - `공개 접수 source 'agent' → 저장된 source null`
  - `서명 없음/무효 + identityRequired=true → {ok:false, reason:'IDENTITY_REQUIRED'}, 행 생성 없음`
  - `키 없는 폼에 서명이 와도 무시(identityVerifiedAt null)`
  - `같은 uid 두 문의의 customerKeyHash는 같고, 다른 Space면 다르다`
  - retention.test.ts: `expire와 삭제 요청 후 customerContextEnc/Iv·customerKeyHash null, identityVerifiedAt 유지`
- [x] **Step 2: 실행해 실패 확인** — `npx jest src/lib/inquiry/__tests__/submit.test.ts src/lib/inquiry/__tests__/retention.test.ts` → Expected: FAIL
- [x] **Step 3: 구현**
  - 검증은 스팸·IP 검사 전에 한 번만 한다.
  - `identityRequired`는 `checkAnswers` 다음, `assertDeckWritable` 앞에서 검사한다.
  - 서명값과 실패 사유는 로그에 남기지 않는다.
- [x] **Step 4: 통과 확인** — 같은 명령 + `npx jest app/api/inquiry-public` → Expected: PASS
- [x] **Step 5: 커밋** — `✨ feat(inquiry): 접수 시 로그인 고객 서명 검증·확인 정보 저장`

### Task 4: 삽입 스크립트 열기 API + 대화창 고객 확인 표시·선제 갱신

**Files:**
- Modify: `public/inquiry/embed.js`
- Modify: `src/components/inquiry/chat/chat-machine.ts`
- Modify: `src/components/inquiry/public-inquiry-chat.tsx`
- Test: `public/inquiry/__tests__/embed.test.ts` (새 파일, jsdom, 스크립트를 `<script data-…>`로 넣고 실행), `src/components/inquiry/__tests__/chat-machine.test.ts`, `src/components/inquiry/__tests__/public-inquiry-chat.test.tsx`

**Interfaces:**
- Consumes: `decodeIdentityClaims`, `IdentityClaims` (Task 1). 서버 401 `IDENTITY_REQUIRED`, 409 `IDENTITY_INVALID` (Task 3)
- Produces (Task 7이 쓴다):
  - `data-mode="api"`: 떠 있는 버튼 없음. `launcher` 모드도 같은 API를 쓴다.
  - `window.WorkdeckInquiry`: `{ open(): void; close(): void; toggle(): void; identify(token: string): void; onIdentityExpired(cb: () => void): void }`
  - 로드 전 큐: `window.WorkdeckInquiry = { q: [['identify', t], ['open']] }`처럼 쌓인 호출을 로드 때 순서대로 실행한다.
  - 메시지:
    - 패널→부모: `workdeck-inquiry:ready`, `workdeck-inquiry:identity-expired`
    - 부모→패널: `{type:'workdeck-inquiry:identify', token}`. targetOrigin은 스크립트 오리진이다.
  - chat-machine:
    - `ChatState.identity: { token: string; claims: IdentityClaims } | null`
    - 이벤트 `{ type: 'identify'; token: string; claims: IdentityClaims }`
    - `buildSubmission`이 identity가 있으면 `identity: token`을 넣고, claims에 있는 name/email을 values 대신 쓴다.

- [x] **Step 1: 실패 테스트 작성**
  - embed.test.ts
    - `api 모드는 버튼을 만들지 않고 open()에 iframe 패널을 만든다`
    - `launcher 모드 버튼 클릭·Esc·close 메시지 동작은 그대로`
    - `ready 전 identify는 보관했다가 ready 수신 시 postMessage(token, scriptOrigin)로 한 번 보낸다`
    - `큐에 쌓인 identify→open이 로드 때 실행된다`
    - `identity-expired 메시지는 onIdentityExpired 콜백을 부른다`
    - `다른 source의 메시지는 무시한다`
  - chat-machine.test.ts
    - `identify(email·name 포함) 후 asks에 name·email이 없고, company 값이 claims.account로 채워진다(company 활성 폼)`
    - `identify에 email이 없으면 email ask는 남는다`
    - `buildSubmission은 identity 토큰과 claims의 email을 쓴다`
  - public-inquiry-chat.test.tsx
    - `부모(window.parent)가 아닌 source의 identify는 무시`
    - `identify 후 「○○○(x@y) 계정으로 문의합니다」와 동의 단계 「계정의 이름·이메일이 문의 처리를 위해 함께 전달됩니다」 표시`
    - `접수 직전 exp가 60초 안이면 identity-expired를 보내고 새 identify를 기다린 뒤 접수`
    - `[Codex 반영] 5초 안에 새 identify가 오지 않거나 서버가 409 IDENTITY_INVALID면 identity를 지우고, 이름·이메일 ask를 빈 값으로 다시 열고 동의 단계를 다시 거친 뒤 서명값 없이 접수한다(claims 값을 연락처로 보내지 않는다). 대화 본문은 유지`
    - `401 IDENTITY_REQUIRED면 identity-expired를 보내고 대화 내용 유지`
- [x] **Step 2: 실행해 실패 확인** — `npx jest public/inquiry src/components/inquiry/__tests__/chat-machine.test.ts src/components/inquiry/__tests__/public-inquiry-chat.test.tsx` → Expected: FAIL. jest `testMatch`가 `public/`을 안 잡으면 테스트를 `src/components/inquiry/__tests__/embed-script.test.ts`로 두고 `fs`로 스크립트를 읽어 실행한다.
- [x] **Step 3: 구현**
  - launcher의 패널 생성·배치·Esc·close 처리를 `createPanel(opts)`로 떼어 두 모드가 함께 쓴다.
  - 패널은 마운트될 때 `window.parent.postMessage({type:'workdeck-inquiry:ready'}, '*')`를 보낸다. ready에는 비밀이 없다.
  - 서명값 수신 검사: `event.source === window.parent`
- [x] **Step 4: 통과 확인** — 같은 명령 → Expected: PASS
- [x] **Step 5: 커밋** — `✨ feat(inquiry): 삽입 스크립트 열기 API·대화창 로그인 고객 표시`

### Task 5: 응대 화면 확인 배지·고객 정보·이전 문의 수 + AI 초안 컨텍스트

**Files:**
- Modify: `app/api/d/inquiry/conversations/[id]/route.ts:51-` (GET 응답에 `customer` 추가)
- Modify: `src/components/inquiry/inquiry-detail.tsx`, 목록 컴포넌트(`inquiry-inbox`)
- Modify: `src/lib/inquiry/ai-triage.ts:47` (`buildTriagePrompt` 입력에 `customer?: { account?: string; page?: string }`)
- Test: `app/api/d/inquiry/conversations/[id]/__tests__/route.test.ts`, `src/components/inquiry/__tests__/inquiry-detail.test.tsx`, `src/components/inquiry/__tests__/inquiry-inbox.test.tsx`, `src/lib/inquiry/__tests__/ai-triage.test.ts`

**Interfaces:**
- Consumes: Task 2·3 칸
- Produces:
  - GET 응답 `customer: { verified: boolean; via: 'signed' | 'agent' | null; account: string | null; accountId: string | null; uid: string | null; page: string | null; previousCount: number } | null`
  - `via`: **`requesterSpaceId`가 있으면 `'agent'`**(신뢰 경로만 기록, Codex 반영), 그 밖에 identityVerifiedAt이 있으면 `'signed'`
  - `previousCount`: 같은 Space·같은 `customerKeyHash`·이 대화보다 먼저 만든 대화 수. 해시가 null이면 0.
  - 목록 응답에는 `customerVia`만 넣는다.

- [x] **Step 1: 실패 테스트 작성**
  - `확인된 대화는 customer.verified·복호화된 account/page·previousCount 2를 돌려준다`
  - `파기된 대화는 customer 필드가 null`
  - `상세에 「로그인 확인됨」 배지와 「계정 ○○ · 시작 화면 /path · 이전 문의 2건」 표시`
  - `agent면 「에이전트 제보」 배지`
  - `목록에 배지 표시`
  - `buildTriagePrompt는 account·page만 넣고 uid·accountId 문자열은 프롬프트에 없다`
- [x] **Step 2: 실행해 실패 확인** — `npx jest app/api/d/inquiry/conversations src/components/inquiry src/lib/inquiry/__tests__/ai-triage.test.ts` → Expected: FAIL
- [x] **Step 3: 구현** — 복호화는 서버 GET에서만 한다. 배지는 기존 연락처 표시 옆에 둔다.
- [x] **Step 4: 통과 확인** — 같은 명령 → Expected: PASS
- [x] **Step 5: 커밋** — `✨ feat(inquiry): 응대 화면 로그인 확인·이전 문의 표시`

### Task 6: 문의 미답변 재알림 cron

**Files:**
- Create: `src/lib/inquiry/pending-reminder.ts`
- Create: `app/api/cron/inquiry-pending-reminder/route.ts`
- Modify: `vercel.json` (`{ "path": "/api/cron/inquiry-pending-reminder", "schedule": "20 0 * * *" }`, feedback-pending-reminder 다음 줄)
- Test: `src/lib/inquiry/__tests__/pending-reminder.test.ts`

**Interfaces:**
- Consumes: `postInquiryChannelNote(spaceId, text)` (`src/lib/inquiry/notify.ts:46`), `assertDeckWritable`, `INQUIRY_DECK_ID`, `withCronRun` (`src/lib/cron/with-cron-run.ts:53`, 사용 예: `app/api/cron/feedback-pending-reminder/route.ts`)
- Produces: `runInquiryPendingReminder(now: Date): Promise<{ spaces: number; posted: number; failed: number }>`

- [x] **Step 1: 실패 테스트 작성**
  - `24시간 넘은 NEEDS_REPLY·DRAFT_READY만 Space별로 센다(REPLIED·RESOLVED_NO_REPLY·SPAM_SUSPECTED·23시간 건 제외)`
  - `0건 Space는 보내지 않는다`
  - `덱 비활성·쓰기 차단 Space는 건너뛴다`
  - `메시지는 「답장 대기 문의 N건 — 가장 오래된 건 접수 후 D일」과 문의 관리 주소를 담고 본문·연락처를 담지 않는다`
  - `한 Space 전송이 실패해도 다른 Space는 보내고 failed=1`
  - 성공 판정: `failed === 0`이면 true
- [x] **Step 2: 실행해 실패 확인** — `npx jest src/lib/inquiry/__tests__/pending-reminder.test.ts` → Expected: FAIL
- [x] **Step 3: 구현**
  - 집계는 `groupBy(spaceId)` 한 번으로 한다. `_count`와 `_min createdAt`을 쓴다.
  - 문의 관리 주소는 `buildAppUrl('/d/inquiry')` 같은 기존 앱 주소 helper를 쓴다. 없으면 `getAppOrigin()`.
  - route: `withCronRun('/api/cron/inquiry-pending-reminder', () => runInquiryPendingReminder(new Date()), 'cron-secret', (d) => d.failed === 0)`
- [x] **Step 4: 통과 확인** — 같은 명령 → Expected: PASS
- [x] **Step 5: 커밋** — `✨ feat(inquiry): 답장 대기 문의 매일 Slack 재알림`

### Task 7: 워크덱 앱 「문의하기」 — 서명 API·스크립트·사이드바

**Files:**
- Create: `app/api/inquiry-identity/route.ts`
- Create: `src/lib/inquiry/app-launcher.ts` (클라이언트 helper)
- Modify: `src/components/layout/deck-shell.tsx` (**`NEXT_PUBLIC_APP_INQUIRY_ENABLED === '1'`이고** `NEXT_PUBLIC_INQUIRY_FORM_ID`가 있을 때 `<Script src={`${getAppOrigin()}/inquiry/embed.js`} data-form data-mode="api" data-source="app" strategy="afterInteractive">`)
- Modify: `src/components/layout/sidebar.tsx:119,363,925-980` (버튼 두 곳 라벨·아이콘 → 「문의하기」, `onClick={openWorkdeckInquiry}`, `FeedbackDialog` import·state·마운트 제거)
- Test: `app/api/inquiry-identity/__tests__/route.test.ts`, `src/lib/inquiry/__tests__/app-launcher.test.ts`

**Interfaces:**
- Consumes: `signInquiryIdentity` (Task 1), `window.WorkdeckInquiry` API (Task 4), `resolveSpaceContext()` (`src/lib/api-helpers.ts:96`, `{user, space, role}`)
- Produces:
  - `POST /api/inquiry-identity`, body `{ page: string }`
    - 응답 `{ token: string | null }`
    - env `WORKDECK_INQUIRY_IDENTITY_SECRET`가 없으면 `{token:null}`
    - 미인증이면 401
  - `openWorkdeckInquiry(): Promise<void>`: 토큰을 받아 `identify`(null이면 생략) → `open()`. 처음 한 번만 `onIdentityExpired`를 등록하고, 콜백은 토큰을 다시 받아 `identify`한다.

- [x] **Step 1: 실패 테스트 작성**
  - route
    - `로그인 사용자·현재 Space로 claims {uid:user.id, email, name: user.name ?? email 앞부분, account: space.name, accountId: space.id, page}를 서명하고 exp-iat=600`
    - `page의 쿼리·해시는 잘라 내고 300자로 자른다`
    - `secret env 없으면 token null`
    - `미인증 401`
  - app-launcher
    - `token을 받으면 identify 후 open 순서로 호출`
    - `token null이면 open만`
    - `identity-expired 콜백이 새 토큰으로 identify`
    - `WorkdeckInquiry가 아직 없으면 q 큐에 쌓는다`
  - sidebar: `스위치 꺼짐이면 「의견 남기기」·FeedbackDialog, 켜짐+폼 ID면 「문의하기」`
- [x] **Step 2: 실행해 실패 확인** — `npx jest app/api/inquiry-identity src/lib/inquiry/__tests__/app-launcher.test.ts` → Expected: FAIL
- [x] **Step 3: 구현** — **[Codex 반영] 전환 스위치:** `NEXT_PUBLIC_APP_INQUIRY_ENABLED === '1'`이고 폼 ID env가 있을 때만 「문의하기」(문의 덱)를 렌더한다. 아니면 지금의 「의견 남기기」(`FeedbackDialog`)를 그대로 렌더한다. 그래서 `FeedbackDialog`는 제거하지 않고 분기로 남긴다(3단계에서 제거). 이 스위치가 꺼진 동안은 동작이 지금과 같다.
- [x] **Step 4: 통과 확인** — 같은 명령 + `npx jest src/components/layout` → Expected: PASS
- [x] **Step 5: 커밋** — `✨ feat: 사이드바 문의하기를 워크덱 문의 덱 대화창으로`

### Task 8: 에이전트 `feedback_submit` → 워크덱 Space 문의

**Files:**
- Modify: `src/lib/inquiry/submit.ts` (`submitTrustedInquiry` 추가)
- Modify: `src/lib/agent/tools/feedback-tools.ts`
- Test: `src/lib/agent/tools/__tests__/feedback-tools.test.ts` (기존 파일 수정), `src/lib/inquiry/__tests__/submit.test.ts`

**Interfaces:**
- Consumes: `identityColumns` 형태 (Task 3), `buildInquiryContact`, `runTriageAfterSubmit`
- Produces: `submitTrustedInquiry(tx: Prisma.TransactionClient, args: { formUuid: string; expectedSpaceId: string; name: string; email: string; body: string; category?: string | null; context: { account: string; accountId: string }; requesterSpaceId: string; now?: Date }): Promise<SubmitResult>`
  - **[Codex 반영] 대상 고정:** 폼의 `spaceId !== expectedSpaceId`면 `NOT_FOUND`로 거부하고 아무것도 만들지 않는다. `expectedSpaceId`는 서버 전용 env `WORKDECK_INQUIRY_SPACE_ID`다.
  - **[Codex 반영] 같은 트랜잭션:** 도구가 `prisma.$transaction` 안에서 기존 advisory lock → 24시간 건수 → `submitTrustedInquiry(tx, …)` 생성을 한 트랜잭션으로 처리한다.
  - **[Codex 반영] 전환 스위치:** `WORKDECK_INQUIRY_SPACE_ID`와 `NEXT_PUBLIC_INQUIRY_FORM_ID`가 둘 다 있을 때만 문의 경로를 쓰고, 아니면 지금의 UserFeedback 저장을 그대로 쓴다.
  - 덱 활성·쓰기 가능·본문 1~5000자 검사는 한다.
  - 스팸 토큰·IP·`checkAnswers`는 건너뛴다.
  - `source='agent'`, `ipHash='agent'`, `consentAt=now`, `identityVerifiedAt=now`
  - `customerKeyHash = inquiryHmac(`${spaceId}:agent:${requesterSpaceId}`)`

- [x] **Step 1: 실패 테스트 작성**
  - `도구 호출은 워크덱 폼(env NEXT_PUBLIC_INQUIRY_FORM_ID)에 source 'agent'·requesterSpaceId·소유자 이메일 연락처·본문 첫 줄 「[에이전트 ○○ 제보]」로 문의를 만든다`
  - `24시간 10건이면 11번째는 한도 오류(InquiryConversation source='agent' & requesterSpaceId 기준)`
  - `env가 하나라도 없으면 기존 UserFeedback 경로로 저장(회귀 없음)`
  - `폼이 WORKDECK_INQUIRY_SPACE_ID와 다른 Space면 거부, 문의 행·Slack·triage 없음`
  - `동시 호출 12건(Promise.all, 실DB 통합 테스트가 어렵다면 lock 호출 순서·같은 tx 사용을 mock으로 검증) → 생성 10건 이하`
  - `유형 BUG가 워크덱 Space 활성 분류 key와 같으면 category, 없으면 null`
  - `UserFeedback 행은 만들지 않는다`
- [x] **Step 2: 실행해 실패 확인** — `npx jest src/lib/agent/tools/__tests__/feedback-tools.test.ts src/lib/inquiry/__tests__/submit.test.ts` → Expected: FAIL
- [x] **Step 3: 구현**
  - 기존 advisory lock 키를 유지한다.
  - 소유자는 요청 Space의 OWNER 멤버십에서 가장 오래된 1명이다.
  - 응답 뒤 `after(() => runTriageAfterSubmit(id))`
- [x] **Step 4: 통과 확인** — 같은 명령 → Expected: PASS
- [x] **Step 5: 커밋** — `♻️ refactor(agent): feedback_submit 을 워크덱 문의 접수로 전환`

### Task 9: 어드민 안내 + 개인정보처리방침

**Files:**
- **[Codex 반영] `app/api/feedback` POST는 바꾸지 않는다.** 전환 스위치가 꺼지면 바로 옛 경로로 돌아갈 수 있어야 하고, 이미 열린 옛 화면도 접수돼야 한다. 410은 3단계 철거 때 한다.
- Modify: `app/admin/feedback/page.tsx` (목록 상단 안내 한 줄: 「새 의견은 문의 관리(워크덱 Space)로 접수됩니다」)
- Modify: `app/(marketing)/privacy/page.tsx:22,32,39`
- Test: 어드민 의견 목록 테스트(`src/components/admin/__tests__/feedback-*.test.tsx` 중 목록, 없으면 생성)

- [x] **Step 1: 실패 테스트 작성** — 어드민 의견 목록 테스트에 `안내 문구 「새 의견은 문의 관리(워크덱 Space)로 접수됩니다」 표시` 추가
- [x] **Step 2: 실행해 실패 확인** — `npx jest app/admin/feedback src/components/admin` → Expected: FAIL
- [x] **Step 3: 구현** — 개인정보처리방침 문구(최종안은 PR에서 에디 확인):
  - 22행 → `- 문의하기 이용 시: 이름, 이메일, 문의 내용, 이용 중인 작업 공간 정보, 문의를 시작한 화면 주소, 브라우저 정보`
  - 32행 → `- 문의하기: 문의 응대 및 서비스 개선`
  - 39행 → `- 문의하기 정보: 문의 원문은 처리 후 보관 기간(기본 12개월)이 지나면 파기합니다. 이전에 접수된 의견 남기기 정보는 처리가 끝난 뒤 정리하며, 첨부 이미지는 처리 완료 후 30일, 보류 후 90일이 지나면 파기합니다.`
- [x] **Step 4: 통과 확인** — 같은 명령 → Expected: PASS. 관련 전체: `npx jest src/lib/inquiry src/components/inquiry app/api/d/inquiry app/api/inquiry-public src/lib/agent src/lib/feedback app/api/feedback app/api/inquiry-identity` → Expected: PASS. `NODE_OPTIONS=--max-old-space-size=12000 npx tsc --noEmit`에서 변경 파일 오류 0
- [x] **Step 5: 커밋** — `📝 docs: 처리방침 문구 문의 기준·어드민 의견 이전 안내`

## 배포·운영 (구현 PR 머지 후, 코드 아님) — [Codex 반영] 새 경로 확인 뒤 전환

전환 스위치 두 개(앱 `NEXT_PUBLIC_APP_INQUIRY_ENABLED`, 에이전트 `WORKDECK_INQUIRY_SPACE_ID`)가 꺼진 상태로 배포하면 동작은 지금과 같다. 켜기 전에 새 경로를 확인한다.

1. develop PR → Preview: 스위치를 끈 상태에서 기존 「의견 남기기」 회귀를 확인한다. dev 「워크덱」 폼 ID·키·스위치를 Preview env에 넣고 새 흐름을 확인한다.
2. main 릴리스(migration은 Vercel `prisma migrate deploy`). 이때 스위치는 꺼져 있다.
3. 켜기 전 확인:
   - 어드민에서 「워크덱」 Space 문의 덱 활성·쓰기 가능을 확인한다.
   - 운영 폼 `c98e810a-…` 활성을 확인한다.
   - devops@가 폼 설정에서 키를 발급한다.
4. 에디가 Vercel Production에 다음을 넣고 재배포한다.
   - `WORKDECK_INQUIRY_IDENTITY_SECRET`
   - `WORKDECK_INQUIRY_SPACE_ID`
   - `NEXT_PUBLIC_APP_INQUIRY_ENABLED=1`
5. 운영 확인:
   - 사이드바 「문의하기」 → 「계정으로 문의합니다」 → 접수 → 응대 화면 「로그인 확인됨」 → Slack C0AH0UAT09M 알림
   - 홈페이지 버튼 일반 문의 1건
   - 에이전트 제보 1건(선택)
   - 다음 날 09:20 CronRun

## 롤백

- 즉시: `NEXT_PUBLIC_APP_INQUIRY_ENABLED`·`WORKDECK_INQUIRY_SPACE_ID`를 지우고 재배포한다. 앱은 「의견 남기기」, 에이전트는 UserFeedback으로 돌아간다. 의견 POST는 바꾸지 않았으니 옛 화면도 계속 접수된다.
- 고객 확인만 끄기: 폼 「키 삭제」 → 일반 문의.
- migration은 칸 추가뿐이라 코드만 되돌리면 된다.

## Codex 계획 검토 반영 (2026-12-13, 지적 5건 — 반영 5, 보류 0)

| 지적 | 반영 |
|---|---|
| [high] 공개 입력 `source=agent`로 에이전트 제보 위조 | 공개 접수는 `agent`를 null로 저장(Task 3), 배지는 신뢰 경로만 쓰는 `requesterSpaceId`로 판정(Task 5) |
| [high] 검증 안 된 payload 연락처로 일반 문의 접수 | 서명값이 무효면 `IDENTITY_INVALID`·행 없음 → 대화창이 직접 입력·재동의 후 서명 없이 접수(Task 3·4) |
| [high] 에이전트 신뢰 경로 대상 Space 미고정 | `WORKDECK_INQUIRY_SPACE_ID`와 폼 소속 대조, 불일치 거부(Task 8) |
| [high] 새 경로 준비 전 기존 경로 410 차단 | 410 제거(3단계로), 앱·에이전트 전환 스위치 + 켜기 전 확인 절차·즉시 롤백(Task 7·8·9, 배포) |
| [medium] 에이전트 한도·생성 트랜잭션 분리 | `submitTrustedInquiry(tx, …)`로 lock·건수·생성 한 트랜잭션(Task 8) |

## 2026-12-13 인계 재개 검증

- 9개 계획 작업과 최종 계정 전환·동의·필수 설정 경계 보완을 구현했다. 개발 migration 실행은 아직 남아 있으며 Task 2 Step 1을 완료로 표시하지 않았다.
- 최종 관련 Jest 143 suites / 2,107 tests PASS, 전체 ESLint 0 errors / 79 warnings. Production build와 build 후 typecheck도 exit 0으로 통과했다(무효 placeholder 환경, 실 DB 검증 아님).
- 상세 결과와 미실시 범위·전환 조건: `docs/decks/inquiry/guides/2026-12-13-in-app-identity-validation.md`.
- credentials 조회·변경, 실 DB 적용, 운영 메일·Slack 전송, 원격 push·PR·배포는 수행하지 않았다.
