# 서비스 안 문의하기 → 「워크덱」 문의 덱 이전 (1단계) 설계

작성 2026-12-13 · 대상 브랜치 `feat/inquiry-in-app-identity` (origin/develop 기준)

## 의도와 이유

- 에디는 워크덱을 고객처럼 쓰면서 기능을 고도화하려 한다. devops@workdeck.work 계정의 「워크덱」 Space가 그 공간이다(hello@workdeck.work 는 어드민 계정).
- 지금 서비스 사용자 의견은 어드민 「의견」(UserFeedback)으로 받는다. 12-12에 고객 요금 문의가 2일 방치됐다. 어드민 전용 기능이라 자동 답변·답장 초안·승인 흐름이 없다.
- 이번 작업은 서비스 안 「문의하기」를 「워크덱」 Space의 문의 덱 대화창으로 바꾼다. 서비스 사용자 문의를 문의 덱이 응대한다: 응대 지식 즉시 답변, AI 답장 초안, 승인, cs@ 메일 발송.
- 이 과정에서 문의 덱에 **로그인 사용자를 둔 서비스에 문의 버튼을 넣는 고객 기능**이 생긴다. 다른 고객도 같은 기능으로 자기 서비스에 문의 버튼을 넣을 수 있다. 워크덱이 그 첫 사용자다.

## 목표

1. 문의 덱 삽입 스크립트(`public/inquiry/embed.js`)에 **열기 API**를 추가한다. 떠 있는 버튼 없이 고객 페이지의 아무 버튼으로 대화창 패널을 연다.
2. 문의 덱에 **로그인 고객 확인** 기능을 추가한다.
   - 고객 서버가 폼별 비밀키로 서명한 사용자 정보를 위젯에 넘긴다.
   - 문의 덱 서버가 서명을 검증해 확인된 이름·이메일·고객 정보를 대화에 붙인다.
3. 문의 덱에 **미답변 재알림**을 추가한다. Space별 Slack으로 보낸다.
4. 워크덱 앱 사이드바 「의견 남기기」를 「문의하기」로 바꾼다. 누르면 「워크덱」 Space 문의 대화창이 열리고, 로그인 사용자로 확인된다.
5. 에이전트 도구 `feedback_submit`이 「워크덱」 Space 문의로 접수되도록 바꾼다.
6. 서비스 안 새 의견은 문의로 받는다(전환 스위치 `NEXT_PUBLIC_APP_INQUIRY_ENABLED`). 어드민 「의견」의 남은 건 처리(상태·메모·답변 메일)와 옛 접수 API는 그대로 두고 3단계에 철거한다.
7. 개인정보처리방침의 「의견 남기기」 수집 안내를 문의 기준으로 고친다.

## 비목표 (이번에 하지 않음)

- 이미지 첨부 → 2단계 (에디 결정 12-13)
- 문의 보류 상태·내부 메모 → 2단계
- 어드민 의견 기능·테이블·cron 철거 → 3단계(남은 의견 처리 후)
- 의견 창 안에 따로 응대 지식 답변을 붙이는 방식(이전 검토의 「1단계」안) — 대화창이 이미 하므로 폐기
- 로그인 고객 단위 접수 한도 — 기존 IP·폼 한도 유지

## 하지 말아야 할 것 (이렇게 되면 실패)

- 서명 없이 클라이언트가 보낸 이름·이메일·계정을 「확인됨」으로 표시하는 것
- 서명 비밀키가 브라우저·로그·공개 API 응답에 노출되는 것. 설정 화면에서도 발급 직후 한 번만 보인다.
- 서명값을 URL(쿼리·해시)에 넣는 것 — 방문 기록·로그에 남는다
- 확인이 실패했다고 문의 접수 자체를 막는 것 — 확인 없는 일반 문의로 받는다
- 기존 홈페이지 떠 있는 버튼·삽입형 폼 동작이 바뀌는 것

## 제약

- Next.js 16 app router, Prisma 7(스키마 변경은 `migrate dev`만), Jest.
- 연락처는 기존대로 `encryptPii`로 암호화한다(`src/lib/inquiry/pii.ts`). 원문 보관 기간이 지나면 null로 바뀐다(retention.ts). 새 고객 정보 칸도 같은 파기 대상이다.
- 공개 API는 무인증·쿠키 없음 원칙을 지킨다(`app/api/inquiry-public/**`). 서명값이 유일한 신원 근거다.
- 비용: AI 호출은 기존 대화창 예산(폼 300/일, Space 500/일) 안에서만 쓴다. 저장소 추가 비용이 없다.
- 「워크덱」 Space 문의 덱은 시범(무료) 상태다. 쓰기 차단(`assertDeckWritable`)에 걸리지 않는지 배포 전에 확인한다.

## 방식 선택

| 안 | 내용 | 판단 |
|---|---|---|
| **A. 고객용 삽입 스크립트를 워크덱 앱에도 사용 (채택)** | `embed.js` 열기 API + 폼별 비밀키 서명 확인. 워크덱 앱도 고객과 같은 경로를 쓴다 | 에디 선택(12-13). 고객 기능이 늘고 워크덱이 매일 검증한다 |
| B. 앱 팝업에 대화창 컴포넌트 직접 삽입 | 같은 코드베이스라 세션으로 신원을 안다 | 가장 작지만 워크덱 전용 지름길이다. 고객 기능이 늘지 않는다 |
| C. 새 탭 문의 페이지 + URL에 서명값 | 단순하다 | 서명값이 기록에 남고 화면을 떠나야 해서 제외 |

결정 사항 (에디 12-13): 로그인 고객 확인=서버 서명 검증, 이미지 첨부=2단계, `feedback_submit`=문의로 전환.

## 설계

### 1. 삽입 스크립트 열기 API (`public/inquiry/embed.js`)

- 새 모드 `data-mode="api"`: 떠 있는 버튼 없이 패널만 쓴다. 기존 `launcher` 모드에도 같은 API를 붙인다.
- 전역 `window.WorkdeckInquiry`:
  - `open()`, `close()`, `toggle()`
  - `identify(token)`: 서명값을 보관한다. 패널이 이미 있으면 바로, 없으면 패널이 준비를 알린 뒤 전달한다.
- 패널 배치·Esc 닫기·`workdeck-inquiry:close` 수신은 launcher 코드를 함수로 떼어 함께 쓴다. `api` 모드의 데스크톱 패널은 오른쪽 아래(`bottom:20px`)에 놓는다.
- 서명값 전달 순서:
  1. 패널 iframe이 로드되면 부모에게 `workdeck-inquiry:ready`를 보낸다.
  2. 부모는 `postMessage({type:'workdeck-inquiry:identify', token}, origin)`로 보낸다. targetOrigin은 앱 오리진으로 고정한다.
  3. 패널은 `event.source === window.parent`인 메시지만 받는다.
  4. 서명값은 메모리에만 둔다. URL·localStorage에는 넣지 않는다.
- 스크립트가 비동기로 늦게 로드될 수 있다. 그래서 `window.WorkdeckInquiry`가 생기기 전 호출은 쌓아 두는 작은 큐를 둔다: `window.WorkdeckInquiry = window.WorkdeckInquiry || {q:[]}` 패턴. 문서 예시에 넣는다.

### 2. 로그인 고객 확인

**서명값 형식** — `base64url(payloadJSON) + "." + base64url(HMAC-SHA256(secret, payloadPart))`

- payload 필드:

  | 필드 | 필수 여부 | 내용 |
  |---|---|---|
  | `v` | 필수 | `1` 고정 |
  | `email` | 선택 | 이메일. 없으면 대화창이 직접 받는다 |
  | `name` | 선택 | 1~100자. 없으면 대화창이 직접 받는다 |
  | `exp` | 필수 | epoch 초. 발급 후 최대 1시간 |
  | `iat` | 필수 | epoch 초 |
  | `uid` | **필수** | 고객 서비스의 회원 고유 ID, 1~100자. 고객 확인의 기준 값 |
  | `account` | 선택 | 계정·회사 표시명, ≤100 |
  | `accountId` | 선택 | ≤100 |
  | `page` | 선택 | 문의를 시작한 경로, ≤300, 쿼리 없음 |


**고객 확인 구조 원칙 (12-13 에디 검토 반영)**

- 문의 덱이 기준으로 관리하는 값은 **서비스의 회원 고유 ID(`uid`)** 하나다. 이름·이메일·전화 같은 개인정보는 다음 우선순위로 채운다 — 편의 우선, 안 되면 직접 받기.
  1. **서명 연동**(이번 1단계): 고객 서비스 서버가 `uid`와 함께 이메일·이름을 서명해 넘기면 입력 없이 접수. 워크덱 앱, 자체 서버가 있는 서비스.
  2. **플랫폼 연동**(후속 단계, 아래): 카페24처럼 서버 코드를 못 넣는 쇼핑몰은 회원 ID만 받고, 개인정보는 워크덱 서버가 연동된 플랫폼 API로 조회.
  3. **직접 입력 + 동의**(지금도 있음): 연동이 없거나 비회원이면 이름·이메일(설정에 따라 전화·회사·추가 질문)을 고객에게 직접 받고 수집 동의를 받는다.
- 어느 경우든 **문의 처리용 개인정보 수집 동의는 접수 때 받는다.** 연동된 값을 쓸 때는 동의 문구에 「계정의 이름·이메일이 문의 처리를 위해 함께 전달됩니다」를 붙인다.
- 문의마다 `customerKeyHash`가 남아 같은 회원의 이전 문의를 묶어 볼 수 있다(응대 화면 「이 고객의 이전 문의 N건」, AI 초안 참고). 개인정보 원문은 기존처럼 대화 단위로 암호화 저장·기간 후 파기된다.
- [판단] 회원 원장 테이블(InquiryCustomer)은 만들지 않는다. 해시로 이력을 묶는 기존 패턴(`contactEmailHash`)으로 충분하고, 파기 지점이 대화 하나로 유지된다. 회원별 화면·회원 단위 삭제 요구가 생기면 그때 만든다.

**플랫폼 연동 — 카페24 (후속 단계, 이번 범위 아님)**

- 확인된 것: 워크덱에는 이미 몰별 카페24 OAuth 연결이 있고, 카페24 Admin API `GET /api/v2/admin/customersprivacy/{member_id}`로 회원 이름·휴대폰·이메일을 조회할 수 있다(카페24 개발자 문서).
- 구조: 쇼핑몰 스킨에 넣은 위젯이 로그인 회원 ID(`member_id`)를 넘긴다 → 워크덱 서버가 그 몰의 연결로 개인정보를 조회해 연락처를 채운다.
- 한계: 브라우저가 넘긴 회원 ID는 위조할 수 있다(카페24 프론트에서 서명된 회원 증명을 받을 수 있는지 미확인). 그래서 「로그인 확인됨」이 아니라 「쇼핑몰 회원 번호 · 미검증」으로 표시하고, **답장은 카페24에 등록된 회원 이메일로만** 보낸다 — 위조해도 답은 실제 회원에게 간다.
- 착수 전 확인할 것: 카페24 프론트 스크립트로 로그인 회원 ID를 얻는 방법, 개인정보 조회 권한(scope)·앱 심사 필요 여부, 서명된 회원 증명 제공 여부.

- 검증 함수 `verifyInquiryIdentity(token, secret, nowMs)`
  - 위치: 새 파일 `src/lib/inquiry/identity.ts`
  - 길이 상한(2KB), 형식, `timingSafeEqual`, `exp`(시계 오차 60초 허용), `iat`가 미래 아님, `exp - iat ≤ 3600`, zod 스키마
  - 실패 사유는 코드로만 반환하고 값은 로그에 남기지 않는다.
- 서명 함수 `signInquiryIdentity(payload, secret)`도 같은 파일에 둔다. 워크덱 앱과 테스트가 쓰고, 고객 안내 예시의 기준이 된다.

**폼 설정** — `InquiryForm`에 칸을 추가한다(migration):

- `identitySecretEnc String?`, `identitySecretIv String?`: 32바이트 랜덤. 기존 Space 비밀값과 같은 `encryptField('space-secret')`로 암호화한다(PII가 아니므로 원문 파기 대상 아님).
- `identityRequired Boolean @default(false)`
  - false면 서명값이 없어도 일반 문의로 받는다.
  - true면 서명값이 없거나 틀릴 때 대화창이 「로그인 후 문의해 주세요」를 보여 주고 서버도 거부한다.
  - 워크덱 앱 폼은 false로 시작한다. 홈페이지 버튼과 같은 폼을 쓰기 때문이다(아래 5 참고).
- 설정 화면: 폼 설정에 「로그인 고객 확인」 구역을 둔다.
  - 「키 발급」/「키 다시 발급」 버튼. 새 키는 발급 직후 한 번만 보인다. 다시 발급하면 기존 키는 바로 무효다.
  - 서버 서명 예시 코드(Node)와 `identify` 호출 예시
  - 「로그인 확인 필수」 토글
  - 권한은 폼 수정과 같다.

**접수 처리** (`submitInquiry`):

- `publicInquirySubmissionSchema`에 `identity: z.string().max(2048).optional()`을 추가한다.
- 폼에 키가 있고 서명값이 검증되면:
  - 서명값에 이메일·이름이 있으면 연락처를 **그 값으로 덮어쓰고** 클라이언트 입력은 무시한다. 없으면 고객이 직접 입력한 값을 쓴다(동의 필수).
  - `identityVerifiedAt = now`
  - `customerContextEnc/Iv`에 `{uid, account, accountId, page}` JSON을 암호화해 넣는다. `InquiryConversation`에 새 칸으로 추가하고, 원문 보관 기간이 지나면 연락처와 함께 null로 바꾼다.
  - `InquiryConversation` 새 칸(migration): `identityVerifiedAt DateTime?`, `customerContextEnc String?`, `customerContextIv String?`, `requesterSpaceId String?`(에이전트 제보 한도용 평문, §6), `customerKeyHash String?`(= HMAC(INQUIRY_HMAC_KEY, `spaceId:provider:uid`), 같은 회원의 문의 이력 연결용 — 기존 `contactEmailHash`와 같은 방식, `@@index([spaceId, customerKeyHash, createdAt])`). 원문 보관 기간이 지나거나 고객 삭제 요청이 오면 `customerContext*`와 `customerKeyHash`를 null로 바꾼다(기존 `contactEmailHash`를 지우는 것과 같은 규칙). `identityVerifiedAt`·`requesterSpaceId`는 유지한다.
- 검증 실패:
  - `identityRequired`면 `{ok:false, reason:'IDENTITY_REQUIRED'}`(401)
  - 아니면 **행을 만들지 않고 `IDENTITY_INVALID`(409)** — 대화창이 이름·이메일을 직접 받고 동의를 다시 받아 서명값 없이 접수한다(검증 안 된 연락처 저장 방지, 접수는 막지 않음). 서명값이 없으면 일반 문의. 공개 접수의 `source='agent'`는 예약 출처라 null로 저장한다. (Codex 계획 검토 반영 12-13)
- 스팸 판정·IP 한도·동의(consent)는 그대로 둔다. 로그인 고객도 문의 처리용 개인정보 수집 동의는 받는다.
- 응대 지식 답변(`answer` API)과 보충 질문(`followup`)에는 신원을 쓰지 않는다. 바꾸지 않는다.

**대화창 화면** (`public-inquiry-chat.tsx`, `chat-machine.ts`):

- 서명값에 이메일·이름이 있으면 접수 단계의 이름·이메일 입력칸 대신 「○○○(x@y) 계정으로 문의합니다」 한 줄을 보여 주고 입력칸은 숨긴다. 서명값에 없는 항목만 입력칸으로 받는다.
- 폼의 다른 필수 항목(회사·전화·추가 질문)은 그대로 받는다. 회사 칸은 서명값 `account`로 미리 채우고 고칠 수 있게 둔다.
- 만료 선제 갱신 [판단]: 접수 직전 payload `exp`가 60초 안이거나 지났으면 바로 접수하지 않는다. 부모에게 `workdeck-inquiry:identity-expired`를 보내고 새 서명값을 최대 5초 기다린다. 못 받으면 확인 없이 접수한다. required가 아닌 폼에서는 서버가 401을 주지 않으므로 이것이 유일한 갱신 경로다. 서버 응답 계약은 바꾸지 않는다.
- 화면 표시는 서명값 payload를 디코드한 값을 쓴다. 서버 검증은 접수 때 한다.
- 접수 요청에 `identity`를 함께 보낸다.
- 서버가 `IDENTITY_REQUIRED`를 주거나 서명값이 만료됐으면 부모에게 `workdeck-inquiry:identity-expired`를 보낸다. 부모(워크덱 앱)는 새 서명값을 받아 다시 `identify`한다. 그동안 대화 내용은 유지한다.
- 일반 폼(`public-inquiry-form.tsx`)도 같은 방식이다. 단 1단계 필수 범위는 대화창이다. 일반 폼 적용은 구현자 판단(같은 상태 공유가 쉬우면 함께).

**응대 화면** (`inquiry-detail.tsx`):

- 확인된 대화면 고객 이름 옆에 「로그인 확인됨」 배지를 단다.
- 계정·계정 ID·사용자 ID·시작 페이지를 한 줄로 보여 준다. 복호화는 서버에서 하고, 권한은 기존 연락처 보기와 같다.
- 목록에는 배지만 보여 준다.
- AI 답장 초안(ai-triage)에는 `account`와 `page`만 넘긴다. 사용자 ID 같은 식별자는 넘기지 않는다.

### 3. 미답변 재알림 (문의 덱)

- 새 cron `/api/cron/inquiry-pending-reminder`, 매일 00:20 UTC(09:20 KST). `withCronRun`으로 감싼다.
- 대상 Space 조건: 문의 덱 활성, 쓰기 가능, Slack 채널이 설정됨. 채널은 기존 새 문의 알림과 같은 해석 경로를 쓴다(`src/lib/inquiry/notify.ts`).
- 집계: 그 Space의 `status in (NEEDS_REPLY, DRAFT_READY)`이고 `createdAt ≤ now-24h`인 대화 수, 가장 오래된 건의 경과 일수
- 0건이면 보내지 않는다.
- 메시지: 「답장 대기 문의 N건 — 가장 오래된 건 접수 후 D일 · 문의 관리 열기」. 본문·연락처는 넣지 않는다.
- 일부 Space 전송이 실패해도 나머지는 보낸다. 실패 수를 결과에 남기고, 하나라도 실패하면 CronRun을 실패로 기록한다.
- 기존 의견 재알림 cron은 3단계 철거 때까지 그대로 둔다(남은 의견용).

### 4. 워크덱 앱 사이드바

- `src/components/layout/sidebar.tsx`의 「의견 남기기」 버튼 두 곳(접힘·펼침)을 「문의하기」로 바꾼다. `FeedbackDialog` 마운트를 제거한다.
- 대시보드 레이아웃에 `embed.js`를 `data-mode="api"`로 한 번 로드한다.
  - 폼 ID: 기존 `NEXT_PUBLIC_INQUIRY_FORM_ID`
  - 스크립트 오리진: 기존 `getAppOrigin()`
  - `data-source="app"`
- 클릭하면:
  1. 새 API `POST /api/inquiry-identity`(로그인 필요)를 부른다. 보내는 값은 현재 경로(pathname)다.
  2. 서버가 `signInquiryIdentity`로 서명값을 만든다: `{email, name, uid: userId, account: 현재 Space 이름, accountId: spaceId, page, exp: +10분}`. 비밀키는 env `WORKDECK_INQUIRY_IDENTITY_SECRET`이다. devops@가 「워크덱」 폼 설정에서 발급한 키를 Vercel에 넣는다 — 고객과 같은 절차.
  3. `WorkdeckInquiry.identify(token)` → `open()`
- `identity-expired`를 받으면 같은 API로 다시 받아 `identify`한다.
- env가 없으면(Preview·로컬) 버튼을 숨기지 않고 서명 없이 연다(일반 문의). 폼 ID env도 없으면 버튼을 숨긴다.
- 이름은 `User`의 표시 이름을 쓰고, 없으면 이메일 앞부분을 쓴다.

### 5. 홈페이지 버튼과 폼 공유

- 홈페이지 떠 있는 버튼과 앱 「문의하기」는 같은 폼(`c98e810a-…`)을 쓴다. 출처(`source`)는 `homepage`/`app`으로 구분된다.
- 그래서 `identityRequired`는 false로 둔다.
- 폼을 나누는 방법(앱 전용 폼 + 필수 확인)은 구현 뒤 운영해 보고 판단한다. 지금은 응대 지식·채팅 칩을 한 곳에서 관리하는 쪽이 낫다.

### 6. 에이전트 `feedback_submit` 전환 (`src/lib/agent/tools/feedback-tools.ts`)

- 도구 이름·입력은 유지한다(에이전트 프롬프트 호환). 저장 대상만 「워크덱」 Space 문의로 바꾼다.
- 새 서버 함수 `submitTrustedInquiry({ formUuid, name, email, body, category?, context, source:'agent' })`
  - 위치: submit.ts. 공개 경로의 스팸 토큰·IP 검사는 건너뛴다.
  - 덱 활성·쓰기 가능·본문 길이 검사는 공유한다.
  - `identityVerifiedAt = now`, `consentAt = now`, `ipHash = 'agent'`
- 연락처: 요청한 에이전트 Space의 소유자(OWNER) 이메일·이름. `context = {account: Space 이름, accountId: spaceId, page: null, uid: null}`, 에이전트 라벨은 본문 첫 줄에 「[에이전트 ○○ 제보]」로 붙인다.
- 연결 정보: `source = 'agent'`, `requesterSpaceId = spaceId`.
- 표시·응대 [판단]: `identityVerifiedAt`은 채우되 배지는 「로그인 확인됨」이 아니라 「에이전트 제보」(source로 구분). 상태는 일반 NEEDS_REPLY다. AI 초안은 만들어지지만 발송은 항상 승인이 필요해서 소유자에게 자동 메일이 가지 않는다. 답장이 필요 없으면 기존 「답장 없이 종료」(RESOLVED_NO_REPLY). 재알림 집계에도 포함한다(방치 방지).
- 한도 「Space당 24시간 10건」은 `InquiryConversation where source='agent' and requesterSpaceId=spaceId and createdAt>now-24h`로 센다(기존 advisory lock 유지).
- 폼 필수 항목 검사(`checkAnswers`)는 이 경로에서 건너뛴다. 에이전트는 폼 추가 질문에 답할 수 없다.
- 유형 매핑: BUG/FEATURE/QUESTION/OTHER → 「워크덱」 Space 문의 분류 key. 분류가 없으면 null.
- 폼 uuid는 env `NEXT_PUBLIC_INQUIRY_FORM_ID`(서버에서도 읽음). 없으면 도구가 「접수 경로가 설정되지 않았습니다」로 실패한다.
- 접수 후에는 기존처럼 `runTriageAfterSubmit`을 응답 뒤에 실행한다.

### 7. 어드민 의견 안내 (Codex 반영: 접수 차단 없음)

- `app/api/feedback`(POST)는 바꾸지 않는다 — 전환 스위치를 끄면 바로 옛 경로로 돌아가고, 열린 옛 화면도 접수된다. 410은 3단계. 에이전트 경로도 `WORKDECK_INQUIRY_SPACE_ID`가 있을 때만 문의로 가고(폼 소속 대조·불일치 거부, lock·건수·생성 한 트랜잭션), 없으면 기존 저장.
- 어드민 의견 목록·상세·답변 메일은 그대로 둔다. 목록 상단에 「새 의견은 문의 관리(워크덱 Space)로 접수됩니다」 안내를 한 줄 넣는다.

### 8. 개인정보처리방침 (`app/(marketing)/privacy/page.tsx`)

- 「의견 남기기」 수집 항목·이미지 30/90일 삭제 문장을 문의 기준으로 바꾼다.
  - 수집: 이름, 이메일, 문의 내용, 이용 중인 작업 공간 정보, 문의를 시작한 화면 주소
  - 보관: 문의 원문 보관 기간 설정(기본 12개월) 후 파기
- 기존 의견 데이터는 처리 완료 후 3단계에서 정리한다는 문장을 남긴다.
- 문구 최종안은 구현 PR에서 에디 확인을 받는다.

## 검증

- 단위:
  - `identity.ts`: 서명→검증 왕복, 변조, 만료, 미래 iat, 1시간 초과, 길이 초과, 잘못된 JSON, 다른 키
  - `submitInquiry`:
    - 확인 시 입력값 덮어쓰기와 컨텍스트 암호화 저장
    - 실패 시 일반 문의
    - required 시 거부
    - 키 없는 폼은 서명값 무시
  - 미답변 재알림:
    - 0건이면 보내지 않음
    - Space별 집계
    - 일부 실패
    - 비활성·쓰기 차단 Space 제외
  - `feedback_submit` → 문의 생성, 한도, env 없음
  - retention: 새 칸 null 처리
  - embed API: jsdom으로 open/close/identify 큐, ready 후 전달, 다른 출처 메시지 무시
- 화면(Preview): 대시보드에서 「문의하기」 → 패널 열림 → 「계정으로 문의합니다」 표시 → 질문(응대 지식 답) → 접수 → 「워크덱」 Space 문의 관리에 「로그인 확인됨」·계정·페이지 표시
- 운영:
  - devops@가 키 발급 → Vercel env → 배포 → 같은 시나리오 1건
  - Slack C0AH0UAT09M 새 문의 알림 확인
  - 다음 날 09:20 재알림 CronRun 확인
- 홈페이지 회귀: 떠 있는 버튼으로 일반 문의 접수가 그대로 되는지 확인

## 롤백

- 앱·에이전트: 전환 스위치 env(`NEXT_PUBLIC_APP_INQUIRY_ENABLED`, `WORKDECK_INQUIRY_SPACE_ID`)를 지우고 재배포하면 「의견 남기기」·기존 저장으로 돌아간다.
- 확인 기능: 폼 키를 지우면(설정 「키 삭제」) 서명값을 무시하는 일반 문의로 돌아간다.
- migration은 칸 추가만 한다(nullable·기본값). 되돌릴 때 코드만 되돌리면 된다.

## 구현자에게 맡기는 것 (내 판단으로 정한 것 표시)

- [판단] 서명 형식은 JWT 라이브러리 대신 자체 HMAC 2조각으로 정했다. 의존성 추가가 없고 검증 규칙을 좁게 고정할 수 있다. 고객 예시 코드도 짧다.
- [판단] 앱 서명값 유효 기간 10분, 최대 허용 1시간
- [판단] 재알림 시각 09:20(의견 재알림 09:15와 겹치지 않게)
- [판단] 폼 비밀키는 `encryptField('space-secret')`(Gmail 클라이언트 비밀값과 같은 키·교체 절차, PII 아님·파기 대상 아님), 고객 정보는 `encryptPii`.
- [판단] 에이전트 제보 한도용 평문 칸 `requesterSpaceId` 추가, 배지 「에이전트 제보」, 상태는 일반 응대 흐름.
- [판단] 서명 만료는 대화창이 접수 직전 선제 갱신(서버 응답 계약 무변경).
- [판단] 로그인 고객도 회사·전화·추가 질문 필수 항목은 입력(회사는 account로 미리 채움), 에이전트 경로는 검사 생략.
- 패널 데스크톱 위치·크기 세부, 설정 화면 구역 배치(기존 폼 설정 탭 구조 안에서)
- 일반 폼 확인 표시를 1단계에 넣을지
