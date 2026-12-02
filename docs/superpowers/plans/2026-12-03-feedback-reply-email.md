# 의견 답변 메일 발송 계획

작성 2026-12-03 · 브랜치 `feat/feedback-reply-email`(origin/main 기준) · 요청: 에디(모집관리 관리 세션 경유)

## 목표

어드민 `/admin/feedback/[id]` 에서 운영자가 접수된 의견마다 답변을 쓰고, **제출자 이메일로 메일 발송**한다. 보낸 답변은 이력으로 남는다.
설계 문서 `docs/superpowers/specs/2026-11-27-user-feedback-design.md:22` 의 "상태 변경 자동 메일·답변 표시 하지 않음(Q1). 답장은 운영자가 메일로 직접" 결정 중 **답변 메일 부분만** 바꾼다(같은 PR에서 문서 갱신).

첫 사용 사례: 제이엠산업 의견 2건(배포 후 운영에서 에디/운영자가 직접 작성·발송. 이 작업에서 운영 DB는 건드리지 않는다).

## 범위 밖

- 이용자 화면 「내 의견」 목록·답변 표시(에디 요청은 메일 답변 — 필요하면 별도 작업).
- 상태 변경 자동 메일, 제출자의 메일 회신을 시스템이 받아 스레드로 묶기(회신은 Reply-To 메일함으로 감).
- 에이전트 접수 건 답변(아래 결정 D3).
- 답변 수정·회수(보낸 메일은 되돌릴 수 없음).

## 현재 코드 대조

- 상세: `app/admin/feedback/[id]/page.tsx`(서버, `requireAdminPermission('FEEDBACK')`) → `src/components/admin/feedback-detail.tsx`(상태·메모·첨부, `fetchWithMfa`).
- 변경 API: `app/api/admin/feedback/[id]/route.ts` PATCH(status·memo, `nextClosedAt`, `writeAuditLog`).
- 제출자: `UserFeedback.userId`(User Cascade) / 에이전트 접수는 `userId null`·`agentLabel`. 표시 `src/lib/feedback/submitter.ts`.
- 메일: `src/lib/email/send.ts` `sendEmail`(Resend REST, 키 없으면 `false`, 실패 throw `resend <status>`, 5초 타임아웃, `Idempotency-Key` 지원) + `src/lib/email/layout.ts` `renderEmail`/`emailBlocks`.
- 선례: 리드 가입 링크 재발송 `src/lib/marketing/lead-invite-send.ts`(멱등키·409·감사), 문의 관리 결과 불명 복구 `src/lib/inquiry/conversation-ops.ts`(SENDING/UNKNOWN 상태 + 수동 복구). 이번엔 import 하지 않고 같은 원칙만 따른다.

## 설계

### 데이터 (`prisma/schema.prisma`, `npx prisma migrate dev --name feedback_reply`)

```prisma
enum UserFeedbackReplyStatus {
  SENDING // 발송 요청 직전 claim. 오래 남으면 결과 불명으로 본다
  SENT
  FAILED  // 확실히 안 보내짐(Resend 4xx·키 없음·수신 주소 없음)
  UNKNOWN // 타임아웃·5xx·네트워크 — 보내졌을 수도 있음
}

model UserFeedbackReply {
  id          String                  @id @default(cuid())
  feedbackId  String
  feedback    UserFeedback            @relation(fields: [feedbackId], references: [id], onDelete: Cascade)
  clientKey   String                  @unique // 화면에서 만든 요청 키 — 더블클릭·재전송 중복 방지
  body        String                  // 답변 본문 1~5000자
  senderId    String?                 // 보낸 운영자(탈퇴 시 SetNull)
  sender      User?                   @relation("FeedbackReplySender", fields: [senderId], references: [id], onDelete: SetNull)
  toEmail     String                  // 발송 수신 주소 스냅샷(확인 Dialog 와 같은 값). 재시도는 이 값만 쓴다
  replyTo     String                  // Reply-To 스냅샷 — 재시도 시 설정이 바뀌어도 같은 요청 유지
  markDone    Boolean                 // 운영자가 고른 「보낸 뒤 완료로 바꾸기」 — SENT 확정(자동·수동) 시 적용
  status      UserFeedbackReplyStatus @default(SENDING)
  attempt     Int                     @default(1) // 발송 시도 버전 — 결과 기록·수동 확정은 이 값 일치 조건
  errorCode   String?                 // 'resend_422' 등 짧은 코드만(본문·주소 없음)
  attemptAt   DateTime                @default(now()) // 마지막 발송 시도 — 재시도 시 갱신
  sentAt      DateTime?
  createdAt   DateTime                @default(now())

  @@index([feedbackId, createdAt])
}

// 역관계: UserFeedback 에 `replies UserFeedbackReply[]`, User 에 `feedbackRepliesSent UserFeedbackReply[] @relation("FeedbackReplySender")`
```

- 생성 마이그레이션 안에 `ALTER TABLE "UserFeedbackReply" ENABLE ROW LEVEL SECURITY;`(기존 `20261127100000_user_feedback` 82~84행과 같은 방식).
- 수신 주소는 **발송 시도 스냅샷(`toEmail`)으로 저장**한다(Codex 지적 1 반영 — 확인한 주소·재시도 주소 고정). 보관: 의견과 같은 수명(이용자 탈퇴 시 의견 Cascade → 답변도 삭제), 어드민 `FEEDBACK` 권한자만 조회, 로그·감사·Slack 에 넣지 않는다.
- 메일 본문은 저장하지 않고 `body`·의견 원문(수정 API 없음)·유형·접수일로 매번 같은 결과를 렌더한다. 템플릿 코드가 24시간 안에 바뀌어 Resend 가 409 를 돌려주면 결과 불명으로 남겨 수동 확정한다.
- Resend 메시지 id 는 저장하지 않는다: `sendEmail` 이 boolean 을 돌려주고 다른 호출처 4곳(billing 타입 포함)이 그 계약에 기대므로 공용 함수를 바꾸는 비용이 크다. 추적은 `reply.id`(=멱등키)·상태·시각으로 한다. (필요해지면 `sendEmail` 반환을 확장하는 별도 작업.)

### 발송 흐름 (`src/lib/feedback/reply.ts` + `POST /api/admin/feedback/[id]/replies`)

입력 zod: `{ clientKey: uuid, body: trim 1~5000, markDone: boolean, expectedEmail: string }`(expectedEmail = 확인 Dialog 에 보여 준 주소). 가드 `requireAdminPermission('FEEDBACK')`(aal2 포함).

1. **claim (트랜잭션)**
   - `SELECT id FROM "UserFeedback" WHERE id=$1 FOR UPDATE` 로 의견 행을 잠근다(서로 다른 clientKey 동시 요청 직렬화).
   - 의견 없음 → 404. 에이전트 접수(`agentLabel` 있음)·`userId` 없음·이메일 없음 → 400 `NO_RECIPIENT`.
   - 같은 `clientKey` 행이 이미 있으면 그 행의 결과를 그대로 돌려준다(더블클릭·네트워크 재전송).
   - 같은 의견에 `SENDING`/`UNKNOWN` 행이 있으면 409 `REPLY_PENDING`(결과 확인이 먼저).
   - 현재 `User.email`(소문자·trim) ≠ `expectedEmail` → 409 `RECIPIENT_CHANGED`(화면 새로고침 후 다시 확인).
   - `SENDING` 행 insert(`toEmail`·`replyTo`·`markDone` 스냅샷, `attempt=1`) + **발송 의도 감사** `userFeedback.replySend { replyId, attempt }` 를 같은 트랜잭션에 기록(Codex 지적 3 — 감사 없이 메일이 나가지 않게).
2. **발송 (트랜잭션 밖)**: `sendEmail({ from: formatFrom('워크덱'), to: reply.toEmail, replyTo: reply.replyTo /* 최초 claim 때 FEEDBACK_REPLY_TO ?? LEAD_NOTIFY_TO ?? 'hello@workdeck.work' */, subject, html, text, idempotencyKey: \`feedback-reply/${reply.id}\` })`
3. **결과 기록**: 조건부 `updateMany where { id, status: 'SENDING', attempt }`(Codex 지적 2 — 늦게 끝난 이전 시도가 새 시도 결과를 덮지 못함). 결과 감사 `userFeedback.replyResult { replyId, attempt, status }` 를 같은 트랜잭션에. 0건이면 기록하지 않는다.
   - `true` → `SENT`, `sentAt`. 행의 `markDone` 이면 같은 트랜잭션에서 의견 상태를 `DONE`·`closedAt=nextClosedAt(...)`(이미 DONE/ON_HOLD 면 그대로).
   - `false`(RESEND_API_KEY 없음) → `FAILED`, `mail_disabled`. **절대 SENT 로 적지 않는다.**
   - `resend 4xx`(409 제외) → `FAILED`, `resend_<code>`.
   - `resend 409`(같은 키·다른 본문) → `UNKNOWN`, `resend_409`(본문을 바꾸지 않으므로 생기면 이상 신호).
   - `resend 5xx`·`AbortError`(5초 타임아웃)·네트워크 → `UNKNOWN`. 타임아웃이어도 Resend 가 이미 접수했을 수 있다.
   - 결과 기록 DB 실패 → 응답은 500 + 행은 SENDING 으로 남아 아래 "오래된 SENDING" 규칙으로 결과 불명 처리.
4. **감사**: 의도(claim tx)·결과(결과 tx)·복구(복구 tx) 3종을 각 상태 전이와 같은 트랜잭션으로 `writeAuditLog(actor, ..., 'userFeedback', feedbackId, { replyId, attempt, status })`. 본문·주소는 넣지 않는다.

### 결과 불명·실패 처리 (`POST /api/admin/feedback/[id]/replies/[replyId]/resolve`)

- 표시상 `UNKNOWN` 과 `attemptAt` 이 2분보다 오래된 `SENDING` 을 「결과 불명」으로 묶는다.
- 입력 `{ action: 'retry' | 'markSent' | 'markFailed', attempt }` — 화면이 본 `attempt` 와 일치할 때만 처리(0건이면 409, inquiry `conversation-ops.ts` 의 actionId 조건과 같은 원칙).
- **다시 확인(retry, 같은 키 재발송)**: `createdAt` 23시간 이내일 때만(24시간 경계 여유). 같은 행의 `toEmail`·`replyTo`·본문·멱등키로 다시 보내므로 Resend 가 이미 받았으면 중복 발송하지 않는다. 조건부 `updateMany where { id, attempt, status in (UNKNOWN, SENDING≥2분) }` → `SENDING, attempt+1, attemptAt=now` + 의도 감사 같은 tx, 이후 2~3단계(새 attempt 조건).
- **23시간 지남**: 재발송을 막고 「보낸 것으로 처리」/「안 보낸 것으로 처리」 수동 확정만 허용(운영자가 Resend 대시보드 로그를 보고 판단). `markSent` 는 행의 `markDone` 스냅샷대로 의견 상태를 바꾼다(Codex 지적 4). 감사 `userFeedback.replyResolve` 같은 tx.
- `FAILED` 는 재시도 대신 새 답변으로 다시 보낸다(본문을 고칠 수 있게). 화면에서 「다시 쓰기」 시 본문을 입력칸에 채워 준다.

### 메일 내용 (`src/lib/feedback/reply-content.ts`, `renderEmail` 재사용)

- 발신 `"워크덱" <noreply@workdeck.work>`, Reply-To `hello@workdeck.work`(env `FEEDBACK_REPLY_TO` 로 바꿀 수 있음, 운영자 개인 주소 금지).
- 제목 `[워크덱] 보내주신 의견에 답변드립니다`.
- 본문: 헤더 `{ kind: 'workdeck' }` → 제목 「보내주신 의견에 답변드립니다」 → 답변 본문(줄 단위 `emailBlocks.paragraph`, `lead-invite-content.ts` 와 같은 방식) → 회색 상자 「보내주신 의견」: 유형 라벨·접수일·원문 앞 300자(넘으면 `…`).
- 하단: "이 메일은 워크덱 「의견 남기기」로 보내주신 의견에 대한 답변입니다. 회신하시면 워크덱 팀이 받습니다."
- 넣지 않는 것: 화면 경로·브라우저·작업 공간 이름·첨부·운영자 이름/주소·내부 메모. 텍스트 버전도 같은 내용.
- 모든 텍스트는 `renderEmail`/`emailBlocks` 가 escape(이미 보장).

### 화면 (`src/components/admin/feedback-detail.tsx`, 목록 `feedback-table.tsx`)

- 상세 본문 섹션 아래 「답변」 섹션: 보낸 답변 이력(시간순, 상태 배지 보냄/실패/결과 불명, 보낸 운영자·시각, 본문) + 작성 Textarea(5000자 카운터) + 체크박스 「보낸 뒤 완료로 바꾸기」 + 「답변 보내기」.
- 「답변 보내기」 → 확인 Dialog: 받는 주소·제목·본문 미리보기 → 「보내기」. 보내는 동안 버튼 잠금, clientKey 는 Dialog 를 열 때 `crypto.randomUUID()` 로 만들어 재클릭에도 같은 키.
- 받는 사람이 없으면(에이전트 접수·이메일 없음) 작성 영역 대신 이유 문구.
- 결과 불명 행: 「결과 다시 확인」(23시간 내) / 「보낸 것으로 처리」「안 보낸 것으로 처리」(23시간 후). 결과 불명이 있으면 새 답변 작성 잠금 + 이유.
- 목록: 행에 「답변함」 작은 배지(`_count: { replies: { where: { status: 'SENT' } } }`). 별도 컬럼 추가 없음.
- 상세 페이지 서버 조회에 replies(sender email 포함) 추가.

## 변경 파일

- `prisma/schema.prisma`(UserFeedbackReply + UserFeedback·User 역관계), `prisma/migrations/<ts>_feedback_reply/migration.sql`(RLS 포함)
- `src/lib/feedback/policy.ts`(replyInputSchema·상태 라벨), `src/lib/feedback/reply.ts`(신규: claim·send·resolve), `src/lib/feedback/reply-content.ts`(신규: html/text)
- `app/api/admin/feedback/[id]/replies/route.ts`(신규 POST), `app/api/admin/feedback/[id]/replies/[replyId]/resolve/route.ts`(신규 POST)
- `app/admin/feedback/[id]/page.tsx`, `app/admin/feedback/page.tsx`(목록 count), `src/components/admin/feedback-detail.tsx`, `src/components/admin/feedback-table.tsx`
- 테스트: `src/lib/feedback/__tests__/reply-content.test.ts`, `app/api/admin/feedback/[id]/replies/__tests__/route.test.ts`
- 문서: `docs/superpowers/specs/2026-11-27-user-feedback-design.md`(Q1 갱신), 시안 `docs/design/plans/feedback-reply/`

## 단계

1. 스키마·마이그레이션(`migrate dev`) + RLS. `npx prisma generate`.
2. `reply-content.ts` + 테스트(escape, 줄바꿈, 300자 잘림, 넣지 않는 필드 부재).
3. `reply.ts` + 두 라우트 + 라우트 테스트(sendEmail mock): 정상 SENT·markDone 상태 전환 / 키 없음 FAILED / 4xx FAILED / 타임아웃·5xx UNKNOWN / 409 UNKNOWN / 같은 clientKey 2회 → 1통 / 결과 불명 있을 때 새 답변 409 / 에이전트 접수 400 / 권한 없음 403 / 23시간 지난 행 재발송 거부 / expectedEmail 불일치 409 / 재시도가 스냅샷 주소·Reply-To 사용(env·User.email 바꿔도) / 지연된 attempt 1 결과가 attempt 2 를 덮지 못함 / 감사 쓰기 실패 주입 시 메일 미발송 / UNKNOWN → markSent 시 markDone·closedAt 반영.
4. 화면(상세 답변 섹션·확인 Dialog·이력·결과 불명 처리, 목록 배지).
5. 설계 문서 Q1 갱신.
6. 검증 후 develop PR → main 릴리스(저장소 관례).

## 검증

- `npm run lint`, `npx tsc --noEmit`, `npm run build`, 위 jest.
- 로컬 dev 수동: 로컬 dev DB 에 본인 테스트 계정으로 의견 접수 → 어드민 답변 → `RESEND_API_KEY` 미설정 시 FAILED(mail_disabled) 표시 확인 → 키체인 `workdeck-resend-test` 테스트 키 + **본인 테스트 주소 수신 계정**으로 1회 실발송, 받은 메일 HTML·텍스트·다크 모드 확인. 실제 고객 주소로는 보내지 않는다.
- 더블클릭·새로고침 재전송으로 메일이 1통인지 Resend 로그로 확인.
- 운영 반영 후: 운영자가 제이엠산업 건에 직접 발송(이 세션은 운영 DB·발송 안 함).

## 위험과 대응

- 오발송: 확인 Dialog 에 받는 주소를 가리지 않고 전체 표시, 서버가 수신자를 의견의 `userId` 에서만 결정(입력으로 주소를 받지 않음 — `expectedEmail` 은 대조용일 뿐, 불일치면 409).
- 중복 발송: clientKey unique + 의견 행 잠금 + 결과 불명 잠금 + Resend 멱등키(24시간).
- 결과 불명 오판: 23시간 지나면 자동 재발송 막고 수동 확정만.
- 개인정보: 메일에는 제출자 본인이 쓴 원문 일부만, 로그·감사에는 본문·주소 없음.
- 권한: 기존 `FEEDBACK` 권한 + aal2. 새 권한 추가 없음.
- 상태 자동 완료 → 첨부 30일 삭제 시계 시작: 체크박스로 운영자가 고른다(D4).

## 롤백

- **롤백 전 절차(재검토 지적 3)**: ① 화면에서 새 답변 발송을 멈춘다(운영자 공지) ② `SENDING`·`UNKNOWN` 행을 조회해 Resend 로그로 결과를 확인하고 「보낸/안 보낸 것으로 처리」로 확정한 뒤 revert ③ 긴급 revert 로 화면이 먼저 사라졌으면 테이블은 남기므로 재배포 시 그 행이 다시 보이고 결과 불명 잠금이 유지된다(중복 방지 유지). 그 사이 수동 메일은 Resend 로그 확인 후에만.

- 코드 revert 로 화면·API 제거. 새 테이블·enum 은 기존 데이터와 독립이라 남겨 둬도 무해, 필요하면 후속 마이그레이션으로 DROP.
- 이미 보낸 메일은 회수 불가(롤백 범위 아님).

## 에디 결정 필요 (추천안)

- D1 발신·회신 주소: 발신 `noreply@workdeck.work`(표시 "워크덱"), Reply-To `hello@workdeck.work` — **추천**. 대안: Reply-To 를 별도 지원 메일함.
- D2 원문 인용: 앞 300자 인용 — **추천**(이용자가 어떤 의견의 답인지 바로 앎). 대안: 인용 없음 / 전체 인용.
- D3 에이전트 접수 건: 답변 불가로 막음 — **추천**. 대안: 해당 작업 공간 소유자에게 발송(수신자 판단이 애매해 오발송 위험).
- D4 발송 후 상태: 「보낸 뒤 완료로 바꾸기」 체크박스 기본 켬 — **추천**(완료 시 첨부 30일 삭제 시계 시작을 운영자가 볼 수 있음). 대안: 자동 DONE / 상태 그대로.
- D5 답변 서명: 템플릿 고정 인사·서명 없이 운영자가 본문 전부 작성 vs 「안녕하세요, 워크덱입니다.」 고정 머리말 — **추천: 입력칸에 머리말을 미리 채워 두고 고칠 수 있게**.
- D6 목록 「답변함」 배지 — **추천 표시**.
- D7 제이엠산업 2건: 배포(구현·리뷰·릴리스 1~2일 예상)를 기다릴지, 지금 mailto 로 먼저 답하고 어드민 메모에 기록할지 — **추천: 급하면 mailto 먼저**, 이 기능은 다음 건부터.

## 검토한 더 작은 대안

- 메일은 운영자가 개인 메일로 직접 보내고 어드민엔 「답변 기록」만 남기는 안(Codex 제안): 코드가 가장 작지만 에디 요청이 "어드민에서 각각 답변 작성 → 제출자에게 메일 발송"이고, 지금도 mailto 로 가능해 문제(답변을 못 씀·이력 없음)가 남는다. **채택하지 않음**. 다만 에디가 급하면 제이엠산업 2건은 지금 mailto 로 먼저 보내고 이 기능은 이후 건부터 쓰는 것도 가능(D7).

## Codex 재검토 반영 (2차, 2026-12-03, verdict needs-attention)

지적 3건 — 반영 3, 보류 0.

1. [high] 결과 불명 뒤 재시도가 4xx·키 없음이면 FAILED 로 바뀌어 새 답변(새 키)으로 중복 발송 가능 → **한 번이라도 UNKNOWN 이었던 행(attempt≥2 또는 직전 UNKNOWN)은 성공 외 결과면 UNKNOWN 유지**(errorCode 만 갱신). FAILED 는 첫 시도에서만. UNKNOWN 해제는 성공 또는 수동 확정뿐. 401·429·키 없음 재시도 테스트 추가.
2. [high] 이메일 바뀐 뒤 옛 주소로 재시도 → 재시도 직전 현재 `User.email` 과 `toEmail` 대조, 다르면 자동 재시도 거부(409 `RECIPIENT_CHANGED`) — 운영자가 Resend 로그로 수동 확정 후 새 주소로 새 답변. 주소 변경 재시도 테스트 추가.
3. [medium] 롤백 시 결과 불명 행 복구 경로 상실 → 「롤백」에 사전 확정 절차·테이블 유지 명시.

## Codex 리뷰 반영 (adversarial-review, 2026-12-03, verdict needs-attention)

지적 4건 — 반영 4, 보류 0. (+ 대안 제안 1건은 위 「검토한 더 작은 대안」에 기록, 미채택) · 반영 후 재검토는 아직 하지 않음.

1. [high] 확인한 수신자 ≠ 발송·재시도 수신자 → `expectedEmail` 대조(불일치 409) + `toEmail`·`replyTo` 스냅샷, 재시도는 스냅샷만 사용. 주소 변경·설정 변경 테스트 추가. 반영.
2. [high] 재claim 후 이전 시도 결과가 덮어씀 → `attempt` 버전, 결과 기록·수동 확정 모두 attempt 일치 조건. 지연된 이전 시도 교차 테스트 추가. 반영.
3. [high] 감사 실패 시 추적 없이 발송 → 의도 감사를 claim 트랜잭션에, 결과·복구 감사를 각 상태 전이 트랜잭션에. 감사 실패 주입 테스트 추가. 반영.
4. [medium] markDone 미저장 → 행에 스냅샷, SENT 확정(자동·수동) 시 적용. 복구 후 상태·closedAt 검증 테스트. 반영.
