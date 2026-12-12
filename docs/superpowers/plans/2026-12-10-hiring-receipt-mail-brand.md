# 모집 접수 완료 메일 브랜드 틀 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 「지원 접수 완료」 메일을 회사 브랜드 틀(로고·강조색·회사 연락처 하단)로 보내고, 회신 주소를 회사 대표 이메일로 바꾼다.

**Architecture:** `buildReceiptEmail`이 회사 identity를 받아 `renderEmail`의 `brand` 머리글과 `footerHtml`을 채운다. 하단 연락처·링크 조각은 문의 답장 렌더러(`reply-mail.ts`)의 기존 내부 헬퍼로 만드는 새 export 함수를 쓰고, `renderReplyMail` 본체는 건드리지 않는다(문의 답장 회귀 차단). `sendApplicantReceipt`는 담당자 조회 대신 `getSenderIdentity(spaceId, null)`로 회사 정보를 읽는다.

**Tech Stack:** Next.js 16, TypeScript, Prisma 7, Jest, Resend(`sendEmail`).

**Spec:** `docs/superpowers/specs/2026-12-10-hiring-receipt-mail-brand-design.md`

## Global Constraints

- 일일 요약 메일(`buildDigestEmail`·`runDailyDigest`·`resolvePostingManagers`)은 바꾸지 않는다.
- DB 스키마·설정 화면 변경 없음.
- Reply-To = `identity.contactEmail`이 `z.string().email()`을 통과할 때 그 1개 주소. 아니면 Reply-To 키를 아예 넣지 않는다. 공고 담당자 이메일은 Reply-To에 넣지 않는다.
- 보낸 사람 = `formatFrom(\`${identity.name} via Workdeck\`)`(주소 noreply 그대로). `identity.name`은 브랜드 없음 → 회사명 → Space 이름 순.
- 회신 안내 문구: 있을 때 「문의 사항은 이 메일에 회신하면 {identity.name} 채용 담당자에게 전달됩니다.」, 없을 때 기존 「문의 사항은 채용 공고에 안내된 연락처로 문의해 주세요.」
- 기존 하단 2줄(`{이름} 채용 공고에 지원하신 분께 발송된 메일입니다.`, `Workdeck으로 발송`) 유지.
- `sendApplicantReceipt`는 계속 절대 throw 하지 않는다. 로그는 `{ applicationId, stage, errorName }`만 — `error.message` 원문 금지(의존성 오류에 주소가 섞일 수 있음). `stage` ∈ `'load' | 'identity' | 'send'`.
- 연락처 줄은 주소·전화·이메일·사업자번호 중 하나라도 있을 때만 넣는다(이름만 있는 줄 금지).

## Review Focus

1. 회사 정보가 하나도 없는 Space(`CompanyProfile` 없음) → 머리글은 Space 이름 텍스트, 하단 연락처·링크 줄 없음, Reply-To 없음. (Task 2 테스트)
2. `contactEmail`이 잘못된 값(`a@x.com, b@y.com`·공백) → Reply-To 없이 발송, 안내 문구는 「공고에 안내된 연락처」. (Task 2 테스트)
3. 회사명·주소에 HTML 특수문자(`<`, `"`) → html에서 escape. (Task 1 테스트)
4. 로고 URL이 http(비 https) → 이미지 대신 회사명 텍스트(`brandHeader` 기존 규칙). (Task 1 테스트)
5. `getSenderIdentity`가 DB 오류로 throw → 메일만 건너뛰고 throw 안 함. (Task 2 테스트)

---

### Task 1: 하단 조각 공유 + `buildReceiptEmail` 브랜드 틀

**Files:**
- Modify: `src/lib/inquiry/reply-mail.ts` (contactLine·linkList·하단 HTML 생성부)
- Modify: `src/lib/hiring/mail.ts` (`buildReceiptEmail`)
- Test: `src/lib/hiring/__tests__/mail.test.ts`, 기존 `src/lib/inquiry/__tests__/reply-mail*.test.ts`(회귀)

**Interfaces:**
- Produces (reply-mail.ts):
  `export function renderIdentityFooter(identity: ReplyMailIdentity, show: ReplyMailShow, accent: string): { html: string; textLines: string[] }` — 기존 private `contactLine`·`linkList`·`linkifyHtml`·`linkStyle`로 연락처 줄(linkify)·링크 줄 HTML(`<br>`로 연결)과 같은 내용의 텍스트 줄들(`연락처줄`, `라벨: URL`…)을 만든다. 연락처 줄은 `address`·`contactPhone`·`contactEmail`·`businessNumber` 중 하나라도 있을 때만. **`renderReplyMail`은 수정하지 않는다**(diff에 그 함수 본문 변경이 없어야 함).
  `export const replyMailAccent: (c: string | null) => string` (기존 `accentOf`를 export).
- Produces (hiring/mail.ts):
  `buildReceiptEmail(input: { identity: ReplyMailIdentity; postingTitle: string; submittedAt: Date; hasReplyTo: boolean }): { subject: string; text: string; html: string }` — 기존 `spaceName` 인자는 제거, 이름은 `identity.name`.

- [ ] **Step 1: 실패 테스트 작성** (`buildReceiptEmail` describe 갱신)
  - `identity` 헬퍼: `{ name: '카페 <오렌지>', logoUrl: 'https://cdn.example/logo.png', accentColor: '#ff6600', contactEmail: 'hr@orange.kr', contactPhone: '02-123-4567', homepageUrl: 'https://orange.kr', address: '서울 "중구"', businessNumber: null, links: [] }`
  - `'회사 로고·강조색 머리글과 회사 연락처 하단'`: html에 `src="https://cdn.example/logo.png"`, `#ff6600`, `href="https://orange.kr"`, `서울 &quot;중구&quot;` 포함, `<오렌지>` 미포함. text에 `02-123-4567`, `홈페이지: https://orange.kr` 포함.
  - `'http 로고는 이미지 대신 이름'`: `logoUrl: 'http://x/l.png'` → html에 `<img` 없음, `카페 &lt;오렌지&gt;` 포함.
  - `'회신 주소 있을 때 회사명 담당자 안내'`: `hasReplyTo: true` → text에 `카페 <오렌지> 채용 담당자에게 전달됩니다` 포함.
  - `'회신 주소 없으면 공고 연락처 안내'`: `hasReplyTo: false` → text에 `채용 공고에 안내된 연락처` 포함.
  - `'회사 정보가 없으면 하단 연락처 줄 없음'`: identity `{ name: '카페', 나머지 null, links: [] }` → html·text에 `카페 · ` 없음, `<img` 없음, `href=` 링크 줄 없음, 기존 하단 2줄은 있음.
  - 기존 escape·KST 시각·`Workdeck으로 발송` 단언 유지.
- [ ] **Step 2: 실패 확인** — `npx jest src/lib/hiring/__tests__/mail.test.ts -t buildReceiptEmail` → FAIL
- [ ] **Step 3: 구현** — reply-mail.ts에 `renderIdentityFooter`·`replyMailAccent` export, `renderReplyMail`을 그것으로 재구성. `buildReceiptEmail`은 `header: { kind: 'brand', name, logoUrl, accent }`, `footer`(기존 2줄), `footerHtml`, text 끝에 `textLines`. `show`는 `DEFAULT_REPLY_MAIL_SHOW`.
- [ ] **Step 4: 통과 확인** — `npx jest src/lib/hiring/__tests__/mail.test.ts src/lib/inquiry` → PASS(문의 답장 테스트 회귀 없음), `git diff origin/develop -- src/lib/inquiry/reply-mail.ts`에 `renderReplyMail` 본문 변경 없음(추가된 export만)
- [ ] **Step 5: 커밋** — `✨ feat: 모집 접수 완료 메일 회사 브랜드 틀`

### Task 2: `sendApplicantReceipt` 회사 정보·회신 주소

**Files:**
- Modify: `src/lib/hiring/mail.ts` (`sendApplicantReceipt`)
- Test: `src/lib/hiring/__tests__/mail.test.ts`

**Interfaces:**
- Consumes: `getSenderIdentity(spaceId: string, brandId: string | null): Promise<SenderIdentity>` (`@/lib/company/profile`), Task 1의 `buildReceiptEmail`.
- `SenderIdentity` → `ReplyMailIdentity` 변환: `{ ...identity, links: [] }`.
- 쿼리 select에서 `authorUserId`·`space.name`이 더 필요 없으면 뺀다.

- [ ] **Step 1: 실패 테스트 작성** — 테스트 파일에서 `jest.mock('@/lib/company/profile', () => ({ getSenderIdentity: jest.fn() }))`.
  - `'회사명 via Workdeck 발신, Reply-To 는 회사 대표 이메일'`: identity `{ name: '카페 "오렌지"', contactEmail: 'hr@orange.kr', … }` → `from === '"카페 오렌지 via Workdeck" <noreply@workdeck.work>'`, `replyTo` = `'hr@orange.kr'`(문자열 또는 1개 배열 — 구현에 맞춰 고정), `getSenderIdentity`가 `('s1', null)`로 호출, `spaceMember.findMany` 미호출.
  - `'대표 이메일이 없으면 Reply-To 없이 보낸다'`: `contactEmail: null` → `'replyTo' in arg === false`, text에 `채용 공고에 안내된 연락처`.
  - `'대표 이메일 형식이 잘못되면 Reply-To 없이 보낸다'`: `contactEmail: 'a@x.com, b@y.com'` → `replyTo` 없음.
  - `'회사 정보 조회 실패는 throw 하지 않고 주소를 로그에 남기지 않는다'`: `getSenderIdentity`가 `new Error('hr@orange.kr applicant@example.com')` reject → resolves undefined, `send` 미호출, `console.error` 인자 JSON에 `@` 없음, `stage: 'identity'` 포함.
  - 기존 「발송 실패 로깅」 테스트의 주입 오류를 `new Error('resend 500 to applicant@example.com')`로 바꿔 로그에 `applicant@` 없음 단언(`stage: 'send'`).
  - 기존 「작성자가 멤버가 아니면 관리자에게 회신」 테스트 삭제. 나머지(형식 오류 지원자 주소·이메일 없음·토글 꺼짐·실패 로깅) 유지.
- [ ] **Step 2: 실패 확인** — `npx jest src/lib/hiring/__tests__/mail.test.ts -t sendApplicantReceipt` → FAIL
- [ ] **Step 3: 구현** — `resolvePostingManagers` 호출 제거(일일 요약용 함수는 유지), `getSenderIdentity` → `replyTo` 결정 → `buildReceiptEmail` → `sendEmail`(`idempotencyKey` 그대로).
- [ ] **Step 4: 통과 확인** — `npx jest src/lib/hiring src/lib/inquiry src/lib/email` → PASS, `npx tsc --noEmit -p .` 에러 0(기존 에러는 origin/develop과 비교), `npm run lint` 변경 파일 경고 0
- [ ] **Step 5: 커밋** — `✨ feat: 모집 접수 완료 메일 회신 주소를 회사 대표 이메일로`

## 릴리스 게이트 (main 전)

- 영향 Space 집계(읽기 전용, 개인정보 없이 개수만): 최근 30일 지원이 들어온 Space를 회사 대표 이메일 유무로 나눈 수. 운영 DB 조회는 auto-mode가 막아서 **에디 승인 또는 에디 직접 실행**으로 한다. 쿼리는 PR 본문에 첨부.
- 대표 이메일 없는 Space가 있으면 에디가 결정: (a) 그대로 배포(결정된 동작), (b) 해당 고객에 설정 안내 후 배포. 이미 발송된 메일의 Reply-To는 바뀌지 않으므로(과거 메일은 담당자 주소 그대로) 별도 대응 불필요.

## 검증 (머지 후)

- Vercel preview 빌드 통과(워크트리 로컬 build는 symlink node_modules로 깨짐).
- 운영 실수신은 에디 승인 후: 테스트 공고에 지원 1건 → 받은 메일의 머리글·하단·Reply-To 확인 → 테스트 공고 삭제. 승인 전에는 렌더 HTML을 파일로 떠서 브라우저로 모양만 확인.

## Codex 계획 검토 반영 (2026-12-10)

- [high] 회사 이메일 없는 Space 회신 끊김 → 반영: 릴리스 게이트에 영향 집계·에디 결정 추가. 동작 자체(Reply-To 없음)는 에디 결정이라 유지.
- [high] 오류 로그 개인정보 → 반영: message 원문 대신 stage·errorName, 주소 섞인 오류 주입 테스트.
- [medium] 문의 렌더러 회귀 → 반영(더 작은 대안): `renderReplyMail` 본체 무수정, 새 export만 추가.
- [medium] 회사 정보 없을 때 이름만 있는 연락처 줄 → 반영: 연락처 항목 있을 때만 줄 생성 + 테스트.

## 롤백

- 코드만 바뀌므로 해당 커밋 revert → develop·main 재배포. 데이터 변경 없음.
