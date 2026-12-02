# 도입 신청 가입 링크로 바로 가입 (이메일 인증 생략)

- 날짜: 2026-12-02 · 브랜치 `feat/lead-link-verified-signup`(origin/develop `5ba53878` 기준)
- 화면 시안(에디 승인 12-02): `docs/design/plans/lead-verified-signup/` (`lvs-flow.png`·`lvs-signup.png`·`lvs-first-screen.png`)
- 선행 조건 충족: 공개 신청 API 응답에서 `signupUrl` 제거(main #1774 `6c95ad9e`, 응답 5곳 모두 `{ ok: true }`, 운영 확인)

## 목표

메일함에서 받은 가입 링크로 들어온 사람은 이메일 소유가 확인된 것으로 본다.

- 지금(9단계): 신청 → 메일 링크 → 이름·비밀번호 → 인증 메일 → 인증 링크 → 확인 버튼 → 로그인 → 작업 공간 설정 → 내 워크덱
- 바꾼 뒤(5단계): 신청 → 메일 링크 → 이름·비밀번호(또는 Google) → 작업 공간 만들기(신청 회사명 미리 채움) → 내 워크덱(공개 업무 리드면 구독·체험 창)

에디 결정(12-02): 작업 공간은 자동 생성하지 않는다(만들기 단계 유지, 회사명 기본값). 만료 링크는 「새 링크 메일로 받기」. 유효기간 없는 기존 링크는 기존 인증 메일 흐름 유지. 작업 공간 이름 변경 설정은 범위 밖.

## 설계

### 1. 토큰 v2 (유효기간 + 이메일 결합)

- 형식: `v1 = <leadId>.<sig43>`(기존), `v2 = <leadId>.<iat>.<sig43>`. `iat` = 발급일(KST 자정)의 Unix 초(10진수 10자리 고정 정규식 `\d{10}`). 만료 = `iat + 14일`. 같은 날 발급분은 토큰이 같아 Resend 멱등 키(주소+날짜)의 재시도 본문이 바뀌지 않는다(Codex 5).
- 서명: `HMAC-SHA256(HKDF(ENCRYPTION_KEY_V1, info='workdeck:lead-signup:v2'), "<leadId>.<exp>.<정규화 이메일>")`. v1 과 HKDF info 를 달리해 v1 서명을 v2 로 재사용할 수 없게 한다. 정규화 이메일 = `lead.email.trim().toLowerCase()`, **검증 때 DB의 현재 리드 이메일로 다시 계산**한다(이메일이 바뀌면 이전 토큰 무효. 현재 리드 이메일 수정 API는 없음 — PATCH 는 status·memo 만).
- 유효기간: 발급일 기준 14일. `leadSignupUrl()` 은 이제 항상 v2 를 발급한다(공개 신청 접수 메일, 어드민·Slack 재발송, 만료 재발송 모두).
- **재발송 = 이전 토큰 폐기(Codex 4 반영, 마이그레이션 없음):** 기존 `MarketingLead.invitedAt`(재발송 때 같은 주소의 활성 리드 전부에 기록됨)을 세대 표시로 쓴다. v2 토큰은 `iat >= KST자정(max(invitedAt of 같은 이메일 활성 리드))` 일 때만 유효. `sendLeadInvite` 는 `now` 를 링크 생성 전에 정하고 그 날짜로 `iat`·`invitedAt` 를 맞춘다. 결과: 재발송하면 그 전날까지 발급된 모든 토큰(여러 리드 포함)이 무효. 유출 사고 대응 = 재발송(또는 DROPPED).
- `verifyLeadToken(token)` 반환을 `{ lead, version: 1 | 2, expired: boolean } | null` 로 바꾼다. 서명 불일치·형식 오류·리드 없음·DROPPED 는 `null`. 비교는 `timingSafeEqual` 유지.
- 운영자가 다른 주소로 보낼 수 없음: 어드민·Slack 재발송은 `to = lead.email`(서버 조회), 요청 본문에 주소 없음, 리드 이메일 수정 API 없음. 같은 날 재발송한 토큰은 같은 날 앞선 토큰과 같다(하루 1통이라 문제 없음).
- 기존 v1 링크: 지금처럼 가입 폼 + Supabase `signUp`(인증 메일) 흐름으로 간다. v1 은 바로 가입 API 에서 **항상 거부**한다(테스트로 고정).

### 2. 링크가 메일함 밖으로 새는 곳 막기 (v2 는 계정 생성 권한이 있으므로)

- `app/admin/leads/page.tsx` 가 지금 행마다 **실제 서명 링크(`signupUrl`)를 브라우저로 내려보내** 재발송 미리보기 iframe 에 넣는다 → v2 에서는 운영자가 남의 명의 계정을 만들 수 있는 경로. 고친다: 서버는 `canSend: boolean` 만 내려보내고, 미리보기는 쓸 수 없는 자리표시 URL(`buildAppUrl('/signup?lead=preview')`)로 렌더한다. `leads-table.tsx` 의 버튼 활성 조건도 `canSend` 로.
- Slack 버튼 메시지·`writeAuditLog` 메타·`console.error` 에 링크·토큰이 없는지 확인(현재 없음, 테스트로 고정).
- Resend 대시보드에는 발송 본문(링크 포함)이 남는다 — Resend 계정 접근자 = 운영 관리자라 수용. 보고에 남긴다.
- **토큰이 든 페이지의 제3자 스크립트(Codex 3 반영):** `/signup?lead=` 에서는 `GoogleTag`(gtag 외부 스크립트)를 렌더하지 않는다(`google-tag.tsx` 가 `/signup` + `lead` 파라미터면 null). Sentry 클라이언트·서버 `scrubEvent` 가 URL·breadcrumb·request 의 `lead=` 값을 지우는지 확인하고 없으면 추가. Referrer-Policy 는 브라우저 기본 `strict-origin-when-cross-origin` 이라 Google OAuth 이동 시 경로·쿼리가 안 간다(명시 설정 없음 확인). Vercel 접근 로그에는 URL 이 남는다 — 운영 관리자 범위라 수용.
- 공개 신청 API 응답에는 링크가 없다(선행 조건, 기존 route.test 4칸 단언 유지).

### 3. 가입 화면 상태 (`app/(auth)/signup/page.tsx`, GET 은 읽기만)

메일 스캐너가 링크를 미리 열어도(memory `project_auth_email_link_prefetch`) 소비되지 않게 GET 은 부수효과가 없다. 토큰 소비는 POST 만.

| 토큰                          | 상태           | 화면                                                                             |
| ----------------------------- | -------------- | -------------------------------------------------------------------------------- |
| 없음·서명 오류·DROPPED        | —              | 기존 「도입 문의하기」 안내                                                      |
| v1 유효                       | 가입 여부 무관 | 기존 폼(인증 메일 흐름, 가입 여부 비노출)                                        |
| v2 유효(만료·폐기 무관)       | 가입됨         | **B 「이미 가입한 이메일」** — 폼·Google 숨김, 로그인 버튼(`/login?redirectTo=`) |
| v2 유효·만료 또는 재발송 폐기 | 미가입         | **C 만료** — 「새 가입 링크 메일로 받기」                                        |
| v2 유효·미만료                | 미가입         | **A 바로 가입 폼** — 이메일 고정, 버튼 「가입하고 바로 시작」                    |

「가입됨」 판정 `isEmailJoined(email)` = Prisma `User`(이메일 대소문자 무시) 있음 **또는** Supabase `auth.users` 에 같은 이메일의 `email_confirmed_at` 있는 사용자 있음. 화면 B 에 이메일을 보여 주지만 이는 토큰 소유자(그 메일함 주인)에게만 보이므로 추가 노출이 아니다.

### 4. 바로 가입 API `POST /api/auth/lead-signup`

입력 `{ token, name?, password, confirmPassword }`. 이메일은 받지 않는다(리드 이메일만 사용 = 이메일 고정).

1. 레이트 리밋: `checkRateLimit('lead-signup:' + publicRequestKey(req))`(기존 공개 API 와 같은 헬퍼) + 토큰 리드별 `checkRateLimit('lead-signup-lead:' + leadId)`.
2. 서버 검증: `signupSchema` 에서 email 을 뺀 스키마(비밀번호 8자 이상·확인 일치, 이름 2자 이상 선택). Supabase 프로젝트 비밀번호 정책(최소 길이·문자 조건)을 dev 대시보드/`auth` 설정 API 로 확인해 같은 조건을 서버 스키마에 맞춘다. 관리자 `createUser` 가 그 정책을 적용하는지 dev 에서 실측하고, 적용 안 하면 서버 스키마가 유일한 방어선이므로 동일 조건을 코드로 둔다.
3. 토큰: `verifyLeadToken` → `version === 2 && !expired` 가 아니면 `400 { code: 'INVALID' | 'EXPIRED' }`. v1 은 `INVALID`.
4. `isLeadGateEnabled()` 와 무관하게 리드 필수(이 API 는 리드 전용).
5. `isEmailJoined(email)` 이면 `409 { code: 'ALREADY_JOINED' }`.
6. Supabase 사용자 확보 — **Prisma 트랜잭션·advisory lock 밖에서** 호출한다(HTTP 호출 중 락 보유 금지, memory `project_agent_token_lock_504_outage`).
   - `auth.users` 에서 같은 이메일 조회(`prisma.$queryRaw` 읽기 전용 `SELECT id, email_confirmed_at, raw_user_meta_data FROM auth.users WHERE lower(email) = $1`). 관리자 API 에는 이메일로 조회하는 함수가 없고, `generateLink` 는 사용자를 만들 수 있어 쓰지 않는다. dev DB 롤로 읽히는지 먼저 확인하고, 안 되면 계획을 멈추고 보고.
   - 없음 → `admin.createUser({ email, password, email_confirm: true, user_metadata: { name, signup_source } })`. `email_exists` 오류(동시 요청)면 `409 ALREADY_JOINED`.
   - 미인증 사용자 있음(예전 방식 가입하다 만 사람, 또는 팀원 초대 `generateLink('invite')` 로 생긴 사용자) → **바로 가입하지 않는다(Codex 1·2 반영).** 기존 사용자를 갱신하면 동시 요청끼리 비밀번호를 덮어쓰고 부분 실패 시 되돌릴 수 없다. `409 { code: 'NEEDS_EMAIL_CONFIRM' }` 를 돌려주고 클라이언트는 기존 v1 흐름(`supabase.auth.signUp` → 인증 메일)으로 넘어간다. 소수 경우라 단계가 늘어도 수용.
   - 인증된 사용자 있음 → 5 에서 이미 409.
7. Prisma `User` 생성·리드 CONVERTED: `prisma.$transaction(tx => ensureSignupUser(tx, { id, email, name }, { fallbackSource: leadSignupSource(lead) }))`(advisory lock·가입 제한·기존 사용자 처리 그대로). 이 API 는 게이트 스위치와 무관하게 3 에서 활성 리드를 이미 확인했다. 실패하면(사이에 DROPPED·DB 오류) 이번 요청에서 만든 Supabase 사용자를 `admin.deleteUser` 로 지우고 `500/400`. 삭제도 실패하면 Sentry 에 사용자 id 만 담아 보고(수동 정리 대상). 남더라도 그 계정은 토큰 소유자의 비밀번호뿐이고, 다음 로그인 때 기존 가드(workspace-setup·callback 의 `ensureSignupUser`)를 다시 지난다. 동시 요청: `createUser` 는 이메일 유일 제약으로 한쪽만 성공, 나머지 409.
8. 응답 `{ ok: true }`. 세션은 서버에서 만들지 않고, 클라이언트가 기존 로그인 폼과 같은 `supabase.auth.signInWithPassword` 로 로그인한다(쿠키·세션 설정이 로그인과 동일). 로그인 실패 시 「가입은 완료됐습니다. 로그인해 주세요」 + 로그인 링크.
9. 로그·Sentry: 비밀번호·토큰·이메일을 `console`/감사 기록에 남기지 않는다. 오류 로그는 `status`·`code` 만. Sentry `sendDefaultPii: false` 확인됨, 요청 본문 캡처 설정이 없는지 확인.

### 5. 클라이언트 (`signup-form.tsx`)

- 새 prop `mode: 'verified' | 'email'`. `verified` 면 제출 시 `/api/auth/lead-signup` POST → 성공 시 `signInWithPassword` → `router.push('/workspace-setup?redirectTo=<safeRedirect>')`. `409 ALREADY_JOINED` → B 상태로 새로고침(`router.refresh()`), `EXPIRED` → 새로고침(C).
- 문구: 안내 「도입 문의한 메일로 받은 링크라 이메일 인증 없이 바로 시작합니다」, 버튼 「가입하고 바로 시작」, 아래 「가입하면 바로 로그인되고, 작업 공간 이름을 정한 뒤 시작합니다」.
- Google 버튼은 그대로(기존 callback 이 리드 이메일 일치로 통과 → 작업 공간 설정으로 감).

### 6. 만료 링크 재발송 `POST /api/auth/lead-signup/resend`

- 입력 `{ token }`. v2·서명 유효·만료된 토큰만(미만료·v1 은 거부 — 쓸 수 있는 링크가 이미 있음). 응답은 결과와 무관하게 항상 `{ ok: true }`(가입 여부 오라클 방지는 토큰 소유자에게 의미 적지만 단순하게 통일), 레이트 리밋 IP 단위.
- 발송은 `sendLeadInvite` 를 재사용해 같은 규칙(같은 주소의 첫 활성 리드 선택, 가입자 미발송, 하루 1통 멱등, `to = lead.email`)을 따른다. `actorUserId` 대신 `actor: { kind: 'self' }` 를 받도록 넓히고, 감사 기록은 `AdminAuditLog` 대신 남기지 않거나(actor FK 필요 여부 확인) 콘솔에 리드 id 만. 운영자 메시지 없음.
- 화면 C: 보낸 뒤 「메일을 보냈습니다. 받은편지함을 확인해 주세요」(실제 발송 여부와 무관하게 같은 문구).

### 7. 작업 공간 만들기 (`/workspace-setup`)

- 페이지가 로그인 사용자 이메일로 `findSignupLead` 해서 `companyName` 을 폼 기본값으로 넘긴다(수정 가능). 문구를 「작업 공간 만들기」로 맞춘다. 생성·GA4 `sign_up`(201 일 때 1회)·`trial_start`(내 워크덱 체험 시작)는 기존 그대로 — 바뀌지 않음.
- 리드 링크 경로의 `redirectTo` (`/my-deck?subscribe=<deck>` 또는 `/my-deck`)는 가입 → 작업 공간 만들기 → 목적지까지 유지.

## 리드 선택 기준 (선행 세션 주의점 1)

- 토큰은 「같은 이메일의 첫 활성 리드(공개 업무 우선)」를 가리킨다. 판정은 이렇게 나눈다.
  - 서명·DROPPED·이메일 고정: **토큰이 가리키는 리드** 기준(그 리드가 DROPPED 면 거부 — 기존 동작).
  - 유효기간: 토큰 자체의 `exp`.
  - 1회 사용(가입 여부): **이메일** 기준(`isEmailJoined`).
  - 구독 창 업무: 토큰 리드의 `deck`(기존 동작).
  - 가입 제한(`ensureSignupUser`)·CONVERTED 전환: 이메일 기준(기존 동작).

## 변경 파일

- `src/lib/marketing/lead-signup.ts` — v2 서명·검증, `isEmailJoined`, `leadSignupUrl` v2 발급
- `src/lib/marketing/lead-auth-user.ts`(신규) — `auth.users` 조회 + 관리자 생성/갱신/삭제
- `app/api/auth/lead-signup/route.ts`(신규), `app/api/auth/lead-signup/resend/route.ts`(신규)
- `app/(auth)/signup/page.tsx`, `src/components/auth/signup-form.tsx`(+ 상태 B·C 컴포넌트)
- `app/(auth)/workspace-setup/page.tsx`, `src/components/auth/workspace-setup-form.tsx` — 회사명 기본값·문구
- `src/lib/marketing/lead-invite-send.ts` — `actor` 확장
- `app/admin/leads/page.tsx`, `src/components/admin/leads-table.tsx` — 실제 링크 내려보내기 제거
- `middleware.ts` — `/api/auth/lead-signup*` 가 공개 경로인지 확인(필요 시 허용)
- 테스트: `src/lib/marketing/__tests__/lead-signup.test.ts`, `app/api/auth/lead-signup/__tests__/route.test.ts`, `.../resend/__tests__/route.test.ts`, `app/(auth)/signup/__tests__/*`, 어드민 리드 페이지 테스트

DB 스키마 변경 없음. Supabase 대시보드 설정 변경 없음(필요해지면 하지 않고 에디 승인 항목으로 보고).

## 단계

1. 토큰 v2 + 검증 + 단위 테스트(만료·이메일 변경·재발송 후 이전 토큰 무효·v1 거부·변조·형식)
2. `auth.users` 조회 가능 여부 dev 확인 → `lead-auth-user.ts`
3. 바로 가입 API + 테스트(신규·미인증 기존→NEEDS_EMAIL_CONFIRM·인증 기존·Prisma 기존·DROPPED·만료·폐기된 토큰·v1·다른 이메일 입력 무시·레이트 리밋·차단 스위치·ensureSignupUser 실패 시 보상 삭제·비밀번호 로그 없음)
4. 가입 화면 A/B/C + 폼 모드, 작업 공간 기본값
5. 만료 재발송 API + `sendLeadInvite` actor 확장
6. 어드민 리드 화면 링크 제거
7. lint·tsc·jest·build, 로컬 캡처(Codex 조작) → opus code-reviewer + 보안 리뷰 → develop PR(squash) → `release/*` cherry-pick(main 기준 tsc) → main 머지

## 검증

- 자동: `npm run lint`, `npx tsc --noEmit`, 관련 jest, `npm run build`. visual-smoke 는 토큰 없는 `/login`·`/signup` 만 찍으므로 영향 없어야 한다(바뀌면 CI artifact 로 스냅샷 갱신).
- 로컬(dev DB, 테스트 리드·`example.com` 이 아닌 수신 가능한 테스트 주소는 쓰지 않음 — 메일 발송 없이 토큰은 서버 함수로 직접 발급): 신규 가입 → 바로 로그인 → 작업 공간 만들기(회사명 채워짐) → `/my-deck?subscribe=` 구독 창. B·C 화면 캡처. 브라우저 조작은 Codex, 판정은 캡처 대조.
- 운영에서 실제 가입·메일 발송은 하지 않는다.

## 위험·롤백

- **긴급 차단(Codex 6 반영):** env `LEAD_INSTANT_SIGNUP=off`(미설정=켜짐) + 재배포 → 바로 가입 API 400, v2 링크는 기존 인증 메일 폼으로 보여 준다(링크는 계속 유효). 코드 revert 는 v2 링크를 「도입 문의하기」 화면으로 떨어뜨리므로 마지막 수단.
- 데이터: 바로 가입은 Supabase 확인된 사용자·Prisma User·리드 CONVERTED 를 만든다. 롤백해도 이미 만든 계정은 정상 계정이라 그대로 둔다. 부분 생성(§4-7 삭제 실패)은 Sentry 로 찾아 수동 정리.
- 위험: 링크 유출 = 계정 생성 권한. 완화: 14일, 이메일 결합, 가입 후 무효, 어드민 화면 미노출, 레이트 리밋.
- 같은 날 발급분은 재발송으로 폐기되지 않는다(iat 일 단위). 당일 유출이면 그 주소의 활성 리드를 DROPPED 로 바꾼다.

## Codex 리뷰 반영 (adversarial-review 12-02, 지적 6 — 반영 6, 보류 0)

1. [critical] 미인증 사용자 동시 갱신 → 미인증 기존 사용자는 바로 가입 제외, 인증 메일 흐름으로(§4-6).
2. [high] 부분 실패로 확인된 계정 잔존 → 기존 사용자 갱신 제거, 신규 생성분만 보상 삭제·삭제 실패 Sentry 보고, 리드 확인은 게이트와 무관(§4-7).
3. [high] 토큰 URL 에서 gtag 실행 → 토큰 페이지 GoogleTag 미렌더, Sentry scrub 확인, Referrer 확인(§2).
4. [high] 재발송이 이전 토큰을 못 폐기 → `invitedAt` 세대 비교로 재발송 시 이전 발급분 무효, 마이그레이션 없음(§1).
5. [high] 매번 바뀌는 토큰이 Resend 멱등 깨뜨림 → `iat` 를 KST 날짜로 고정해 같은 날 본문 동일(§1). 공개 신청 메일이 같은 날 새 리드 id 로 409 날 수 있는 것은 기존 동작(이번 변경 전에도 lead.id 가 달라짐)이라 범위 밖으로 기록.
6. [medium] revert 시 v2 링크 소멸·「데이터 변경 없음」 오류 → env 차단 스위치, 데이터 영향 정정(위험·롤백).

## 코드·보안 리뷰 반영

1. Sentry: `scrubEvent` 가 `contexts.nextjs.request_path` 의 쿼리를 버리고, `scrubTransaction` 이 `contexts.trace.data` 문자열 값과 `spans[].description` 의 `lead=` 를 치환. signup 페이지 `verifyLeadToken` 은 `.catch(() => null)`.
2. signup 페이지의 「이미 가입됨(B)」 판정은 v2 토큰일 때만(v1 은 기존 폼, 가입 여부 오라클 방지).
3. lead-signup API 의 `ensureSignupUser` 실패 시 보상 삭제 전에 `prisma.user.findUnique` 로 커밋 여부 확인 — 커밋됐으면 삭제 없이 `{ ok: true }`, 확인 자체가 실패하면 삭제하지 않고 Sentry 보고.
4. `supabase.auth.signUp` metadata 에서 `lead_token` 제거(읽는 곳 없음 확인).
5. `signupSchema`·`leadSignupSchema` 가 같은 규칙: 비밀번호 8자 이상 + UTF-8 72바이트 이하(「비밀번호는 72바이트(영문 72자) 이하여야 합니다」), 이름은 trim 후 2자 이상(선택, 비우면 통과). 일반·v1 가입 폼도 같은 스키마라 테스트로 회귀 확인.
6. `verifyLeadToken` 예외는 `500 FAILED`(INVALID 아님). `emailSignupState` 로 auth 조회 1회 — 확인됨 ALREADY_JOINED, 미인증 NEEDS_EMAIL_CONFIRM.
7. 재발송으로 폐기된 v2 링크는 `{ lead, version: 2, expired: true, revoked: true }` 로 돌려 C 화면(새 링크 받기) 표시. 바로 가입 API 는 expired 로 거부(테스트 고정), 만료 재발송 API 는 폐기 토큰도 허용.
8. 만료 재발송 API 는 `console.info('[lead-signup-resend]', { leadId, result: kind })` 만 남김(이메일·토큰 없음).
9. `lead-invite-send.ts` 의 KST 날짜 계산을 `kstMidnightSec` 로 통일.
10. 클라이언트 응답별 안내(DISABLED·EXPIRED·INVALID·429·WEAK_PASSWORD·INVALID_INPUT·로그인 실패)와 `lead-auth-user.ts` 오류 코드 매핑(email_exists·user_already_exists·weak_password) 테스트 추가. 로그인 실패 시 이동 경로는 sanitize 한 redirectTo 만 사용.
11. 가입 화면 A: 「도입 문의한 메일로 받은 링크라 이메일 인증 없이 바로 시작합니다.」를 CardDescription 자리로 옮기고 기존 설명을 대체(B·C·v1·준비중 제한 화면은 기존 설명).
12. workspace-setup 의 설명·라벨·검증 메시지·토스트·페이지 메타·`/api/workspace` 오류 메시지의 「워크스페이스」를 「작업 공간」으로.

**보류**

- 레이트 리밋이 인스턴스 메모리: 토큰이 256비트라 대입 불가. 남용이 보이면 공유 저장소(Redis 등)로.
- 어드민 리드 페이지가 행마다 서명 계산: 운영자 전용·소량이라 비용 미미. 목록이 커지면 서버에서 일괄/지연 계산.
- v2 서명 검증 전에 리드를 먼저 조회: 서명 키가 이메일을 포함해 DB 조회가 필요한 구조. 조회는 id 단건·형식 검증 뒤라 오라클 영향 없음, 레이트 리밋으로 완화.
- Sentry/Next 의존성 취약점: 이번 범위 밖, 별도 작업.
