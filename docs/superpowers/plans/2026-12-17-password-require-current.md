# Supabase 「현재 비밀번호 요구」 켜기 — 직접 호출 우회 차단

## 목표
#1957 이후 화면은 현재 비밀번호를 확인하지만, 로그인 세션 토큰으로 Supabase Auth `PUT /user` 를 직접 부르면 현재 비밀번호 없이 바뀐다(인증 앱 없는 aal1 세션). Supabase 프로젝트 설정 `UpdatePasswordRequireCurrentPassword`(대시보드 Auth 보안 설정)를 켜서 서버 쪽에서 막는다.

## GoTrue 동작(supabase/auth `internal/api/user.go` UserUpdate, Context7 확인)
- 비밀번호가 **있는** 사용자만 대상(`user.HasPassword()`), **비밀번호 재설정(recovery) 세션은 면제**(`session.IsRecovery()`).
- 누락 → 400 `current_password_required`, 불일치 → 400 `current_password_mismatch`.
- 관리자 API(`admin.updateUserById`)는 이 검사를 거치지 않는다 → `/api/account/password`(#1957)는 영향 없음.
- supabase-js 업그레이드(`current_password` 인자, 2.102+)는 **불필요** — 클라이언트에서 현재 비밀번호를 보내는 경로를 없애므로.

## 영향받는 클라이언트 `updateUser({ password })` 호출(develop 전수)
1. `src/components/auth/reset-password-form.tsx` — 재설정 링크 세션(recovery) → 면제. **dev 실측으로 확인**(우리 `/auth/confirm` 이 verifyOtp token_hash 로 만든 세션이 recovery 로 표시되는지).
2. `src/components/invite/invite-accept.tsx` — 초대 사용자는 보통 비밀번호가 없어 대상 아님. 그러나 `app/api/invitations/[token]/signup/route.ts` 는 **이전부터 있던 미인증 계정의 비밀번호를 임의 값으로 바꾼다** → 설정을 켜면 초대 화면에서 새 비밀번호를 정할 수 없다(현재 비밀번호를 본인도 모름). **수정(Codex 지적 1):**
   - signup 라우트가 임의 비밀번호와 함께 `app_metadata.password_pending=true`(관리자만 쓸 수 있는 값)를 남긴다.
   - `/api/account/password` 는 `auth.users.raw_app_meta_data->>'password_pending' = 'true'` 면 현재 비밀번호 확인을 건너뛰고, 변경 때 `app_metadata.password_pending=false` 로 지운다. `user_metadata`(사용자가 고칠 수 있음)는 판정에 쓰지 않는다.
   - 초대 화면은 비밀번호 설정을 `/api/account/password` 로 보내고(관리자 변경이 세션을 끊으므로) 성공 뒤 같은 이메일·새 비밀번호로 `signInWithPassword` 해 세션을 다시 만든 다음 수락을 이어 간다. 실패를 성공으로 간주하지 않는다.
3. `src/components/admin/account-settings.tsx` PasswordSection — 운영자(항상 비밀번호 있음) → **설정 켜면 깨진다.** 현재 비밀번호 칸을 추가하고 서버 라우트로 바꾼다. 어드민 호스트는 `/api/admin/*` 만 허용(proxy.ts:137) → `app/api/admin/account/password/route.ts` 가 `/api/account/password` 의 POST 를 재수출. 운영자는 `requireAal2` 로 aal2 필수(기존과 같음), 성공 시 전 세션 종료 → 다시 로그인 안내. **감사 로그는 어드민 라우트가 서버에서 성공 직후 `writeAuditLog` 로 기록**(세션이 끊긴 뒤 클라이언트 `/api/admin/account/audit` 호출은 실패하므로 — Codex 지적 3). 클라이언트 `logAuditAction('account.password.change')` 는 제거.

## 단계
1. 코드(위 2·3) → develop PR → main 릴리스. 설정 켜기 전에 먼저 배포(켠 뒤 어드민 변경이 깨지지 않게).
2. 에디: **dev** Supabase 프로젝트에서 설정 켜기 → Claude dev 실측: (a) 세션 토큰으로 `PUT /user {password}` 직접 호출 → 400 `current_password_required`, (b) 재설정 메일 링크 흐름(로컬 dev 서버, `/auth/confirm` → 재설정 폼) 성공, (c) 초대 수락 비밀번호 설정 성공, (d) `/api/account/password` 성공.
3. 에디: **운영** 프로젝트 설정 켜기 → 운영 qa2 로 재설정 흐름 1회(에디 승인 시).

## 검증
jest(어드민 폼·초대 수락 분기), tsc/eslint, 위 dev 실측 4항목.

## 롤백
대시보드 설정 끄기(즉시). 코드는 설정과 무관하게 동작(어드민은 서버 경로, 초대 분기는 추가 처리만).

## 하지 않는 것
- 「Secure password change」(24시간 재인증 nonce) — 메일 nonce 흐름 UI 가 없어 켜지 않는다.
- supabase-js 업그레이드 — 필요 없어짐.

## Codex 적대적 검토(2026-12-17) — 지적 3건: 반영 2, 수용(문서화) 1
1. [high] 초대 흐름 임의 비밀번호 → 위 2번 설계로 반영(성공 간주 제거, app_metadata 표시 + 서버 설정 + 재로그인).
2. [high] recovery 세션 면제 → **수용.** recovery 세션은 재설정 메일 링크로만 생기고, 메일함을 가진 사람은 어차피 「비밀번호 찾기」로 현재 비밀번호 없이 바꿀 수 있다 — 이 설정이 막으려는 위협(로그인 세션 토큰만 탈취)과 다른 경로다. 재설정 폼은 변경 후 로그아웃한다. dev 실측에서 recovery 세션 변경이 되는지만 확인한다.
3. [high] 어드민 감사 로그 → 서버 기록으로 반영.

## 구현 후 보안 리뷰(opus) 반영 — 5건 모두 반영
- [MEDIUM] 표시가 남아 확인이 영구 생략 → 표시 값을 임의 비밀번호 해시의 sha256 지문으로 저장, 판정은 현재 `encrypted_password` 지문과 같을 때만. 재설정 등으로 비밀번호가 바뀌면 저절로 무효(dev 실측: 표시 전 null → 표시 true → 변경 후 false).
- [LOW] pending 분기도 인증 앱이 있으면 aal2, 감사 로그 실패는 로그만 남기고 성공 응답 유지, 초대 화면은 `fetchWithMfa`·이미 비밀번호가 있으면 설정 단계 건너뛰고 수락.
