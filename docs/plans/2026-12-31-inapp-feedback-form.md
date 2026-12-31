# 서비스 안 「의견 남기기」 전용 폼 + 로그인 회원 바로 접수

## 목표

에디가 운영에서 hello@ameaning.co.kr(의식주의)로 점검해서 나온 결정(2026-12-31)이다.

1. 사이드바 진입 이름을 「문의하기」에서 「의견 남기기」로 바꾼다.
2. 서비스 안 창은 홈페이지 잠재 고객용 폼 「워크덱 문의」와 다른 **서비스 안 전용 폼**을 쓴다.
   - 인사말과 버튼은 기능 개선·사용자 피드백·오류 제보·이용 방법·요금·결제로 둔다.
   - 홈페이지 창은 그대로 둔다.
3. 로그인 회원(서명된 identity)이 AI 답변을 못 받고 접수로 넘어가면 아무것도 묻지 않는다.
   - 이름·소속·이메일·연락처를 묻지 않는다. 요약 확인과 동의 단계도 없이 바로 접수한다.
   - 소속은 작업 공간 이름(claims.account)으로 채운다.
   - 문의 덱은 이미 계정·이메일·계정 ID·고객 UID·시작 화면을 「로그인 확인됨」으로 보여 준다. 운영 화면 캡처로 확인했고, 화면은 바꾸지 않는다.

## 현재 구조 (origin/develop 기준)

- 사이드바 `src/components/layout/sidebar.tsx:360-362, 958, 963, 991`: 「문의하기」를 누르면 `openWorkdeckInquiry()`가 열린다(`src/lib/inquiry/app-launcher.ts`).
- 폼 id `NEXT_PUBLIC_INQUIRY_FORM_ID`를 쓰는 곳은 네 군데다.
  - 마케팅 `app/(marketing)/layout.tsx:20`
  - 덱 셸 `src/components/layout/deck-shell.tsx:48`
  - 사이드바 `:362`
  - 에이전트 피드백 도구 `src/lib/agent/tools/feedback-tools.ts:54`
- identity 서명: `app/api/inquiry-identity/route.ts`가 env `WORKDECK_INQUIRY_IDENTITY_SECRET`로 서명한다. 검증은 폼별 비밀값 `loadFormIdentitySecret(form.id)`으로 한다(`src/lib/inquiry/submit.ts:237`). 지금은 env 값과 「워크덱 문의」 폼 키가 같아서 동작한다.
- 수집 단계: `chat-machine.ts`의 `baseAsks`(질문 → 이름 → 소속 → 이메일 → 연락처)에서 `identityAsks`가 이름·이메일만 뺀다. 그 뒤 `toSummary` → `consent` → `submitting` 순서로 간다.
- 서버 스키마 `consent: z.literal(true)`(`validations/inquiry.ts:101`), `consentAt` NOT NULL.

## 변경

### A. 진입 이름

- `sidebar.tsx`의 aria-label·툴팁·글자를 「의견 남기기」로 바꾼다. 관련 테스트 문구도 바꾼다.

### B. 서비스 안 폼 분리

- 새 env `NEXT_PUBLIC_APP_INQUIRY_FORM_ID`, 공통 모듈 `src/lib/inquiry/app-form.ts`:
  - `APP_INQUIRY_FORM_ID = NEXT_PUBLIC_APP_INQUIRY_FORM_ID || NEXT_PUBLIC_INQUIRY_FORM_ID` — 덱 셸·사이드바·app-launcher·에이전트 피드백 도구가 쓴다.
  - `MEMBER_INQUIRY_FORM_ID = NEXT_PUBLIC_APP_INQUIRY_FORM_ID || null` — **폴백 없음**. 바로 접수(C)는 이 값이 설정된 폼에서만 켜진다.
- 마케팅 `NEXT_PUBLIC_INQUIRY_FORM_ID` 그대로.
- identity 서명(Codex 2·5 반영): launcher 가 `POST /api/inquiry-identity { page, formUuid }` 로 위젯이 실제로 쓰는 폼 uuid 를 보낸다. 라우트는 `formUuid ∈ {APP_INQUIRY_FORM_ID, NEXT_PUBLIC_INQUIRY_FORM_ID}` 만 허용(그 외 400)하고 **그 폼의 DB 키(`loadFormIdentitySecret`)로 서명**한다. 키 없음·복호화 실패면 token null(fail closed → 일반 흐름). env `WORKDECK_INQUIRY_IDENTITY_SECRET` 는 더 이상 쓰지 않는다 — 발급·검증이 같은 폼 키라 대칭이고, 키를 env 로 옮겨 적거나 교체할 일이 없다. 기존 「워크덱 문의」 폼은 DB 키가 지금 env 값과 같아 동작 변화 없음(운영 확인: 오늘 문의 via=signed). 구버전 탭은 자기 data-form 의 키로 서명받으므로 전환·롤백 중에도 맞는다.
- `formUuid` 가 빠진 요청(배포 직후 구버전 번들)은 legacy 폼으로 간주해 기존처럼 동작.
- 에이전트 피드백 도구는 `APP_INQUIRY_FORM_ID` 로 보낸다(동의 생략과 무관 — trusted 경로 그대로).

### C. 로그인 회원 바로 접수 — 서비스 안 전용 폼에서만 (Codex 1·3·4 반영)

- 서버가 판정한다: `loadPublicInquiryForm` 결과에 `memberIntake: form.uuid === MEMBER_INQUIRY_FORM_ID` 를 넣어 클라이언트에 준다. env 미설정이면 어떤 폼도 false → **기존 폼 동작 완전 불변**.
- chat-machine(`memberIntake && identity` 일 때만):
  - 이름·소속·이메일·연락처 질문을 뺀다. 맞춤 질문은 남긴다(새 폼은 맞춤 질문 없음, 연락처 꺼짐 → 서버 필수 검사와 충돌 없음).
  - 수집 완료 판정을 공통 함수 `finishCollect(s)` 하나로 모아 `startCollect`·`advance`·`followupLoaded`(빈 결과·실패 포함) 모두 사용: memberIntake+identity 면 「바로 답변드리기 어려운 내용이에요. {account}({email}) 계정으로 접수할게요」 후 `submitting: true`, 아니면 기존 `toSummary`.
  - memberIntake 바로 접수 중 `submitFail` 은 요약으로 돌아가지 않고 오류+[다시 보내기]만. identity 무효(401/409)면 기존 identityInvalid 처리 후 일반 흐름(요약·동의)으로 떨어진다.
- buildSubmission: memberIntake+identity 면 `consent` 생략, `company = claims.account`.
- 서버 `submitInquiry`: 스키마 `consent: z.literal(true).optional()`. consent 생략은 **`form.uuid === MEMBER_INQUIRY_FORM_ID` && 이 폼 키로 검증된 identity** 일 때만 인정, 그 외(다른 폼·홈페이지·검증 실패·비로그인)는 INVALID. 이 폼의 키는 워크덱 공간 관리자와 identity 라우트만 가진다(키는 발급 화면에서 1회 표시) — 신뢰 경계 = 워크덱 운영자. `consentAt` = 접수 시각, INBOUND aiMeta `consentBasis: 'member'`.
- 개인정보처리방침 한 줄 추가(「로그인한 회원이 서비스 안에서 남긴 의견·문의는 가입 정보(이름·이메일·작업 공간)로 처리」), 시행일 문구 에디 확인.

### D. 운영 데이터 (배포 뒤, 「워크덱」 공간, 에디 승인 후)

1. 응대 설정에서 분류 「기능 개선」 「사용자 피드백」을 추가한다(기존 분류 추가 UI).
2. 폼 관리에서 새 폼 「의견 남기기」를 만든다.
   - 대화창을 켜고 인사말은 「안녕하세요, 워크덱입니다. 쓰시면서 불편한 점이나 바라는 기능을 편하게 남겨 주세요.」로 한다.
   - 버튼은 기능 개선·사용자 피드백·오류 제보·이용 방법·요금·결제 5개다.
   - 소속은 켜 두고(자동으로 채움), 연락처와 맞춤 질문은 끈다. 로그인 키를 발급한다.
3. Vercel Production env `NEXT_PUBLIC_APP_INQUIRY_FORM_ID` = 새 폼 uuid를 넣고 다시 배포한다. env 추가는 에디가 하거나 승인을 받는다.

## 범위 밖

- 홈페이지 폼 내용 변경, 문의 덱 상세 화면 변경, 비로그인 흐름 변경.

## 검증

- jest
  - chat-machine: memberIntake+identity → 연락처 질문 없음, summary·consent 없이 submitting. startCollect·advance·followupLoaded(질문 있음·빈 결과) 세 경로. memberIntake=false+identity → 기존(이름·이메일만 생략, 요약·동의 있음). 비로그인 기존. 바로 접수 실패 시 요약으로 안 감.
  - buildSubmission: memberIntake+identity → consent 없음·company=account / 그 외 consent:true.
  - submit: 전용 폼+검증 identity+consent 없음 → 통과·consentBasis 기록 / 전용 폼+identity 없음 → INVALID / **다른 폼(키 있음)+검증 identity+consent 없음 → INVALID** / env 미설정 → 모든 폼 consent 필수 / 전용 폼+검증 실패 토큰 → 기존 IDENTITY_INVALID.
  - inquiry-identity: 허용 폼 키로 서명·검증 왕복 / 허용 외 formUuid 400 / 키 없음·복호화 실패 → token null / formUuid 없음 → legacy 폼.
  - public-form: memberIntake 는 env 폼에서만 true.
  - sidebar 「의견 남기기」.
- 기존 public-inquiry-chat·chat-machine·submit 테스트 통과(바뀐 문구만 수정).
- 로컬 dev(dev DB, 임시 `INQUIRY_HMAC_KEY`·`NEXT_PUBLIC_APP_INQUIRY_FORM_ID`): QA 공간 폼에 키 발급 → 로그인 상태 사이드바 「의견 남기기」 → 질문 → 「…계정으로 접수할게요」 → 「문의가 접수됐어요」, 덱 상세 「로그인 확인됨」·소속=작업 공간. env 없을 때 기존 흐름(요약·동의) 유지도 캡처. (로컬 submissions 500 이었던 원인부터 확인 — 막히면 단위 테스트+서버 호출 로그로 대체하고 보고.)
- tsc·lint·build(`NODE_OPTIONS=--max-old-space-size=8192`).

## 위험·롤백

- env 미설정이면 서버·클라이언트 모두 기존 동작(memberIntake false, 서명 키 = 기존 폼 DB 키 = 현재 env 값과 동일).
- 전환: 새 폼 키 발급 → env `NEXT_PUBLIC_APP_INQUIRY_FORM_ID` 추가 → 재배포. 롤백: env 삭제 → 재배포(키 교체 없음). env 삭제 후 재배포하면, 그 전에 열린 탭은 identity 요청이 400 을 받는다(폼이 허용 목록에서 빠짐) → 토큰 없음 → 일반 흐름. 새로고침하면 풀린다.
- `WORKDECK_INQUIRY_IDENTITY_SECRET` 은 코드에서 안 쓰게 되지만 env 는 당장 지우지 않는다(되돌릴 때 필요할 수 있음, 안정화 뒤 정리).
- 동의 생략은 서버의 전용 폼 판정+그 폼 키 검증에 묶여 다른 폼·위조 토큰·비로그인으로는 못 쓴다.
- 커밋 revert 로 롤백, 스키마 변경 없음.

## 구현 중 결정

1. 로그인 회원도 바로 보내지 않는다. 요약·동의 대신 접수 카드(계정 표시, 사진 첨부, [접수하기])를 보인다. 위 C 의 `submitting: true` 자동 접수를 대신한다. 「문의 남기기」로 넘어온 경우 안내는 「아래 계정으로 접수할게요」.
2. 동의를 생략한 접수(전용 폼+확인된 회원)는 연속 제출('consecutive') 스팸 판정만 뺀다. IP 상한과 다른 신호는 그대로.

## Codex 적대 검토 (12-31) — 지적 5건 전부 반영

1. 모든 폼의 identity 로 동의 생략 → 전용 폼(env, 폴백 없음) 한정 + 다른 폼 거부 테스트.
2. env 폴백 서명 비대칭 → env 서명 제거, 폼 DB 키로 발급·검증 대칭, 복호화 실패 fail closed.
3. 전환 전 기존 폼 동작 변화 → memberIntake 서버 판정으로 기존 폼 불변 + 회귀 테스트.
4. 보충 질문 경로 누락 → finishCollect 공통화, followupLoaded 포함 테스트.
5. env 롤백·구버전 탭 키 엇갈림 → 위젯 폼 uuid 로 서명 결속, 롤백 = env 삭제+재배포.

## dev 실동작 확인 (12-31)

- 로컬 dev(dev DB, QA 폼에 임시 키): 사이드바 「의견 남기기」 → 질문 → 「바로 답변드리기 어려운 내용이에요. 아래 계정으로 접수할게요」 → 계정 카드 [접수하기] → 201, 「접수되었어요. 확인 후 계정 이메일로 답변드릴게요.」. DB: identityVerifiedAt 있음, aiMeta.consentBasis='member', company 저장.
- env 미설정으로 재기동: 같은 로그인 회원이 기존처럼 요약·동의 단계를 거친다(회귀 없음).
- 로컬은 `ENCRYPTION_KEY_V1` 이 없어 폼 키 발급·접수가 500 — 임시 키로 띄웠다(직전 세션 위젯 접수 500 의 원인). 임시 행·키·멤버십은 삭제.
- 첨부 칸은 dev QA 폼에 첨부가 꺼져 있어 화면 확인 못 함 — 컴포넌트 테스트(카드에 file input)로 대신.
