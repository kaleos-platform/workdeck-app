# 덱 헤더의 AI 요청 승인 표시 구현 계획

> 2027-01-01 · 에디 승인 B안 · 리뷰 반영 · 구현 시 `executing-plans`로 아래 항목을 순서대로 검증한다.

**목표** 모든 덱에서 「내 워크덱」으로 이동하지 않고 현재 Space 전체의 승인 대기 수와 최근 요청 4건을 확인한다. 결정은 기존 검토 화면에서만 한다.

**구조** 서버 컴포넌트인 `DeckShell`에 클라이언트 Provider를 한 번만 둔다. 헤더와 허브 사이드바가 같은 훅의 조회 결과를 읽는다. 기존 GET에 요약 응답을 추가하고 일반 목록과 승인·거절 동작은 유지한다.

**기술** Next.js App Router, TypeScript, Prisma, React Context, 기존 Radix Popover, Jest/RTL, Playwright.

[시안 및 역할 조사](../design/plans/deck-approval-indicator/plan.md) · [1280](../design/plans/deck-approval-indicator/png/b-1280-pop.png) · [390](../design/plans/deck-approval-indicator/png/b-390-pop.png) · [0건](../design/plans/deck-approval-indicator/png/b-390-zero-pop.png)

## 검토 결정

Codex 리뷰: 지적 3건 — 반영 2, 보류 1(200건 초과: 소규모 Space 비현실·원래 있던 한계, 후속 과제)

- 보류 · 배지 표시는 99+까지로 제한한다. 기존 승인 화면은 최신 200건까지만 조회한다. 200건 밖의 요청에 접근하는 승인 목록 페이지네이션은 후속 과제로 남긴다.
- 반영 · 주기 폴링과 탭 간 중복 억제를 도입하지 않는다. 경로 진입·이동, 승인 변경 이벤트, 목록 열기, 마지막 조회에서 30초 이상 지난 탭 복귀에 갱신한다.
- 반영 · 기존 허브와 같은 세션 기반 Space 선택을 유지한다. 두 Space의 대기를 구분하는 Route Handler 테스트와 기존 로컬 Supabase 테스트를 추가한다.

## 1. 표시 범위와 변경 파일

| 실제 경로 | 확인 결과와 변경 |
|---|---|
| `src/components/layout/deck-shell.tsx:48–60,72–99` | 서버가 현재 구성원과 Space를 해석한다. 데스크톱 Sidebar와 MobileNavigation, Header의 공통 부모에 Provider를 둔다. 일부 layout은 role을 생략하므로 선택적 props 대신 성공한 ctx의 사용자·Space·역할을 쓴다. |
| `src/components/layout/header.tsx:23–54` | 데스크톱과 모바일이 같은 Header를 쓴다. 로그인한 사용자의 `variant !== 'workdeck'`인 경우 「내 워크덱」 바로 왼쪽에 방패 버튼을 한 개 넣는다. 테마·계정 메뉴와 sales-content의 48px, 나머지 56px 헤더 높이를 유지한다. |
| `src/components/layout/mobile-navigation.tsx:32–56` | 모바일 메뉴 트리거는 Header의 형제다. 시트를 닫은 채 승인 목록을 열 수 있다. 덱 시트에 승인 메뉴를 추가하지 않는다. |
| `src/components/layout/sidebar.tsx:276–340,366–402,569–576` | workdeck의 기존 「AI 요청 승인」 RailLink와 펼침·접힘 배지는 유지한다. 자체 fetch·state·이벤트 구독을 없애고 Provider의 전체 수를 읽는다. 숨은 데스크톱 Sidebar와 모바일 시트가 함께 마운트돼도 조회는 한 번이다. |

- 적용 대상은 `app/d/{seller-ops,coupang-ads,naver-ads,finance,inquiry,recruiting,sales-content}/layout.tsx`와 `app/dashboard/layout.tsx`다. 브랜드 운영의 variant는 `seller-hub`다. 향후 추가되는 덱도 같은 조건을 따른다.
- `app/{my-deck,approvals,settings}/layout.tsx`는 모두 `workdeck`이다. 이 셸에서는 사이드바에만 표시하고 모바일은 기존 메뉴 시트에서 확인한다. 승인 페이지 본문의 필터·선택·일괄 처리용 전체 목록은 별도 조회로 유지한다.

## 2. 권한과 Space 경계

- `src/lib/api-helpers.ts:84–94,120–140`와 `app/api/agent/actions/route.ts:46–67`에 따라 현재 Space의 OWNER·ADMIN·MEMBER 모두 조회한다. 숫자는 해당 Space의 모든 덱에서 대기 중인 요청 수다. 읽기 전용 덱과 MEMBER도 포함하며 개인이 승인 가능한 건수로 표현하지 않는다. 비로그인·비구성원·Space 미확정 상태는 조회와 표시를 생략한다.
- `src/components/approvals/approval-list.tsx:63–106` 및 `approval-detail-sheet.tsx:137–145,225–244`에서 일반 결정 UI는 ADMIN·OWNER에게 제공한다. 서버 판정은 `src/lib/agent/actions/decision-policy.ts:14–37,69–88,152–158`을 유지한다. 기본 ADMIN, 한도 초과 지출 승인과 비밀값 요청은 OWNER, 문의 답장 발송은 MEMBER부터 허용한다. 전용 검토 대상은 해당 화면의 권한 검사를 거친다. 헤더에서는 결정 API를 호출하지 않는다.
- 허브와 동일하게 쿼리에 spaceId·deck을 붙이지 않고 기존 resolveRequestedSpaceContext로 세션의 현재 Space를 결정한다. 새 헤더·쿠키 계약은 없다. 요약의 count와 items 모두 서버가 확인한 같은 spaceId를 사용한다. 다른 탭이 Space를 바꾸면 이전 화면에서도 공유 쿠키 기준의 다른 Space가 조회될 수 있다. 이는 기존 허브와 공통된 한계다. 기존 SpaceFetchGuard의 전환 안내를 유지한다.
- 사용자·Space·역할이 바뀌면 Provider를 새로 마운트한다. 이전 요청·목록·수량·열림 상태를 폐기하고 401/403/404는 표시를 제거한다. 응답과 fetch는 no-store로 두고 브라우저 저장소에 남기지 않는다.

## 3. 구현 순서

### 작업 1. 기존 GET에 대기 요약 추가

- [ ] `app/api/agent/actions/__tests__/get-indicator.test.ts`에 서로 다른 Space, 여러 덱, 만료·처리된 건, 200건 초과 데이터를 넣고 아래 계약을 검증하는 실패 테스트부터 작성한다.
- [ ] `app/api/agent/actions/route.ts:46–115`의 기본 GET은 최대 200개 행과 마스킹된 payload·beforeState·result, 행위자 및 권한 정보를 반환한다. 전체 길이는 200건을 넘으면 부정확하고 배지 갱신에 이 데이터가 모두 필요하지 않다. **기존 경로에 `?status=PENDING&view=indicator&limit=4`를 추가**한다. 허브는 같은 모드의 `limit=0`으로 수량만 받는다. 요약 모드에서만 0·4를 허용하고 생략 시 4, 잘못된 값·상태는 400으로 처리한다. 기존 `?status=PENDING`의 응답과 필터 동작은 유지한다.
- [ ] 인증 후 일반 GET의 `expirePendingActions()`와 행위자 조회 전에 분기한다. `src/lib/agent/actions/execute.ts:631–635`의 전역 만료 갱신을 표시 갱신마다 실행하지 않도록 한 시점의 `{spaceId, status: 'PENDING', expiresAt: {gt: now}}`로 읽는다. 동일 스냅샷의 count와 최신 4개 조회를 사용한다(Prisma RepeatableRead). 정렬은 createdAt 내림차순, 동률은 id 내림차순이다. limit=0은 count만 수행한다.
- [ ] 응답은 `{total, items: [{id, deckKey, safeSummary, createdAt, reviewOnlyPath}]}`로 제한한다. 요청 205건이면 total=205, items는 4개다. 업무명은 `src/components/approvals/types.ts:42–52`의 DECK_LABELS를 쓰고 미등록 업무는 「기타 업무」로 표시한다.
- [ ] **개인정보 검사** `src/lib/inquiry/reply.ts:76–94`와 `src/lib/inquiry/reply-rules.ts:15–17`의 현행 요약은 브랜드명과 「문의 답장」 또는 「문의 답장」이다. 수신자와 답장 본문은 들어가지 않지만 브랜드명은 자유 입력이다. 헤더용 문구는 `src/lib/agent/actions/inquiry.ts:364–375`의 고정 제목 「문의 답장 발송」으로 통일한다. 다른 요청도 검토한 작업 정의의 정적 제목만 허용하고 미등록 유형은 「승인 요청」으로 대체한다. 원본 summary를 잘라 쓰지 않는다.
- [ ] 전용 경로 계산에 필요한 payload는 상위 4건에 한해 서버에서만 사용한다. 원문·브랜드명·이름·메일·전화·본문·실행 인자·actor·결과가 응답, DOM, title, aria-label, 로그에 남지 않는지 가상 식별 문자열로 확인한다. 기존 `get-masks-payload.test.ts`도 통과시킨다.

### 작업 2. 한 셸에서 한 번만 갱신

- [ ] 신규 `src/components/layout/approval-indicator-provider.tsx`에 조회 훅과 Context를 둔다. `deck-shell.tsx`에서 한 번 호출되도록 연결하고 `sidebar.tsx`의 기존 효과를 교체한다. 소비자는 total·items·상태·refresh를 읽는다. 모든 Provider가 서로 독립적이어야 한다.
- [ ] 최초 경로 진입과 이동, `workdeck:approvals-changed`, 목록 열기에는 바로 갱신한다. 진행 중 새 요청이 오면 이전 응답은 폐기한다. 경로 변경 시 목록은 닫는다.
- [ ] `visibilitychange`로 visible이 될 때 마지막 조회 시작 후 30초 이상 지났으면 갱신한다. 숨긴 동안 새 조회와 주기 타이머는 없다. 언마운트 때 구독과 요청을 정리한다.
- [ ] `src/components/layout/__tests__/approval-indicator.test.tsx`에서 fake timers, deferred fetch로 위 트리거별 횟수, 시트 동시 마운트, 숨김·복귀, 늦은 A 응답이 B에 나타나지 않는 경우, 권한 상실과 정리를 확인한다.

### 작업 3. 헤더 목록과 검토 화면 연결

- [ ] 신규 `src/components/layout/approval-indicator.tsx`를 `header.tsx`에 넣는다. 기존 `src/components/ui/popover.tsx`와 Button, Badge를 사용한다. 오른쪽 정렬, 뷰포트 양쪽 여백 16px, 높이 제한과 본문 스크롤로 모바일에서 전체 보기까지 접근 가능하게 한다. 목록은 업무명·안전한 요청 요약·상대 시간(방금, 5분 전 등)을 최신순으로 최대 4개 보여 준다. 상대 시간은 갱신할 때 다시 계산한다.
- [ ] `reviewOnlyPath`가 있으면 서버가 만든 허용된 내부 검토 경로로 이동한다. 현재는 `/d/inquiry/c/<conversationId>`다. 외부 URL·경로 이탈·잘못된 값은 직접 열지 않고 전체 보기로 안내한다. `app/api/agent/actions/[actionId]/route.ts:63–76`의 전용 검토 제한은 유지한다.
- [ ] 일반 요청은 `APPROVALS_PATH?actionId=<인코딩한 ID>`, 전체 보기는 필터 없는 `APPROVALS_PATH`(`src/lib/deck-routes.ts:289`, `/approvals`)로 연결한다. 링크에는 요약·Space 선택값을 넣지 않는다. 클릭 후 목록을 닫는다.
- [ ] `app/approvals/page.tsx`와 `src/components/approvals/approval-list.tsx:63–106,153–154`는 현재 로컬 selectedId만 사용한다. 페이지에서 actionId를 전달하고 현재 Space의 전체 덱 대기 목록을 새로 불러온 뒤 일치하는 건만 기존 ApprovalDetailSheet로 한 번 연다. URL만으로 타 Space 요청을 조회하지 않는다. 선택 후 쿼리를 replace로 제거해 닫기·재조회 시 다시 열리지 않게 한다. 이미 처리·만료됐거나 200건 밖이거나 타 Space인 경우에는 상세 없이 「현재 대기 목록에서 요청을 찾을 수 없습니다」를 표시한다. 조회 실패는 별도 오류로 처리한다.

## 4. 상태와 접근성

| 상태 | 헤더와 목록 |
|---|---|
| 첫 조회 | 방패만 표시하고 수량은 미확정으로 둔다. 열면 「승인 요청을 불러오는 중」과 aria-busy를 제공한다. |
| 1건 이상 | 배지에 전체 수를 표시한다. 100건 이상이면 99+로 줄이고 aria-label은 「AI 요청 승인, 대기 205건」처럼 실제 수를 읽는다. |
| 0건 | 방패 유지, 배지 숨김, aria-label은 대기 0건이다. 「대기 중인 승인 요청이 없습니다」와 전체 보기를 표시한다. |
| 갱신 중 | 갱신 결과가 나오기 전까지 같은 사용자·Space의 정상 결과를 유지한다.  |
| 네트워크·5xx·응답 형식 오류 | 숫자와 오래된 항목을 숨기고 「승인 요청을 불러오지 못했습니다」, 다시 시도, 전체 보기를 제공한다. 0건으로 처리하지 않는다. 허브는 링크를 남기고 숫자만 숨긴다. |
| 조회 권한 없음 | 방패·목록·수량과 허브 승인 링크를 숨긴다. MEMBER의 결정 권한 제한은 조회 오류가 아니다. |

- [ ] 모바일 버튼과 목록 링크의 실제 터치 영역은 최소 44×44px로 한다. 배지는 포인터와 중복 낭독을 차단한다. 버튼의 aria-expanded·aria-controls, 팝오버 접근 가능한 제목, focus-visible을 확인한다. Enter·Space로 열고 Tab·Shift+Tab으로 항목을 이동하며 Enter로 선택한다. Escape로 닫으면 방패로 포커스를 돌린다. 바깥 클릭도 지원한다. 자동 갱신은 포커스를 빼앗지 않는다.

## 5. 검증과 완료 기준

- [ ] `src/lib/__tests__/approval-indicator.e2e.test.ts`에서 실제 GET·Prisma와 두 가상 Space의 멤버십으로 범위를 확인한다. 기존 `npm run test:e2e:db`의 로컬 Supabase CI에 포함하고 외부 DB에서는 실행하지 않는다.

- [ ] Jest/RTL `src/components/layout/__tests__/approval-indicator.test.tsx`와 `src/components/approvals/__tests__/approval-list.test.tsx`에서 모든 덱 variant, 허브 중복 없음, 세 역할, 로딩·0·오류·복구, 4건 제한, 상대 시간, 키보드, 전용·일반·전체 이동 및 잘못된 ID를 검증한다. 새 GET 테스트에서 401·403·404, Space별 count·items 격리, 만료 경계와 민감 문자열 미포함을 검증한다.
- [ ] `e2e/fixtures/mobile/pages/deck-approval/page.tsx`와 `e2e/mobile-deck-approval.spec.ts`를 추가한다. `.github/workflows/ui-smoke.yml:58`의 CI 사본에만 fixture를 복사한다. 가짜 인증과 실제 헤더·Provider를 사용하고 셸의 실제 가용 폭을 재현한다. 허용된 GET 경로와 쿼리만 mock하고 예상 밖 요청과 모든 쓰기 요청은 실패시킨다. 이동 목적지도 fixture로 격리한다.
- [ ] Chromium·WebKit의 390×844와 1280×800에서 총 5건·최근 4건, 배지, 열기 갱신, 0건·비구성원·오류·재시도, 일반 상세·전용 검토·전체 보기 이동을 확인한다. 390에서는 메뉴 시트를 열지 않고 조작하고 44px 실측과 경계 hit-test를 한다. 양쪽 모두 목록·헤더 잘림, 시트 중복, 다크 모드, 허브에서 방패가 없는지 캡처한다.
- [ ] 구현 후 아래 명령을 실행한다. 마지막 명령은 CI와 같은 로컬 fixture 서버에서 실행한다.

```sh
npm run typecheck
npm run lint
npx jest --runInBand app/api/agent/actions/__tests__ src/components/layout/__tests__ src/components/approvals/__tests__
npm run test:e2e:db  # 격리한 로컬 Supabase CI 전용
npx playwright test --config playwright.mobile.config.ts e2e/mobile-deck-approval.spec.ts
```

## 6. 롤백

헤더 버튼과 Provider 연결을 제거하고 허브 Sidebar의 기존 조회·이벤트 구독을 함께 복원한다. actionId 자동 열기를 제거해도 기존 전체 보기와 수동 상세 열기는 유지한다. 구버전 클라이언트는 원래 GET을 계속 사용할 수 있으므로 요약 분기는 클라이언트 전환이 끝난 뒤 마지막에 제거한다. 혼합 배포 중 요약 계약이 맞지 않으면 오류로 처리하고 원본 summary로 대체하지 않는다. 스키마 변경·마이그레이션·데이터 복구는 없다.
