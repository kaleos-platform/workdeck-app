# 비밀번호 변경 — 현재 비밀번호 확인 (2026-12-16)

## 목표
에디 요청: 2단계 인증을 안 쓰는 계정은 **현재 비밀번호 입력 후 바로** 비밀번호를 바꾼다. 인증 앱이 있는 계정은 지금처럼(#1951) 2단계 인증도 거친다.

## 현재 상태
- `src/components/settings/account-settings-form.tsx` 가 브라우저에서 `supabase.auth.updateUser({ password })` 를 바로 호출 — 현재 비밀번호를 묻지 않는다(세션만 있으면 누구나 변경).
- #1951: `insufficient_aal` 이면 제자리 단계 인증 후 재시도.
- Supabase `current_password` 파라미터: supabase-js 2.102+ 필요(현재 2.97). dev 실측(2026-12-16) — 틀린 `current_password` 로도 200(프로젝트 설정 「Require current password」가 꺼져 있으면 검사 안 함). 그 설정을 켜면 비밀번호 재설정(복구)·초대 수락 경로까지 영향이 불확실해 쓰지 않는다.

## 설계
새 API `POST /api/account/password` `{ currentPassword?, newPassword }`:
1. `getUser()` — 미인증 401(탈퇴 계정 포함).
2. 길이 검증(8자 이상, 72바이트 이하) — zod.
3. 레이트 리밋 `checkRateLimit('pw-change:'+userId)` (기존 인메모리 리미터) → 429.
4. **비밀번호가 있는 계정**(Supabase user 에 `email` identity 가 있고, 초대받고 아직 비밀번호를 안 만든 상태(`invited_at && !user_metadata.password_set`)가 아님): `currentPassword` 필수. 세션을 저장하지 않는 별도 anon 클라이언트(`persistSession:false`)로 `signInWithPassword` 검증 → 실패 400 「현재 비밀번호가 맞지 않습니다」. 성공 시 만들어진 검증용 세션은 그 토큰으로 `signOut({scope:'local'})` 해 즉시 폐기.
   - Google 전용·초대 후 비밀번호 미설정 계정은 현재 비밀번호 없이 설정(지금과 같음). 화면도 그 경우 입력칸을 숨긴다.
5. 인증 앱(검증된 factor)이 있으면 `getAuthenticatorAssuranceLevel()` 이 `nextLevel=aal2, currentLevel≠aal2` → 403 `MFA_REQUIRED` → 클라이언트 `fetchWithMfa` 가 제자리 단계 인증 후 재전송(#1951 의 클라이언트 재시도 로직은 이걸로 대체).
6. 변경: 관리자 API `updateUserById(userId, { password, user_metadata: { password_set: true } })` (아래 에디 결정).
7. 응답 200. 비밀번호 원문은 로그·응답에 남기지 않는다.

화면(`account-settings-form.tsx`): 「현재 비밀번호」 칸 추가(비밀번호 있는 계정만), `fetchWithMfa('/api/account/password')` 로 전송, 오류 메시지 한국어.

## 변경 파일
- `app/api/account/password/route.ts`(신규) + 테스트
- `src/components/settings/account-settings-form.tsx` + 테스트 갱신
- 서버에서 비밀번호 보유 판정 함수(같은 route 안)

## 검증
- 단위: route(401·400 길이·429·현재 비밀번호 누락/틀림·MFA_REQUIRED·성공 시 updateUser 호출·Google 전용은 현재 비밀번호 없이 통과), 폼(칸 표시 조건·fetchWithMfa 호출).
- dev 실측: dev 사용자로 틀린/맞는 현재 비밀번호 → 400/200, 검증용 세션이 남지 않는지(auth.sessions 수).
- 운영: qa2 로 비밀번호 변경(에디가 직접 — 새 비밀번호를 에디가 정함).

## 위험·롤백
- 검증용 `signInWithPassword` 가 last_sign_in_at 을 갱신하고 GoTrue 토큰 엔드포인트의 IP 레이트 리밋(Vercel 서버 IP 공유)을 소모한다 — 비밀번호 변경 빈도가 낮아 수용. 리밋에 걸리면 429 로 안내.
- 롤백: PR revert(스키마 변경 없음).

## 에디 결정 (2026-12-16)
- 범위: 2단계 인증 **필수가 꺼진 계정 전부**(인증 앱 등록 여부 무관)는 현재 비밀번호 확인 후 바로 변경 — 인증 앱이 있으면 사용자 세션 변경이 aal2 에 막히므로 서버에서 관리자 API(`updateUserById`)로 바꾼다. 필수 계정·운영자는 현재 비밀번호 + 코드 인증(`requireAal2`).
- Supabase 직접 호출 차단(프로젝트 설정 「현재 비밀번호 요구」 + supabase-js 2.102)은 후속 — 재설정·초대 수락 흐름 영향 확인이 필요.

## Codex 적대적 검토 (2026-12-16, critical 1 · high 2 · medium 1) 반영
- [critical] Supabase 직접 호출 우회 → 에디 결정으로 후속(지금과 같은 수준, 화면·API 경로만 강화). 후속 항목으로 남김.
- [high] user_metadata 로 비밀번호 보유 판정 → **반영**: `auth.users.encrypted_password` 존재 여부를 서버 SQL 로 판정(사용자가 못 고침). 없으면(Google 전용·초대 후 미설정) 현재 비밀번호 없이 설정.
- [high] 인메모리 레이트 리밋 → **부분 반영**: 계정별 인메모리 제한 유지 + 공급자(GoTrue) 로그인 레이트 리밋 429 를 「잠시 후」 로 구분. 공유 저장소 제한은 보류(세션 탈취 전제 공격 — 직접 호출 우회가 이미 더 쉬운 경로라 효과 작음).
- [medium] 검증 세션 누수·MFA 재전송 → **반영**: `requireAal2` 를 비밀번호 확인보다 먼저, 검증용 세션 `signOut({scope:'local'})` 은 finally, 실패 시 토큰 없이 로그만.

## 구현 후 코드 리뷰(opus) 반영

- 비밀번호 없는 계정 + 인증 앱 등록 → 코드 인증(aal2) 요구. Supabase 본인 변경보다 약해지지 않게 — 반영
- 관리자 API 변경이 그 계정의 모든 세션을 끊음(dev 실측: 세션 1→0, refresh_token_not_found) → 성공 후 「다시 로그인」 안내 + 로그아웃 — 반영
- 확인용 로그인 user id 대조, 400 중 `invalid_credentials` 만 '틀림' — 반영
- 보유 여부 조회 실패 시 현재 비밀번호 칸 유지 — 안전한 기본값이라 유지
