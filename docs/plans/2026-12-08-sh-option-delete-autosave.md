# 상품 상세 옵션: 재고 남은 옵션 삭제 + 자동 저장 리마운트 제거

## 목표

1. 재고가 0이 아닌 옵션도 확인 후 삭제(재고를 0으로 조정 기록 남기고 삭제).
2. 옵션 표 자동 저장 시 표가 리마운트되어 입력 포커스를 잃고 전체 재조회되는 문제 제거.

## 변경 파일

- `app/api/sh/products/[productId]/options/[optionId]/route.ts` (DELETE)
- `app/api/sh/products/[productId]/options/[optionId]/__tests__/route.test.ts` (신규)
- `src/components/sh/products/product-options-table.tsx`
- `src/components/sh/products/product-detail-tabs.tsx`

## 단계

### API (DELETE)

- 쿼리 `?zeroStock=1` 없을 때: 재고 합계 ≠ 0이면 지금처럼 409, 응답에 `remaining` 추가.
- 플래그 있을 때: blockers 조회(기존) 후 `prisma.$transaction(async tx)` 안에서
  - 옵션의 InvStockLevel 중 quantity ≠ 0 행을 locationId 정렬 순으로: advisory lock + `lockStockLevel` → 재조회 → `setStockLevel(...,0)` → `invMovement.create({type:'ADJUSTMENT', quantity: -before, reason:'옵션 삭제', movementDate: 오늘(KST)})`
    (movement-processor ADJUSTMENT 분기·에이전트 stock.adjust와 같은 헬퍼/기록 형태. `processMovement`는 자체 트랜잭션이라 삭제와 묶을 수 없어 하위 헬퍼 재사용)
  - 이어서 같은 tx에서 기존 분기 그대로: blockers 있으면 soft delete, 없으면 alias fulfillment 삭제 + 하드 삭제.
- 재고를 실제로 조정했으면 blockers가 없어도 soft delete — 하드 삭제는 InvMovement cascade로 조정 기록·이동 이력까지 지운다. (재고 0 옵션의 기존 하드 삭제 분기는 그대로)
- 합계 0인데 위치별로 +/-가 섞인 경우: 플래그 없이 기존처럼 통과(기존 동작 유지).

### UI

- 단건 삭제 다이얼로그: 대상 옵션 `totalStock ≠ 0`이면 "재고 N개를 0으로 조정하고 삭제합니다" 표시, 확인 시 `?zeroStock=1`.
  플래그 없이 보냈는데 409+remaining(목록이 오래된 경우)이면 remaining으로 다이얼로그를 다시 띄운다.
- 일괄 삭제 다이얼로그: 선택 옵션 중 재고 ≠ 0인 옵션별 이름·수량 목록 표시, 그 옵션들만 `?zeroStock=1`.
- `product-attributes-editor.tsx`의 DELETE(속성 동기화로 사라진 조합)는 플래그 없이 호출 → 기존과 같이 409로 남음(변경 없음).

### 자동 저장

- `product-detail-tabs.tsx`: 키 두 개. `refreshKey`(속성 저장 시 증가 → 옵션 표 포함 전부 리마운트), `optionsKey`(속성·제품코드 저장 때만 → 옵션 표). 옵션 표 onChanged·기본 정보 저장은 `refreshKey`만(속성 편집기·생산 차수·판매채널).
- `runAutoSave`는 `onChanged`를 부르지 않는다(sku·원가·소비자가는 다른 패널이 안 씀). 삭제·일괄 수정·상태 변경 등 명시적 동작만 `onChanged`.
- 기본 정보 저장(`ProductBasicForm.onSaved`)도 옵션 표를 리마운트하지 않는다 — 옵션 표 키는 속성·제품코드 저장 때만.
- `runAutoSave` 응답 머지: 요청에 보낸 draft 스냅샷과 현재 draft가 같을 때만 서버값으로 덮음(저장 중 추가 입력 보존 → 다음 자동 저장으로 이어짐).
- `load()`: `setLoading(true)` 제거(초기 state만 true) → 삭제·일괄 수정 후 재조회 시 스켈레톤 깜빡임 없음.

## 검증

- tsc, lint(변경 파일), 신규 jest(플래그 없음 → 409+remaining, 플래그 → 조정 기록+삭제).

## 롤백

- 단일 PR revert. 스키마 변경 없음.

## Codex 적대적 검토 (2026-12-08): 지적 5건 — 반영 3, 부분 반영 1, 보류 1

- [critical] 하드 삭제가 조정 기록·이력 cascade 삭제 → 반영: 조정했으면 soft delete.
- [critical] 옵션 단위 동시성(0/신규 위치 동시 입고, 삭제된 옵션으로 이동) → 보류: 기존 모든 이동 경로의 문제(assertOptionInSpace가 deletedAt 미검사). 이번 범위 밖, 후속 과제로 보고.
- [high] 위치별 +/- 상쇄 합계 0 → 부분 반영: 플래그 경로는 위치별 비영 행 전부 조정. 플래그 없는 합계 0 통과는 기존 동작 유지(UI가 합계만 보여 줌).
- [high] 기본 정보·속성 저장도 옵션 표 리마운트 → 반영: 옵션 표 전용 키(속성·제품코드 저장만). 속성 저장은 옵션 구성이 바뀌니 리마운트 유지.
- [high] 재조회 시 dirty draft 보존이 일괄 수정을 되돌림 → 반영: 그 단계 제거.
