# 3단계 — 문의 답장 「워크덱 기본 발송」(Resend)

- 결정 기록: `docs/superpowers/specs/2026-12-09-inquiry-reply-mail-design.md` 결정 10·11·12
- 앞 단계: 1단계 회사·브랜드 설정(#1844), 2단계 HTML 메일 틀(#1848). 발신자 정보·회신 주소는 `loadReplyMailContext`(`src/lib/inquiry/brand-setting.ts`)의 `identity`를 쓴다.

## 목표

Gmail을 연결하지 않은 회사도 문의에 메일로 답장할 수 있게 한다.

- 보낸 사람: `"브랜드명" <reply@reply.workdeck.work>`
- 회신 주소(Reply-To): 브랜드 이메일 → 회사 대표 이메일. 둘 다 없으면 막고, 입력할 곳을 안내한다.
- 「발신 메일함」 목록에 「워크덱 기본 발송」을 추가한다. **Space가 명시적으로 골라야 켜진다(opt-in).** 결정 11의 「미선택 = 기본 발송」은 Codex 검토로 바꿨다 — env를 넣는 순간 메일함이 없던 모든 Space가 공유 도메인으로 발송 가능해지고, Gmail 메일함 삭제(SetNull)도 조용히 기본 발송으로 바뀌기 때문이다. 메일함이 하나도 없는 Space에는 화면이 이 선택지를 맨 위에 추천으로 보여 준다.
- 안전장치:
  - 받는 사람은 그 문의 고객 1명뿐이다.
  - 작업 공간당 하루 200통.
  - 반송·스팸 신고가 많으면 자동 중지한다.
  - 전용 하위 도메인으로 평판을 분리한다.
- 회사 자기 도메인 연결은 「준비 중」 자리만 둔다.

## 현재 코드 (2026-12-09 확인)

- `src/lib/email/send.ts`
  - `sendEmail`은 Resend REST 호출이다(5초 타임아웃, `Idempotency-Key` 지원).
  - `RESEND_API_KEY`가 없으면 false를 돌려준다. `!res.ok`이면 상태 코드만 담아 throw한다.
- 모집 관리 메일은 이미 `"<Space> via Workdeck" <noreply@workdeck.work>`로 고객사 대신 보낸다(선례).
- `src/lib/inquiry/gmail-send.ts` `sendInquiryReply`
  - Gmail 전용이다.
  - 실패를 「요청 전 실패」(PRE_REQUEST)와 「결과 불명」(UNKNOWN)으로 나눈다. UNKNOWN은 자동 재발송하지 않는다.
  - `attempted` 플래그로 실제 요청이 시작됐는지 구분한다.
- `resolveReplyMailboxId`: 브랜드 → 공통 순으로 찾는다. `null`이면 지금은 「발신 메일함이 연결되지 않았습니다」로 발송 불가다.
- 승인 params는 `.strict()`이고 `mailboxId`가 묶여 있다(`src/lib/agent/actions/inquiry.ts`).
- Resend 웹훅을 받는 곳은 없다.
- `InquirySettings`가 Space 단위 설정 행이다.

## 설계

### 발신 경로 결정

- `InquiryBrandSetting.replyVia String?`(`'workdeck'` 또는 null)을 추가한다. `mailboxId`가 null이고 `replyVia='workdeck'`일 때만 기본 발송이다.
  - 기존 null은 그대로 「발송 불가」다. Gmail 메일함이 지워져도(SetNull) 「발송 불가」로 떨어지고, 기본 발송으로 바뀌지 않는다.
  - (2026-12-12 재검토) 실제 동작: 공통 행의 메일함이 SetNull 이면 `none`, 브랜드 행의 메일함이 SetNull 이면 공통 행 설정으로 넘어간다(공통이 기본 발송 또는 공통 Gmail 일 수 있음).
  - 칸 단위 대체는 지금과 같다(브랜드 행 `mailboxId`·`replyVia` 둘 다 비면 공통 행). 브랜드가 기본 발송을, 공통이 Gmail을 쓰는 조합도 된다.
- `resolveReplySender(spaceId, brandId)`는 `{ kind: 'gmail', mailboxId }`, `{ kind: 'workdeck' }`, `{ kind: 'none' }` 중 하나를 돌려준다. `resolveReplyMailboxId`를 대체한다.
- 운영 단계적 켜기: env `INQUIRY_WORKDECK_SEND_SPACES`(쉼표로 구분한 spaceId, `*`이면 전체). 목록에 없는 Space에는 선택지가 「준비 중」으로 보이고, 생성·실행 모두 막힌다. 처음에는 「워크덱」 Space만 넣는다.
- 승인 params(optional, strict 유지):
  - `via: 'workdeck'`
  - `replyToSha256`: 회신 주소 해시
  - `fromAddress`: 발신 주소
  - 실행은 `via === 'workdeck'`일 때만 Resend 경로를 탄다. `via`가 없고 `mailboxId`가 null인 기존 승인은 지금처럼 「발신 메일함 미연결」로 실패한다.
- **회신 주소 묶음(Codex 반영):** `mailSha256`은 표시 여부에 따라 이메일이 빠질 수 있다. 그래서 Reply-To와 발신 주소를 별도로 묶는다.
  - 생성·실행 둘 다 `resolveReplySender` 결과, `sha256(identity.contactEmail 소문자)`, env 발신 주소가 params와 같은지 확인한다. 다르면 「발송 설정이 승인 요청 이후 바뀌었습니다」.
  - 실행은 검증을 통과한 값만 쓴다.
- 기본 발송은 메일 틀(2단계)이 필수다. `mailSha256`이 없는 `via=workdeck` 승인은 만들지 않는다.
- **승인 표면(Codex 반영):** Slack 승인 카드(`inquirySlackDetail`, `src/lib/agent/actions/inquiry.ts:~200`)와 웹 승인·초안 화면에 다음을 표시한다.
  - 「발송: 워크덱 기본 발송 · 보낸 사람 reply@… · 회신 {회신 주소}」
  - 표시값은 params에 묶인 값에서 만든다.

### 발송 — `src/lib/inquiry/workdeck-send.ts` (새 파일)

`sendInquiryReplyViaWorkdeck({ spaceId, conversationId, messageId, actionId, mail, bodySha256 })`

1. **설정 확인** — 아래가 모두 맞아야 한다. 하나라도 아니면 「워크덱 기본 발송을 쓸 수 없습니다」로 요청 전 실패.
   - `INQUIRY_REPLY_FROM_ADDRESS`(예: `reply@reply.workdeck.work`)와 `RESEND_API_KEY`가 있다.
   - Space가 `INQUIRY_WORKDECK_SEND_SPACES`에 들어 있다.
   - 운영 DNS 등록 전에는 env를 넣지 않는다 → 코드 배포와 기능 켜기를 분리한다.
2. **본문·수신자 확인** — 메시지와 대화를 다시 읽는다. 기존 Gmail 경로와 같은 검사다.
   - 원문 파기 여부, 수신자 1명(`isSingleAddress`), `bodySha256` 재확인.
3. **회신 주소** — `mail.identity.contactEmail`이 없거나 단일 주소가 아니면 요청 전 실패로 막고 「회사·브랜드에 대표 이메일을 입력해 주세요」를 안내한다.
4. **중지·한도 확인과 기록** — 하나의 트랜잭션에서 처리한다.
   - Space 단위 advisory lock을 건다(`inquiry-workdeck-send:<spaceId>`).
   - `InquirySettings.workdeckSendSuspendedUntil > now`이면 실패.
   - 최근 24시간 `InquiryReplyDelivery` 건수가 200 이상이면 실패하고 「Gmail 연결」을 안내한다.
   - `InquiryReplyDelivery` 행을 `status=SENDING`으로 만든다. `idempotencyKey = inquiry-reply/<messageId>`이고 unique다.
     - 같은 키의 행이 이미 있으면 상태에 따라 처리한다.
       - FAILED(확정 실패): 조건부로 SENDING으로 되돌려 재사용한다.
       - SENDING·SENT: 「이미 발송 중이거나 발송된 답장입니다」로 요청 전 실패. 일반 예외로 던지지 않아 대화가 UNKNOWN으로 잠기지 않는다.
     - 요청 본문 해시 `requestSha256`도 함께 저장한다.
5. **발송** — 트랜잭션 밖에서 `renderReplyMail`을 실행하고 Resend `POST /emails`로 보낸다.
   - from: `formatFrom(identity.name, INQUIRY_REPLY_FROM_ADDRESS)`
   - reply_to: `identity.contactEmail`
   - Idempotency-Key: `inquiry-reply/<messageId>`(Resend 문서 확인: 같은 키·같은 본문이면 24시간 안에 첫 성공 응답을 다시 돌려주고 다시 보내지 않는다. 본문이 다르면 409, 처리 중이면 409 concurrent).
   - tags: `[{ name: 'kind', value: 'inquiry_reply' }]`
   - `sendEmail`을 확장해 응답 JSON의 `id`를 돌려주게 한다(`sendEmailWithId`, 기존 `sendEmail` 동작은 그대로).
6. **결과 분류**
   - 2xx: `providerId=id`, `status=SENT`
   - 4xx(422 검증 실패 등): `PRE_REQUEST`. 메일이 안 나간 것이 확실하므로 행을 FAILED로 바꾸고, 한도 계산에서 뺀다.
   - 409 `invalid_idempotent_request`: 같은 키에 다른 본문 → 확정 실패로 처리하고 운영 알림을 보낸다(설계상 생기면 안 되는 경우).
   - 429·5xx·409 `concurrent`·타임아웃·네트워크 오류: `UNKNOWN`. 행은 SENDING으로 둔다(한도에 포함).
   - **UNKNOWN 자동 확정(Codex 반영):** Gmail과 달리 「보낸편지함 확인」을 할 수 없으므로 서버가 확정한다.
     - 기존 sweep(`triage-sweep`)에서 2분 이상 지났고 23시간이 안 된 SENDING 행을 찾는다.
     - 같은 키·같은 입력(bodyText, 승인 때 묶은 `sentMail` 스냅샷, 수신자)으로 다시 그려 `requestSha256`이 같은지 확인한 뒤 다시 POST한다.
     - Resend가 원래 결과를 돌려주거나(이미 나감) 이번에 보낸다(안 나갔음). 어느 쪽이든 결과는 한 통이다.
     - 성공하면 Gmail 경로의 MARK_SENT와 같은 성공 기록을 남긴다.
     - 23시간 안에 확정하지 못하면 `FAILED_UNKNOWN`으로 두고 운영 알림을 보낸다.
   - workdeck UNKNOWN 대화에서는 `recoverUnknownSend`의 RELEASE(새 초안으로 다시 보내기)를 막는다. delivery 행이 SENDING인 동안 RELEASE는 「자동 확인 중」 오류를 낸다. 키가 messageId 기준이라 새 초안은 새 키가 되므로, 원래 발송과 중복을 막을 수 없어서다.
7. **성공 처리** — 호출부(`src/lib/agent/actions/inquiry.ts`)가 Gmail과 같은 성공 기록 경로를 쓴다.
   - `sentMessageId`는 Resend id다.
   - `aiMeta.sentMail`에 `via: 'workdeck'`를 추가한다.

`sendInquiryReply` 호출부는 `via`로 분기한다. Gmail 경로 코드는 건드리지 않는다.

### 데이터 (마이그레이션 1개)

```prisma
model InquiryReplyDelivery {
  id         String   @id @default(cuid())
  spaceId    String
  messageId  String   @unique
  providerId String?  @unique   // Resend email id
  status     String   // SENDING | SENT | FAILED | DELIVERED | BOUNCED | COMPLAINED
  createdAt  DateTime @default(now())
  updatedAt  DateTime @updatedAt
  space   Space          @relation(fields: [spaceId], references: [id], onDelete: Cascade)
  message InquiryMessage @relation(fields: [messageId], references: [id], onDelete: Cascade)
  @@index([spaceId, createdAt])
}
// InquirySettings 에 추가
workdeckSendSuspendedUntil DateTime?
```

- 고객 주소는 저장하지 않는다(PII 없음).
- **원장은 메시지 수명과 분리한다(Codex 반영):** `messageId`는 nullable, `onDelete: SetNull`. 원문 파기 뒤에도 한도·반송률 계산과 늦게 온 웹훅 매칭이 된다.
  - 90일 지난 행은 기존 보관 파기 cron이 지운다.
  - unique 키는 `idempotencyKey`이고, 행에 `requestSha256`을 둔다.
- 상태: `SENDING | SENT | FAILED | FAILED_UNKNOWN | DELIVERED | BOUNCED | COMPLAINED`
- **웹훅 이벤트 원장:** `ResendWebhookEvent { svixId @unique, emailId, type, occurredAt, processedAt?, createdAt }`.
  - 서명 검증을 통과한 이벤트를 먼저 저장한다(중복 svix-id는 무시).
  - 그다음 delivery에 반영한다.
  - delivery가 아직 없으면(발송 응답보다 웹훅이 먼저 온 경우) `processedAt=null`로 남긴다.
  - 발송 성공으로 `providerId`를 저장할 때 같은 `emailId`의 미처리 이벤트를 반영한다.
  - 30일 지난 이벤트는 지운다.
- 마이그레이션 방법은 2단계와 같다: `migrate dev` → 알려진 shadow DB 오류면 문서화된 우회(schema-to-schema diff → dev DB `migrate deploy`).

### 반송·신고 — `app/api/webhooks/resend/route.ts` (새 파일)

- **서명 검증(Svix 방식, 새 의존성 없이):**
  - `svix-id`, `svix-timestamp`, `svix-signature` 헤더를 쓴다.
  - 비밀값은 `RESEND_WEBHOOK_SECRET`(`whsec_` 뒤 base64)다.
  - HMAC-SHA256(`${id}.${timestamp}.${rawBody}`)을 계산해 `v1,` 서명 중 하나와 timingSafeEqual로 비교한다.
  - timestamp 허용 오차는 ±5분이다.
  - 실패하면 401, 비밀값이 없으면 503.
- **처리 이벤트:**
  - `email.delivered` → DELIVERED
  - `email.bounced` → BOUNCED
  - `email.complained` → COMPLAINED
  - `data.email_id`로 `providerId` 행을 찾는다.
  - 이벤트 저장이 실패하면 500을 돌려줘 Resend가 다시 보내게 한다.
  - 상태는 조건부 update로 앞으로만 간다(`WHERE status IN (…낮은 순위…)`). 이미 BOUNCED·COMPLAINED인 행은 DELIVERED로 덮지 않는다.
  - 다른 시스템 메일(인증·모집) 이벤트는 저장만 하고 30일 뒤 지워진다. 태그 `kind=inquiry_reply`가 없으면 저장하지 않는다.
- **자동 중지:** 상태를 바꾼 뒤 그 Space의 최근 30일 기록을 본다.
  - 조건: 스팸 신고 ≥ 2건, 또는 (반송 ≥ 5건이고 반송률 ≥ 5%).
  - 조건을 채우면 조건부 update로 `workdeckSendSuspendedUntil = now + 7일`로 바꾼다(`WHERE suspendedUntil IS NULL OR suspendedUntil < now`). 이렇게 하면 이미 중지된 Space는 기한이 늘지 않는다.
  - update가 1건일 때만 운영 Slack(기존 운영 알림 경로)에 Space 이름과 수치를 보낸다. 중복 전달·동시 이벤트에도 알림은 한 번만 간다.
  - 7일 뒤에는 자동으로 풀린다. 다시 조건을 채우면 다시 중지한다.
- 웹훅은 같은 svix-id가 여러 번 와도 결과가 같다(상태 전이가 멱등).

### 설정 화면 — `inquiry-settings-brand.tsx`

- 「워크덱 기본 발송」을 고르면 `replyVia='workdeck'`, `mailboxId=null`로 저장한다. Gmail 메일함을 고르면 `replyVia=null`이다.

- 「발신 메일함」 Select
  - 공통·브랜드 모두: 기존 「선택 안 함」·「공통 설정 사용」, 「워크덱 기본 발송」, Gmail 메일함 목록을 둔다. Gmail 메일함이 없으면 「워크덱 기본 발송」에 「추천」 표시를 붙인다.
  - 브랜드 설정: 기존 「공통 설정 사용」을 유지한다.
  - 「내 도메인으로 보내기 · 준비 중」을 비활성 항목으로 둔다.
- 기본 발송을 고르면 아래 안내를 표시한다.
  - 「보낸 사람: 브랜드명 <reply@reply.workdeck.work> · 고객 회신은 {회신 주소}로 갑니다」
  - 회신 주소가 없으면 경고와 함께 「회사·브랜드에서 이메일 입력」 링크를 둔다.
  - 중지 상태면 「반송이 많아 {날짜}까지 기본 발송이 멈췄습니다. Gmail을 연결하면 바로 보낼 수 있습니다」를 보여 준다.
  - 서버 env가 없으면(기능 꺼짐) 「준비 중」으로 비활성 표시한다. 브랜드 설정 GET이 `workdeckSend: { available, fromAddress, suspendedUntil, sentToday }`를 내려준다.
- 초안 패널의 발송 버튼 옆 문구:
  - 「워크덱 기본 발송 · 회신: …」
  - 회신 주소가 없으면 발송 버튼을 끄고 이유를 보여 준다.

## 변경 파일

| 파일 | 변경 |
|---|---|
| `prisma/schema.prisma` + 마이그레이션 | `InquiryReplyDelivery`, `ResendWebhookEvent`, `InquirySettings.workdeckSendSuspendedUntil`, `InquiryBrandSetting.replyVia` |
| `src/lib/email/send.ts` | `sendEmailWithId`(id·상태 코드를 돌려줌) |
| `src/lib/inquiry/workdeck-send.ts` (새) | 기본 발송 경로 |
| `src/lib/inquiry/brand-setting.ts` | `resolveReplySender` |
| `src/lib/inquiry/conversation-ops.ts`, `triage-sweep.ts`, `retention.ts` | RELEASE 차단, UNKNOWN 자동 확정, 원장·이벤트 파기 |
| `src/lib/inquiry/reply.ts`, `src/lib/agent/actions/inquiry.ts` | `via` 묶기·검증·분기 |
| `app/api/webhooks/resend/route.ts` (새), `src/lib/email/resend-webhook.ts` (새, 서명 검증 순수 함수) | 반송·신고 |
| `app/api/d/inquiry/brand-settings/route.ts` | `workdeckSend` 상태 |
| `src/components/inquiry/inquiry-settings-brand.tsx`, `inquiry-draft-panel.tsx` | 선택지·안내 |
| `middleware.ts`(필요 시) | `/api/webhooks/resend` 공개 경로 |
| 테스트 | 아래 |

## 단계

1. 서명 검증 순수 함수와 테스트(TDD). Resend 문서의 예시 서명으로 검증한다(Context7/공식 문서 확인).
2. 스키마·마이그레이션.
3. `resolveReplySender`, 승인 `via`, 실행 분기, `workdeck-send.ts`와 테스트(한도·중지·회신 주소·4xx/5xx 분류·멱등 키).
4. 웹훅 라우트와 자동 중지·Slack.
5. 설정·초안 UI.
6. lint·tsc·jest → 코드 리뷰 → develop PR → 미리보기 확인 → main 릴리스(env 없이 배포 = 기능 꺼짐).
7. **운영 작업(에디 승인 후):**
   - Resend에 `reply.workdeck.work` 도메인을 추가하고 DNS(SPF·DKIM·반송 MX)를 등록한다. 인증을 확인한다.
   - Resend 웹훅을 만든다(`https://app.workdeck.work/api/webhooks/resend`, 이벤트 3종).
   - Vercel Production env `INQUIRY_REPLY_FROM_ADDRESS`, `RESEND_WEBHOOK_SECRET`, `INQUIRY_WORKDECK_SEND_SPACES=<워크덱 Space id>`를 넣고 재배포한다.
   - 확대는 Space id를 추가하는 것으로 한다. 끄려면 목록에서 빼거나 env를 지운다.
   - 운영 「워크덱」 Space에서 공통 메일함을 기본 발송으로 바꿔 시험 답장 1통을 보낸다. 받은 메일과 Reply-To를 확인하고, 웹훅으로 DELIVERED가 기록되는지 본다. 끝나면 Gmail 설정으로 되돌린다.

## 검증

- **단위**
  - 웹훅 서명: 정상, 변조된 본문, 오래된 timestamp, 여러 서명 중 하나 일치, 비밀값 없음.
  - 발송:
    - env 없음 → 요청 전 실패
    - 회신 주소 없음 → 막힘
    - 중지 중 → 막힘
    - 200통째 → 막힘(동시 요청 2개에서 1개만 통과하는지 lock 확인)
    - 422 → FAILED, 한도에서 제외
    - 500·타임아웃 → UNKNOWN, SENDING 유지
    - 같은 메시지 두 번 → 「이미 발송 중」 요청 전 실패, 대화 잠금 없음
    - 422 뒤 설정 수정 → 같은 행 재사용으로 재발송 가능
    - UNKNOWN → sweep 재POST 성공 시 SENT·성공 기록, 23시간 초과 시 FAILED_UNKNOWN·알림, 그동안 RELEASE 거부
    - allowlist 밖 Space → 생성·실행 모두 거부
  - 승인:
    - `via` 없음 + mailbox null → 기존 오류
    - `via=workdeck` + 설정이 Gmail로 바뀜 → 검증 실패
    - 하단 연락처 표시를 끈 상태에서 대표 이메일 변경 → `replyToSha256` 불일치로 실행 거부
    - Gmail 메일함 삭제(SetNull) → `none`(기본 발송으로 바뀌지 않음)
    - (2026-12-12 재검토) 실제 동작: 공통 행의 메일함이 SetNull 이면 `none`, 브랜드 행의 메일함이 SetNull 이면 공통 행 설정으로 넘어간다(공통이 기본 발송 또는 공통 Gmail 일 수 있음).
    - Slack 승인 카드에 발송 방식·발신·회신 주소가 표시된다
  - 웹훅: 발송 응답보다 먼저 온 이벤트가 providerId 저장 때 반영된다. 같은 svix-id 중복, BOUNCED 뒤 DELIVERED 역순, 중지 조건 중복 충족 → 기한 연장·알림 한 번뿐.
  - 원문 파기 뒤에도 delivery 행이 남아 한도·반송률에 들어간다.
  - 자동 중지 임계값 경계(신고 1 vs 2, 반송 4/5, 반송률 4.9%/5%).
- **미리보기 환경:** env 없이 UI가 「준비 중」으로 보이는지 확인한다. 미리보기 env에 Resend 테스트 키(키체인 `workdeck-resend-test`)와 `onboarding@resend.dev` 계열 주소를 넣을지는 구현 때 판단한다. 실제 발송 확인은 운영 작업 단계에서 한다.

## 위험과 롤백

- **잘못 켜짐:** env가 없으면 꺼져 있다. 운영 작업 전까지 고객에게 영향이 없다.
- **평판 사고:** 전용 하위 도메인이라 인증 메일(`workdeck.work`)과 분리된다. 자동 중지와 하루 한도가 피해를 제한한다.
- **스팸 악용:** 받는 사람은 고객이 문의할 때 입력한 주소 1개뿐이다. 승인 흐름을 거치므로 임의 주소로 대량 발송할 수 없다.
  - 남는 위험: 공격자가 남의 주소로 문의를 넣으면 회사가 그 주소로 답장하게 된다. 이 위험은 Gmail 경로에도 이미 있고, 한도가 막는다.
- **롤백:**
  - env를 빼면 즉시 꺼진다.
  - 앱 revert: `via=workdeck` 대기 승인은 구버전의 strict 스키마에서 거부된다(잘못 나가지 않음).
  - 테이블·컬럼은 추가만 했으므로 남겨도 된다.

## Codex 계획 검토 반영

Codex adversarial-review(2026-12-09) — 지적 8건(high 7, medium 1), 8건 반영.

| 지적 | 반영 |
|---|---|
| env만으로 모든 Space 일괄 활성화·SetNull 전환 | `replyVia` 명시 opt-in + `INQUIRY_WORKDECK_SEND_SPACES` 단계적 허용 목록 |
| 승인 해시가 Reply-To를 보장 안 함 | `replyToSha256`·`fromAddress`를 params에 묶고 생성·실행에서 검증 |
| 발송 응답보다 빠른 웹훅 유실 | `ResendWebhookEvent` 원장 저장 후 providerId 연결 때 재조정 |
| UNKNOWN 복구·재시도 키 불일치 | 키=messageId, sweep이 같은 키·같은 본문으로 재POST해 자동 확정, 그동안 RELEASE 차단 |
| 메시지 파기가 원장을 지움 | `messageId` SetNull, 원장 90일 별도 파기 |
| FAILED 행 unique가 재발송 막음 | 확정 실패 행 조건부 재사용, 중복은 요청 전 실패로 |
| 승인 카드가 발송 경로를 표시 안 함 | Slack·웹 승인 표면에 발송 방식·발신·회신 표시 |
| 웹훅 중복 시 중지 기한 연장·중복 알림 | svix-id unique, 조건부 중지 update 1건일 때만 알림 |
