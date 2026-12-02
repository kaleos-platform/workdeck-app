# 운영 어드민 모바일 사용성 개선 계획

시안: `docs/design/plans/admin-mobile/` (에디 승인 2026-12-03 — 목록 표 A안, 헤더 제안안, (a)(d) 제안안)

## 목표

- 390px 폭 휴대폰에서 `/auth/mfa`와 `app/admin/**`를 손가락으로 무리 없이 쓰게 한다.
- **sm(640px) 이상 화면은 지금과 같아야 한다.** 헤더만 md(768px) 기준으로 나눈다(앱 `mobile-navigation.tsx`와 같은 기준).
- 새 시각 스타일 없음. 기존 `src/components/ui` 프리미티브와 DESIGN.md 안에서 배치만 바꾼다.

## 변경 파일

### (a) 인증 화면 — 1개

- `src/components/auth/mfa-step-up.tsx`: 컨테이너 `px-4 sm:px-0` 추가. 코드 입력칸 `h-11 sm:h-9`, [확인] `w-full sm:w-auto` + `h-11 sm:h-9`. 로그아웃 링크 `min-h-11 sm:min-h-0`.
  - 사용처는 `app/auth/mfa/page.tsx` 하나(앱·어드민 공용). 앱의 저장 전 인증 대화상자(`mfa-step-up-dialog.tsx`)는 별도 컴포넌트라 영향 없음. 앱 사용자에게 바뀌는 건 모바일 여백·버튼 폭뿐.

### (b) 어드민 헤더·여백 — 4개(새 파일 1)

- `app/admin/layout.tsx`:
  - 헤더 `md` 미만: `AdminMobileNav` + 현재 화면 이름 + `ThemeToggle` 한 줄(h-14). 기존 제목·가로 nav·`AdminUserMenu`는 `hidden md:flex`로 감싸 md 이상에서 지금과 같게.
  - `main`: `p-4 sm:p-8`.
- `src/components/admin/admin-mobile-nav.tsx`(새): 클라이언트 컴포넌트. props `items`(서버에서 `visibleAdminNav(permissions)` 결과 그대로 전달 — 권한 판정 새로 안 함), `email`.
  - `Sheet side="left"` + `SheetTitle`/`SheetDescription`(sr-only), 트리거 `Button size="icon" aria-label="메뉴 열기"` 44px.
  - 항목은 `Link`, `min-h-11`, 현재 경로 `aria-current="page"` + 강조. 현재 경로 판정: `/admin`은 정확히 일치, 나머지는 prefix 일치(`/admin/users/123` → 사용자).
  - 링크 클릭 시 닫기, md 이상으로 넓어지면 닫기(`mobile-navigation.tsx`와 같은 처리).
  - 아래쪽: 이메일, 계정 설정 링크, 로그아웃 버튼.
  - 현재 화면 이름도 이 컴포넌트가 트리거 옆에 그린다(`usePathname` 필요).
- `src/components/admin/admin-user-menu.tsx`: 로그아웃 처리 함수를 `useAdminSignOut()` 훅으로 내보내 모바일 Sheet와 공유(중복 구현 방지). 화면은 그대로.
- `src/components/admin/metric-cards.tsx`: `grid-cols-2 gap-3 sm:gap-4`(sm·lg 클래스는 유지). 2열에서 긴 보조 문구가 줄바꿈돼도 카드가 깨지지 않는지 390 캡처로 확인.

### (c) 목록 표 A안 — 3개 + 고정 열 4개

- 행 목록은 `sm:hidden`, 기존 표는 `hidden sm:block` 래퍼. **표 마크업·열·동작은 바꾸지 않는다.** 행 목록은 표와 같은 데이터 배열을 쓴다.
- `src/components/admin/users-table.tsx`: 행 = `Link href=/admin/users/:id`(이메일, 이름, 대표 소속·권한, 가입일, 2단계 인증). 정렬은 모바일에서 `Select`(정렬 기준·방향) 하나로 제공해 동작 동등성 유지. 「더 보기」 버튼은 공용이라 그대로.
- `src/components/admin/leads-table.tsx`: 행 = 버튼(회사·업무·인원, 담당자, 상태 라벨, 접수 시각, 가입 여부). 누르면 `Sheet`(w-full) 안에 표 행과 **같은 컨트롤**: 상태 `Select`, 메모 `Textarea`+[메모 저장], 가입 링크(`LeadInviteDialog` 또는 안내 문구), 마지막 발송 시각, 연락처·이메일·유입 경로. 저장 로직은 `LeadRow`에서 `useLeadEditor(lead)` 훅으로 빼서 표 행과 Sheet가 공유.
  - 빈 상태: 지금 문구가 1490px 표 가운데라 모바일 화면 밖에 있다 → 행 목록에 같은 문구 표시.
- `src/components/admin/errors-table.tsx`: 행 = 버튼(우선순위 Badge, 제목, 서비스·발생·사용자·마지막, 처리 단계 Badge). 누르면 기존 상세 `Sheet`(`setOpenId`) — 이미 `ActionButtons inSheet`가 있어 동작이 다 들어 있다. 처리 단계 Badge 렌더는 `StageBadge` 컴포넌트로 빼서 표·행 공유. 행 안 외부 링크(Sentry·PR·이슈)는 Sheet 안 링크로 대체(행 전체가 버튼이라 중첩 인터랙티브 금지). 정렬은 users와 같이 모바일 `Select`. Sheet 폭 `w-full sm:max-w-md`. 빈 상태 문구는 행 목록에도 표시.
- `src/components/admin/feedback-table.tsx`: **이미 `md:hidden` 행 목록이 있다 — 변경 없음.**
- 식별 열 sticky + 불투명 배경(§3.2)만: 390에서 실제로 가로 스크롤이 생긴 표만 — `billing-dashboard.tsx`(2), `operators-table.tsx`, `opening-migrations-queue.tsx`, `templates-list.tsx`. `Table` 컴포넌트 기본 스크롤 컨테이너를 그대로 쓰고 바깥 `overflow-x-auto`를 새로 두지 않는다.
  - 넘침이 없던 표(billing-space-detail 등)·이미 sticky가 있는 표(subscriptions, hiring-upload-sweep)는 손대지 않는다.

### (d) 상세·동작 — 2개 (+ operators는 위와 같은 파일)

- `src/components/admin/user-detail.tsx`:
  - 머리: `flex-col sm:flex-row`, 이메일 `break-all`, Badge 아래 줄.
  - 기본 정보 `grid-cols-1 sm:grid-cols-4`(지금 `grid-cols-2 sm:grid-cols-4`).
  - 멤버십: `sm:hidden` 행 목록(Space 이름·유형, 역할 `Select`, 설치 deck, 구독 상태, [제거]) + 표는 `hidden sm:block`. 같은 `changeRole`·`removeMembership` 호출.
  - 추가·생성 폼: `Input w-full sm:w-80`, 버튼 `w-full sm:w-auto`.
  - 위험 구역: 행마다 `flex-col gap-3 sm:flex-row sm:items-center sm:justify-between`. Switch에 `aria-label="계정 정지"`. [계정 삭제] `w-full sm:w-auto`.
- `src/components/admin/operators-table.tsx`: 권한 수정 Dialog 하단 `DialogFooter` 안 버튼 묶음을 모바일 세로 전체 폭(`flex-col-reverse sm:flex-row`).
- `src/components/admin/template-block-editor.tsx`: 블록 머리줄 `flex-wrap`, 아이콘 버튼 `size-11 sm:size-8`(icon-sm 유지는 sm 이상), 위·아래·삭제 아이콘 버튼에 `aria-label` 추가(지금 없음). 페이지 413px 넘침은 먼저 원인 요소를 측정해(`getBoundingClientRect().right > 390`) 그 요소만 고친다.

합계: 수정 14 + 새 파일 1 = 15개(+ 테스트).

## 단계

1. (a) MFA — 테스트 `mfa-step-up.test.tsx`는 클래스 검사가 없어 그대로 통과 예상. 확인만.
2. (b) 헤더 — `admin-mobile-nav.test.tsx` 새로: 권한 있는 항목만 렌더(전달받은 items 그대로), 현재 경로 `aria-current`, 트리거 `aria-label`. `layout.test.tsx`에 `AdminMobileNav` mock 추가.
3. (c) 목록 — 기존 테스트(`leads-table`, `errors-table`, `feedback-table`)가 jsdom에서 표와 행 목록을 동시에 렌더해 같은 텍스트가 두 번 나온다 → 표 검사는 `within(getByRole('table'))`로 좁힌다. 새 테스트: leads 모바일 Sheet에서 상태 변경·메모 저장이 표와 같은 PATCH를 부르는지, errors 행 클릭이 상세 Sheet를 여는지, users 모바일 정렬 Select가 `onSort`와 같은 요청을 만드는지.
4. (d) 상세 — `user-detail-*.test.tsx` 같은 방식으로 `within` 보정. 위험 구역 Switch `aria-label` 검사 1개.
5. sticky 4개 파일.
6. 검증(아래) → 커밋 → develop PR.

## 검증

- `npm run lint`, `npx tsc --noEmit`, `npx jest src/components/admin src/components/auth app/admin`.
- 로컬 dev(운영자 권한 QA 계정 임시 승격, ADMIN_REQUIRE_MFA=false, 3개 URL 같게)에서 390×844와 1280×800으로 바뀐 화면 전부 캡처: mfa, 대시보드(+메뉴 Sheet 열림), 사용자, 사용자 상세, 도입 신청(+Sheet), 의견, 오류, 결제, 운영자 권한(+Dialog), 오프닝 이전, 템플릿, 템플릿 상세. 다크: mfa·대시보드·도입 신청.
- 데스크톱 회귀: 1280 캡처를 변경 전 1280 캡처(같은 데이터)와 나란히 비교. 자동 보조로 1280에서 `header` 높이·`main` padding·표 열 수가 전후 같은지 숫자로 비교.
- 390에서 페이지 넘침(`scrollWidth > clientWidth`) 0, 메뉴·행·주요 버튼 높이 44px 이상을 스크립트로 측정.
- 권한: 권한 1개만 가진 운영자 상태에서 모바일 Sheet 메뉴가 「대시보드 + 그 메뉴」만 보이는지 확인(dev DB QA 계정 `adminPermissions` 임시 조정 후 원복).
- axe(serious·critical 0) — 메뉴 Sheet 열린 상태 포함.
- 도입 신청·오류는 dev 데이터가 없다 → 단위 테스트로 행 목록·Sheet 동작을 보장하고, 캡처는 빈 상태로 확인. 오류는 `SENTRY_API_TOKEN`이 없어 화면 캡처 불가(테스트로만 확인)라고 보고에 적는다.

## 위험과 롤백

- 데스크톱 회귀: 모든 모바일 변경을 `sm:`/`md:` 미만에만 걸고, 표 마크업은 바꾸지 않는다. 1280 전후 비교로 확인.
- 행 목록과 표의 동작 차이: 행 목록이 같은 훅·핸들러를 호출하게 하고 테스트로 PATCH·Sheet 열림을 확인.
- `/auth/mfa`는 앱 사용자도 쓴다: 모바일 여백·버튼 폭만 바뀌고 로직 변경 없음.
- 롤백: develop PR 한 개를 revert. DB·API·스키마 변경 없음.
- dev 부작용: QA 계정 운영자 승격·권한 조정은 끝나면 `platformRole=null, adminPermissions='{}'`로 원복. `/auth/mfa` 등록 화면 방문으로 생기는 미검증 TOTP factor는 삭제.

## 범위 밖

- 결제 Space 상세(17열, 390에서 넘침 없음), 플랫폼 연동 `code` 블록(이미 자체 스크롤), 의견 상세(dev 데이터 없음 — 레이아웃 여백 변경만 받음).

## Codex 계획 리뷰 반영 (adversarial-review, 지적 5건 — 반영 5)

1. [high] 오류 상세 Sheet에 PR 링크가 없다 → Sheet에 표와 같은 조건(`stage==='pr' && autofix.prUrl`)의 PR 링크 추가. 모바일 행 안에는 링크를 두지 않고 Sheet에서 Sentry·PR·분석 이슈 세 링크를 모두 연다. 테스트로 세 링크 노출 확인.
2. [high] QA 계정 원복 → 이 계정(`qa-1776810183`, id `0494a88e…`)의 변경 전 값은 1단계 시작 때 조회해 둔 `platformRole=null`, `adminPermissions='{}'`다(다른 값이 아님을 확인함). 검증 실패·중단 때도 같은 값으로 되돌리고 조회로 확인한다. TOTP factor는 실행 전 목록을 적어 두고 실행 뒤 새로 생긴 unverified만 지운다.
3. [medium] 사용자 모바일 행에 가입 경로·전체 소속이 빠짐 → 행에 가입 경로와 `SpaceCell`(대표 외 N + 툴팁 대신 전체 소속을 줄로)도 넣어 표와 정보 동등하게.
4. [medium] 데이터 있는 Sheet·중간 폭 검증 → dev DB에 가짜 도입 신청 2건(예시상사 등, 실데이터 아님)을 넣어 행 목록·Sheet·상태/메모 저장을 브라우저로 확인하고 끝나면 지운다. 오류는 Sentry 토큰이 없어 서버 렌더 데이터를 만들 수 없음 → 단위 테스트로만(보고에 명시). 폭은 390·639·640·767·768·1280 확인, `npm run build` 추가.
5. [medium] 행에서 연 Sheet 포커스 복귀 → Radix Dialog는 닫힐 때 열기 전 포커스 요소로 되돌린다. 행 버튼을 클릭/Enter로 연 뒤 Escape로 닫아 포커스가 행으로 돌아오는지 브라우저에서 확인하고, 안 되면 `onCloseAutoFocus`로 명시 복귀. 메뉴 Sheet도 키보드 열기·Escape·복귀 확인.

## 구현 후 코드 리뷰 반영 (opus 리뷰, 지적 7건 — 반영 7)

- 식별 열 sticky가 데스크톱에서도 걸려 행 hover 색을 가리고 카드 안 표에 색 띠 → `max-sm:` 접두로 모바일만, 카드 안 표(billing)는 `bg-card`.
- 오류 Sheet 동작 버튼 32px → Sheet 안에서 `h-11 sm:h-8`.
- 템플릿 블록 머리줄 `flex-wrap`이 데스크톱 줄바꿈을 바꿈 → `sm:flex-nowrap`.
- 도입 신청 메모 상태가 표·모바일 두 벌 → `lead.memo` 바뀌면 다시 맞춤(`useEffect`).
- 도입 신청 모바일에 가입일 누락 → 추가, 표 행도 `LeadInviteSlot` 공유.
- 사용자 「더 보기」 36px → `h-11 sm:h-9`.
- 추가: 사용자 필터 3개·멤버십 추가 역할 Select에 aria-label이 없어 axe `button-name` 위반 → 추가.
