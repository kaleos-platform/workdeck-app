# 2단계 — 문의 답장 메일 틀 (HTML + 텍스트)

- 결정 기록: `docs/superpowers/specs/2026-12-09-inquiry-reply-mail-design.md` (결정 2·4·5·6·8·9)
- 1단계(회사·브랜드 설정)는 main+prod #1844 `d4d0a458`. 발신자 정보는 `getSenderIdentity(spaceId, brandId)` (`src/lib/company/profile.ts`)를 쓴다.
- 이번 범위는 **문의 답장만**이다. 모집 관리 메일·Resend 기본 발송(3단계)은 제외한다.

## 목표

1. 답장을 `multipart/alternative`(text/plain + text/html)로 보낸다. HTML은 워크덱 공용 카드 레이아웃을 쓰고, 로고·강조색·서명·하단 정보를 채운다.
2. 서명은 **지금처럼 초안 본문에 서버가 붙인다**(AI는 쓰지 않음, 이미 그렇다). 메일 틀은 본문을 그대로 그리고, 머리(로고·색)와 하단 정보만 더한다.
   - Codex 검토 반영: 발송 시점에 서명을 붙이면 승인 해시·발송 기록·롤백·기존 초안 중복이 모두 깨진다. 본문에 두면 승인자가 본 그대로 나가고, 기록에 남고, revert해도 안전하다. 결정 5의 효과(모든 답장에 서명 자동)는 같다.
3. 「응대 설정 → 브랜드별 응대」에 「답장 메일」 구역을 둔다: 서명, 하단 안내 문구, 하단 정보 선택, Gmail 서명 불러오기, 실시간 미리보기.
4. 초안 화면에 「이 모양으로 발송」 미리보기를 둔다.

## 현재 코드 (2026-12-09 확인)

- `src/lib/inquiry/gmail-send.ts`
  - `buildGmailRaw`는 `text/plain` 단일 파트이고, base64 본문이다.
  - `sendInquiryReply`가 웹 발송·에이전트 승인(`src/lib/agent/actions/inquiry.ts`)·Slack 승인의 공통 경로다.
  - From 이름과 제목 머리는 `brand.name || space.name`이다.
- `src/lib/inquiry/ai-triage.ts:371`: 서버가 AI 초안 뒤에 `signatureMd`를 붙여 `bodyText`로 저장한다. 프롬프트는 이미 "draftReply 에 서명 쓰지 않음"이다.
- `src/components/inquiry/inquiry-draft-panel.tsx:216`: 「템플릿 넣기」가 템플릿과 서명을 본문에 넣는다.
- `InquiryBrandSetting`: `signatureMd`. 설정 조회는 행 단위로 고른다(브랜드 행 → 공통 행). `mailboxId`만 칸 단위로 대체한다(`resolveReplyMailboxId`).
- 승인 요청은 `bodySha256(msg.bodyText)`로 본문을 묶는다(`src/lib/inquiry/reply.ts:63`).
- `src/lib/email/layout.ts`: `renderEmail`, `emailBlocks`, `escapeHtml`. `server-only`가 아니어서 클라이언트에서도 import할 수 있다.
- Gmail OAuth 범위에 `gmail.settings.basic`이 이미 있다. `checkSendAsAddress`가 sendAs 목록을 읽는 선례다.

## 설계

### 데이터 (마이그레이션 1개, 컬럼 추가만)

`InquiryBrandSetting`에 다음 두 칸을 추가한다.

- `mailFooterNote String @default("") @db.Text` — 하단 안내 문구(최대 500자).
- `mailFooterShow Json?` — `{ logo: boolean, contact: boolean, links: boolean }`.
  - `null`이면 상위 값을 쓴다(브랜드 → 공통 → 기본값 모두 true).

칸 단위 대체 규칙은 `mailboxId`와 같다.

- `signatureMd`, `mailFooterNote`: 브랜드 행이 비어 있으면 공통 행 값을 쓴다.
- `mailFooterShow`: 브랜드 행이 `null`이면 공통 값을 쓰고, 그것도 없으면 기본값을 쓴다.

⚠ 의미 변화가 하나 있다. 지금은 브랜드 행이 있으면 브랜드 서명이 비어 있어도 서명 없이 나간다. 앞으로는 공통 서명을 쓴다(결정 5).

마이그레이션: 먼저 `npx prisma migrate dev --name inquiry_reply_mail_footer`를 시도한다. shadow DB의 `storage.buckets` 오류(P3006, 저장소 알려진 문제)로 실패하면 1단계와 같은 문서화된 우회(이전 schema와 schema-to-schema `migrate diff`로 SQL 생성 → `migrate deploy`로 dev DB 적용 → `migrate status` 확인)를 쓴다. 손으로 SQL을 쓰지 않는다.

### 순수 렌더러 — `src/lib/inquiry/reply-mail.ts` (새 파일, prisma·server-only 없음)

```ts
type ReplyMailInput = {
  identity: SenderIdentity & { links: { label: string; url: string }[] } // 홈페이지·블로그·인스타·유튜브
  body: string            // 초안 bodyText(서명 포함)
  footerNote: string
  show: { logo: boolean; contact: boolean; links: boolean }
}
renderReplyMail(input) → { html: string; text: string; preheader: string }
```

- **본문 → HTML:** 빈 줄로 문단을 나누고, 줄바꿈은 `<br>`로 바꾼다.
  - URL(`https?://`), 이메일, 전화번호(한국 형식 `0\d{1,2}-?\d{3,4}-?\d{4}`)를 자동 링크한다.
  - 원문을 토큰으로 나눈 뒤 **조각마다 escape**한다(escape 뒤 정규식으로 링크를 거는 방식은 쓰지 않는다).
  - `href`는 `https?:`, `mailto:`, `tel:`만 허용한다.
- **헤더:** `show.logo`이고 `logoUrl`이 있으면 `<img alt=이름 height=32>`를 쓰고, 아니면 이름 텍스트를 쓴다(기존 `spaceHeader`).
  - 강조색은 헤더 아래 2px 선과 본문 링크 색에 쓴다. `#RRGGBB`가 아니면 기본 파랑을 쓴다.
- **하단(카드 밖):**
  - `footerNote` 줄.
  - `show.contact`: 이름 · 주소 · 전화 · 이메일 · 사업자번호(있는 것만).
  - `show.links`: 링크 목록.
- **텍스트 파트:** 본문 + `\n\n` + 하단 줄들(평문). 본문은 bodyText 그대로라 HTML 없이도 서명까지 온전하다.
- `layout.ts`는 아래만 바꾼다.
  - `renderEmail`의 header에 `{ kind: 'brand'; name; logoUrl?; accent? }`를 추가한다.
  - `footer` 대신 쓸 HTML 조각 인자 `footerHtml?`를 추가한다. 링크가 필요해서이고, 조각은 렌더러가 escape를 마친 상태로 넘긴다.
  - 기존 호출부는 바뀌지 않는다.

### 설정 조회 — `src/lib/inquiry/brand-setting.ts`

`loadReplyMailSettings(spaceId, brandId)`를 추가한다.

- 위 대체 규칙을 적용해 `{ footerNote, show }`를 돌려준다. 서명은 기존처럼 초안 생성 때 쓰이며, 칸 단위 대체(브랜드 빈칸 → 공통)는 `ai-triage.ts`·대화 GET의 서명 조회에도 같이 적용한다.
- 링크 목록은 `companyProfile`의 blog/instagram/youtube와 `identity.homepageUrl`로 만든다.
- 함께 쓰는 헬퍼 `loadReplyMailContext(spaceId, brandId)`는 `getSenderIdentity`와 위 조회를 합쳐 `ReplyMailInput`(body 제외)을 만든다.

### 발송 — `gmail-send.ts`

- `buildGmailRaw`에 `html?: string`을 추가한다.
  - 있으면 `multipart/alternative; boundary=<랜덤>`로 보낸다(text 파트를 먼저, html 파트를 나중에, 둘 다 base64).
  - 없으면 지금처럼 보낸다.
- **승인 묶음(Codex 반영):** `createReplyPendingAction`(`reply.ts`)이 `loadReplyMailContext`로 만든 컨텍스트(identity·하단 설정·링크, 본문 제외)의 정규화 JSON 해시를 `params.mailSha256`으로 묶는다(`mailboxId` 선례).
  - 실행 검증(`src/lib/agent/actions/inquiry.ts` validate)은 **생성·실행 둘 다** 컨텍스트를 다시 만들어 해시를 비교한다. 다르면 「메일 머리·하단 설정이 승인 요청 이후 바뀌었습니다」로 막는다 → 다시 승인 요청.
  - 검증을 통과한 그 컨텍스트 객체를 `sendInquiryReply({ ..., mail })`로 넘긴다(다시 읽지 않음 = 검증·발송 사이 경합 없음).
  - `mailSha256`이 없는 기존 대기 승인은 **지금처럼 텍스트만** 보낸다(전환 구간 안전).
- `sendInquiryReply`
  - `mail`이 있으면 `renderReplyMail`로 html·text를 만들고, 없으면 `bodyText` 단일 파트(현재 동작).
  - 렌더링은 트랜잭션·락 **밖**에서 먼저 한다. 실패하면 요청 전 실패로 중단한다(오류 기록, 사용자에게 재시도 안내). 순수 함수이고 테스트로 막는다.
  - From 이름·제목 머리는 `mail.identity.name`(브랜드 → 회사명 → 작업 공간), `mail`이 없으면 지금 규칙.
  - **발송 기록:** 성공 처리에서 메시지 `aiMeta.sentMail = { v: 1, identity, footerNote, show, links }`(본문은 bodyText에 이미 있음)를 남긴다. 그때의 html은 이 스냅샷+bodyText로 다시 그릴 수 있다. 보관 파기(`retention.ts`)가 bodyText를 지울 때 `sentMail`도 함께 지우는지 확인한다(고객 PII 없음 — 회사 정보만).

### 초안 생성 — 바꾸지 않음

- `ai-triage.ts`의 서버 서명 첨부와 「템플릿 넣기」의 서명 포함은 **그대로 둔다**.
- 초안 입력칸 아래에 「로고·하단 정보는 보낼 때 자동으로 붙습니다」를 표시한다.

### Gmail 서명 불러오기 — `POST /api/d/inquiry/brand-settings/import-signature`

- 입력: `{ mailboxId }`. 같은 Space의 ACTIVE 메일함이어야 한다.
- 권한: 기존 brand-settings PUT과 같은 가드를 쓴다(덱 쓰기 + Origin).
- 메일함 토큰으로 sendAs 목록을 읽고, `sendAsAddress ?? emailAddress`와 같은 항목의 `signature`(HTML)를 가져온다.
  - 토큰 갱신·sendAs 조회는 `checkSendAsAddress`와 공통 함수로 뽑는다(`fetchSendAsList`).
- HTML → 텍스트 변환은 순수 함수로 한다(`htmlSignatureToText`).
  - `<br>`·`</p>`·`</div>`는 줄바꿈으로 바꾼다.
  - 태그를 제거하고 엔티티를 디코드한다.
  - `<a href>`는 링크 텍스트와 URL이 다를 때만 `텍스트 (URL)`로 남긴다.
  - 1000자로 자른다.
- 응답 `{ text }`. 저장하지 않는다. 화면이 서명 칸에 채우고, 사용자가 「저장」을 눌러야 반영된다(동기화 없음, 결정 5).
- 오류: 다시 연결 필요 / 서명 없음 / 조회 실패를 각각 안내한다.

### 설정 화면 — `inquiry-settings-brand.tsx`

- 기존 서명 칸을 새 「답장 메일」 구역으로 옮긴다. 구역 항목:
  - 서명(+ 「Gmail 서명 불러오기」 버튼 — 유효한 발신 메일함이 있을 때만 켠다)
  - 하단 안내 문구(Textarea, 500자)
  - 하단에 보일 정보: 체크박스 3개 — 로고 / 주소·연락처 / 홈페이지·SNS
  - 미리보기
- 미리보기는 `<iframe sandbox srcDoc>`로 그리고, 클라이언트에서 `renderReplyMail`을 바로 실행한다(입력할 때마다 갱신).
  - 표본 본문 「안녕하세요. 문의 주셔서 감사합니다. …」을 쓴다.
  - identity·링크는 brand-settings GET 응답에 `mailPreview: { identity, links, inherited: { signature, footerNote, show } }`로 추가한다.
  - 브랜드 칸이 비면 상속값으로 그리고, 「공통 설정 사용 중」 표시를 둔다.
- 「회사·브랜드에서 로고·색 바꾸기」 링크를 둔다(`SETTINGS_COMPANY_PATH`).
- 데스크톱은 폼과 미리보기를 2열로 두고 미리보기를 sticky로 한다. 모바일은 미리보기를 아래에 접어 둔다.
- 저장 API(`app/api/d/inquiry/brand-settings/route.ts`)와 `updateBrandSettingSchema`에 `mailFooterNote`(max 500)와 `mailFooterShow`(strict object 또는 null)를 추가한다.

### 초안 화면 — 「이 모양으로 발송」

- 초안 패널에 「메일 미리보기」 버튼을 두고, 누르면 Dialog 안의 iframe으로 보여 준다.
- 현재 편집 중인 본문을 그린다.
- 컨텍스트: 대화 GET(`app/api/d/inquiry/conversations/[id]/route.ts`)이 이미 `replyTemplate`을 내려준다. 같은 자리에 `mailPreview`(identity, links, resolved settings)를 추가한다.

## 변경 파일

| 파일 | 변경 |
|---|---|
| `prisma/schema.prisma` + `prisma/migrations/2026120910xxxx_inquiry_reply_mail_footer/` | 컬럼 2개 |
| `src/lib/email/layout.ts` | brand 헤더, `footerHtml` |
| `src/lib/inquiry/reply-mail.ts` (새) | 렌더러·자동 링크·서명 HTML→텍스트·컨텍스트 해시 |
| `src/lib/inquiry/__tests__/reply-mail.test.ts` (새) | 아래 검증 |
| `src/lib/inquiry/brand-setting.ts` | `loadReplyMailSettings`, `loadReplyMailContext` |
| `src/lib/inquiry/gmail-send.ts` | multipart, From 이름, `fetchSendAsList` 추출 |
| `src/lib/inquiry/reply.ts`, `src/lib/agent/actions/inquiry.ts` | `mailSha256` 묶기·검증, 컨텍스트 전달 |
| `src/lib/inquiry/ai-triage.ts`, 대화 GET | 서명 칸 단위 대체만 |
| `app/api/d/inquiry/brand-settings/route.ts`, `.../import-signature/route.ts` (새) | 저장 칸, 미리보기 데이터, 서명 불러오기 |
| `app/api/d/inquiry/conversations/[id]/route.ts` | `mailPreview` |
| `src/lib/validations/inquiry.ts` | 스키마 |
| `src/components/inquiry/inquiry-settings-brand.tsx`, `reply-mail-preview.tsx` (새) | 「답장 메일」 구역, 미리보기 |
| `src/components/inquiry/inquiry-draft-panel.tsx` | 템플릿에서 서명 제거, 미리보기 Dialog |

## 단계

1. **렌더러와 테스트(TDD)** — `reply-mail.ts`, `layout.ts`. 표본 HTML을 PNG로 만들어 메일 모양을 에디에게 먼저 보인다. 데스크톱·모바일 폭, 로고 있음·없음.
2. 스키마·마이그레이션, 설정 조회, 저장 API.
3. 발송 multipart와 From 이름. `buildGmailRaw` 테스트를 확장한다.
4. 승인 묶음(`mailSha256`)·실행 검증·발송 기록(`sentMail`).
5. Gmail 서명 불러오기 API.
6. 설정 화면 「답장 메일」 구역과 초안 미리보기 UI.
7. lint, tsc, jest, build → 코드 리뷰 → develop PR → 미리보기 확인 → main 릴리스.

## 검증

- **단위 테스트(jest)**
  - escape: 본문의 `<script>`·`"`·`'`가 그대로 문자로 보인다. `javascript:` URL은 링크가 되지 않는다.
  - 자동 링크: URL 끝의 마침표·괄호는 링크에서 뺀다. 이메일·전화를 인식한다. 한 줄에 여러 개가 있어도 처리한다.
  - 대체 규칙: 브랜드 비어 있음 → 공통, `show` null → 공통 → 기본.
  - 승인: 설정 변경 뒤 실행 → 거부. `mailSha256` 없는 기존 승인 → 텍스트 단일 파트. 해시는 키 순서에 무관.
  - MIME: 경계 문자열로 직접 나눠(`mailparser` 미설치, 새 의존성 안 넣음) 두 파트를 다시 읽어 원문과 같은지 본다. From 이름·제목의 CR/LF 제거 유지.
  - 렌더러 HTML: 속성값(`href`, `src`, `alt`)의 `"` escape, `logoUrl`이 https가 아니면 이미지 생략, 강조색 형식 검사.
  - 클라이언트 번들: `reply-mail.ts`가 prisma·server-only를 import하지 않는다(build로 확인).
  - `buildGmailRaw` multipart: 경계 문자열, 두 파트의 Content-Type, base64 디코드 결과, html 생략 시 기존 형식 유지.
  - `htmlSignatureToText`: br/div/p 줄바꿈, 엔티티, 링크 처리.
- **미리보기 환경(dev DB, 공용 QA 계정)** — Aside(u1)로 조작하고, 캡처는 Claude가 판정한다.
  - 응대 설정에서 서명·하단 문구를 저장하면 미리보기에 반영된다. 새로고침해도 유지된다.
  - 초안 미리보기 Dialog가 열린다.
  - 실발송 1건(QA Space에 연결된 메일함이 있을 때). 받은 메일을 Gmail 웹·아이폰 메일 앱(미러링, Codex)에서 확인한다.
    - 메일함이 없으면 운영 「워크덱」 Space에서 에디 승인 후 시험 답장 1건을 보낸다(1단계 때 방식).
- 메일 클라이언트 확인 범위: Gmail 웹, 아이폰 메일. Outlook은 레이아웃이 기존 공용 틀과 같아서 생략한다.

## 위험과 롤백

- **렌더링 버그:** 요청 전 실패로 막힌다(잘못된 메일이 나가지 않음). 고치기 전까지 급하면 revert.
- **승인 뒤 머리·하단 설정 변경:** 실행 검증이 막고 재승인을 요구한다.
- **롤백:** 앱 revert 한 번. 초안 bodyText 형식은 바뀌지 않으므로(서명 포함 그대로) 구버전이 그대로 보낸다. params 스키마가 `.strict()`(`src/lib/agent/actions/inquiry.ts:32`)라 새 버전이 만든 대기 승인은 구버전에서 실행이 거부된다(발송 안 됨, 오류 안내) → 다시 승인 요청하면 된다. 잘못된 메일이 나가는 경로는 없다. 컬럼은 추가만이라 DB는 그대로 둔다.
- **배포 중 구·신버전 공존:** 구버전이 만든 승인 = `mailSha256` 없음 → 신버전은 텍스트로 보냄. 신버전이 만든 승인을 구버전이 실행 = strict 거부(재승인). 둘 다 잘못 나가지 않는다.
- **로고 이미지 차단 메일함:** `alt`에 이름이 보인다.

## Codex 계획 검토 반영

Codex adversarial-review(2026-12-09) — 지적 6건, 6건 반영.

| 지적 | 반영 |
|---|---|
| high 승인 뒤 바뀐 서명·링크가 검토 없이 발송 | 서명은 본문에 남겨 bodySha256에 포함, 머리·하단은 `mailSha256`으로 묶고 실행 때 재검증 |
| high 발송한 서명·하단이 기록에 안 남음 | 서명은 bodyText에 있음, 머리·하단은 `aiMeta.sentMail` 스냅샷 |
| high revert 시 새 초안 서명 누락 | 초안 형식 불변(서명 포함 유지)으로 해소 |
| medium 기존 초안 서명 중복 제거 불완전 | 발송 시 서명 첨부 자체를 없애 중복 제거 불필요 |
| medium 렌더 실패 시 평문 대체가 서명 누락 | 본문에 서명이 있고, 렌더 실패는 요청 전 실패로 중단 |
| medium migrate diff가 저장소 규칙과 충돌 | migrate dev 먼저, 알려진 shadow 오류일 때만 문서화된 우회 |
