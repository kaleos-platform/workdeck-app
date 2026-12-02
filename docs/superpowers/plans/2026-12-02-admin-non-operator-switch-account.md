# 어드민: 로그인했지만 운영자가 아닌 계정에 계정 전환 안내

작성 2026-12-02 · 브랜치 `fix/admin-non-operator-switch-account`(origin/develop 기준)

## 목표

admin.workdeck.work 에 운영자가 아닌 계정으로 로그인된 상태(앱과 세션 쿠키 공유)로 들어가면 `/admin`이 404만 보여 로그아웃·다른 계정 로그인 수단이 없다(12-02 20:03~20:06 운영 로그). 원인: `app/admin/layout.tsx`가 `requireOperator()` 결과 `NOT_OPERATOR`면 `notFound()`.
에디 요구: 계정이 다르면 로그아웃하거나 어드민 화면에서 다시 로그인할 수 있어야 한다.

## 변경 (최소)

1. `src/lib/admin/auth.ts`
   - `RequireOperatorResult`의 `NOT_OPERATOR`에 선택 필드 `signedInEmail?: string` 추가.
   - `check()`에서 **로그인됐고 `platformRole !== 'OPERATOR'`인 경우에만** 채운다(값은 Supabase 세션의 `user.email`, 즉 본인 이메일). 미로그인·운영자인데 메뉴 권한 없음은 채우지 않는다.
   - API는 `response`(404 JSON)만 쓰므로 API 응답은 바뀌지 않는다.
2. `src/components/admin/admin-sign-out.ts`(신규, 클라이언트) — `signOutAndGo(path)`: `supabase.auth.signOut()` 후 `window.location.assign(path)`. `AdminUserMenu`의 로그아웃도 이 함수를 쓰게 바꾼다(동작 동일: `/login`).
   - 전체 페이지 이동(assign)으로 RSC 캐시에 남은 화면 없이 `/login`을 새로 받는다.
3. `src/components/admin/admin-switch-account.tsx`(신규, 클라이언트) — 카드 1개: 제목 「이 계정은 운영 어드민 권한이 없습니다」, 현재 로그인 이메일, 버튼 [로그아웃하고 다른 계정으로 로그인] → `signOutAndGo('/login?redirectTo=%2Fadmin')`. 메뉴·권한·운영자 정보 노출 없음. DESIGN.md 기준 shadcn `Card`·`Button`.
4. `app/admin/layout.tsx` — `NOT_OPERATOR`이고 `signedInEmail`이 있으면 헤더·네비 없이 `<AdminSwitchAccount email=…/>`만 렌더, 아니면 지금처럼 `notFound()`. `children`은 렌더하지 않는다.

## 바꾸지 않는 것

- 미로그인: proxy가 admin 도메인에서 `/login?redirectTo=…`로 보냄(그대로). 레이아웃까지 오면 `notFound()` 유지.
- 운영자이지만 메뉴 권한 없는 개별 페이지의 404, `requireAdminPermission` API 404, 비-admin 도메인의 `/admin` 404 은닉(proxy).

## 은닉 정책·정보 노출 판단

- 안내 화면은 admin 도메인에서만 보인다(비-admin 분리 도메인은 proxy가 먼저 404). admin 도메인 존재는 이미 공개(로그인 리다이렉트)라 "운영 어드민이 있다"는 새 정보가 아니다.
- 보여 주는 정보는 본인 세션 이메일뿐. 다른 운영자·메뉴·권한 목록 없음.
- dev/preview 단일 호스트에서는 `/admin` 경로가 앱과 같은 오리진이라, 로그인한 일반 사용자가 `/admin`을 치면 404 대신 이 안내가 보인다. preview/dev 한정이고 노출 정보가 같아 허용.

## 루프 점검

- admin 도메인 proxy는 `/login`을 허용 경로로 통과시키고 로그인 상태에서 다른 곳으로 보내지 않는다(authOnly 리다이렉트는 admin 분기 뒤라 적용 안 됨). 로그인 페이지 서버 컴포넌트도 세션을 보고 리다이렉트하지 않는다.
- 로그아웃 뒤 세션이 없으므로 `/login` 표시 → 로그인 → `redirectTo=/admin` → 운영자면 어드민, 비운영자면 다시 이 안내(루프 아님, 사용자 행동이 필요).
- 앱과 세션 쿠키를 공유하므로 이 로그아웃은 app.workdeck.work 세션도 끊는다 — 버튼 아래에 「워크덱 앱에서도 로그아웃됩니다」 한 줄 안내.

## 테스트

- `app/admin/__tests__/layout.test.tsx`: `requireOperator` 모킹
  - 로그인+비운영자(`signedInEmail`) → 안내 문구·이메일 표시, children·네비 없음
  - 미로그인(`NOT_OPERATOR` email 없음) → `notFound` 호출
  - 운영자 → children·네비 렌더
- `src/lib/admin/__tests__/auth.test.ts`(있으면 추가): 비운영자 로그인 → `signedInEmail` 채움 / 미로그인·권한 없음 → 없음.
- lint·tsc. 로컬 dev(어드민 3개 URL env 동일 + `ADMIN_REQUIRE_MFA=false`)에서 비운영자 계정으로 `/admin` 캡처 → `/tmp/admin-switch/`.

## 롤백

PR revert. 스키마·env 변경 없음.

## Codex 리뷰 반영 (2026-12-02, needs-attention, 지적 4건 — 반영 4)

설계를 아래처럼 바꾼다(위 「변경」 2~4를 대체).

- [high] layout이 children을 안 그려도 하위 page가 병렬 렌더되어 자체 `notFound()`가 이길 수 있음(`app/admin/page.tsx` 주석이 병렬 렌더를 명시) → **반영.** layout은 안내 화면을 직접 그리지 않고 `redirect('/auth/admin-switch')`를 던진다. layout에서 던진 redirect/notFound는 하위 segment보다 우선한다(지금 `notFound()`도 같은 방식으로 동작 중). 안내 화면은 admin layout 밖 라우트 `app/auth/admin-switch/page.tsx`(admin 도메인 허용 경로 `/auth` 아래)에 둔다.
  - 이 page는 스스로 판정한다: 미로그인 → `redirect('/login?redirectTo=/admin')`, 운영자 → `redirect('/admin')`, 로그인+비운영자 → 카드. 프로덕션 분리 도메인에서 admin 호스트가 아니면 `notFound()`(앱 도메인에서 이 안내가 보이지 않게, `isAdminHost` + `buildAppUrl !== buildAdminUrl`로 판정).
  - 실제 라우트 확인: 로컬 dev 서버에서 `/admin`, `/admin/leads` 직접 진입이 `/auth/admin-switch`로 307 되는지 curl·캡처로 확인.
- [high] 세션 공유 가정·로그아웃 범위 → **반영.** 쿠키 도메인 공유는 코드로 확인되지 않으므로 계획에서 단정하지 않는다. 로그아웃은 `signOut({ scope: 'local' })` — 이 브라우저의 현재 세션만 끝내고 다른 기기 세션은 건드리지 않는다. 「앱에서도 로그아웃」 문구는 넣지 않는다. 기존 `AdminUserMenu` 로그아웃(global 기본값)은 이번 범위에서 바꾸지 않고 그대로 둔다(동작 변경 최소화) — 그래서 공용 헬퍼 추출도 하지 않는다.
- [high] 404 은닉 정책 변경 → **반영(근거 기록).** 에디 요청(2026-12-02, 관리 세션 전달): "계정이 다를 경우 로그아웃을 하거나 어드민 화면에서 로그인할 수 있어야 한다." 완화 범위는 admin 도메인 + 로그인한 비운영자 + 페이지 진입에 한정한다. API 404·메뉴 권한 404·비-admin 도메인 404는 그대로. 노출 정보는 본인 이메일과 「운영 어드민 권한이 없다」는 사실뿐.
- [medium] signOut 실패를 성공으로 취급 → **반영.** `{ error }`를 확인하고, 오류·예외면 이동하지 않고 「로그아웃하지 못했습니다. 다시 시도해 주세요」를 표시한다. 진행 중 버튼 비활성. 성공 시에만 `window.location.assign('/login?redirectTo=%2Fadmin')`. 테스트에 실패 경로 포함.

auth.ts 변경(`signedInEmail`)은 그대로 둔다 — layout이 비운영자 로그인과 미로그인을 구분해 redirect/notFound를 고른다.
