# 어드민: 사용자 인증 앱 초기화 (분실 대응)

## 목표
고객이 인증 앱(TOTP)을 잃어 로그인할 수 없을 때, 운영자가 본인 확인(cs@ 메일 대화로 가입 이메일·작업 공간명·최근 결제 확인 — 절차는 FAQ 내부 항목) 후
어드민 사용자 상세에서 그 사용자의 MFA factor 를 모두 지워 다시 등록하게 한다. 에디 결정(2026-12-13): "본인 확인 후 어드민에서 초기화".

## 변경
1. `app/api/admin/users/[id]/mfa-reset/route.ts` (신규) — POST `{ reason: string }`
   - `requireAdminPermission('USERS')` → `requireAal2({ ignoreUserFlag: true })` (요청한 운영자에게 신선한 2단계 인증 강제).
   - 대상 없음 404 / 본인(`id === auth.user.id`) 400 / 대상이 OPERATOR 400(운영자는 scripts 로 처리 — ban 라우트와 동일 정책).
   - `reason` zod: trim 후 5~500자 (`src/lib/validations/admin-users.ts` 에 `mfaResetSchema`).
   - `getSupabaseAdminClient().auth.admin.mfa.listFactors({ userId })` → 각 factor `deleteFactor({ id, userId })`.
     하나라도 실패하면 502 + 지금까지 지운 개수 반환(부분 실패도 감사 기록 남김).
   - factor 0개면 200 `{ deleted: 0 }`(감사 기록 남김, 멱등).
   - `writeAuditLog(op, 'user.mfa.reset', 'user', id, { email, reason, deleted, failed })`.
   - `user.mfaRequired` 는 바꾸지 않는다 → 필수인 계정은 다음 로그인 때 등록 화면으로 가서 재등록(기존 게이트 동작). 끄는 건 기존 스위치로 따로.
   - 기존 aal2 세션: Supabase 는 userId 단위 세션 무효화가 없어 그대로 둔다(ban 라우트 주석과 동일 한계). 분실 상황이라 문제 없음.
2. `src/components/admin/user-detail.tsx` — "2단계 인증" 칸에서 `totpEnrolled === true && !isOperator` 일 때 「인증 앱 초기화」 작은 버튼.
   누르면 AlertDialog: 설명(“이 사용자의 인증 앱 등록을 모두 지웁니다. 본인 확인을 마친 뒤에만 진행하세요.”) + 사유 입력(필수) + 확인/취소.
   `fetchWithMfa` 로 POST, 성공 시 toast + `router.refresh()`/재조회로 "미등록" 표시.
3. 테스트: `app/api/admin/users/[id]/mfa-reset/__tests__/route.test.ts` — 권한 없음, 본인, 운영자 대상, 사유 누락, factor 2개 삭제+감사 기록, 삭제 일부 실패 502, factor 0개.
   기존 `mfa-required/__tests__` 의 mock 패턴 재사용.
4. FAQ 내부 항목(`docs/decks/inquiry/knowledge/2026-12-13-workdeck-faq.md`) "인증 앱 분실" 답에 어드민 경로 한 줄 추가.

## 범위 밖
- 고객 셀프 복구(복구 코드·SMS) — 보류(SMS 보류 결정 유지).
- 운영자 계정 초기화 — `scripts/grant-operator.mjs` 경로 유지.

## 검증
- 단위 테스트, tsc, eslint, `npm run build` 대신 CI.
- 로컬 어드민 QA(ADMIN_REQUIRE_MFA=false, 메모리 reference): 테스트 사용자에 TOTP 등록 → 초기화 → "미등록" 표시·감사 로그 확인. service_role 키가 로컬에 없으면 Supabase 호출 부분은 단위 테스트로만 확인하고 운영 실검증은 qa2 계정(인증 앱 등록 후 초기화)으로 에디 승인 받아 진행.

## 롤백
커밋 revert. 스키마 변경 없음. 지운 factor 는 복구 불가 → 사용자 재등록으로 해결(설계상 의도).

## Codex 적대적 검토 반영 (2026-12-14, needs-attention: high 4 · medium 1)
1. [high] 세션·재등록 공백 → 부분 반영:
   - 초기화 직후 대상 사용자 가입 이메일로 「인증 앱이 초기화되었습니다」 안내 메일(본인 요청이 아니면 cs@ 로 즉시 연락·비밀번호 변경 권고). 메일 실패는 초기화를 되돌리지 않고 응답에 `notified:false` 로 표시.
   - `mfaRequired` 는 그대로 둔다: 필수 계정은 기존 게이트가 재등록을 강제, 선택 계정은 원래 "선택"이라 초기화 후 상태 = 등록 전 상태와 같음.
   - 기존 세션 즉시 폐기: Supabase 에 userId 단위 폐기 API 없음(ban 라우트와 같은 한계) → 보류, 의심 건은 기존 「계정 정지」 스위치로 대응(FAQ 내부 절차에 명시).
2. [high] 삭제·감사 원자성 → 반영: 삭제 전 `user.mfa.reset.start`(사유·근거·factor 수) 감사 기록을 먼저 쓰고 실패하면 삭제하지 않음. 삭제 후 `user.mfa.reset.done`(deleted/failed/notified). start 만 있고 done 이 없으면 중단 건 — 다시 실행하면 남은 factor 만 지워 멱등.
3. [high] aal2 강제 약함 → 반영: 비상 스위치와 무관한 검사 + TOTP 인증 시각 15분 이내 요구(신규 `requireRecentAal2(maxAgeSec)` in `src/lib/auth/mfa.ts`, 기존 `MFA_REQUIRED` 403 형식 그대로 → 클라이언트 `fetchWithMfa` 가 step-up 대화창을 띄움).
4. [high] 본인 확인 사회공학 → 반영: 요청 본문에 `evidence`(확인 근거: 문의 번호·확인한 항목, 필수 5~500자) 추가, 감사 기록에 저장. 절차(가입 이메일 회신 + 작업 공간명 + 최근 결제 카드 끝 4자리 또는 결제일 중 2개 일치, 결제 이력 없으면 가입일·업무 목록 확인, 불일치·의심이면 거절하고 에디에게 상향)는 FAQ 내부 항목에 명시. 시스템이 강제하진 않음(수동 운영 절차, 건수 극히 적음).
5. [medium] 화면 갱신 → 반영: 성공·부분 실패 모두 `load()` 재조회, 부분 실패 개수 toast 표시.
