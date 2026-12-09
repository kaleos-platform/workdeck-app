# 비밀번호 보기/숨기기 버튼 (2026-12-07)

## 목표

사용자 계정 비밀번호 칸에 눈 아이콘 토글을 넣는다. 기본은 숨김, 단순 토글(포커스 이동 시 자동 숨김 없음).

## 공용 컴포넌트

`src/components/ui/password-input.tsx` — `PasswordInput`

- props: `Omit<React.ComponentProps<'input'>, 'type'>`. React 19라 `ref`는 일반 prop으로 내려간다(forwardRef 불필요).
- shadcn `FormControl`(Radix Slot)이 넘기는 `id`·`aria-describedby`·`aria-invalid`와 `{...field}`(value·onChange·onBlur·name·ref)는 전부 안쪽 `<Input>`에 그대로 전달. 바깥은 `<div className="relative">`.
  - Slot은 자식(PasswordInput) props로 합쳐 넘기므로 PasswordInput이 `...props`를 Input에 펼치면 id/aria가 input에 붙는다 → 라벨 `htmlFor` 연결 유지.
- 입력: `type={visible ? 'text' : 'password'}`, `className={cn('pr-10', className)}`. `autoComplete` 등 호출부 값 유지.
- 버튼: `<button type="button">`, `aria-label` 「비밀번호 보기」 **고정** + `aria-pressed={visible}`(눌림=보이는 중), `aria-controls`(input id 있을 때), `disabled={props.disabled}`.
  - 위치: `absolute inset-y-0 right-0`, 보이는 크기 `w-9`(입력 높이 36px 안), 아이콘 `size-4`.
  - 터치 44px: `after:absolute after:-inset-1 after:content-['']`(36+8=44). 입력칸 위아래로 4px 넘는 건 폼 필드 간격(space-y) 안이라 다른 요소를 가리지 않음.
  - 포커스: `focus-visible:ring-[3px] focus-visible:ring-ring/50 rounded-md outline-none`. Tab 순서에 포함(입력 → 토글 → 다음 칸). 기존 admin/credential-form의 `tabIndex={-1}`은 키보드 사용자가 못 쓰므로 따르지 않는다.
  - 아이콘 `aria-hidden`.

## 적용 파일 (계정 비밀번호 칸)

| 파일                                                         | 칸                                                                                                                                                                                                                |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/components/auth/login-form.tsx` ~347                    | 로그인 비밀번호                                                                                                                                                                                                   |
| `src/components/auth/signup-form.tsx` ~282, ~301             | 비밀번호, 비밀번호 확인(각자 버튼)                                                                                                                                                                                |
| `src/components/auth/reset-password-form.tsx` ~81, ~95       | 새 비밀번호, 확인                                                                                                                                                                                                 |
| `src/components/invite/invite-accept.tsx` ~223               | 초대 수락 비밀번호                                                                                                                                                                                                |
| `src/components/settings/account-settings-form.tsx` ~80, ~90 | 새 비밀번호, 확인                                                                                                                                                                                                 |
| `src/components/admin/account-settings.tsx` 48~95            | 어드민 운영자 계정 비밀번호 — 지역 `PasswordInput`(props를 골라 받아 FormControl의 id·aria·ref를 버림)을 **삭제**하고 공용 `PasswordInput`을 FormControl 직접 자식으로 쓴다(placeholder 명시). 같은 성격이라 포함 |
| `src/components/sh/shipping/upload-dialog.tsx` 949           | 엑셀 파일 암호(사용자가 직접 기억해 치는 값, 저장 안 함, autoComplete off) — 오타 확인 가치가 같아 포함. 연동 비밀값 아님                                                                                         |

`type="password"`만 `PasswordInput`으로 바꾸고, 나머지 속성은 그대로 둔다. 단 autocomplete가 없는 칸에 추가: 로그인=`current-password`, 가입·재설정 두 칸=`new-password`(비밀번호 관리자가 type과 무관하게 칸을 식별하도록).

## 범위 밖 (손대지 않음)

연동 비밀값·API 키: `settings/credential-form.tsx:211`(쿠팡 로그인, 이미 토글 있음), `settings/ai-settings-form.tsx:329`, `sc/settings/osmu-connections.tsx:154`, `inquiry/inquiry-mailbox-card.tsx:232`, `admin/platform-google-card.tsx:178`, `integrations/ad-credential-form.tsx:482`, `integrations/cafe24-connect-card.tsx:247`, `integrations/coupang-api-card.tsx:466`, `integrations/space-secrets-card.tsx:466·488`, `sh/settings/naver-nbaesong-card.tsx:308`.

## 테스트

- `src/components/ui/__tests__/password-input.test.tsx`(jsdom, RTL + user-event):
  1. 기본 `type=password`, 버튼 `aria-pressed=false`, 라벨 「비밀번호 보기」
  2. 클릭 → `type=text`, `aria-pressed=true`(라벨 그대로), 다시 클릭 → 원복
  3. Form+FormField+FormControl 안에서: `getByLabelText('비밀번호')`가 input을 찾고, 검증 실패 시 input `aria-invalid=true`·포커스
  4. `<form onSubmit>` 안에서 버튼 클릭 → onSubmit 호출 0회
  5. ref 전달: `ref.current`가 input
  6. disabled면 버튼도 disabled
- 기존 `src/components/auth/__tests__/*`, settings·invite 테스트 통과.
- `NODE_OPTIONS=--max-old-space-size=8192 npx tsc --noEmit`, 변경 파일 eslint.

## visual-smoke

`/login`·`/signup` 스냅샷이 아이콘 추가로 달라진다. CI 실패 시 artifact `ui-smoke-results`의 actual PNG로 `e2e/visual-smoke.spec.ts-snapshots/{login,signup}-chromium-linux.png`를 교체하고 열어서 아이콘만 추가됐는지 확인. axe: 버튼에 aria-label이 있어 `button-name` 위반 없음.

## 위험

- 비밀번호 관리자: 표시 상태(`type=text`)로 제출하면 일부 브라우저가 자격 증명 저장 제안을 놓칠 수 있다. 기본이 숨김이고 사용자가 켠 경우에만 해당 → 수용(일반 패턴). 자동 채움은 페이지 로드 시 type=password라 영향 없음.
- autocomplete: 위 표준값 추가로 관리자 식별 보강. 기존 값이 있는 칸(invite·account-settings·admin new-password, upload off)은 유지.

## 검증

로컬 dev 서버(비-3000 포트)에서 Codex(Playwright) 390/1280px로 /login, /signup, /reset-password: 아이콘 표시, 토글, 미제출, Tab 이동. 제출 금지.

## 롤백

PR 단위 revert. 스키마·API 변경 없음.

## Codex 리뷰 (adversarial-review, 지적 3건 — 반영 2, 부분 반영 1)

1. [high] admin 지역 래퍼가 FormControl id/aria/ref 유실 → **반영**: 지역 컴포넌트 삭제, 공용을 직접 자식으로. 테스트에 `FormControl`+`FormLabel` 경로(라벨 연결·aria-invalid·ref 포커스) 케이스 추가.
2. [high] 표시 상태 제출 시 비밀번호 관리자 저장 누락 가능 → **부분 반영**: autocomplete 표준값 추가. 실제 제출·저장 검증은 **보류** — 작업 지시상 실제 계정 비밀번호 입력·제출 금지. 기본이 숨김이고 사용자가 켠 경우에만 해당. 보고에 NOT VERIFIED로 남김.
3. [medium] 라벨 변경 + aria-pressed 상충 → **반영**: WAI-ARIA APG 토글 버튼 규칙대로 라벨 「비밀번호 보기」 고정 + aria-pressed. (지시의 「보기/숨기기」 라벨 전환과 다름 — 보고에 명시)
