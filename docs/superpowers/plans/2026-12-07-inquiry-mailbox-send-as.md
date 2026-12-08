# 문의 답장 발신 주소(별칭) — 메일함별 send-as

- 작성: 2026-12-07 · 브랜치 `feat/inquiry-mailbox-send-as` (origin/develop `a9839718`)
- 배경: 「워크덱」 Space 답장 주소 cs@workdeck.work 는 별칭(로그인 불가). 현재 `gmail-send.ts` 는 From 을 연결 계정 주소(`mailbox.emailAddress`)로 고정 → 고객에게 원 계정 주소가 보인다. 에디 결정(12-07): 발신 주소 기능 추가(A안).

## 목표

메일함마다 「발신 주소」를 선택적으로 저장하고, 답장 From 을 그 주소로 보낸다. 비우면 지금처럼 연결 계정 주소.

## 전제 (Gmail 동작)

- Gmail API `users.messages.send` 는 From 이 그 계정의 **인증된 send-as 별칭**이면 그대로 보내고, 아니면 계정 기본 주소로 바꿔 보낸다(발송 자체는 성공). Workspace 도메인 별칭은 관리자가 추가하면 send-as 에 자동 등록된다.
- 현재 권한은 `gmail.send` 뿐이라 send-as 목록을 읽을 수 없다. **새 권한은 추가하지 않는다**(기존 연결 재인증 강제 방지). 대신 화면에 조건을 안내하고, 운영 확인은 시험 발송 수신 헤더로 한다.

## 변경

1. Prisma `InquiryMailbox.sendAsAddress String?` + `migrate dev --name inquiry_mailbox_send_as` (nullable, 기본 null → 기존 동작 불변).
2. `PATCH /api/d/inquiry/mailboxes/[id]` body `{ sendAsAddress: string | null }` — ADMIN, `write: true` 덱 컨텍스트(기존 DELETE 와 같은 가드), zod 이메일·길이 254·trim·소문자, 빈 문자열=null. `spaceId` 범위 `updateMany` 로 타 Space 차단. 연결 계정 주소와 같으면 null 저장.
3. `GET /api/d/inquiry/mailboxes` select 에 `sendAsAddress` 추가.
4. `gmail-send.ts` 발송 select 에 `sendAsAddress`, `buildGmailRaw({ fromAddress: mailbox.sendAsAddress ?? mailbox.emailAddress })`. 기존 `isSingleAddress` 헤더 주입 검사 그대로 통과해야 함.
5. 표시: 메일함 이름을 쓰는 곳은 발신 주소 우선 — `inquiry-mailbox-card.tsx`(카드에 「발신 주소」 입력·저장, 안내: "연결한 Google 계정의 Gmail 「다른 주소에서 메일 보내기」에 등록된 주소만 쓸 수 있습니다. 등록되지 않은 주소면 연결 계정 주소로 보내집니다."), 브랜드 응대 메일함 선택(`inquiry-settings-brand.tsx`), 답장 초안 패널(`inquiry-draft-panel.tsx` via `conversations/[id]` route select) — `cs@… (devops@… 계정)` 형식.
6. 테스트: PATCH 권한·검증·타 Space 404·같은 주소→null, GET 포함, `buildGmailRaw`/발송 경로에서 From 이 sendAs 우선, null 이면 기존과 동일.

## 범위 밖

- send-as 자동 확인(`gmail.settings.basic` 권한) — 고객 요청 생기면.
- Reply-To 헤더 — 고객 답장은 From 별칭으로 돌아오므로 불필요.

## 검증·배포

jest(inquiry)·tsc·lint → 코드 리뷰 → develop → main(운영 migration 자동). 운영: 에디가 workdeck.work 새 OAuth 클라이언트 저장·devops@ 연결 → 발신 주소 cs@ 저장 → 내부 시험 문의에 답장 발송 → 받은 메일 From=cs@ 확인.

## 위험·롤백

- 등록 안 된 별칭 입력 시 조용히 원 주소로 발송(Gmail 동작) → 안내 문구 + 시험 발송으로 대응.
- 롤백: 컬럼 nullable·추가만 → 코드 revert 로 원 동작. 컬럼은 남겨도 무해.

## Codex 계획 검토 (2026-12-07) — 지적 5건: 반영 4, 보류 1 (아래가 본문보다 우선)

1. [high] 미검증 별칭 표시 → **저장 시 Gmail send-as 목록으로 검증.** 연결 요청 권한에 `https://www.googleapis.com/auth/gmail.settings.basic` 추가(신규·재연결부터). PATCH 는 메일함 토큰으로 `users.settings.sendAs.list` 를 호출해 해당 주소가 있고 `verificationStatus` 가 `accepted`(또는 기본 주소)일 때만 저장. 권한 부족(403)이면 "발신 주소를 쓰려면 Gmail을 다시 연결해 주세요", 목록에 없으면 "Gmail 「다른 주소에서 메일 보내기」에 등록·인증된 주소만 쓸 수 있습니다". 권한 결과는 저장하지 않는다(시도로 판단). 기존 연결(AML hello@)은 별칭을 안 쓰면 영향 없음. 발송 시점 재검증은 하지 않는다(나중에 별칭 삭제 시 Gmail 동작에 맡김 — 범위 밖 기록). 고객용 안내: Google Cloud 동의 화면 범위에 settings.basic 추가.
2. [high] 발송 중 변경 경쟁 → PATCH 는 DELETE 와 같은 `mailboxLockKey` exclusive advisory lock + 같은 timeout 으로 트랜잭션 안에서 갱신. 외부 sendAs 확인은 락 밖(먼저), 락 안에서는 행 존재·spaceId 재확인 후 update.
3. [high] 승인~발송 사이 변경 → **보류.** 변경은 ADMIN 만, 두 주소 모두 같은 회사 주소라 고객 피해가 작고, 승인 payload 버전 고정은 reply·승인·발송 3곳 변경이 필요하다. 문제 생기면 payload 에 fromAddress 고정 추가.
4. [medium] 재연결 보존 → `gmail-oauth.ts` upsert update 에 sendAsAddress 를 넣지 않는다고 명시 + 재연결 후 값 유지 테스트.
5. [medium] 롤백 → revert 시 즉시 연결 계정 주소로 발송됨을 운영자(에디)에게 알리고 시험 발송으로 From 확인. 재배포 시 별칭은 저장된 값 그대로 쓰이므로 재배포 전 Gmail send-as 재확인. migration 파일은 같은 커밋.

## 인계 재개 검토 (2026-12-08)

- 발신 주소 변경은 Gmail 클라이언트 저장과 같은 Origin 일치·ADMIN·AAL2 가드를 적용한다. 화면은 `fetchWithMfa` 및 `redirectIfMfaRequired`를 사용한다.
- Origin 누락/불일치·MFA 만료 요청이 200으로 통과하던 회귀를 먼저 재현한 뒤 수정했다. 거부 시 Gmail 확인과 DB 갱신을 모두 호출하지 않는지 검증했다.
- 문의 관리 43 suites/572 tests, typecheck 통과. 전체 lint 오류 0·경고 73. production build 통과(exit 0). 변경 파일 lint는 오류 0·기존 `_omit` 경고 1.
- 독립 읽기 전용 검토: 배포 전 필수 수정 finding 없음. 저장 후 별칭 삭제·승인 이후 별칭 변경에 대한 한계는 앞선 계획대로 유지한다.
- Gmail send-as 목록의 `gmail.settings.basic` 권한은 Google 공식 문서와 대조했다: https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.sendAs/list
- 기존 migration SQL과 Prisma 생성물은 인계받은 상태다. 이번 재개에서 `migrate dev` 생성 경로와 dev DB 적용 여부를 확인하지 않았다. 적용 완료로 보고하지 않는다.
- DB migration·배포·운영 설정 저장·실제 Gmail 재연결/메일 발송은 이번 재개에서 실행하지 않았다. credentials 파일은 열거나 변경하지 않았다.
- 운영 확인 순서: dev migration 확인 → 미리보기 메일함 화면 desktop/mobile QA → 운영 릴리스 → 운영자 Gmail 재연결 → 인증된 별칭 저장 → 명시 승인된 내부 시험 발송의 수신 From 확인.
