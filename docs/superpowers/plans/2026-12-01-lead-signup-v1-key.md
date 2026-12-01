# 도입 신청 가입 링크 서명 키 v1 전환

작성 2026-12-01 · 브랜치 `fix/lead-signup-v1-key`(origin/develop 기준)

## 목표

운영에서 도입 신청 가입 링크 생성이 항상 실패하는 문제를 고친다(Sentry WORKDECK-APP-1Z `[leads] 가입 링크 생성 실패`).
원인: `src/lib/marketing/lead-signup.ts` `tokenSignature`가 v0 루트 `ENCRYPTION_KEY`를 읽는다. 운영 Vercel production에는 `ENCRYPTION_KEY`가 없고(의도적 폐기, `src/lib/crypto/field-crypto.ts` 머리 주석) `ENCRYPTION_KEY_V1`만 있다.
영향: 공개 신청 응답에 `signupUrl`이 없음, `/admin/leads` 발송 버튼 비활성, Slack [안내 메일 보내기] → `linkError`, `verifyLeadToken`이 항상 null.

## 변경 파일

1. `src/lib/marketing/lead-signup.ts`
   - `tokenSignature`: 루트 = `ENCRYPTION_KEY_V1`(엄격 64 hex, trim 없음 — field-crypto `readHexKey` v1 규칙과 같음). `hkdfSync('sha256', root, '', 'workdeck:lead-signup:v1', 32)` → HMAC-SHA256(leadId) base64url. info 문자열은 그대로 둔다(루트가 바뀌어 옛 서명과는 어차피 다르다).
   - `derivePurposeKey`는 재사용하지 않는다: `CryptoPurpose` 유니언에 넣어야 하고, 워커 복사본과 바이트 동일 테스트(`worker-copy.test.ts`)까지 바뀐다. 필드 암호화 용도가 아니라 서명 용도라 `src/lib/inquiry/chat-sign.ts` 패턴(루트에서 HKDF 직접 파생)을 따른다.
   - `ponytail:` 주석: 토큰 형식 `<leadId>.<sig>`에 kid 자리가 없어 k1(`ENCRYPTION_KEY_V1`) 고정. 루트 키 교체(k2) 시 이미 나간 링크는 무효가 된다 — 필요해지면 토큰에 kid를 넣는다.
   - 키 없음·형식 오류 오류 메시지는 env 이름만 담는다(키 값 없음).
2. 링크 생성 catch 세 곳 로그에 `err.message` 포함(키 값은 메시지에 없음):
   - `app/api/public/leads/route.ts` `signupUrlForLead`
   - `app/admin/leads/page.tsx` (현재 catch 내용 확인 후)
   - `src/lib/marketing/lead-invite-send.ts` `linkError` 경로
3. 테스트 `src/lib/marketing/__tests__/lead-signup-token.test.ts`(또는 기존 lead-signup 테스트에 추가):
   - `ENCRYPTION_KEY` 삭제 + `ENCRYPTION_KEY_V1`만 설정 → `leadSignupUrl` → `lead` 파라미터 → `verifyLeadToken` 왕복 성공(prisma 모킹).
   - 서명 한 글자 변조·다른 leadId에 서명 붙이기 → null.
   - `ENCRYPTION_KEY`만 있고 V1 없음 → 생성 throw, 검증 null(v0로 되돌아가지 않음).
   - V1 형식 오류(63자 등) → throw.

## 호환 판단

- 옛 v0 서명 링크: 운영에는 `ENCRYPTION_KEY`가 없어 원래 한 번도 발급되지 않았다(생성이 항상 throw). 호환 불필요.
- 운영 DB `MarketingLead.invitedAt` 있는 리드 수: **미확인**(운영 DB 읽기 조회가 자동 모드 분류기에서 거부됨). 다만 발송 경로(`sendLeadInvite`)는 링크 생성이 먼저 성공해야 메일을 보내므로, 운영에서 v0 키로 서명된 안내 메일이 나갔을 수 없다. invitedAt 이 있다면 v0 키가 운영에 있던 과거(폐기 전) 발송분뿐이고, 그 링크는 이번 변경 뒤 무효가 된다 → 운영자가 어드민에서 다시 보내면 된다(하루 1통 제한, 다음 날부터 재발송 가능).
- preview/로컬: `ENCRYPTION_KEY_V1`이 없으면 이제 링크 생성이 실패한다. preview env 확인 필요(`project_preview_encryption_key_missing` 메모: preview 는 ENCRYPTION_KEY 미설정 이력) → 로컬 `.env.local.example`에 이미 V1 항목이 있는지 확인하고 없으면 주석 추가.

## 보안 관점

- 위조: HMAC-SHA256, 키는 서버 env 루트에서 HKDF로 용도 분리 파생(필드 암호화 info `workdeck:field:*`와 겹치지 않음). 비교는 `timingSafeEqual` 유지, 길이 먼저 비교.
- 키 노출: 로그에 err.message만, 메시지에는 env 이름만.
- 루트 공유: 같은 `ENCRYPTION_KEY_V1`에서 다른 info로 파생 — 파생 키끼리는 분리되지만 루트 유출 시 필드 복호화·링크 위조가 함께 가능(아래 Codex 반영 참고).

## 단계

1. `lead-signup.ts` 수정 + 테스트.
2. catch 세 곳 로그.
3. `npm run lint`(변경 경로), `npx tsc --noEmit`, `npx jest src/lib/marketing app/api/public/leads app/api/admin/leads app/(auth)/signup`.
4. develop PR → CI → 머지. main release 브랜치는 준비만(관리 세션이 에디 확인).

## 검증

- 단위 테스트(위 3).
- 운영 반영 후: 내부 주소 테스트 신청 → 응답 `signupUrl` 존재, Sentry `[leads] 가입 링크 생성 실패` 재발 없음, `/admin/leads` 발송 버튼 활성.

## 롤백

- PR revert. 스키마·env 변경 없음. 롤백하면 원래 장애 상태(링크 생성·검증 실패)로 돌아가고, 그사이 발급된 v1 링크도 무효가 된다(재배포하면 다시 유효). 데이터 영향 없음.

## Codex 리뷰 반영 (2026-12-01, needs-attention, 지적 4건 — 반영 2, 보류 2)

- [high] 기존(v0) 링크 호환 → **보류.** 운영에는 지금 `ENCRYPTION_KEY`가 없어 현재 코드의 `verifyLeadToken`도 모든 토큰에 null을 낸다. 과거에 v0로 서명된 링크가 있었더라도 이미 지금 무효이며, 이번 변경으로 더 나빠지는 링크는 없다(오히려 v1 링크부터 처음으로 유효해짐). v0 검증 폴백은 운영에서 죽은 코드라 넣지 않는다.
- [high] revert 시 신규 링크 무효 → **보류.** revert하면 운영은 다시 키 없음 상태라 생성·검증 모두 실패하는 원래 장애로 돌아간다. 이미 나간 v1 링크는 그동안 무효가 되지만 재배포(되돌림의 되돌림)로 다시 유효해진다(키·info 불변). Vercel은 배포 단위 alias 전환이라 신구 인스턴스 혼재 서명 불일치는 실무상 없다. 롤백 항목에 이 영향을 적는다.
- [medium] 검증 계획 → **반영.** 기존 `src/lib/marketing/__tests__/lead-signup.test.ts`의 env 설정을 `ENCRYPTION_KEY_V1`로 바꾸고(정리 포함), jest 경로는 따옴표로 감싸 실행. 운영 검증에 「생성된 가입 링크를 열어 이메일 가입 폼이 리드와 연결되어 보이는지(가입 제출은 하지 않음)」를 추가.
- [medium] 루트 공유 위험 표현 → **반영.** HKDF info 분리는 파생 키끼리만 분리한다. `ENCRYPTION_KEY_V1`이 유출되면 필드 복호화와 가입 링크 위조가 함께 가능하다 — 루트 교체 시 가입 링크도 모두 무효가 되며 운영자 재발송으로 복구한다. 서명 전용 비밀은 새 env 추가가 필요해 이번 장애 수정 범위 밖(필요하면 `ENCRYPTION_KEY_LEAD_SIGNUP` 직접 키 우선 지원을 후속으로).
