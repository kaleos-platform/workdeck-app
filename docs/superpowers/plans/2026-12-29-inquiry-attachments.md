# 문의 사진 첨부 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 워크덱 Space 서비스 안 「문의하기」(서명 확인된 로그인 고객)에서 사진 최대 3장을 첨부하고, 직원이 문의 상세에서 보고, 종결 30일 뒤·대화 삭제 시 파일이 남지 않게 한다.

**Architecture:** 접수(JSON, 기존 그대로) 성공 응답에 일회용 첨부 허가(10분)를 싣고, 대화창이 그 허가로 multipart 업로드한다(spec A안). 파일은 비공개 버킷 `inquiry-files`, 행은 `InquiryAttachment`, 삭제 대기는 원장 `InquiryFileDeletion`. 첨부의 대화·Space FK를 `Restrict`로 두어 원장 기록 없이 대화·Space가 지워지는 경로를 DB가 막는다(고아 파일 방지).

**Tech Stack:** Next.js 16 App Router route handlers, Prisma 7, Supabase Storage(service role), jest/RTL.

**Spec:** `docs/superpowers/specs/2026-12-18-inquiry-attach-hold-design.md` §5.1~5.5·§7. 보류·내부 메모(§5.6·5.7)는 #1994에서 완료. 화면 계획 `docs/design/plans/inquiry-attach-hold/plan.md` ①②③.

## Global Constraints

- 켜기 판정: `spaceId === process.env.WORKDECK_INQUIRY_SPACE_ID`(env 비면 false) **그리고** 이번 접수 `identityVerifiedAt` 설정. 둘 다여야 허가 발급.
- 장수 최대 3, 파일당 1 MiB(1,048,576 B), 요청 4 MB, 형식 PNG/JPEG/GIF/WEBP(매직 바이트 `sniffImage`, 클라이언트 MIME 무시) **그리고** `sharp(bytes, { limitInputPixels: 25_000_000, animated: true, failOn: 'error' })`로 끝까지 디코딩 성공 + sharp가 읽은 형식 = sniff 형식. 원본은 그대로 저장(재인코딩 안 함), 저장 contentType은 sniff 결과.
- 허가 토큰 32바이트 난수(base64url), DB엔 sha256 해시 + 만료(발급 +10분)만. 소비는 원자적 `updateMany`, 한 번만.
- 접수 응답에 `conversationId`를 넣지 않는다. 업로드 주소 `POST /api/inquiry-public/forms/[formUuid]/submissions/attachments`, 대화는 토큰 해시로 찾는다. 허가는 SPAM_SUSPECTED에도 동일 발급(응답 모양으로 스팸 판정이 새지 않게).
- 버킷 `inquiry-files`: 비공개, `file_size_limit` 1 MiB. 사용 전 `getBucket`으로 확인, 어긋나면 거부(fail closed). 경로 `{spaceId}/{conversationId}/{uuid}.{ext}`.
- Space 용량 상한 `INQUIRY_STORAGE_CAP_MB` 기본 200, 잘못된 값(비정수·음수·비숫자) → 0 = 첨부 끔(**운영 비상 스위치**). 사용량 = 살아 있는 첨부 bytes + 원장 bytes. 사용량 계산과 예약 원장 생성은 한 트랜잭션에서 `pg_advisory_xact_lock(hashtext('inquiry-attach:' || spaceId))`로 직렬화.
- 원장 `InquiryFileDeletion.claimableAt`: 업로드 예약 = 생성 +15분(업로드 마감), 삭제 대기 = now. 처리자(cron·업로드 실패 정리·drainLedger)는 `updateMany where id, claimableAt <= now → claimableAt = now+10분`(lease)으로 먼저 잡은 뒤 storage 삭제. count 0이면 손대지 않음.
- 첨부 확정 트랜잭션은 `SELECT ... FROM "InquiryConversation" WHERE id = $1 FOR UPDATE`(purge와 같은 잠금)로 대화를 잠그고 존재·`rawPurgedAt IS NULL`을 재검증. 실패하면 첨부 행 없이 예약 원장을 `claimableAt = now`로 돌려 파일이 정리되게 한다.
- 정리 재시도 상한 없음(매일 계속). `attempts >= 3` 원장이 있으면 cron이 Sentry `captureMessage('inquiry attachment deletion stuck', { extra: { count } })` — 경로·파일명은 로그·Sentry에 넣지 않는다.
- 직원 열람 서명 URL 600초. 이미지 변환·썸네일 생성 금지(원본 URL을 `<img>`로 축소).
- 레이트 리밋 키 접두사 `inquiry-attach:`(hiring `checkRateLimit`은 인스턴스별 메모리 — 보조 수단. 실제 관문은 일회용 허가). 본문을 읽기 전에 토큰 형식(base64url 43자) → 해시로 `findUnique`(소비 안 함, 만료 확인)를 먼저 해 잘못된 토큰은 본문 파싱 없이 403.
- 본문: `Content-Length` 없음 → 411, 4 MB 초과 → 413. 본문은 스트림으로 읽으며 누적 4 MB 넘는 순간 중단 413(헤더 거짓 대비), 다 읽은 버퍼를 `new Response(buf, { headers: { 'content-type': ct } }).formData()`로 파싱.
- 종결(REPLIED·RESOLVED_NO_REPLY) 30일 뒤 파일 삭제, 보류·답장 필요는 보관. reopen 시 `closedAt=null`.
- DB 변경은 마이그레이션 1개(공유 dev DB drift로 `migrate dev` shadow가 막혀 `prisma migrate diff --from-schema` 생성 → dev `migrate deploy`, 메모리 `reference_migrate_shadow_bypass`). 두 새 테이블에 `ALTER TABLE ... ENABLE ROW LEVEL SECURITY;` 필수(기존 `20261130100000_inquiry_deck` 관례). 운영 SQL 직접 실행 금지.
- 문구: 「사진 추가」, 안내 「PNG·JPG·GIF·WEBP, 장당 1MB, 최대 3장」, 업로드 실패 「문의는 접수됐어요. 사진은 올리지 못했어요. 회신 메일에 사진을 첨부해 보내 주세요.」, 상세 「종결 30일 뒤 자동 삭제돼요」.

## Review Focus

1. 허가 재사용·동시 2회 업로드 → 두 번째는 403, 파일 0개 추가.
2. 서명 없는 접수(identity 없음)·다른 Space 폼 → 응답에 `attachUpload` 없음, 업로드 403.
3. 업로드 도중 스토리지 실패 → 이미 올린 파일 삭제 시도, 원장 남김, 첨부 행 0, 응답은 실패(문의는 그대로).
4. 대화 삭제(고객 삭제·스팸·old)·원문 파기(expire)·Space 삭제(회원 탈퇴) → 살아 있는 첨부 경로가 원장에 들어가고 파일 행이 남지 않음. 원장 없이 지우면 FK Restrict로 실패.
5. 상한 경계: 사용량+이번 bytes가 상한 초과 → 413, 업로드 0. env 0 → 허가도 발급 안 함. 서로 다른 허가 2개 동시 업로드가 합쳐 상한을 넘으면 하나만 성공(advisory lock).
6. 업로드 중 경합: 업로드 진행 중 cron 실행 → 예약 원장은 마감 전이라 안 건드림. 확정 직전 대화가 expire·삭제됨 → 첨부 행 0, 원장이 남아 파일 삭제됨.
7. 이미 mark된(30일 정리·expire) 첨부가 있는 대화·Space 삭제 → 성공(Restrict에 안 막힘), 원장엔 살아 있던 것만.

---

### Task 1: 스키마 + closedAt

**Files:**

- Modify: `prisma/schema.prisma` (InquiryConversation, Space 관계, 새 모델 2개)
- Create: `prisma/migrations/20261229090000_inquiry_attachments/migration.sql`
- Modify: `src/lib/inquiry/conversation-ops.ts` (resolveWithoutReply·recoverUnknownSend·reopenConversation), `src/lib/inquiry/reply-sent.ts`
- Test: `src/lib/inquiry/__tests__/conversation-ops.test.ts`, `reply-sent.test.ts`(있으면 그 파일, 없으면 새로)

**Interfaces — Produces:**

- `InquiryConversation.closedAt DateTime?`, `attachGrantHash String? @unique`, `attachGrantExpiresAt DateTime?`
- `model InquiryAttachment { id String @id @default(cuid()); spaceId String; conversationId String; path String @unique; mimeType String; sizeBytes Int; deletedAt DateTime?; createdAt DateTime @default(now()); space Space @relation(..., onDelete: Restrict); conversation InquiryConversation @relation(..., onDelete: Restrict); @@index([spaceId]); @@index([conversationId]) }`
- `model InquiryFileDeletion { id String @id @default(cuid()); spaceId String; paths Json; bytes Int; claimableAt DateTime @default(now()); attempts Int @default(0); lastError String?; createdAt DateTime @default(now()); @@index([spaceId]); @@index([claimableAt]) }` (FK 없음)

- [ ] Step 1: 테스트 — `resolveWithoutReply`·`recoverUnknownSend`·`recordReplySent`가 `closedAt: now`를 쓰고, `reopenConversation`이 `closedAt: null`을 쓰는지(prisma mock의 update data 단언).
- [ ] Step 2: 실패 확인 `npx jest src/lib/inquiry/__tests__/conversation-ops`.
- [ ] Step 3: schema 수정 → `git show HEAD:prisma/schema.prisma > /tmp/prev.prisma && npx prisma migrate diff --from-schema /tmp/prev.prisma --to-schema prisma/schema.prisma --script` 결과를 migration.sql로, 끝에 `ALTER TABLE "InquiryAttachment" ENABLE ROW LEVEL SECURITY;`·`ALTER TABLE "InquiryFileDeletion" ENABLE ROW LEVEL SECURITY;` 추가. DROP 구문 0건 확인(`grep -iE "DROP (TABLE|COLUMN|TYPE)"`). dev `npx prisma migrate deploy`, `npx prisma generate`. ops·reply-sent에 closedAt 설정.
- [ ] Step 4: 테스트 통과 + `tsc`.
- [ ] Step 5: 커밋.

### Task 2: 정책·저장 라이브러리

**Files:**

- Create: `src/lib/inquiry/attachments/policy.ts`, `src/lib/inquiry/attachments/storage.ts`
- Test: `src/lib/inquiry/attachments/__tests__/policy.test.ts`, `storage.test.ts`

**Interfaces — Produces:**

- `policy.ts`: `INQUIRY_ATTACH_MAX_FILES = 3`, `INQUIRY_ATTACH_MAX_BYTES = 1_048_576`, `INQUIRY_ATTACH_MAX_REQUEST_BYTES = 4_000_000`, `INQUIRY_ATTACH_GRANT_TTL_MS = 600_000`, `INQUIRY_ATTACH_RETENTION_DAYS = 30`, `inquiryAttachmentsEnabledForSpace(spaceId: string, env = process.env): boolean`, `inquiryStorageCapBytes(spaceId: string, env = process.env): number`, `attachmentsClientConfig(spaceId: string): { maxFiles: number; maxBytes: number } | null`(허용·상한>0일 때만), `inquiryStorageUsedBytes(db, spaceId): Promise<number>`.
- `storage.ts`: `INQUIRY_FILES_BUCKET = 'inquiry-files'`, `assertInquiryBucket(): Promise<void>`(getBucket: 없음·public·file_size_limit≠1MiB → throw), `uploadInquiryFile(path, bytes, mime)`, `removeInquiryFiles(paths: string[]): Promise<{ failed: string[] }>`, `signInquiryFile(path, ttlSec = 600): Promise<string | null>`. 클라이언트는 `getSupabaseAdminClient()`.

- [ ] Step 1: 테스트 — env 빈값·다른 Space → false, 같은 Space → true; 상한 기본 200 MiB, `'abc'`·`'-1'`·`'1.5'` → 0, `'50'` → 50 MiB; `attachmentsClientConfig` 상한 0이면 null; `assertInquiryBucket` public·limit 불일치·error에서 throw(admin client mock).
- [ ] Step 2~4: 실패 확인 → 구현 → 통과.
- [ ] Step 5: 커밋.

### Task 3: 삭제 원장 연결 (고아 파일 방지)

**Files:**

- Create: `src/lib/inquiry/attachments/ledger.ts`
- Modify: `src/lib/inquiry/retention.ts` (`purgeConversation` 트랜잭션 안), `src/lib/account/delete-user.ts` (solo Space `deleteMany` 직전)
- Test: `src/lib/inquiry/attachments/__tests__/ledger.test.ts`, 기존 `retention`·`delete-user` 테스트 보강

**Interfaces — Produces:**

- `ledgerLiveAttachments(tx, where: { conversationId: string } | { spaceIds: string[] }, mode: 'delete' | 'mark'): Promise<{ ledgerIds: string[]; paths: string[] }>` — 살아 있는(`deletedAt null`) 첨부를 Space별로 묶어 원장 행 생성. `'delete'`는 원장엔 살아 있는 것만 넣고 **mark된 것 포함 그 대화·Space의 첨부 행 전부** 삭제(대화·Space 삭제 직전), `'mark'`는 `deletedAt=now`(expire: 대화 행 유지).
- `drainLedger(ledgerIds: string[], now: Date): Promise<{ done: number; failed: number }>` — 원장마다 lease로 잡고(Global Constraints) `removeInquiryFiles`, 성공 원장 삭제, 실패 시 `attempts+1`·`lastError`(경로 금지)·`claimableAt = now`(다음 cron이 재시도).

- [ ] Step 1: 테스트 — purge 'delete' 모드(spam·old·manual)에서 대화 삭제 전에 원장 생성·첨부 행 삭제 호출 순서; 'expire'에서 mark; delete-user가 `space.deleteMany` 전에 `{ spaceIds }`로 호출; 첨부 0건이면 원장 생성 안 함; mark된 첨부만 있는 대화를 'delete' → 원장 0·첨부 행 전부 삭제; lease가 이미 잡힌 원장은 drainLedger가 건너뜀.
- 실제 DB 확인(dev, Task 3 끝): 첨부가 있는 테스트 대화를 원장 없이 `inquiryConversation.delete` → FK 오류, `purgeConversation` 경로 → 성공. 결과만 기록하고 테스트 데이터 삭제.
- [ ] Step 2~4: 실패 확인 → 구현(트랜잭션 안에서 원장, 커밋 뒤 `drainLedger`) → 통과.
- [ ] Step 5: 커밋.

### Task 4: 허가 발급 + 대화창 설정

**Files:**

- Modify: `src/lib/inquiry/submit.ts` (`submitInquiry` 성공 결과에 허가), `app/api/inquiry-public/forms/[formUuid]/submissions/route.ts` (응답 `{ ok: true, attachUpload? }`), `src/lib/inquiry/public-form.ts` (`PublicInquiryForm.attachments`)
- Create: `src/lib/inquiry/attachments/grant.ts`
- Test: `src/lib/inquiry/attachments/__tests__/grant.test.ts`, submissions 라우트 테스트 보강

**Interfaces — Produces:**

- `grant.ts`: `issueAttachGrant(tx, conversationId: string, now: Date): Promise<{ token: string; expiresAt: string }>`(해시·만료 저장), `consumeAttachGrant(db, formUuid: string, token: string, now: Date): Promise<{ conversationId: string; spaceId: string } | null>`(updateMany where hash·expiresAt>now·form.uuid → null로; count 0이면 null).
- `SubmitResult` ok 분기에 `attachUpload?: { token: string; expiresAt: string }`. 발급 조건: `attachmentsClientConfig(spaceId) !== null && identityVerifiedAt`. 같은 트랜잭션에서 발급.
- `PublicInquiryForm.attachments: { maxFiles: number; maxBytes: number } | null`.

- [ ] Step 1: 테스트 — 서명+허용 Space → 응답에 attachUpload, DB엔 해시만; 서명 없음·다른 Space·상한 0 → 없음; SPAM 판정 건도 서명+허용이면 발급; 응답에 conversationId 없음; consume 두 번째 null·만료 null·다른 formUuid null.
- [ ] Step 2~4 → Step 5 커밋.

### Task 5: 업로드 라우트

**Files:**

- Create: `app/api/inquiry-public/forms/[formUuid]/submissions/attachments/route.ts`, `src/lib/inquiry/attachments/upload.ts`
- Test: `app/api/inquiry-public/forms/[formUuid]/submissions/attachments/__tests__/route.test.ts`, `upload.test.ts`

**Interfaces:**

- Consumes: Task 2 policy·storage, Task 4 `consumeAttachGrant`.
- Produces: `uploadInquiryAttachments({ formUuid, token, files: File[], now }): Promise<{ ok: true; count: number } | { ok: false; status: 400 | 403 | 410 | 413 | 503 }>`(본문 읽기·411·429는 라우트가 처리). 헤더 `x-inquiry-attach-token`.

순서: Content-Length 없음 411·>4 MB 413 → `checkRateLimit('inquiry-attach:' + ipKey)` 거부 429 → 토큰 형식·해시 `findUnique`(미소비) 실패 403 → 본문 스트림 읽기(4 MB 넘으면 413) → 파일 1~3개·각 ≤1 MiB·`sniffImage`·sharp 디코딩 확인(실패 400, 허가 소비 전) → `consumeAttachGrant` null 403 → `assertInquiryBucket` 실패 503 → 트랜잭션[advisory lock → 사용량+합계 > cap이면 413 → 예약 원장 생성(claimableAt +15분)] → 순차 업로드 → 확정 트랜잭션[대화 FOR UPDATE·rawPurgedAt 재검증 → 첨부 행 생성 + 예약 원장 삭제]. 업로드 실패 → 예약 원장 `claimableAt = now` 후 `drainLedger`, 503. 재검증 실패 → 같은 처리, 410.

- [ ] Step 1: 테스트 — 정상 2장 → 행 2·원장 0; 재사용 403; 위장 MIME(텍스트를 image/png로) 400·허가 미소비; 1 MiB+1 → 400; 4장 → 400; 상한 초과 413; 두 번째 업로드 실패 → 첫 파일 삭제 호출·원장 남음·행 0·503; 버킷 설정 불일치 503; PNG 헤더 8바이트+임의 데이터 → 400; 매직 바이트 뒤에 데이터가 붙은 정상 PNG는 통과(원본 저장, contentType image/png); Content-Length 없음 411·거짓 Content-Length(작게 쓰고 5 MB 전송) 413; 잘못된 형식 토큰 → 403이고 body 미파싱; 확정 시 rawPurgedAt 설정됨 → 410·행 0·원장 claimableAt=now; 상한 경합(서로 다른 허가 2개 동시, 각자 통과·합쳐 초과) → 하나 413 — advisory lock 호출을 mock으로 단언하고, dev DB에서 1회 실제 확인.
- [ ] Step 2~4 → Step 5 커밋.

### Task 6: 정리 cron

**Files:**

- Create: `app/api/cron/inquiry-attachment-cleanup/route.ts`, `src/lib/inquiry/attachments/cleanup.ts`
- Modify: `vercel.json` (cron `"0 19 * * *"`, functions maxDuration 60)
- Test: `src/lib/inquiry/attachments/__tests__/cleanup.test.ts`

**Interfaces — Produces:** `runInquiryAttachmentCleanup(now = new Date()): Promise<{ expired: number; retried: number; failed: number }>` — ① 종결 30일 지난 대화(`status in (REPLIED, RESOLVED_NO_REPLY) && closedAt <= now-30d`)의 살아 있는 첨부를 `ledgerLiveAttachments(..., 'mark')`(배치 100) ② `claimableAt <= now` 원장(배치 100) `drainLedger` — 마감 전 업로드 예약은 제외 ③ `attempts >= 3` 원장 수 > 0이면 Sentry captureMessage(경로 없이 count만). 라우트는 `withCronRun('/api/cron/inquiry-attachment-cleanup', ...)`.

- [ ] Step 1: 테스트 — 29일·보류·답장 필요는 건드리지 않음, 31일 종결은 mark; 원장 재시도 성공 시 삭제·실패 시 attempts 증가; claimableAt 미래(업로드 중) 원장은 건드리지 않음; attempts 3 원장 있으면 captureMessage 1회.
- [ ] Step 2~4 → Step 5 커밋.

### Task 7: 직원 열람

**Files:**

- Create: `app/api/d/inquiry/conversations/[id]/attachments/route.ts`, `src/components/inquiry/inquiry-attachments.tsx`
- Modify: `src/components/inquiry/inquiry-detail.tsx` (고객 첫 메시지 아래 ③)
- Test: 라우트 테스트, `src/components/inquiry/__tests__/inquiry-attachments.test.tsx`

**Interfaces:** GET → `{ attachments: { id: string; url: string | null; mimeType: string; sizeBytes: number }[] }`. 인증 `resolveDeckContext(INQUIRY_DECK_ID)` + 대화 `spaceId` 일치, `deletedAt null`만. 서명 600초. 컴포넌트: 썸네일 `<a href={url} target="_blank" rel="noopener noreferrer"><img ... className="size-20 object-cover rounded-md border" alt="첨부 사진 N"></a>`, 아래 안내 문구, 0건이면 렌더 안 함.

- [ ] Step 1: 테스트 — 다른 Space 대화 404, 삭제된 첨부 제외, 컴포넌트 0건 null·링크 새 탭.
- [ ] Step 2~4 → Step 5 커밋.

### Task 8: 대화창 ①②

**Files:**

- Modify: `src/components/inquiry/public-inquiry-chat.tsx`, `src/components/inquiry/chat/chat-machine.ts`(필요 시 `attachFailed` 상태)
- Create: `src/components/inquiry/chat/attachment-picker.tsx`
- Test: `src/components/inquiry/__tests__/public-inquiry-chat-attach.test.tsx`

**Interfaces:** `PublicInquiryForm.attachments`가 있고 identity 토큰이 있을 때만 요약 단계에 ① 행(썸네일 `URL.createObjectURL`, 각 삭제 버튼 `aria-label="사진 N 삭제"`, 「사진 추가」 `<input type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple>`, 1차 크기·형식 확인, 3장 초과 무시). 접수 성공 응답에 `attachUpload`와 고른 사진이 있으면 `FormData`(`files`)를 헤더 토큰과 함께 POST(타임아웃 30초). 실패하면 완료 화면에 ② 문구. 사진 없으면 업로드 안 함.

- [ ] Step 1: 테스트 — attachments null 또는 identity 없음 → 「사진 추가」 없음; 2장 고르고 접수 → 업로드 fetch 1회(FormData files 2); 업로드 실패 → ② 문구 + 접수 완료 유지; 1 MiB 초과 파일 선택 → 안내, 목록 미추가.
- [ ] Step 2~4 → Step 5 커밋.

### Task 9: 처리방침·운영 준비

**Files:** Modify `app/(marketing)/privacy/page.tsx`

- 1장 「문의하기 이용 시」 항목 끝에 「, 첨부한 사진(서비스 안 문의하기에서 올린 경우)」 추가. 3장 문의하기 항목에 「첨부 사진은 문의 처리 완료 후 30일이 지나면 파기합니다.」 추가, 시행일 갱신. **문구는 에디 확인 후 머지.**
- 운영 준비(에디): Supabase dev·운영에 `inquiry-files` 버킷 생성(Private, 파일 크기 제한 1 MB = 1048576). 버킷이 없으면 코드는 첨부만 끄고(업로드 503, 허가는 발급) 문의 접수는 영향 없음.

## 검증

- 태스크마다 관련 jest + `tsc` + eslint. 마지막에 `npx jest src/lib/inquiry src/components/inquiry app/api/inquiry-public app/api/d/inquiry src/lib/account`.
- 마이그레이션 SQL에 DROP 0건·RLS 2줄, CI `migration-lint`·`rls-lockdown` 통과.
- 배포 후(preview): 4 MB 근처 실제 업로드 1회로 Vercel 본문 한도(4.5 MB) 안에서 동작 확인.
- 수동: dev에서 버킷 생성 후 서비스 안 문의하기로 사진 2장 접수 → 직원 상세 썸네일 → 원본 새 탭. 모바일은 미러링(Codex).

## 롤백

1단계(코드 그대로): Vercel env `INQUIRY_STORAGE_CAP_MB=0` 설정 후 운영 재배포(Redeploy — env는 재배포해야 적용) → 허가 발급·업로드 중단, 정리 cron·원장 연결은 계속 동작해 남은 파일이 30일 규칙대로 지워진다.
2단계(코드 결함일 때): 업로드 라우트·대화창 ①만 되돌리는 커밋. `ledger.ts`·retention·delete-user 연결·cron은 유지 — Restrict FK가 있는 한 이것 없이 대화·Space 삭제가 실패하기 때문.
3단계(기능 완전 철거): 첨부·원장 0건 확인 → FK·테이블 DROP 마이그레이션 → 그 뒤 코드 철거. (#2026~#2033 의견 철거와 같은 순서)
원장이 계속 실패(Sentry 알림): `lastError` 확인 → 버킷·키 문제 해결 후 다음 cron이 자동 재시도. 수동 처리 필요 시 dev에서 `drainLedger`를 원장 id로 실행하는 일회성 스크립트(운영 SQL 금지).

## Codex 리뷰 반영(2026-12-29)

지적 8건 — 반영 8, 보류 0. 단, #7 레이트 리밋은 공유 저장소 대신 "미소비 토큰 조회를 본문 파싱 앞에" 두는 방식으로 반영(일회용 허가가 실제 관문이고 Redis류 신규 의존성은 과함). #8 이미지는 sharp 전체 디코딩 검사로 반영하되 재인코딩은 안 함(spec: 원본 보관·변환 금지).
