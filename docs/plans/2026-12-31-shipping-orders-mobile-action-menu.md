# 배송 주문 목록 모바일 작업 메뉴

2026-12-31 · `origin/develop` `da4944d6` 기준 · 에디 승인 B안 · 구현 기준

[시안과 결정](../design/plans/shipping-orders-mobile/plan.md) · [폭별 비교 HTML](../design/plans/shipping-orders-mobile/wireframe.html) · [360px 비교 PNG](../design/plans/shipping-orders-mobile/wireframe.png) · [현재 화면](../design/plans/shipping-orders-mobile/current/) · [#2051 실측과 후속 과제](./2026-12-31-table-scroll-affordance.md#4-후속-과제--이번-구현과-44px-단언에서-제외)

## 1. 목표와 경계

`app/d/seller-ops/shipping/orders/page.tsx:146–190`의 묶음별 주문 상세와 전체 검색 결과가 대상이다. 모바일에서도 행끼리 비교하고 어느 열에서나 작업할 수 있도록 두 고정 열을 유지한다. 360px에서 현재 123px인 가운데 창을 **175px 이상**으로 넓힌다. 작업은 메뉴를 열고 항목을 선택하는 두 번의 탭으로 시작한다.

| 조건 | 묶음별 상세의 오른쪽 고정 열 | 전체 검색 결과 |
| --- | --- | --- |
| sm 미만, 일반 묶음 | 약 52px에 44×44px ⋯ 하나. 개인정보 보기·숨기기, 수정, 배송 등록에 재등록 | 첫 열의 개인정보 버튼만 44×44px |
| sm 미만, N배송 자동 수집 | 같은 52px와 ⋯ 하나. 메뉴에는 개인정보 보기·숨기기 한 항목만 표시 | 검색 표의 기존 행 동작 유지 |
| sm 이상, 일반 묶음 | 기존 106px 기준 폭과 28px 인라인 버튼 3개, 원래 순서·아이콘·title 유지 | 기존 버튼과 행 높이 유지 |
| sm 이상, N배송 자동 수집 | 기존 106px 기준 폭에 보기·숨기기 버튼 하나만 유지 | 기존 표시 유지 |

sm은 현재 프로젝트의 40rem 경계다. 기본 639px까지 모바일이고 640px부터 기존 배치다. 작업 수나 처리 중 상태에 따라 열 폭을 바꾸지 않는다. N배송 판정은 주문 유형이나 표시명 대신 기존 `batchSource === 'NAVER_API'`를 사용한다. 출처는 `app/api/sh/shipping/batches/[batchId]/orders/route.ts:18,267`에서 내려온다. 교환 주문을 별도 권한으로 취급하지 않는다.

재등록 진행 상태와 포커스 처리를 제외한 기존 작업 핸들러, 다이얼로그 내부, 조회·저장 데이터, API, DB, 개인정보 캐시, 상품 매칭·수량 변경, 배송 묶음 목록과 공용 UI는 변경하지 않는다. 모바일 카드나 Sheet 전환은 제외한다.

## Codex 리뷰: 지적 2건 — 반영 2

- [high] 상세 표의 단일 `cloningId`를 진행 중 주문 ID Set으로 바꾼다. 메뉴와 인라인 버튼에서 각 행을 독립적으로 막고 요청 종료 시 그 ID만 해제한다. A 지연 → B 시작 → A 재선택에서 A의 clone은 1회다.
- [medium] 수정 메뉴를 연 주문 ID를 부모에 보관한다. 취소 또는 저장 후 재조회가 끝난 시점에 같은 행이 있을 때만 ⋯로 복귀하고, 행 소실이나 조회 실패 시 복귀 대상을 폐기한다.

후속 과제 — 서버가 처리한 뒤 응답이 유실된 요청의 재시도 중복 방지는 서버 idempotency 설계로 별도 검토한다.

## 2. 코드 조사와 구현 순서

### 2.1 고정 열과 가운데 창

- `src/components/sh/shipping/order-detail-table.tsx:139–151,444–461,588–628`에서 작업 열의 th와 td에 동일하게 모바일 폭 52px, 좌우 패딩 각 4px를 적용한다. `w-[52px] px-1 sm:w-[106px] sm:px-2`를 기준으로 잡고 트리거는 중앙에 배치한다. 공용 `TableCell`의 기본 좌우 8px를 그대로 두면 44px가 들어가지 않는다.
- 모바일 열 지정 폭의 합은 1052px다. 기존 `table-fixed`에서 최소 폭 1110px를 그대로 두면 58px가 열들에 재분배될 수 있다. 비례 배분 시 받는분과 작업은 약 101px와 55px가 되어 가운데가 약 170px에 그친다. **모바일만** `min-w-[1052px] sm:min-w-[1110px] 2xl:min-w-[1180px]`로 맞춘다. 주소 186px를 포함한 나머지 열의 지정 폭과 순서는 유지한다.
- 아래는 설계값이다. 표 안쪽은 화면에서 양옆 16px와 테두리 2px를 뺀 폭이다. 합격 여부는 헤더와 실제 행의 고정 셀 경계로 판정한다.

| 화면 | 표 안쪽 | 받는분 | 작업 | 가운데 예상 | 처음 보이는 내용 |
| ---: | ---: | ---: | ---: | ---: | --- |
| 360 | 326 | 96 | 52 | 178 | 받는분·전화, 주소 열 178px, ⋯ |
| 390 | 356 | 96 | 52 | 208 | 받는분·전화, 주소 전체, 배송메시지 22px, ⋯ |
| 414 | 380 | 96 | 52 | 232 | 받는분·전화, 주소 전체, 배송메시지 46px, ⋯ |

### 2.2 #1985의 행 메뉴 패턴 재사용

`git grep`과 #1985의 변경 파일에서 확인한 선례는 `src/components/finance/accounts-manager.tsx:628–759`의 `RowActionButtons`다. 이 화면은 계정 관리 전용이므로 배송 화면에서 가져다 쓰지 않는다. `src/components/ui/dropdown-menu.tsx:8–77`의 기존 Radix 기반 컴포넌트로 같은 패턴을 적용한다. 회귀 검사 선례는 `e2e/mobile-finance.spec.ts:79–126`이다.

1. `order-detail-table.tsx`의 행 작업만 파일 안의 작은 컴포넌트로 분리한다. 주문 ID로 행을 식별하고, 모바일 메뉴와 기존 인라인 버튼이 같은 허용 조건·비활성 값·콜백을 공유한다. 화면 폭에 맞는 조작부만 렌더하고 데스크톱은 기존 버튼 간격, title 툴팁, `TooltipProvider`와 `TruncatedCell`의 전문 보기를 유지한다.
2. 모바일은 제어형 `DropdownMenu`와 `DropdownMenuTrigger asChild` 안에 `Button` 하나를 둔다. `type="button"`, `variant="ghost"`, `size="icon"`, `size-11 shrink-0 sm:hidden`, `MoreHorizontal`을 사용한다. 접근 가능한 이름은 주문번호와 행 위치로 구분하고, 번호가 없거나 중복돼도 식별되게 한다. 복호화된 이름이나 전화번호는 라벨에 추가하지 않는다.
3. `DropdownMenuContent align="end"`를 포털에 띄우고 뷰포트 충돌 회피와 사용 가능 높이 내 스크롤을 유지한다. 시안의 식별 줄은 기존 마스킹 표시와 주문번호만 사용한다. `DropdownMenuItem`은 한 줄 44px 높이와 최소 폭 44px를 확보한다. 키보드와 터치 모두 `onSelect`에서 한 번만 호출한다. 트리거 자체는 작업을 실행하지 않는다.
4. #1985처럼 열려 있을 때만 `DropdownMenuPortal`에 투명한 바깥 탭 영역을 둔다. 헤더와 셀 위, 메뉴 아래인 z-40으로 두고 `onPointerDown`에서 기본 동작을 막고 닫아 WebKit에서도 뒤쪽 행을 실행하지 않는다. 메뉴는 공용 z-50을 유지한다. 메뉴가 열린 채 sm 이상으로 바뀌면 열린 상태와 포털을 함께 해제한다. 행이 사라질 때에도 이벤트 구독과 복귀 예약을 정리한다.

| 선택 | 기존 연결점 | 유지할 결과 |
| --- | --- | --- |
| 개인정보 보기 / 숨기기 | `order-detail-table.tsx:282–302,590–603`의 `handleDecryptInline(order.id)` | 한 항목의 라벨과 아이콘만 전환한다. 해당 행 복호화 중에는 이 항목만 비활성화한다. 숨기기는 재요청하지 않는다. |
| 수정 | `:323–326,604–614,662–689`의 `openEditDialog(order)` | 기존 주문 수정 창에 선택한 행을 전달한다. 창 자체가 열릴 때 복호화한다. 메뉴에서 중복으로 조회하지 않는다. |
| 배송 등록에 재등록 | `:328–342,615–625`의 `handleReregister(order.id)` | 해당 행 복제 중에는 재등록을 비활성화한다. 성공하면 기존 등록 화면으로 이동하고 실패하면 기존 오류 처리와 재시도를 유지한다. |

**포커스 복귀** — Escape, 바깥 탭, 보기·숨기기와 이동 없는 종료는 같은 행의 ⋯로 돌아간다. 기본 닫기 포커스를 사용하고 바깥 탭에서도 복귀를 검증한다. 수정 선택 직전에 부모가 행의 주문 ID를 기억하고, 메뉴의 `onCloseAutoFocus`는 이때만 기본 동작을 막는다. 다이얼로그 종료와 `loading=false`를 모두 확인한 뒤 해당 주문의 ⋯가 있을 때만 `focus({ preventScroll: true })`한다. 재조회 실패로 이전 데이터가 남아도 포커스를 옮기지 않는다. 주문이 목록에서 사라지거나 묶음이 바뀌거나 데스크톱으로 전환된 경우도 검색 입력 등 다른 요소로 보내지 않는다.

### 2.3 검색 결과와 #2051 유지

- `src/components/sh/shipping/order-search-results.tsx:206–255`의 첫 열 145px 안에 이름·전화를 한 묶음으로 두고 옆에 44×44px 보기 버튼을 배치한다. 모바일은 여백을 줄이고 텍스트에 `min-w-0`와 말줄임, 버튼에 `shrink-0`을 적용한다. 긴 이름과 번호가 버튼 아래로 들어가지 않게 한다. sm 이상에서는 기존 이름 옆 14px 아이콘과 두 번째 줄 전화 배치를 보존한다.
- 기존 `stopPropagation()`, `isDecrypting`, 보기·숨기기 title 및 `handleDecryptInline(o.id)`를 유지한다. 버튼은 개인정보만 전환하고 나머지 행은 배송 상세를 연다. 상세 다이얼로그 내부의 별도 버튼(`:293–306`)은 대상 밖이다.
- `order-table-frame.tsx:18–34`와 `use-table-scroll-edges.ts`의 행 존재 조건, 실제 스크롤 영역·표 관찰, 시작·중간·끝 판정은 재사용한다. `sticky left-0/right-0`, 불투명 배경, 헤더 z-30과 본문 z-20을 보존한다. `order-table-frame.module.css:1–23`의 5px 그림자는 **sm 미만 작업 열 왼쪽만 4px**로 맞춰 버튼 패딩 안에 둔다. 받는분 오른쪽과 검색 표 양끝의 처리 및 `pointer-events: none`은 유지한다.
- 모바일에 데이터가 있으면 첫 렌더부터 「옆으로 밀어 더 보기」 공간을 확보한다. 끝에서 `invisible`로 숨기며 로딩·빈 결과·colspan 상태는 안내와 경계 모두 끈다. 메뉴 개폐로 표 위치와 가로 스크롤이 바뀌지 않아야 한다.

## 3. 검증 계획

### 모바일 e2e

`e2e/mobile-shipping-orders.spec.ts`와 기존 `e2e/fixtures/mobile/pages/shipping-orders/page.tsx`를 사용한다. #2051의 360px 본문 버튼 3개를 세는 검사(`:117–127`)는 모바일 트리거 1개와 실제 메뉴 항목 검사로 교체한다. 숨겨진 데스크톱 DOM까지 세지 않도록 행 범위와 접근 가능한 역할을 사용한다.

- [ ] Chromium·WebKit의 360·390·414·639px에서 일반 묶음과 N배송을 가짜 응답으로 연다. 일반은 트리거 1개와 항목 3개, N배송은 트리거 1개와 보기·숨기기 1개다. 수정·재등록이 제한된 행의 메뉴에는 두 항목이 없어야 한다.
- [ ] `e2e/fixtures/mobile/screen.ts:32`의 `expectTouchTargets`로 ⋯, 포털 내부 각 활성 menuitem, 검색 결과의 개인정보 버튼에 **44px 이상 실측과 중심 및 상하좌우 21px hit-test**를 적용한다. 비활성 항목은 크기·비활성·호출 없음으로 따로 검증한다. 시작·중간·끝의 고정 열 버튼이 그림자에 가리지 않는지 확인한다. 검사 도중 자동 스크롤이 생기면 원래 위치를 복원하고 다시 경계를 확인한다.
- [ ] 360px에서 헤더와 각 본문 행의 `작업.left - 받는분.right`가 시작·중간·끝 모두 **175px 이상**이어야 한다. 두 고정 열 폭과 좌우 경계, 표 실제 폭도 기록한다. 390·414px는 위 예상 폭과 대조한다. 행이 많거나 이름·주문번호가 길어도 마지막 행 메뉴가 화면 안에 열리는지 본다.
- [ ] 첫 탭은 메뉴만 연다. 바깥 탭·Escape, 키보드 선택, 수정 창 열기·취소 후 원래 트리거 복귀, 메뉴를 연 채 639 → 640 → 639 전환 시 포털·가림막 정리를 확인한다. 다른 행 작업이나 가로 이동이 발생하지 않아야 한다.
- [ ] 640·768·1024·1280px에서 일반 묶음의 기존 3개 버튼과 각 title, N배송의 보기 1개, ⋯ 미노출, 기존 툴팁을 확인한다. 이 구간에는 모바일 크기 단언을 적용하지 않는다.
- [ ] 검색에서 보기·숨기기는 행 상세를 열지 않고, 버튼 밖과 흐림 아래의 행 탭은 기존 상세를 연다. #2051의 첫 표시 y좌표, 시작·중간·끝·복귀의 방향별 그림자와 안내, 빈 상태, 1280 → 1440 → 1280 재측정을 그대로 통과해야 한다.

### 핸들러와 mock 경계

`openScreen`의 기존 GET 허용 목록은 유지한다. 합성 묶음별 `GET /api/sh/shipping/batches/{batchId}/orders`를 추가하고 해당 테스트 안에서만 아래 정확한 메서드와 가짜 주문 ID를 허용한다. 다른 요청은 실패시킨다. 운영 DB·폼은 사용하지 않는다.

| 동작 | mock과 관찰값 |
| --- | --- |
| ⋯ 열기·닫기 | 복호화·복제 요청 0건, 수정 창 없음. 다른 주문과 동일 번호를 가진 행도 ID로 구분한다. |
| 보기·숨기기 | 상세와 검색 각각 `POST /api/sh/shipping/orders/{id}/decrypt` 본문 없이 1회. 가짜 이름·전화·주소가 해당 행에서만 바뀌고 숨기면 마스킹 복귀, 추가 요청 0건. 실패 시 마스킹과 재시도 유지. |
| 수정 | 선택한 주문의 ‘주문 수정’ 창과 초기값을 확인한다. `order-edit-dialog.tsx:143–164`의 기존 `POST /api/sh/shipping/orders/{id}/decrypt`만 허용한다. 취소 시 PATCH·DELETE·clone 호출 0건. 저장은 해당 ID의 `PATCH /api/sh/shipping/orders/{id}`와 묶음 GET을 mock한다. 지연된 GET의 성공·행 소실·실패마다 포커스 목적지를 검증한다. |
| 재등록 | `POST /api/sh/shipping/orders/{id}/clone` 본문 없이 1회. A·B 두 ID의 요청을 보류하고 B가 먼저 끝나도 A가 차단되는지, 실패한 행만 다시 활성화되는지 검사한다. 성공 경로는 RTL에서 fetch와 `next/navigation`을 mock해 `router.push('/d/seller-ops/shipping/registration')` 1회를 검증한다. 실제 등록 화면으로 제출하지 않는다. |

`src/components/sh/shipping/__tests__/order-detail-table.rtl.test.tsx`에 메뉴 콜백, 제한 분기, 복제 성공·실패를 추가한다. `order-search-results.test.tsx`에는 버튼 전파 차단과 행 상세 분기를 추가한다. `npm run typecheck`, `npm run lint`, 관련 Jest와 아래 mobile 명령을 실행한다. 기존 lint 오류가 있으면 기준 브랜치와 변경 파일을 나눠 기록한다.

```sh
npx jest --runInBand src/components/sh/shipping/__tests__ app/d/seller-ops/shipping/orders/__tests__
npx playwright test --config playwright.mobile.config.ts e2e/mobile-shipping-orders.spec.ts
npx playwright test --config playwright.mobile.config.ts
```

CI는 `.github/workflows/ui-smoke.yml`의 fixture 복사와 빌드 절차를 따른다. 로컬은 격리 사본에서 가짜 데이터와 비-3000 포트의 `PLAYWRIGHT_BASE_URL`을 사용한다. WebKit 전후 PNG는 `/tmp/mobile-qa/ship-orders-1231/menu-before/`와 `/tmp/mobile-qa/ship-orders-1231/menu-after/`에 둔다. 360·390·414의 시작·중간·끝, 일반·N배송 메뉴, 검색 버튼, 360 다크, 640·1280 기존 버튼을 직접 열어 그림자·메뉴 잘림과 겹침을 확인한다.

## 4. 위험과 롤백

가장 큰 위험은 고정 열 폭 재분배, 포털이 닫히면서 수정 창 포커스를 가져가는 현상, 바깥 탭의 다른 행 전달이다. 가운데 폭·터치·권한·포커스 중 하나라도 실패하면 머지 전에 수정한다. 배포 후 회귀가 생기면 배송 화면의 두 표 변경, 전용 경계 스타일과 그에 맞춘 테스트를 함께 되돌린다. 기존 #2051 안내와 공용 DropdownMenu는 유지한다. API·DB 롤백은 없다.
