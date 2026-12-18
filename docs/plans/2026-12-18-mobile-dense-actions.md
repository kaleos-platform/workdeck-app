# 모바일 행 편집 구현 계획

> 2026-12-18 · 설계 기준 `aeaacee4` · [에디 승인 시안과 번호별 이유](../design/plans/mobile-dense-actions/plan.md) · 검토 반영 · 구현 승인
> 구현 지시 후 `executing-plans` 절차로 아래 체크리스트를 PR별로 진행한다.

**목표**는 360·390px에서 다른 행을 잘못 누르거나 대상을 잊지 않고 계정·거래·주문 한 건을 수정하는 것이다. 현재 가상 데이터 기준 계정 아이콘은 24×24px, 거래 표는 1,136px, 배송 표는 1,802px다. 페이지 넘침이 없어도 입력 대상과 식별 정보가 떨어진다.

**구조**는 Next.js App Router, React, TypeScript, Tailwind v4, 기존 shadcn/ui를 유지한다. 모바일 표시와 조작만 바꾸고 조회·저장·선택의 소유자는 유지한다. API, DB, 권한, 셸, 공용 Button·Table·Sheet 기본값에는 변경이 없다.

| 순서 | 시안                                                                            | 작업 단위                           | 완료 조건                                              |
| ---- | ------------------------------------------------------------------------------- | ----------------------------------- | ------------------------------------------------------ |
| PR 1 | [계정 A](../design/plans/mobile-dense-actions/accounts-tree.excalidraw)         | 운영 계정 트리의 행 끝 DropdownMenu | 트리를 펼친 채 허용된 동작만 실행                      |
| PR 2 | [거래 A](../design/plans/mobile-dense-actions/transactions.excalidraw)          | 확인·처리와 전체 거래의 모바일 카드 | 적요와 금액을 보며 분류·메모·중복 처리                 |
| PR 3 | [배송 B](../design/plans/mobile-dense-actions/shipping-registration.excalidraw) | 주문 요약 목록과 하단 Sheet         | 한 주문의 상품·수량을 함께 편집하고 같은 주문으로 복귀 |

[흐름도](../design/plans/mobile-dense-actions/flow.excalidraw)의 세 경로는 독립적이다. 각 PR은 직전 변경이 반영된 develop에서 시작한다. 이 문서와 승인 시안은 PR 1에 포함할 예정이다. 세 PR은 순서대로 develop에 squash 병합한다.

## Codex 계획 검토 반영 — 공통 저장 경로

- [high 1 · PR 3] `saveNewRows`의 진행 중 Promise를 페이지 ref로 공유해 매칭·업로드·완료가 같은 임시 주문을 중복 생성하지 않게 한다. 지연 중 세 진입점의 동시 요청에서 생성 POST 1회를 검증한다.
- [high 2 · PR 3] 요청 시점 상품의 안정적인 임시 키와 응답 ID를 대응시키고 변경분은 다음 저장으로 넘긴다. POST 중 추가·삭제·이름 변경을 섞어 ID와 매칭 대상이 뒤바뀌지 않는지 검증한다.
- [high 3 · PR 2] 행별 메모 저장을 직렬화하고 `handleStagingClassify`가 해당 행의 최신 저장 성공을 기다리게 한다. 실패 시 오류를 표시하고 분류를 중단한다. 지연·실패·역순 응답에서 최종 서버 메모를 검증한다.

위 세 조치는 모바일과 데스크톱이 공유한다. sm 이상 배치와 API 계약은 유지한다.

## 공통 설계와 검증 순서

- `sm` 미만만 변경한다. 639px는 모바일, 640·1280px는 기존 배치다. 360에서도 이름·적요·주문번호가 버튼에 밀리지 않게 텍스트는 줄바꿈하고 금액과 조작 폭은 보존한다. 긴 식별자는 전문을 읽을 수 있어야 한다.
- PR 1은 행 버튼만 반응형으로 분기한다. PR 2에서 `src/hooks/use-below-sm.ts`를 추가해 PR 3에서도 사용한다. `useSyncExternalStore`로 `matchMedia('(width < 40rem)')` 변경을 구독하고 해제한다. 서버와 최초 hydration은 동일한 데스크톱 스냅샷을 사용한다. 이후 편집 가능한 목록은 한 벌만 마운트한다. 숨은 입력·동일 ID·중복 포털·두 번의 조회를 방지한다.
- 모바일·PC 전환 전에 포커스 중인 메모·수량·배송 입력의 기존 blur 처리를 한 번 마친다. 포털이 남지 않도록 메뉴·시트를 닫고 목록 선택과 필터는 상위에 둔다. 저장 중인 필드 값이 이전 응답으로 덮이지 않는지 지연 응답으로 검사한다.
- 새 터치 영역은 최소 44×44 CSS px로 둔다. 작은 아이콘과 체크박스는 실제 Button 또는 연결된 label을 확장한다. 포털 내부는 해당 메뉴·시트 인스턴스에만 적용한다. 모바일 가상 키보드, 하단 안전 영역, 고정 저장 버튼과 일괄 작업 바를 고려해 마지막 입력까지 스크롤 가능하게 한다.
- 각 PR마다 아래 순서로 실패 증거, 구현, 성공 증거를 남긴다. 운영 데이터·운영 제출 없이 가상 응답으로 검사한다.

## PR 1 — 운영 계정 트리

**대상**은 `/d/finance/accounts`의 `app/d/finance/accounts/page.tsx`가 렌더하는 `src/components/finance/accounts-manager.tsx`다. 수정은 이 파일의 `CategoryTree`, `Lvl1Row`, `SubAccountRow`, `RowActionButtons`, `FlowRoleInline` 주변으로 한정한다. `src/components/finance/edit-category-dialog.tsx`의 기존 `EditCategoryDialog`를 재사용한다.

- [ ] **실패 테스트** — `src/components/finance/__tests__/accounts-manager.rtl.test.tsx`를 추가한다. 자식이 없는 비용 대분류, 거래가 연결된 하위 항목, 비활성 항목, 기본·사용자 이체를 구성한다. 메뉴 항목별 호출 대상 ID, 취소 시 DELETE 0회, 승인 시 1회, 활성 상태 반전과 재조회, 편집창 열기를 검사한다. `e2e/mobile-finance.spec.ts`에서 현재 행 끝 메뉴가 없어 실패하는 것을 확인한다.
- [ ] **① 트리** — 펼치기·접기, 손익 분류 드롭다운, ⋯를 형제 버튼으로 분리한다. 트리의 `expanded`와 행의 `editOpen`을 그대로 쓴다. 수입·지출의 1단계는 자식이 없어도 펼쳐 하위 항목을 추가할 수 있다. 이체는 펼치지 않는다. 사용 중·비활성·고정/변동·하위 수 표시, 대분류 추가, 자동 분류 규칙과 회계용 내보내기를 유지한다.
- [ ] **② 메뉴** — `RowActionButtons`의 기존 콜백과 `canEdit`, `canDelete`, `isActive`, `editLabel`을 데스크톱 아이콘과 모바일 메뉴가 함께 쓴다. `src/components/ui/dropdown-menu.tsx`의 트리거에 ‘택배 수수료 작업’처럼 대상명을 넣는다. 메뉴 선택으로 기존 편집창을 열고 취소·완료 후 해당 트리거로 포커스를 돌린다. 바깥 탭은 메뉴만 닫는다.
- [ ] **③ 허용 범위와 삭제** — 1단계 편집·삭제 조건은 `isGroup || !node.isSystem`이다. 기본 이체는 활성화·비활성화만, 사용자 이체는 편집·삭제도 제공한다. 대분류는 ‘이름 변경’, 하위 항목은 ‘편집’이다. 기존 하위 행은 두 동작을 모두 전달한다. 지출 하위의 원가 성격, 같은 유형의 활성 대분류로 이동, 대분류 손익 역할을 보존한다. 서버 `app/api/finance/categories/[id]/route.ts`는 표준 항목의 이름 변경·삭제를 거부하므로 UI 분기와 별개로 오류도 유지한다.
- [ ] 삭제는 구분선 아래에 두고 기존 각 행의 `handleDelete`와 브라우저 `confirm`을 그대로 호출한다. 자식 있는 대분류는 하위 수·연결 거래 수, 사용 중 하위 항목은 분류 해제·거래 보존·비활성화 대안을 알린다. 그 외에는 해당 이름을 확인한다. 실패 시 성공 처리하지 않는다.
- [ ] **통과 확인** — 360·390에서 긴 이름과 메뉴를 열어 44px·겹침·메뉴 외부 탭·편집창 전환을 검사한다. 640·1280에서는 기존 아이콘이 보이고 새 트리거는 비노출이어야 한다. 모바일 트리거를 CSS로 숨길 때 열린 포털도 닫히도록 폭 변경을 검사한다. 기존 탭·내보내기·펼치기 검사도 유지한다.

## PR 2 — 거래 내역

**대상**은 `app/d/finance/transactions/page.tsx`의 `/d/finance/transactions`다. `src/components/finance/transactions-view.tsx`의 두 패널과 행을 수정한다. 새 `src/components/finance/mobile-transaction-card.tsx`는 식별 정보·선택·편집 슬롯·더보기 배치만 맡는다. `src/components/finance/category-combobox.tsx`는 모바일 팝오버 항목 크기가 필요할 때만 선택적 스타일을 받는다. `src/components/finance/use-shift-select.ts`는 재사용한다.

- [ ] **실패 테스트** — `src/components/finance/__tests__/transactions-view.rtl.test.tsx`에 동일 적요·서로 다른 ID, 미분류, 중복, 부채 연결 거래를 넣는다. `src/hooks/__tests__/use-below-sm.test.ts`에 최초 스냅샷·폭 전환·구독 해제를 추가한다. `e2e/mobile-finance.spec.ts`의 빈 목록 검사를 유지하고 두 탭에서 데이터가 있는 모바일 카드가 없어 실패하는 사례를 추가한다.
- [ ] **① 한 행 한 상태** — `TransactionsView`의 `stagingRows`, `txnRows`, 필터·정렬·확인창을 유지한다. `StagingPanel`과 `TransactionsPanel`에서 기존 행 props를 한 번 구성하고 같은 ID·순서로 카드 또는 표에 전달한다. `StagingRow`와 `TransactionRow` 안의 분류·추천·메모 등은 공용 조각으로 뽑아 한 번만 렌더한다. 별도 카드 배열, 카드별 fetch, 행 전체 선택 클릭을 만들지 않는다.
- [ ] 적요·부호 있는 금액·날짜·출처·거래후잔액·상태·규칙·변경 전 값·부채 정보를 잃지 않는다. ‘확인·처리’의 상태 필터·건수·검색·업로드 파일 관리, ‘전체 거래’의 URL 초기값·기간·계좌·다중 계정과목·수입/지출·분석 범위·이체 제외·합계·더 보기를 유지한다. 표 헤더의 날짜·출처·적요·금액·거래후잔액·계정과목·상태 정렬은 모바일 목록 위의 정렬 기준 선택과 방향 전환으로 기존 `onSort`에 연결한다.
- [ ] **② 분류와 저장** — `CategorySelect`의 계정과목 불러오기·추가·환불 방향과 `SuggestCell`의 규칙·AI 추천을 보존한다. ‘확인·처리’는 직접 선택과 추천 적용 모두 `handleStagingClassify` → `ClassifyConfirmDialog` → 적용 시에만 `handleClassifyConfirmApply`로 분류·메모·규칙 선택을 PATCH한다. 규칙 저장 기본값은 해제다. 응답의 `siblingIds`가 있으면 별도 확인 후 동일 적요에 적용하며 빈 메모로 다른 행 메모를 덮지 않는다.
- [ ] 하단 ‘저장 처리’는 확인 후 `handleCommit`으로 대기열 전체를 처리한다. 검색·선택 범위에 한정하지 않는다. DRAFT의 분류완료 중 `DUP_SAME`을 제외한 건을 확정하고 미분류·검토는 보류한다. 제외 중복은 정리하며 해당 건만 남았을 때 ‘중복 정리’를 유지한다. 성공 후 대기열 갱신과 ‘전체 거래’ 이동을 검증한다. ‘전체 거래’는 `handleTxnClassify`로 확인창 없이 즉시 PATCH하고 규칙 충돌 안내·재조회를 유지한다.
- [ ] `MemoCell`의 입력 중 초안만 허용한다. 500자 제한, blur 또는 Enter로 blur, trim·빈 값 null, 변경분만 한 번 저장, 저장 중 비활성, 실패 시 기존 값 복원을 유지한다. 두 탭의 저장 콜백을 구분한다. 메모 입력 직후 분류창을 열어도 최신 메모가 반영되는지 확인한다.
- [ ] **③ 행과 일괄 작업** — 중복 행의 유지(`DUP_OVERWRITE`)·제외(`DUP_SAME`)와 제외 후 유지 복귀를 보존한다. 분석 제외는 독립된 체크박스이며 단건·일괄 지정 및 해제 모두 유지한다. ⋯의 ‘행 삭제’와 ‘거래 삭제’는 각 패널의 `deleteTarget` 확인창으로 연결한다. 대기열 삭제와 확정 거래 삭제를 구분한다.
- [ ] `useShiftSelect`의 `selectedInView`, 개별·전체·Shift 범위 선택을 그대로 쓴다. `StagingBulkBar`와 `TransactionsBulkBar`는 각각 한 번만 렌더한다. 기존 일괄 분류·삭제·분석 제외, 대기열 중복 처리, 확정 거래 부채 연결·해제와 개별 해제를 유지한다. 고정 바가 마지막 카드나 저장 버튼을 가리지 않게 한다.
- [ ] **통과 확인** — 실제 탭으로 선택과 분류·삭제가 서로 발동하지 않는지, 확인 취소 시 쓰기 0회, 메모 blur·Enter 각각 변경 1회, 중복·분석 제외 요청 필드 구분, 재조회 후 동일 ID 갱신, 640 이상 표 정렬과 선택을 검사한다.

## PR 3 — 배송 등록

**대상**은 `/d/seller-ops/shipping/registration`이다.

| 파일                                                           | 역할                                                                                                  |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `app/d/seller-ops/shipping/registration/page.tsx`              | `ShippingRegistrationPage`의 주문 목록, 선택, 편집 대상 ID, 저장 후 ID 치환, 기존 API·다이얼로그 조율 |
| `src/components/sh/shipping/registration-table.tsx`            | `RegistrationTable`에서 모바일 목록과 기존 표 분기, 공통 필드·선택·행 작업 연결                       |
| `src/components/sh/shipping/mobile-registration-list.tsx` 신규 | 주문 요약, 전체·행 선택, 주문 한 건의 하단 Sheet와 포커스 복귀                                        |
| `src/components/sh/shipping/order-product-fields.tsx`          | 기존 상품명·수량·매칭 조각을 상품별로 나란히 배치하는 모바일 표현 추가                                |
| `src/components/sh/shipping/registration-validation.ts` 신규   | 현재 행의 누락 표시와 완료 조건을 순수 함수로 분리해 표·시트·페이지가 참조                            |

- [ ] **실패 테스트** — `src/components/sh/shipping/__tests__/registration-table.rtl.test.tsx`에 선택과 편집 분리, 시트 닫기·재열기, 상품과 주문 삭제 분리를 추가한다. `src/components/sh/shipping/__tests__/shipping-registration.rtl.test.tsx`에서 페이지를 렌더해 저장 시 ID 치환, 매칭 복귀, 오류와 재조회, 채널별 검증을 확인한다. `e2e/mobile-shipping.spec.ts`에서 받는분으로 연 주문 시트가 없어 실패하는 것을 기록한다.
- [ ] **① 목록** — 받는분·주문번호·판매채널·상품 요약·누락/미매칭 표시와 별개 체크박스를 둔다. 번호가 없는 임시 주문도 원래 행 순번으로 구분한다. 행 선택은 `toggleRow`·`applyRangeSelection`, 전체 선택은 `toggleAll`과 부분 선택 표시를 유지한다. 행 추가는 기존 `createEmptyRow`로 한 건만 만들고 그 ID를 연다.
- [ ] **② 단일 입력 상태** — 페이지의 `rows: OrderRow[]`와 `selectedIds`를 원본으로 둔다. 시트는 `editingId: string | null`로 매 렌더마다 `rows.find(r => r.tempId === editingId)`를 조회한다. 행 객체 복사본·인덱스 기반 편집 대상·시트용 저장 버튼은 두지 않는다. `RegistrationTable`의 `updateRow`, `focusSnapRef`, `patchIfChanged`, `onRowPatch`, 상품 콜백을 두 배치가 공유한다. 병렬 갱신은 최신 rows에서 ID로 반영한다.
- [ ] `src/components/ui/sheet.tsx`의 `SheetContent side="bottom"`을 사용한다. 제목과 닫기 영역을 분리하고 본문만 세로 스크롤한다. 배송방식·판매채널, 받는분·전화·주소·우편번호·배송메시지, 상품별 이름·수량·옵션 매칭·상품 추가, 주문일자·주문번호·결제금액·메모를 빠짐없이 둔다. 미입력 필수 구역은 펼친다. 닫기·바깥 탭·Esc로 현재 입력의 blur를 마치고 원래 행으로 돌아간다. 닫기는 임시 주문을 지우거나 일괄 저장하지 않는다.
- [ ] 저장된 주문은 배송방식·채널 선택 시 즉시 반영하고 해제값은 null로 보낸다. 주문일자는 값이 있을 때 즉시 반영한다. 텍스트는 포커스 진입값과 다른 경우에만 blur로 저장하며 받는분·전화·주소는 기존 묶음 PATCH를 유지한다. 기존 주문 PATCH 실패 시 재조회하고 미저장 `temp-` 행은 보존한다. 배치 완료·행 삭제로 대상이 사라지면 시트를 닫는다.
- [ ] 상품별로 `QtyInput`, `MatchSummary`와 기존 이름·수량 콜백을 재사용한다. 수량은 blur/Enter 때 최소 1로 보정하고 변경된 저장 상품만 PATCH해 반환 수량·출고 내역을 반영한다. 상품명 blur와 매칭을 연달아 눌러도 `ensureSavedItemId`의 진행 중 POST를 공유한다. 기존 이름 PATCH 대기열·실패 복원과 매칭 해제를 보존한다. 기존 `OrderProductNamesCell`·`OrderProductQtyCell`을 쓰는 `src/components/sh/shipping/order-detail-table.tsx`의 외형·동작은 보존한다.
- [ ] 판매채널이 있어야 매칭할 수 있다. 임시 주문의 매칭은 `saveNewRows()` 결과 `tempToSaved`로 저장된 모든 주문의 선택 ID와 현재 편집 ID를 함께 치환한다. 요청 당시 이름이 있던 상품 순서로 응답을 임시 키에 연결하고 이후에는 키로만 itemId를 대응한다. 저장되지 않은 대상에는 매칭창을 열지 않는다. `matchTarget`이 있으면 시트의 편집 ID를 유지한 채 시트 포털만 닫아 `ProductMatchDialog`와 포커스가 충돌하지 않게 한다. 취소·성공 후 같은 주문으로 돌아오고 listing/manual 매칭 후 재조회에도 연결을 유지한다.
- [ ] **③ 삭제** — 상품 삭제는 `handleItemRemove`, 시트 하단의 주문 삭제는 `handleRemoveRow`로 분리한다. 현행 개별 삭제에는 확인창이 없다. 임시 주문은 로컬에서, 저장 주문은 DELETE 성공 후 목록·선택·건수에서 제거한다. 실패하면 대상과 시트를 유지한다. ‘선택 삭제’는 기존 확인창을 거치고 성공한 건만 제거한다.
- [ ] **저장 가능과 완료 가능을 구분한다.** `saveNewRows`는 받는분·전화·주소와 이름 있고 수량이 1 이상인 상품 하나가 있으면 임시 주문을 저장 대상으로 본다. 일반 호출은 불충분한 행을 남기고 strict 호출은 누락 시 중단한다. 주석과 달리 이 판정에 주문일자는 없다. 재조회는 저장 행에 기존 임시 행을 이어 붙인다.
- [ ] 전체 배송 파일 생성·처리 완료는 `actionsDisabled`를 유지한다. 설정 완료, 한 건 이상, 모든 주문의 배송방식·유효 채널·받는분·전화·주소·유효 상품이 필요하다. 채널의 `requireOrderNumber`, `requirePayment`, `requireOrderDate`만 해당 추가 필수값을 결정한다. `requireProducts`와 무관하게 유효 상품이 필요하다. 이름이 있는 모든 상품에 옵션·listing·출고 내역 중 하나가 있어야 한다. 행별 수량 누락 표시와 전체 완료 조건은 섞지 않는다.
- [ ] `BulkPasteDialog`의 대량 입력 누적, 파일 업로드 전 임시 행 저장 시도와 `UploadDialog` 완료 후 재조회, 주소가 있고 우편번호가 빈 주문만 자동조회하는 흐름을 유지한다. 조회 성공 시 임시 건은 로컬 반영하고 저장 건은 PATCH한다. `FloatingActionBar`의 배송방식·채널·메모 일괄 변경, 선택 삭제, 저장된 주문만 선택 파일 생성하는 경로도 유지한다. `DeliveryFileDialog` 생성 후와 직접 처리 완료 모두 기존 확인창을 거쳐 strict 저장 후 배치를 완료한다.
- [ ] **통과 확인** — 동명이인 두 주문, 빈 목록, 신규·기존 상품 혼합, 필수 주문번호가 없는 채널 주문, 미매칭, 저장 실패를 검사한다. 입력 후 닫기·재열기, 키보드가 열린 상태에서 마지막 필드 접근, 상품 매칭 후 동일 주문 복귀, 선택 ID·건수와 중복 요청 유무를 검증한다.

## PR별 검증과 증거

1. **수정 전** 동일한 개발 환경·테마·가상 데이터·글꼴에서 360×800, 390×844, 1280×844를 캡처한다. 이전 [시안](../design/plans/mobile-dense-actions/plan.md) 조사 자료는 `/tmp/mobile-qa/wire-1218/current-*.png`에 있다. PR 비교 기준은 각 PR의 직전 develop으로 다시 찍는다.
2. **테스트 먼저** 각 PR에 명시한 Jest와 Playwright 사례를 추가하고 의도한 UI 부재로 실패하는지 확인한다. 새 Jest 테스트는 jsdom에서 matchMedia와 ResizeObserver를 제어하고 실제 사용자 이벤트로 확인한다. API마다 요청 메서드·대상 ID·본문·호출 횟수를 검증한다. 실제 DB 쓰기는 하지 않는다.
3. **모바일 테스트 경로**는 `playwright.mobile.config.ts` → `e2e/mobile-*.spec.ts`다. `e2e/fixtures/mobile/pages/{accounts,transactions,shipping}/page.tsx`는 실제 페이지를 재수출한다. `e2e/fixtures/mobile/screen.ts`의 `openScreen`은 지정한 GET만 허용한다. 읽기 검사는 그대로 두고 변이 검사는 Jest mock을 기본으로 한다. 브라우저에서 저장 후 복귀를 검증할 때만 해당 spec에서 정확한 method·path별 가상 응답을 등록하고 미등록 요청은 차단한다. 배송 fixture에는 DRAFT 배치를 명시해 빈 응답으로 인한 자동 생성 POST를 방지한다. 기존 GET 도우미가 먼저 가로채지 않도록 초기 화면 로드 후 조작 전에 등록한다. 실제 API로 통과시키지 않는다.
4. **기존 단언 보존** — `mobile-shipping.spec.ts`의 표 가로 스크롤·고정 체크박스 검사는 640·1280으로 옮긴다. 모바일에서는 요약 목록·시트 표시, 보이는 입력 한 벌, 내부 가로 넘침 0, 바깥 탭과 선택·해제를 검증한다. 390의 기존 빈 데이터 검사 외에 세 폭 모두 주문이 있는 사례를 둔다. 거래 카드의 7개 정렬 기준은 데스크톱과 같은 요청을 보내야 한다.
5. **크기와 실제 탭** — Chromium·WebKit에서 `screens`의 360·390·412·639와 경계 640을 검사한다. `expectScreenFits(page)`로 문서와 main의 초과 폭 0을 확인하고 메뉴·카드·시트 본문도 각각 `scrollWidth <= clientWidth`와 좌우 경계를 확인한다. `expectTouchTargets`로 44×44 이상과 중심·상하좌우 21px 지점의 실제 hit를 검사한다. 대상은 ⋯·행 메뉴 항목·펼치기·손익 분류, 선택 label·계정과목·메모·추천·중복·분석 제외, 주문 열기·입력·매칭·상품/주문 삭제·행 추가다. 시트 X처럼 가상 요소가 넓힌 영역은 별도 5점 hit와 좌표 탭으로 검증한다. 포털은 main 밖에서 조회한다.
6. **수정 후** `/tmp/mobile-qa/dense-1218/pr-{1,2,3}/`에 전후 PNG와 실측표를 남긴다. 메뉴 열림, 두 거래 탭·분류 확인·선택 바, 주문 목록·시트·매칭 복귀를 열어 겹침과 잘림을 기록한다. 1280은 모바일 에뮬레이션을 끈 동일 브라우저에서 펼친 트리·두 거래 표·배송 표 양 끝을 같은 상태로 비교한다. 애니메이션과 시각을 고정하고 변경 픽셀 0을 목표로 차이가 있으면 원인 해소 전 병합하지 않는다. 공용 visual-smoke 기준 이미지를 갱신하지 않는다.

### 실행 명령

각 PR의 실패와 성공은 같은 명령으로 대조한다. PR 1·2는 mobile-finance, PR 3은 mobile-shipping을 먼저 단독 실행한다. 아래 Jest는 해당 PR의 행만 실행한다.

```sh
# PR 1
npx jest --runInBand src/components/finance/__tests__/accounts-manager.rtl.test.tsx
# PR 2
npx jest --runInBand src/components/finance/__tests__/transactions-view.rtl.test.tsx src/components/finance/__tests__/category-combobox.rtl.test.tsx src/hooks/__tests__/use-below-sm.test.ts src/lib/finance/__tests__/staging.test.ts src/lib/finance/__tests__/staging-resolution.test.ts
# PR 3
npx jest --runInBand src/components/sh/shipping/__tests__ src/hooks/__tests__/use-below-sm.test.ts
```

구현 후 각 PR에서 변경 TS/TSX ESLint, `npm run lint`, `npx tsc --noEmit`, `npm run build`를 실행한다. 아래 모바일 명령은 `.github/workflows/ui-smoke.yml`과 같이 **격리된 검증용 사본**에서만 실행한다. 테스트 라우트는 배포 트리에 넣지 않는다. 3221 포트가 비어 있는지 확인하고 별도 셸에서 실행한다. visual-smoke는 로그인·가입만 검사하므로 1280 업무 화면 대조를 별도로 수행한다. 스냅샷 판정은 CI와 같은 Playwright Linux 이미지에서 한다.

```sh
set -eu
mkdir app/mobile-fixture
cp -R e2e/fixtures/mobile/page.tsx e2e/fixtures/mobile/pages app/mobile-fixture/
NODE_OPTIONS=--max-old-space-size=6144 npx next build
npx next start -H 127.0.0.1 -p 3221 > /tmp/mobile-dense-actions-next.log 2>&1 &
server_pid=$!
trap 'kill "$server_pid"' EXIT
export PLAYWRIGHT_BASE_URL=http://127.0.0.1:3221
curl --retry 45 --retry-connrefused --retry-delay 1 --max-time 10 -fsS "$PLAYWRIGHT_BASE_URL/login" -o /dev/null
npx playwright test --config playwright.mobile.config.ts e2e/mobile-finance.spec.ts e2e/mobile-shipping.spec.ts
npx playwright test e2e/visual-smoke.spec.ts --reporter=line
npx playwright test --config playwright.mobile.config.ts --reporter=line
```

성공 조건은 관련 Jest·타입·빌드·lint 통과, visual-smoke 통과, 모바일 두 엔진에서 실행 건수 양수·실패 및 skip 0건이다. CI의 UI 경로 필터와 JSON 결과 검사도 확인한다.

## 위험과 롤백

| 위험                                                      | 차단 기준과 복구                                                                                                                                                                        |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 메뉴 닫힘과 편집창 포커스 충돌, 기본 이체 제한 위반       | 터치·키보드로 재현하고 잘못된 항목이나 요청이 하나라도 있으면 PR 1을 보류한다.                                                                                                          |
| 메모 유실·중복 저장, 다른 거래 선택, 확정 범위 변경       | 지연·실패 응답과 동일 적요 두 건으로 확인한다. 대상 ID·호출 수·처리 범위가 달라지면 PR 2를 보류한다.                                                                                    |
| 임시 ID 치환 실패, 이중 상품 생성, 시트 닫을 때 입력 손실 | 매칭·업로드·재조회 전후 주문/상품 ID와 임시 건수를 대조한다. 실패 시 PR 3을 보류한다.                                                                                                   |
| PC 회귀 또는 병합 후 결함                                 | 해당 squash 커밋을 develop의 별도 revert PR로 되돌리고 동일 검사를 재실행한다. PR 3이 PR 2의 폭 감지 훅을 쓰는 상태라면 PR 2 복구 시 훅과 테스트를 남기거나 PR 3부터 역순으로 되돌린다. |

DB 마이그레이션은 없다. UI 롤백으로 이미 저장·삭제한 데이터가 복원되지는 않는다. 잘못된 쓰기가 확인되면 후속 병합을 멈추고 요청 범위와 복구 필요성을 별도로 보고한다.
