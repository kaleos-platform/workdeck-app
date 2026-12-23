# 카드 등록(토스 빌링 인증) 실패 사유 안내·로그

## 목표

- 토스 빌링 인증이 실패하면 실제 사유를 사용자에게 한국어로 안내한다.
- 실패를 서버 로그에 남긴다(지금은 실패가 서버를 거치지 않아 흔적이 없다).
- 배경: 법인 고객이 지점 사업자번호를 넣어 카드사 인증이 실패했는데, 화면엔 「카드등록취소」만 떴고 로그도 없었다.

## 현재 코드

- `src/components/billing/payment-settings-client.tsx` `handleRegisterCard`: failUrl = `/settings/payments?error=카드등록취소` 고정. 토스가 붙이는 `code`·`message` 무시.
- `src/components/billing/billing-shared.ts` `startCardRegistration`(구독 신청 창 경로, `subscribe-dialog.tsx`): failUrl = returnTo. 돌아와도 안내 없음.
- returnTo 화면(`/my-deck?subscribe=…`, `/settings/billing?subscribe=…`)은 `?error=` 를 읽지 않는다. 성공 콜백(`app/api/billing/toss/callback/route.ts`)이 이 경로에 붙이는 `error`(예: 「카드 등록에 실패했습니다」)도 지금은 버려진다 — 같이 고친다.

## 토스 문서 확인 결과 (2026-12-23 조회)

- failUrl 형식: `/fail?code={ERROR_CODE}&message={ERROR_MESSAGE}` — https://docs.tosspayments.com/guides/v2/billing/integration ("결제 인증이 실패했어요")
- SDK `requestBillingAuth` failUrl: "리다이렉트되면 URL의 쿼리 파라미터로 에러 코드와 메시지를 확인할 수 있어요" — https://docs.tosspayments.com/sdk/v2/js/payment#paymentrequestbillingauth
- failUrl로 전달되는 에러 — https://docs.tosspayments.com/sdk/v2/error-codes ("failUrl로 전달되는 에러"), 빌링 가이드 트러블슈팅:
  - `PAY_PROCESS_CANCELED` 사용자에 의해 결제가 취소되었습니다. (orderId 미전달)
  - `PAY_PROCESS_ABORTED` 결제 진행 중 승인에 실패하여 결제가 중단되었습니다.
  - `REJECT_CARD_COMPANY` 결제 승인이 거절되었습니다. ("구매자가 입력한 카드 정보에 문제가 있다면")
- 빌링키 발급 API 에러(카드사 응답 계열, failUrl 전달 여부는 문서에 명시 없음) — https://docs.tosspayments.com/reference/error-codes ("카드 자동결제 빌링키 발급 요청"):
  - `INVALID_CARD_IDENTITY` 입력하신 주민번호/사업자번호가 카드 소유주 정보와 일치하지 않습니다.
  - `INVALID_BIRTH_DAY_FORMAT` 생년월일 정보는 6자리의 yyMMdd 형식이어야 합니다. 사업자등록번호는 10자리의 숫자여야 합니다.

판단: 실사례 문구("주민번호 또는 사업자번호 오류")는 failUrl 코드로는 `REJECT_CARD_COMPANY`/`PAY_PROCESS_ABORTED` 아래 message 로 올 가능성이 높다. 그래서 코드만이 아니라 message 의 키워드(주민·사업자·생년월일)도 본다.

## 매핑 (`src/lib/billing/card-fail-message.ts`, 순수 함수 `cardFailMessage(code, message)`)

1. `PAY_PROCESS_CANCELED` 또는 SDK `USER_CANCEL` → 「카드 등록을 취소하셨습니다」
2. `INVALID_CARD_IDENTITY`·`INVALID_BIRTH_DAY_FORMAT`, 또는 message 에 `주민`·`사업자`·`생년월일` 포함 → 「카드 명의자 생년월일 6자리 또는 카드가 발급된 사업자번호 10자리를 입력해 주세요. 법인카드는 보통 본점 사업자번호로 발급됩니다(지점 번호로는 실패할 수 있음).」
3. 그 밖: 토스 message(제어문자 제거·trim·100자 제한) → 없으면 「카드 등록에 실패했습니다. 잠시 후 다시 시도해 주세요.」

화면 표시는 기존 React 텍스트 렌더(Alert·toast·`<p>`)라 HTML 로 해석되지 않는다.

## 변경 파일

1. 신규 `app/api/billing/toss/fail/route.ts` (GET)
   - `returnTo` = `sanitizeRedirectPath(returnTo) ?? SETTINGS_PAYMENTS_PATH` (오픈 리다이렉트 차단, 성공 콜백과 동일).
   - `code`·`message` 를 `console.warn('[billing] card registration failed', { spaceId, code, message })` 로 기록. 코드·메시지는 길이 제한(64/200자). 카드번호·사업자번호·이메일 같은 값은 쿼리에 없고 우리도 넣지 않는다. spaceId 는 `resolveSpaceContext()` 가 되면 넣고, 실패하면 빼고 기록(로그인 리다이렉트하지 않고 그대로 돌려보낸다 — 돌아간 화면이 알아서 로그인 처리).
   - returnTo 에 `error=<cardFailMessage 결과>` 를 붙여 302.
2. 신규 `src/lib/billing/card-fail-message.ts` + `src/lib/billing/__tests__/card-fail-message.test.ts`
3. `billing-shared.ts` `startCardRegistration`: failUrl → `${origin}/api/billing/toss/fail?returnTo=…` (successUrl 과 같은 방식). 필요하면 함수가 returnTo 기본값을 받도록 해 `payment-settings-client.tsx` 의 중복 SDK 호출을 이 함수로 대체.
4. `payment-settings-client.tsx`: `startCardRegistration(SETTINGS_PAYMENTS_PATH)` 사용. 기존 `initialError` 배너가 그대로 안내를 보인다.
5. 구독 신청 창 경로: `subscribe-dialog.tsx` 에 `initialCardError?: string | null` prop 추가 → 기존 `cardError` 표시를 재사용. 호출부 2곳(`my-deck-client.tsx`, `subscription-settings-client.tsx`)이 `?subscribe=` 처리 effect 에서 `searchParams.get('error')` 를 상태로 잡아 넘긴다(my-deck 는 effect 안에서 `replaceState` 로 쿼리를 지우므로 지우기 전에 읽는다). 모달이 다시 열리지 않는 경우(이미 구독 중 등)는 my-deck=toast, 구독 관리=배너로 보인다.

## 단계

1. 순수 함수 + 단위 테스트(TDD)
2. fail 라우트 + 라우트 테스트(오픈 리다이렉트 `//evil.com`·`https://evil.com` 거부, 로그에 쿼리 외 값 없음)
3. 클라이언트 failUrl 교체, 구독 창 안내 연결
4. `npm test`(관련), `npx tsc --noEmit`, `npm run lint`, `npm run build`

## 검증

- jest: `card-fail-message`, fail 라우트, 성공 콜백(발급 실패), `subscribe-dialog`(returnError 텍스트 표시), 기존 billing 테스트 회귀
- 로컬 dev 에서 `/api/billing/toss/fail?code=PAY_PROCESS_CANCELED&message=…&returnTo=/settings/payments` 를 직접 열어 배너 확인(실제 카드 등록은 시도하지 않음)

## 위험·롤백

- 위험: 토스가 failUrl 에 기존 쿼리(`returnTo`)를 보존하지 않을 가능성 → successUrl 이 이미 `?returnTo=` 를 쓰고 동작 중이므로 같은 방식. 보존 안 돼도 기본값(`/settings/payments`)으로 떨어질 뿐 오픈 리다이렉트는 없음.
- 롤백: PR revert. DB·스키마·환경 변수 변경 없음.

## Codex 계획 검토 반영 (adversarial-review, 지적 3건)

1. [high] 빌링키 발급 API(`issueBillingKey`) 오류는 fail 라우트를 안 거침 — **반영.** `src/lib/billing/providers/toss.ts` 가 `TossBillingError(code, tossMessage)` 를 던지고, 성공 콜백(`app/api/billing/toss/callback/route.ts`)의 catch 에서 같은 `cardFailMessage` 로 안내 + `console.warn('[billing] card registration failed', { stage: 'issue', spaceId, code, message })` 기록. 콜백 테스트에 발급 실패 케이스 추가.
2. [high] fail 라우트 쿼리는 누구나 조작 가능 → 원문 로깅이 개인정보·위조 기록 유입 — **부분 반영.** code 는 `^[A-Z0-9_]{1,64}$` 만 그대로, 아니면 `UNKNOWN`. message 는 실패 원인 진단이 이 작업의 목적이라 남기되, 6자리 이상 숫자열(하이픈·공백 포함)과 이메일을 마스킹하고 200자 제한. 로그에 `stage: 'failUrl'` 을 넣어 토스 인증 없는 리다이렉트 값임을 구분. 민감값 섞인 쿼리 테스트 추가.
3. [medium] 미분류 message 를 화면에 그대로 보이면 조작된 문구 노출 — **보류(요청 사양).** 요청이 "그 외는 토스 message 그대로"이고, `/settings/payments?error=` 는 지금도 임의 문구를 그대로 보인다(기존 동작). 대신 화면용 message 에도 같은 마스킹·100자 제한·텍스트 렌더 적용. 키워드 분류는 실사례 문구 근거로 `주민번호|사업자번호|생년월일` 로 좁힌다.

- 리다이렉트 테스트에 백슬래시·제어문자·`/..//evil.com`·기존 쿼리 보존(`?subscribe=x&space=y`) 사례 포함.

## 남은 불확실성

- 실사례가 토스 창 안에서 「주민번호 또는 사업자번호 오류」를 보인 뒤 사용자가 창을 닫아 `PAY_PROCESS_CANCELED` 로 왔을 가능성도 있다. 그 경우엔 취소 안내가 다시 보인다. 어느 코드였는지는 확인되지 않았고, 이번에 추가한 `[billing] card registration failed` 로그(stage·code·마스킹된 message)로 다음 발생 때 확인한다.
