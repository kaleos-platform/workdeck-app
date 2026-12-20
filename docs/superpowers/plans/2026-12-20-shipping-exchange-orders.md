# 배송 교환 주문(교환 재발송) 처리 계획

- 작성: 2026-12-20 · 브랜치 `feat/shipping-exchange-orders`(origin/develop 기준)
- 결정 근거: 에디 grill 2026-12-20 Q1~Q7. 이 문서는 그 결정만 구현한다.
- 계기: 에이엠엘 스마트스토어 교환(원 상품주문 2026120658753281, 주문 2026120679889351, `EXCHANGE_REDELIVERING`)을 직원이 MANUAL 주문 3517942342(채널 「크림드」 오기, 결제 0, 메모 「교환」)로 등록했다. 그래서 대조 리포트에 A 「채널 주문에 없음」이 떴다.

## 1. 목표

1. 주문에 **유형(일반/교환)** 과 **원 주문번호** 를 둔다. 교환은 대조에서 원 주문과 짝지어지고 A가 생기지 않는다.
2. 교환 출고는 **재고는 차감**하지만 **판매 집계와 발주 수요에서는 빠진다**. 재고 이력에서는 「교환 출고」로 보인다.
3. 「채널 주문 대조」 화면에 새 묶음 2개를 둔다.
   - 「교환 재발송 필요」: 버튼 하나로 등록 행을 미리 채운다.
   - 「반품 — 3PL 환불 등록 확인」: 처리 완료로 숨길 수 있다.
4. 회수 상품의 입고 위치를 고른다. 자사 위치면 묶음 완료 때 RETURN을 기록하고, 3PL 위치나 「입고 안 함」이면 기록하지 않는다.
5. 쿠팡·카페24는 등록 화면에서 직접 「교환」을 고르고 원 주문번호를 입력한다. 판매 제외와 대조 짝짓기 규칙은 같다.
6. 수정 팝업에서 유형과 원 주문번호를 고칠 수 있다. 기존 3517942342는 배포 뒤 에디가 직접 고친다(데이터 이전 스크립트 없음).

범위 밖: 엑셀 업로드(import) 교환 열, 반품의 재고·매출 처리, 쿠팡·카페24 클레임 수집, 위킵 환불 자동 등록.

## 2. 흐름도

```
[네이버 워커] claimStatus 수집 (EXCHANGE_* / RETURN_*)
      │  ChannelOrderLine (PII 없음)
      ▼
[채널 주문 대조] reconcileChannel → judge()
  ├─ X 「교환 재발송 필요」: 교환 클레임 행 중 짝(교환 DelOrder)이 없는 주문
  │     └ [교환 배송 등록] ─▶ /registration?exchange=1&ch=…&orig=…&name=…&qty=…&opt=…&method=…
  └─ R 「반품 — 3PL 환불 등록 확인」 ─▶ [처리 완료] (ChannelOrderAck, 사유 CLAIM_CHECKED)
      ▼
[배송 등록] 현재 DRAFT 묶음에 미저장 행(temp-) 추가
  유형=교환 · 채널 · 원 주문번호 · 상품(원 상품명, 교체 옵션은 사용자가 매칭) · 수량 · 결제 0 · 회수 위치/회수 상품
  받는분·전화·주소는 직접 입력 → 저장(POST /orders) → DelOrder(orderType=EXCHANGE)
      │  (쿠팡·카페24: 행에서 유형=교환 + 원 주문번호 직접 입력)
      ▼
[배송 파일] 위킵 배송 방식이면 기존 배송 파일로 위킵에 전달(이중 입력 없음)
      ▼
[묶음 완료] PATCH /batches/:id status=COMPLETED → applyBatchOutboundForBatch (한 tx)
  ├─ 출고 위치 있는 배송 방식: OUTBOUND(교환 행은 별도 movement, reason 「교환 출고」, referenceId delOrder:<id>)
  └─ 교환 + 회수 위치가 THIRD_PARTY 아님: RETURN(+수량, reason 「교환 회수 입고」, delBatchId)
      ▼
[집계] 판매(revenue·sales-by-product·요약·랭킹)·발주 수요(option-demand) = orderType NORMAL만
[대조] 교환 DelOrder는 엑셀 입력에서 빠지고 짝 키 목록으로만 쓰인다 → A 없음, X 해소
```

## 3. 화면 와이어프레임

UX 판단: 대조→등록 미리 채우기는 화면을 건너는 새 흐름이고, 등록 행 「유형」 열은 조건부 하위 필드와 옵션 선택기가 붙는 새 상호작용이다. 그래서 전역 규칙상 **3단계 착수 전에 `ui-plan` 와이어프레임 미리보기(PNG+라이브 주소)로 에디와 합의하는 것이 필수 관문**이다. 아래 ASCII는 그 미리보기의 초안이다. 1·2단계(수정 팝업 필드 2개 추가, 서버 로직)는 단순 수정이라 관문 대상이 아니다.

### 3.1 채널 주문 대조 — 새 묶음 (데스크톱)

```
[전체] [배송 등록 안 됨 2] [교환 재발송 1] [반품 확인 1] [송장 미입력] [수량·주문 불일치] [취소인데 남음] [오래된 미처리]

교환 재발송 필요 · 1건
┌─────────┬──────────────────┬──────────────────────────┬────┬─────┬────────────┬────┬─────┬──────────────────────┐
│채널      │주문번호            │상품 · 옵션                 │수량 │결제  │채널 상태     │송장 │발송일 │                      │
├─────────┼──────────────────┼──────────────────────────┼────┼─────┼────────────┼────┼─────┼──────────────────────┤
│에이엠엘   │2026120679889351  │○○ 텀블러 · 그린            │  1 │12/06│[교환 진행]   │있음 │12/07│[교환 배송 등록] [처리 완료]│
└─────────┴──────────────────┴──────────────────────────┴────┴─────┴────────────┴────┴─────┴──────────────────────┘
  ⓘ 교환 배송을 등록하세요. 위킵 출고 주문이면 원 주문 환불은 위킵에 등록하세요.   (text-xs text-muted-foreground)

반품 — 3PL 환불 등록 확인 · 1건
│쿠팡…  │…                │…                          │  1 │12/02│[반품 진행]   │있음 │12/03│           [처리 완료]  │
  ⓘ 3PL(위킵·N배송) 출고 주문이면 위킵에 환불이 등록됐는지 확인한 뒤 처리 완료를 누르세요.
```

- 「교환 배송 등록」은 `Button size="sm"`(주 버튼)이고 `Link`로 이동한다. 「처리 완료」는 기존 outline 버튼이다.
- 상태 배지: 교환·반품 진행은 `amber`(주의·대기), §2.2 조합과 `dark:` 짝을 쓴다.

### 3.2 채널 주문 대조 — 모바일(390px)

```
┌────────────────────────────────┐
│ 교환 재발송 필요 · 1             │
│ ┌────────────────────────────┐ │
│ │에이엠엘 · 2026120679889351   │ │
│ │○○ 텀블러 · 그린 ×1           │ │
│ │[교환 진행] 결제 12/06         │ │
│ │ⓘ 위킵 출고면 원 주문 환불은 위킵 │ │
│ │[ 교환 배송 등록 ] (min-h-11)  │ │
│ │[ 처리 완료 ]                 │ │
│ └────────────────────────────┘ │
└────────────────────────────────┘
```

### 3.3 배송 등록 행 — 「유형」 열 추가 (데스크톱)

판매채널 열 뒤에 `w-[150px]` 「유형」 열을 둔다. 표 `min-w`는 1800px에서 1950px로 늘린다(§3.2: min-w ≥ 열 폭 합계).

```
│배송방식 │판매채널  │유형                 │받는분 │ … │주문번호 │결제금액 │
├────────┼────────┼────────────────────┼──────┼───┼────────┼───────┤
│위킵     │에이엠엘 │[교환 ▾]             │(입력) │   │2026…   │0      │
│        │        │원 주문번호            │      │   │        │       │
│        │        │[2026120658753281]   │      │   │        │       │
│        │        │회수 위치              │      │   │        │       │
│        │        │[위킵 창고(기록 안 함)▾]│      │   │        │       │
├────────┼────────┼────────────────────┼──────┼───┼────────┼───────┤
│직접배송 │쿠팡     │[교환 ▾]             │      │   │        │       │
│        │        │[원 주문번호 입력]      │ ← 비면 빨간 테두리(기존 missing 스타일)
│        │        │[본사 창고 ▾]          │      │   │        │       │
│        │        │회수 상품 [그린 ▸ 변경]  │ ← OptionPickerDialog, 자사 위치일 때만
├────────┼────────┼────────────────────┼──────┼───┼────────┼───────┤
│…       │…       │[일반 ▾]             │ ← 일반이면 Select 하나만
```

- 회수 위치 Select 항목은 활성 위치 전체(이름 + 「(기록 안 함)」 표시는 THIRD_PARTY만)와 「입고 안 함(불량 등)」이다.
- 기본값: 배송 방식의 출고 위치가 있으면 그 위치(3PL이면 결과적으로 기록 안 함), 없으면 「입고 안 함」.

### 3.4 배송 등록 — 모바일 편집 시트

`MOBILE_GROUPS` 「주문 정보」에 `['orderType', '유형 · 교환 정보']`를 추가한다. 같은 `renderRowFields(row, true)` 출력을 세로로 쌓는다.

```
주문 정보
  주문일자   [2026-12-20]
  유형 · 교환 정보
    [교환 ▾]
    원 주문번호 [2026120658753281]
    회수 위치   [위킵 창고(기록 안 함) ▾]
  주문번호   [2026120658753281]
  결제금액   [0]
```

### 3.5 주문 수정 팝업(OrderEditDialog)

```
┌ 주문 수정 ───────────────────────────────┐
│ 판매채널 [에이엠엘 스마트스토어 ▾]  (기존)   │
│ 주문 유형 [일반 | 교환] (Select)           │
│ 원 주문번호 [2026120658753281]  ← 교환일 때만 │
│ ⓘ 완료된 묶음은 유형을 바꿔도 이미 기록된 재고   │
│   이동은 그대로입니다.          (교환·완료일 때) │
│ 주문번호 [3517942342]                     │
│ …                                       │
└──────────────────────────────────────────┘
```

회수 위치와 회수 상품은 팝업에서 고치지 않는다. 미완료 묶음이면 등록 화면에서 고치고, 완료 묶음은 RETURN이 다시 기록되지 않아 바꿀 의미가 없다.

완료 묶음 안내 문구:

- 일반→교환: 「이미 기록된 재고 출고는 그대로입니다. 자사로 회수했다면 재고 입출고에서 회수분을 기록하세요.」
- 교환→일반, 회수 입고 기록이 있을 때: 저장 시 서버 400 메시지 「회수 입고 기록이 있어 일반으로 바꿀 수 없습니다. 재고 조정으로 먼저 정리하세요.」를 그대로 보인다.

## 4. 데이터·스키마

```prisma
enum DelOrderType {
  NORMAL
  EXCHANGE
}

model DelOrder {
  // …기존
  orderType           DelOrderType @default(NORMAL) // NOT NULL — 필터는 orderType: 'NORMAL' (nullable + not 함정 회피, operations.ts:387 참고)
  originalOrderNumber String?      // 교환일 때 원 채널 주문번호(정규화 전 원문)
  returnLocationId    String?      // 회수 입고 위치. null=입고 안 함. THIRD_PARTY면 기록 안 함
  returnOptionId      String?      // 회수 상품(원 옵션). 교체 옵션(items)과 다를 수 있음

  returnLocation InvStorageLocation? @relation("DelOrderReturnLocation", fields: [returnLocationId], references: [id], onDelete: SetNull)
  returnOption   InvProductOption?   @relation("DelOrderReturnOption", fields: [returnOptionId], references: [id], onDelete: SetNull)
}
```

- 역관계 필드는 `InvStorageLocation.delOrderReturns`, `InvProductOption.delOrderReturns`이다.
- **마이그레이션 1개**(`add_del_order_exchange`), 전부 추가 변경이다. enum을 만들고, `orderType`은 NOT NULL DEFAULT 'NORMAL'로 기존 행이 자동으로 NORMAL이 된다. 나머지 3개 열은 nullable이고 FK 2개는 ON DELETE SET NULL이다.
- **인덱스 없음**: 교환은 90일에 2건 수준이다. 집계 필터 `orderType='NORMAL'`은 기존 `(spaceId, orderDate)` 인덱스 범위 안에서 거르면 된다.
- **RLS**: 기존 테이블에 열만 추가하므로 새 정책이 필요 없다(RLS 줄은 새 테이블에만 적용).
- 생성 절차: `npx prisma migrate dev --name add_del_order_exchange`.
  - shadow DB 문제로 실패하면 memory `reference_migrate_shadow_bypass` 방식을 쓴다: `migrate diff --from-schema` → SQL 검토 → dev DB `migrate deploy`.
  - prod는 Vercel `migrate deploy`만 쓰고 직접 SQL은 금지다.
- InvMovement는 스키마를 바꾸지 않는다. 교환 표시는 `reason`(「교환 출고」/「교환 회수 입고」)과 `referenceId = delOrder:<id>`로 한다. **조회 필터로 쓰지 않는다**(reason nullable이라 NOT 함정이 있다).

## 5. API

| 경로                                             | 변경                                                                                                                                                     |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/sh/shipping/orders`                   | `orderType`·`originalOrderNumber`·`returnLocationId`·`returnOptionId` 받기. 공통 검증 `parseExchangeFields`                                              |
| `GET /api/sh/shipping/orders`(검색)              | `select`에 4필드 추가(수정 팝업 초기값)                                                                                                                  |
| `PATCH /api/sh/shipping/orders/[orderId]`        | 4필드 받기. 묶음이 COMPLETED면 `returnLocationId`·`returnOptionId` 변경 400. 완료 묶음에서 EXCHANGE→NORMAL은 그 주문의 RETURN movement가 있으면 400(6.3) |
| `POST /api/sh/shipping/orders/[orderId]/clone`   | `orderType`·`originalOrderNumber` 복사, 회수 필드는 복사 안 함(RETURN 중복 방지)                                                                         |
| `PATCH /api/sh/shipping/batches/[batchId]`(완료) | 코드 변경은 `batch-outbound.ts`에서 한다. 교환 주문에 원 주문번호나 채널이 없으면 400. 자사 회수 위치인데 회수 상품이 없어도 400                         |
| `POST /api/sh/shipping/channel-order-acks`       | reason enum에 `CLAIM_CHECKED`(교환·반품 처리 확인함) 추가. 확인 대상 묶음에 X·R 추가. X·R은 `orderKey`를 `X#…`/`R#…` 접두 키로 저장                      |
| `GET /api/sh/shipping/batches/[batchId]/orders`  | 변경 없음(`include`라 새 열이 자동으로 내려간다)                                                                                                         |

`parseExchangeFields(body, spaceId)` 규칙은 신뢰 경계라 서버에서 검증한다.

- `orderType` ∉ {NORMAL, EXCHANGE}이면 400이다.
- NORMAL이면 나머지 3필드를 null로 비운다.
- EXCHANGE이면:
  - `originalOrderNumber`는 trim하고 100자까지 받는다. 저장 단계에서는 비어도 된다(자동 저장 중 미완성 행). 완료 단계에서 필수로 검사한다.
  - `returnLocationId`가 있으면 `invStorageLocation.findFirst({ id, spaceId })`로 확인하고, 없으면 400이다.
  - `returnOptionId`가 있으면 `invProductOption`을 같은 Space 기준으로 확인하고 `deletedAt: null`이어야 한다. 아니면 400이다.
- **멀티테넌트**: 위치·옵션은 반드시 `spaceId` 조건으로 찾는다. channelId는 기존 검증을 그대로 쓴다.

## 6. 핵심 로직

### 6.1 대조 (`reconcile-run.ts`, `reconcile.ts`)

- `loadChannelInputs`의 delOrder 조회는 그대로 두고 select에 `orderType`·`originalOrderNumber`·`shippingMethodId`를 추가한다. 순수 함수 `splitDelOrders(rows, channelId)`로 나눈다.
  - `excel`: `orderType === 'NORMAL'` 행만(기존 `orderNumber not null` 조건 유지). judge·diagnose에는 이것만 들어간다 → 교환은 A·C·D·B 어디에도 영향이 없다.
  - `exchanges: Array<{ ref: string; qty: number }>`: 이 채널(`channelId === channelId`, null 제외)의 EXCHANGE 행. `ref`는 `normalizeOrderNumber(originalOrderNumber)`, `qty`는 품목 수량 합이다.
  - 조회 조건 `orderNumber: { not: null }`을 넓힌다. 그래야 주문번호를 비운 교환도 읽힌다. **기존 채널 OR과는 AND로 묶는다**(Codex 지적 4): `AND: [{ OR: [{ channelId }, { channelId: null }] }, { OR: [{ orderNumber: { not: null } }, { orderType: 'EXCHANGE' }] }]`. 같은 Space의 다른 채널 주문이 섞이지 않는지 `splitDelOrders`와 where 단언으로 테스트한다.
- `judge()`에 `exchanges?: string[]` 입력과 `Verdict.X`·`Verdict.R`을 추가한다.
  - 대상은 **30일 전체 `input.obs`**(W 필터 전)다. 실제 사례는 12-06 결제·출고 완료라 W 밖이다.
  - `if (!rule) return` **앞에서** 계산하고, 키는 E와 같은 패턴(`rule ? keyOf(l, rule.field) : normalizeOrderNumber(l.orderId)`)을 쓴다.
  - 교환 클레임: `/^EXCHANGE/i.test(claimStatus) && !/REJECT/i.test(claimStatus)`. 반품 클레임: `/^RETURN/i` 같은 방식이다.
  - **짝 확인은 상품주문 줄 단위 + 수량으로 한다**(Codex 지적 1). 주문번호 하나로 같은 주문의 모든 교환 줄이 처리된 것으로 보면 안 된다.
    - 1순위: `norm(lineKey)`와 같은 `ref`의 교환 수량 합이 그 줄 `quantity` 이상이면 짝이 있다.
    - 2순위(수동 입력 보조): `ref`가 `norm(orderId)` 또는 `norm(lineKey.split(':')[0])`와 같을 때는, 그 주문에 교환 줄이 **하나뿐**일 때만 그 줄의 짝으로 센다. 직원이 주문번호를 입력한 경우를 받기 위해서다.
    - 수량이 모자라면 X에 남기고 「등록 N개 / 교환 M개」를 표시한다.
    - 미리 채우기 `orig`는 그 줄의 **상품주문 키(`externalLineKey`)** 다. 네이버는 상품주문번호 2026120658753281.
  - 주문 키 단위로 묶어 Finding 1건을 만든다(그룹 간 중복 제거가 주문 키 기준이라서). Finding에는 **아직 짝이 없는 줄들**만 담는다. 「교환 배송 등록」은 첫 미등록 줄을 채우고, 나머지 줄은 등록 뒤 다시 X에 나온다. 필드는 `ref = orderId`, `key`, `lineKey`(첫 미등록 줄), `productName`, `optionText`, `quantity`(첫 미등록 줄의 남은 수량), `registered`, `target`(별칭), `paidAt`, `shippingMethodId`(같은 키의 NORMAL 엑셀 주문 중 첫 행), `code: 'exchange' | 'return' | 'exchange_3pl'`이다.
  - DRAFT 묶음에 저장된 교환도 등록으로 친다. 기존 B 판정이 미완료 묶음 등록을 등록으로 보는 것과 같은 규칙이고, 등록 화면에서 바로 보인다.
  - ponytail: 같은 상품주문 줄의 **두 번째 교환**(재교환)은 첫 교환 등록 수량에 가려진다. 생기면 클레임 식별자(`claimId`) 수집을 추가한다.
  - `deliveryKind === ARRIVAL_GUARANTEE`(N배송)인 교환은 X가 아니라 R에 `code: 'exchange_3pl'`로 넣는다. 사유는 7절 결정 3이다. N배송은 워크덱 MANUAL 등록 흐름 밖이고 B·E도 이미 제외하므로, X로 등록을 유도하면 이중 발송 위험이 있다.
- `ObsLine`에 `optionText` 추가(loadChannelInputs 매핑).
- `GROUPS` 순서: `B, X, R, E, A, D, OLD`.
  - B(원 주문 미등록)가 먼저 나온다.
  - X·R은 E보다 앞에 둔다. 재배송 중 네이버가 줄의 송장·발송일을 비우고 출고 기한이 지나 있으면, E가 먼저일 때 교환 줄이 「송장 미입력」으로 빠져 「교환 배송 등록」 버튼이 사라지기 때문이다.
  - 기존 B·E·A·D·OLD 사이 순서는 유지한다(Slack 순서 변화는 X·R 삽입뿐).
  - 테스트: 교환 줄 송장 없음 + 기한 지남 → X에만 나옴.
- `ACKABLE_GROUPS`에 X·R을 추가한다.
  - X도 숨길 수 있어야 기능 이전에 끝난 교환이나 채널 밖에서 처리한 교환을 치울 수 있다.
  - **처리 완료 키 분리**(Codex 지적 5): X·R 처리 완료는 `ChannelOrderAck.orderKey`에 **묶음 접두 키 `X#<key>` / `R#<key>`** 로 저장한다.
    - 기존 unique `(channelId, orderKey)` 그대로 B/E/OLD 처리 완료와 다른 행이 된다 → 서로 덮어쓰지 않는다. 스키마 변경과 기존 데이터 이관이 필요 없다.
    - `collectTodos`는 X·R에서 `${channelId}|${g.id}#${key}`로 건너뛰기를 확인한다. B/E/OLD는 기존 `${channelId}|${key}` 그대로라, 기존 처리 완료(예: 공장 직출고)가 나중의 반품을 숨기지 않는다.
    - **처리 완료 route**(advisor 점검: 지금은 `collectTodos([outcome], {})`를 처리 완료 없이 돌려 `fullKey`가 처음 걸리는 묶음을 고른다. 그러면 B 처리 완료가 있는 주문의 R 처리 완료가 B 행을 덮는다):
      - 클라이언트가 `group`을 함께 보낸다.
      - route는 실제 처리 완료 집합(`ackSkipKeys(loadAcks)`)으로 `collectTodos`를 돌려, 그 항목이 **요청한 묶음에** 있는지 확인한다(아니면 409).
      - X·R이면 `X#K`/`R#K`로, 나머지는 `K`로 upsert한다. 되돌리기는 기존처럼 `id`로 삭제한다.
      - route 테스트: B 처리 완료가 있는 주문에서 R 처리 완료 → `R#K`가 생기고 B 행은 그대로.
    - todo-view의 처리 완료 구역 연결(`ackByKey`)도 X·R은 접두 키로 찾는다.
    - 테스트: B 처리 완료 → R 처리 완료 → 둘 다 유지, R 되돌리기 → B 처리 완료 유지(양방향).
- Slack `itemLine`: X는 「교환 재발송 등록 필요 · 위킵 출고면 원 주문 환불은 위킵에」, R은 「반품 — 3PL 환불 등록 확인」/「N배송 교환 — 위킵 처리 확인」. 링크는 기존처럼 `?group=X`로 건다.
- ponytail: X·R은 판정 가능(judge 모드·게이트 통과) 채널에서만, 결제 30일 이내 줄만 본다. 30일이 넘은 교환은 나오지 않는다. 필요해지면 X·R만 90일로 늘린다.

### 6.2 네이버 워커 클레임 값 (`worker/src/channel-orders/naver.ts`)

- 네이버 `claimStatus`의 `COLLECTING`·`COLLECT_DONE`은 교환과 반품이 같이 쓴다(네이버 커머스 API 문서 기준, 구현 때 공식 문서로 다시 확인).
- 지금 코드 `po.claimStatus ?? po.claimType`은 수거 중에 유형을 잃는다 → X 항목이 수거 중에 사라졌다가 `EXCHANGE_REDELIVERING`에서 다시 나온다.
- 수정: `claimStatus`가 `/^COLLECT/`이고 `claimType`이 있으면 `${claimType}_${claimStatus}`(예: `EXCHANGE_COLLECTING`), 아니면 기존 값.
  - `isCancelled`(/CANCEL/)·rawHash에는 영향이 없다. 기존 행은 다음 변경 수집 때 갱신된다.
- 배포: 운영 워커는 별도 체크아웃(memory `reference_coupang_worker_checkout`)이라 main 반영 뒤 pull과 재시작이 필요하다.

### 6.3 묶음 완료 재고 (`batch-outbound.ts`, `movement-processor.ts`)

- `BatchOutboundItem`에 `type?: 'OUTBOUND' | 'RETURN'`(기본 OUTBOUND), `reason?`, `referenceId?`를 추가한다. `applyBatchOutbound`는 부호(RETURN은 +)와 movement `type/reason/referenceId`만 분기하고, 검증·결정론적 잠금 순서는 그대로 쓴다.
- `applyBatchOutboundForBatch`:
  1. 기존 멱등 가드(`delBatchId` movement 존재 → skip)는 그대로 둔다. 교환 검증은 가드 뒤에 한다. 아래 경우 `MovementError(400)`:
     - EXCHANGE 주문에 `originalOrderNumber`나 `channelId`가 없음
     - 회수 위치가 THIRD_PARTY가 아닌데 `returnOptionId`가 없음
     - **자사 회수 입고인데 품목이 2개 이상이거나, 품목이 판매채널 묶음(listing·fulfillments)으로 매칭됨**(Codex 지적 2). 이때 회수 옵션과 수량이 교체 품목과 1:1로 대응하지 않는다. 그런 교환은 「입고 안 함」으로 등록하고 회수분은 재고 입출고에서 직접 기록하라는 문구를 띄운다. 등록 화면 검증에도 같은 규칙을 둔다.
  2. OUTBOUND 집계 키: 일반은 기존 `option|location|channel`이고, 교환은 `…|ex:<orderId>`로 분리한다. 교환 항목은 `reason '교환 출고'`, `referenceId 'delOrder:<id>'`.
  3. RETURN: 이 묶음의 EXCHANGE 주문 중 `returnLocation.type !== 'THIRD_PARTY'`이고 `returnOptionId`가 있는 주문(위 검증으로 단일 옵션 품목 1개)마다 `{type:'RETURN', optionId: returnOptionId, locationId: returnLocationId, quantity: 그 품목 quantity, reason '교환 회수 입고', referenceId 'delOrder:<id>'}`를 만든다.
     - 회수 수량은 교체 수량과 같다고 본다(1:1 단일 품목 교환만 허용).
     - **입고 시점은 재발송 묶음 완료 때**다(Q3 결정). 회수가 늦거나 안 오면 재고가 먼저 늘어난다. Codex는 회수 확인을 별도 이벤트로 두자고 권했지만 보류한다: 에디가 Q3에서 「묶음 완료 때 기록」으로 정했고, 교환 자체가 드물며(90일 2건) 기본값(3PL 출고)은 기록하지 않는다. 회수가 안 온 경우는 재고 조정으로 바로잡는다. 회수 확인 이벤트가 필요해지면 따로 설계한다(7절 결정 5).
  4. OUTBOUND와 RETURN을 **한 번의 `applyBatchOutbound` 호출**로 처리한다. 잠금 정렬과 delBatchId가 같아서 멱등 가드와 묶음 삭제 역산(`batch-delete.ts` → `reverseMovement`가 RETURN 처리)이 그대로 적용된다.
  - 배송 방식 출고 위치가 없어도 RETURN은 만든다(별도 조회).
- **채널 재고(`ProductListing.channelStock`)**: 완료 route는 listing으로 매칭된 품목의 channelStock을 차감한다. 교환 행도 **그대로 차감**한다(기본값). 교환품도 그 채널에 배정된 실물에서 나가기 때문이다. 교체품은 보통 사용자가 옵션으로 매칭하므로(listing 아님) 대부분 해당하지 않는다. 빼야 하면 완료 route의 품목 조회에 `order: { orderType: 'NORMAL' }` 한 줄을 추가한다(7절 결정 6).
- **완료 묶음의 유형 변경 규칙**(Codex 지적 3 반영). Q7 때문에 완료 주문의 유형 변경 자체는 허용해야 한다.
  - **NORMAL → EXCHANGE: 허용.**
    - 물리 출고는 실제로 일어났으므로 OUTBOUND는 그대로 맞다. 바뀌는 것은 판매·수요 분류뿐이다(DelOrder 기준이라 즉시 빠짐).
    - 회수 필드는 완료 묶음에서 못 넣으므로 RETURN이 생기지 않는다. 자사로 회수됐다면 재고 입출고에서 직접 기록하라고 팝업이 안내한다.
    - 3517942342는 3PL 출고라 RETURN 대상이 아니다. 그 OUTBOUND(있다면)는 「교환 출고」 표시 없이 채널 「크림드」로 남는다(추적 표시만 빠짐, 수량은 정확).
  - **EXCHANGE → NORMAL: 그 주문의 RETURN movement가 있으면 PATCH 400.** 조회는 `invMovement.count({ where: { spaceId, delBatchId: order.batchId, type: 'RETURN', referenceId: 'delOrder:<id>' } })`로 한다(`delBatchId` 인덱스 사용). RETURN이 없으면(3PL·입고 안 함) 허용한다. RETURN이 있으면 남은 RETURN이 원장과 어긋나므로, 묶음 삭제 역산이나 재고 조정으로 정리한 뒤 바꾸게 한다.
  - 회수 위치·회수 상품은 완료 묶음에서 변경 400(5절).
  - 테스트: PATCH route 단위 테스트에서 완료·RETURN 있음 → 400, 완료·RETURN 없음 → 성공, 미완료 → 성공.

### 6.4 판매·발주 수요 제외 — `orderType: 'NORMAL'` 필터 (10곳)

| 파일                                    | 위치                                                      | 의미                                                                     |
| --------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------ |
| `app/api/sh/dashboard/revenue/route.ts` | date 묶음 1 + 현재·이전 2                                 | 채널 매출·주문 수                                                        |
| `src/lib/sh/product-sales.ts`           | 직접배송 DelOrder                                         | 판매분석 상품 탭(sales-by-product)                                       |
| `src/lib/inv/option-demand.ts`          | DelOrderItem `order:`                                     | **발주 수요·판매속도**(reorder·velocity·판매분석 옵션 탭 공용 단일 소스) |
| `src/lib/sh/queries.ts`                 | L76 매출 요약, L159·L169 브랜드 현재·이전, L966 상품 랭킹 | 홈 요약·MCP 요약·랭킹                                                    |

- 상수 `SALES_ORDER_WHERE = { orderType: 'NORMAL' } as const`(`src/lib/sh/order-type.ts`)를 펼쳐 쓴다.
- **바꾸지 않는 곳(의도)**:
  - `load-plan-inputs.ts`·`forecast/accuracy.ts`의 OUTBOUND는 물리 재고 재구성용이라 교환도 포함해야 맞다.
  - `queries.ts` out7d/30d/90d(OUTBOUND 기반 재고 상태 LOW/OVER)는 물리 출고 그대로 둔다. 영향은 교환 수량(건당 1개 수준)이다.
  - 배송 현황 카드(shipping-today·unprocessed)는 물리 처리 대상이라 포함한다.
  - `margin-query.ts:268` 고정 배송비 건수는 교환도 실제 배송비가 들어서 포함한다(7절 결정 2).

### 6.5 등록 화면 미리 채우기 (`registration/page.tsx`)

- `?exchange=1&ch&orig&name&qty&opt&method`를 순수 함수 `parseExchangePrefill(params, channels, methods)`로 검증한다.
  - `ch`는 활성 채널 목록 안에 있어야 한다. `qty`는 1~999 정수, 문자열은 200자에서 자른다. `opt`·`method`는 형식만 확인하고 저장 때 서버가 Space를 검증한다.
- 기존 `?imported=` 패턴처럼 base data 로드 뒤 temp 행 1개를 추가하고 `router.replace`로 쿼리를 지운다. `useRef`로 StrictMode 중복 추가를 막는다.
- 채우는 값:
  - `orderType EXCHANGE`, `channelId`, `originalOrderNumber = orig`, `orderNumber = orig`(7절 결정 1, 수정 가능), `paymentAmount '0'`, `orderDate` 오늘(KST), `shippingMethodId = method ?? ''`.
  - 상품은 `[{ name, quantity }]`이고 매칭하지 않는다. 교체 옵션은 사용자가 기존 매칭으로 고른다.
  - `returnOptionId = opt`(별칭이 단일 옵션일 때만). 회수 위치 기본값은 3.3절 규칙.
  - 받는분·전화·주소는 비워 둔다(PII는 URL에 싣지 않는다).
- 위치 목록은 `GET /api/sh/inventory/locations`(활성)를 loadBaseData에 추가해 받는다. 배송 방식 응답에는 이미 `locationId`가 있다(findMany 전체 열).
- `registration-validation.ts`: 교환 행은 `missingOriginalOrderNumber`, 자사 회수 위치인데 회수 상품이 없으면 `missingReturnOption`. 둘 다 완료 조건에 포함한다.

## 7. 에디 결정 필요(비차단 — 기본값으로 진행 가능)

1. **교환 행의 「주문번호」(위킵 배송 파일에 들어가는 값)**: 위킵이 같은 주문번호를 중복으로 거부하는지 코드로 확인할 수 없다.
   - 기본값: 원 주문번호를 미리 채우고 직원이 고칠 수 있게 한다.
   - 대안: 비워 두기(주문번호 필수 채널이면 빨간 표시), 접미사 `-교환`.
2. **마진 고정 배송비 건수**: 교환 배송도 건수에 넣는다(기본, 실제 비용). 빼려면 `margin-query.ts` 한 줄.
3. **N배송(도착보장) 교환**: X(등록 유도) 대신 R에 「N배송 교환 — 위킵 처리 확인」으로만 보인다(기본).
4. **교환 묶음 처리 완료 허용**: 허용(기본). 기능 이전에 끝난 교환을 치울 수단이다.
5. **교환 행 채널 재고 차감**: listing 매칭 교환품도 channelStock을 차감한다(기본, 6.3).
6. **회수 입고 시점**: Q3대로 재발송 묶음 완료 때 기록한다(기본). 실제 회수 도착 때 기록하려면 「회수 확인」 동작을 새로 만들어야 한다(범위 추가). Codex가 권했지만 Q3 결정과 달라 보류했다.

## 8. 변경 파일과 단계

직접 쓰는 파일만 센다. migration.sql은 생성물(검토함), 테스트는 따로 적는다. 단계마다 develop에 PR 1개를 올린다. develop 고정 preview URL에서 검증한 뒤 단계별로 release PR(main)을 낸다(memory `feedback_worktree_release_flow`: develop 머지 직후 main 금지, 검증 후 릴리스). 단계마다 추가 변경이라 따로 나가도 안전하다. **1단계를 먼저 릴리스**하면 에디가 3517942342를 가장 빨리 고칠 수 있다. 3단계는 `ui-plan` 합의 후 착수한다.

### 1단계 — 데이터·집계 제외·수정 팝업 (13파일)

이 단계만으로 에디가 3517942342를 고쳐 A를 없앨 수 있다.

| #   | 파일                                                  | 내용                                        |
| --- | ----------------------------------------------------- | ------------------------------------------- |
| 1   | `prisma/schema.prisma`                                | enum + 4열 + 역관계                         |
| 2   | `src/lib/sh/order-type.ts` (신규)                     | `SALES_ORDER_WHERE`, `parseExchangeFields`  |
| 3   | `app/api/sh/shipping/orders/route.ts`                 | POST 4필드, GET select                      |
| 4   | `app/api/sh/shipping/orders/[orderId]/route.ts`       | PATCH 4필드 + 완료 묶음 회수 필드 차단      |
| 5   | `app/api/sh/shipping/orders/[orderId]/clone/route.ts` | 유형·원 주문번호 복사                       |
| 6   | `src/components/sh/shipping/order-edit-dialog.tsx`    | 유형·원 주문번호                            |
| 7   | `src/components/sh/shipping/order-detail-table.tsx`   | initial 전달                                |
| 8   | `src/components/sh/shipping/order-search-results.tsx` | initial 전달                                |
| 9   | `src/lib/channel-orders/reconcile-run.ts`             | `splitDelOrders`, excel = NORMAL만, OR 조건 |
| 10  | `app/api/sh/dashboard/revenue/route.ts`               | 필터 3곳                                    |
| 11  | `src/lib/sh/product-sales.ts`                         | 필터                                        |
| 12  | `src/lib/inv/option-demand.ts`                        | 필터                                        |
| 13  | `src/lib/sh/queries.ts`                               | 필터 4곳                                    |

테스트:

- `src/lib/sh/__tests__/order-type.test.ts`(신규): 유형 검증, 다른 Space 위치·옵션 400, NORMAL이면 비우기.
- `reconcile-run` `splitDelOrders` 단위 테스트: 교환은 excel 제외 → judge A 없음, 다른 채널 교환 제외, delOrder where가 채널 OR AND 주문번호 OR인지 단언.
- PATCH route: 완료 묶음 EXCHANGE→NORMAL + RETURN 있음 → 400, 회수 필드 변경 400.
- option-demand·product-sales 기존 테스트에 where 단언 추가.

### 2단계 — 묶음 완료 재고: 교환 출고 표시 + 회수 RETURN (2파일)

| #   | 파일                                | 내용                                        |
| --- | ----------------------------------- | ------------------------------------------- |
| 1   | `src/lib/inv/movement-processor.ts` | `BatchOutboundItem` type·reason·referenceId |
| 2   | `src/lib/sh/batch-outbound.ts`      | 교환 검증, 교환 집계 분리, RETURN           |

테스트: `src/lib/sh/__tests__/batch-outbound.test.ts`(mock tx)에서 확인할 것:

- 교환 OUTBOUND가 따로 기록되는지(reason·referenceId)
- 자사 회수 입고인데 품목 2개·listing 매칭이면 400
- 자사 위치 RETURN이 +수량으로 기록되는지
- THIRD_PARTY·null이면 RETURN이 없는지
- 출고 위치 없는 배송 방식에서도 RETURN이 만들어지는지
- 원 주문번호나 회수 상품이 없을 때 400인지
- 재호출 멱등

여력이 되면 `batch-delete` 역산에 RETURN 포함 단언을 추가한다.

### 3단계 — 대조 묶음 X·R + 등록 화면 교환 입력·미리 채우기 + 워커 (11파일)

| #   | 파일                                                      | 내용                                                                                                 |
| --- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 1   | `src/lib/channel-orders/reconcile.ts`                     | `exchanges` 입력, `Verdict.X/R`, ObsLine.optionText, 클레임 판별                                     |
| 2   | `src/lib/channel-orders/reconcile-run.ts`                 | GROUPS·ACKABLE·`ackSkipKeys`·itemLine·optionText 매핑                                                |
| 3   | `src/lib/channel-orders/todo-view.ts`                     | RowView 미리 채우기 값(optionText·quantity·target·shippingMethodId), ackSkipKeys                     |
| 4   | `src/components/sh/shipping/channel-order-todo.tsx`       | GROUP_SHORT/LINK/ACKABLE, 「교환 배송 등록」 링크, 안내 줄, 사유 라벨, 처리 완료 요청에 `group` 추가 |
| 5   | `app/api/sh/shipping/channel-order-acks/route.ts`         | 사유 `CLAIM_CHECKED`, `group` 받기·검증, 실제 처리 완료 집합으로 판정, X·R 접두 키 저장              |
| 6   | `worker/src/channel-orders/naver.ts`                      | COLLECT\* 유형 접두                                                                                  |
| 7   | `app/d/seller-ops/shipping/registration/page.tsx`         | 미리 채우기, 위치 목록 로드, DB 행 4필드 매핑                                                        |
| 8   | `src/components/sh/shipping/registration-table.tsx`       | OrderRow 4필드, 「유형」 열·renderRowFields, min-w 1950                                              |
| 9   | `src/components/sh/shipping/mobile-registration-list.tsx` | MOBILE_GROUPS 키 추가                                                                                |
| 10  | `src/components/sh/shipping/draft-order-save.ts`          | orderFields 4필드                                                                                    |
| 11  | `src/components/sh/shipping/registration-validation.ts`   | 교환 검증 + `parseExchangePrefill`                                                                   |

테스트:

- `reconcile.test.ts`: W 밖 결제 교환도 X, 줄 단위 짝(lineKey), 주문번호 입력은 교환 줄 1개일 때만 짝·2개면 나머지 줄 X 유지, 수량 부족이면 X 유지(등록/교환 수량), REJECT 제외, 반품은 R, N배송 교환은 R, rule null이어도 X.
- `todo-report.test.ts`: GROUPS 순서·중복 제거, B 처리 완료가 R을 숨기지 않음, X 처리 완료는 X만 숨김, B·R 처리 완료가 서로 덮지 않음(접두 키), R 되돌리기 뒤 B 처리 완료 유지.
- `todo-view.test.ts`: 미리 채우기 값.
- `channel-order-acks` route 테스트: 요청 묶음 확인, 접두 키 저장, B 처리 완료 보존.
- 워커 `naver` 파서 테스트: `EXCHANGE_COLLECTING`.
- `registration-validation` 테스트: prefill 파싱(잘못된 ch·qty 무시), 교환 필수값.

**합계 26파일**(1단계 13 · 2단계 2 · 3단계 11). 단계마다 15파일 이하.

## 9. 검증

- 자동(단계마다):
  - `npm test -- <바꾼 테스트> --runInBand`
  - `npm run typecheck`
  - `npx eslint <바꾼 파일>`
  - `npm run build`
  - 워커는 `cd worker && npm test`(해당 테스트)
- 수동(dev DB, 라이브 작업대 `127.0.0.1:3210` + ego Profile 4 QA 계정):
  1. dev에 `ChannelOrderLine`(claimStatus `EXCHANGE_REDELIVERING`, 결제 10일 전, 출고됨) 1행과 같은 주문번호 NORMAL DelOrder(위킵 배송 방식)를 만든다(dev 전용 스크립트, 커밋 안 함). → 대조 화면에 X 1건이 보이는지.
  2. 「교환 배송 등록」 → 등록 화면 temp 행에 미리 채운 값이 들어가는지. 받는분을 입력해 저장하면 X가 사라지고, A·C가 생기지 않는지.
  3. 교체 옵션을 매칭하고 회수 위치를 고른 뒤 묶음 완료 → `InvMovement`를 확인한다. 교환 OUTBOUND(reason·referenceId), 자사 위치면 RETURN, 3PL이면 없음.
  4. 판매분석(채널·상품 탭)·홈 요약·발주 미리보기에서 교환 수량이 빠졌는지(완료 전후 비교).
  5. 수정 팝업에서 일반 주문을 교환으로 바꾸고 원 주문번호를 넣는다. 채널을 바꾸면 대조 A가 없어지는지(3517942342 시나리오 재현).
  6. 반품 줄(`RETURN_REQUEST`) → R → 처리 완료(CLAIM_CHECKED) → 숨김·되돌리기.
  7. 묶음 삭제 → OUTBOUND·RETURN 역산으로 재고가 원래대로 돌아오는지.
  8. 모바일 390px: 대조 카드·등록 편집 시트 캡처, axe serious/critical 0.
- 운영 검증(배포 뒤, 읽기 전용): 에디가 3517942342를 고친 뒤 다음 대조 회차에서 A가 없어지고 X도 없는지(짝 연결) 확인한다.

## 10. 롤백

- 코드: 단계별 PR revert. 1단계를 revert해도 열은 남는다. 추가 변경이라 옛 코드와 호환된다(Prisma 클라이언트가 모르는 열을 무시).
- 스키마: 되돌릴 필요가 없다. 꼭 지워야 하면 새 마이그레이션으로 drop한다(prod 직접 SQL 금지).
- 데이터: RETURN이 없는 교환 주문은 수정 팝업에서 「일반」으로 바꾸면 집계가 원래대로 돌아온다. RETURN이 있는 주문은 PATCH가 막는다. 묶음 삭제(역산)나 재고 조정으로 RETURN을 먼저 정리해야 한다. X·R 처리 완료 행(`X#…`/`R#…`)은 옛 코드에서 어떤 키와도 맞지 않아 무시된다(해가 없음).
- 워커: naver.ts revert 후 운영 체크아웃 pull·재시작. 이미 저장된 `EXCHANGE_COLLECTING` 값은 다음 변경 때 덮이고, 판별식이 `^EXCHANGE`라 둘 다 처리한다.

## 11. 위험

| 위험                                               | 대응                                                                                                                                                                  |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 재고 이중 차감: 교환이 OUTBOUND 두 번              | 교환 DelOrder는 행 1개, 기존 멱등 가드(delBatchId) 그대로. 원 주문 OUTBOUND는 원래 묶음에서 이미 끝남                                                                 |
| 재고 누락: RETURN 미기록                           | 자사 위치인데 회수 상품이 없으면 완료 400(조용히 건너뛰지 않음). 3PL은 의도적 미기록(위킵 재고 대조가 반영)                                                           |
| 재고 선반영: 회수 전에 RETURN                      | Q3 결정대로 감수. 단일 품목 1:1만 자동 입고, 그 밖은 「입고 안 함」+수동 기록. 회수가 안 오면 재고 조정                                                               |
| 완료 뒤 유형 변경으로 원장·집계 불일치             | NORMAL→EXCHANGE는 분류만 바뀌고 출고는 사실 그대로라 허용. EXCHANGE→NORMAL은 RETURN이 있으면 400                                                                      |
| 판매·수요 회귀: 필터 누락이나 일반 주문까지 제외   | NOT NULL DEFAULT NORMAL + `orderType: 'NORMAL'`(null 함정 없음). 10곳 목록 고정 + where 단언 테스트. 마이그레이션 뒤 기존 행이 모두 NORMAL인지 dev에서 `count` 확인   |
| 대조 오탐: 교환이 A/C로, X가 안 사라짐·잘못 사라짐 | 교환은 excel 입력에서 완전히 제외. 짝 확인은 상품주문 줄 단위 + 수량(주문번호 입력은 교환 줄 1개일 때만). DelOrder 조회는 기존 채널 OR과 AND로 결합. 순수 함수 테스트 |
| 처리 완료 충돌로 반품이 조용히 숨음                | X·R은 group 접두 키로만 건너뜀 + 테스트                                                                                                                               |
| 멀티테넌트                                         | 회수 위치·옵션·채널은 spaceId로 검증. 대조는 기존 `loadSettings(spaceId)` 경계. 미리 채우기 URL 값은 서버 저장 때 다시 검증                                           |
| 마이그레이션                                       | 추가 변경·기본값·SET NULL FK뿐. 큰 테이블 잠금 걱정 없음(DelOrder 소규모). dev 적용 후 `migrate status`로 확인                                                        |
| 네이버 클레임 값 추정                              | 운영 확인값은 `EXCHANGE_REDELIVERING` 하나. 접두 정규식이라 세부 값이 달라도 동작. 워커 수정 전에는 수거 중에 X가 잠시 사라질 수 있음                                 |
| 위킵 주문번호 중복                                 | 7절 결정 1, 직원이 수정 가능                                                                                                                                          |
| 완료 묶음 유형 변경                                | movement는 그대로(안내 문구). 집계는 DelOrder 기준이라 즉시 반영                                                                                                      |

- **남는 위험(1·2단계 한정)**: 3단계(X·R 대조) 배포 전에는 교환 행이 원 주문과 다른 별도 주문번호로 채널에 관측되면 거짓 A(채널 주문에 없음)가 날 수 있다. 원 주문번호로 짝짓는 건 3단계 몫이다.

## 12. Codex 적대적 리뷰 반영 (2026-12-20)

지적 5건 — 반영 4, 보류 1(회수 확인 이벤트 — Q3 결정과 달라 7절 결정 5로 넘김. 같은 지적의 1:1 제한 부분은 반영).

자체 점검(advisor) 추가 반영:

- 처리 완료 route가 처리 완료 없이 묶음을 골라 #5 수정이 무력화되던 문제 → `group` 전달 + 실제 처리 완료 집합으로 판정.
- `ui-plan` 필수 관문화.
- channelStock 기본값 명시.
- 단계별 릴리스.
- GROUPS에서 X·R을 E보다 앞에 둠.
- 수정 팝업 문구 정합.

1. [high] 주문번호 하나로 여러 교환 줄이 처리된 것으로 판단 → **반영**: 상품주문 줄 단위 + 수량으로 짝짓는다. 주문번호 입력은 교환 줄 1개일 때만 인정한다. 미리 채우기는 상품주문 키로 한다. 재교환은 ponytail로 남긴다(6.1).
2. [high] 회수 확인 없이 교체 수량 전체를 한 옵션에 입고 → **부분 반영**: 자사 회수 입고는 단일 품목·단일 옵션 1:1만 허용하고, 그 밖은 400 + 「입고 안 함」 안내로 바꿨다. 「회수 확인 이벤트」는 **보류**한다. Q3에서 에디가 「묶음 완료 때 기록」으로 정했고, 교환이 90일 2건이며 기본값(3PL)은 기록하지 않는다(6.3, 7절 결정 5).
3. [high] 완료 주문 유형 변경이 원장과 집계를 분리 → **반영**: NORMAL→EXCHANGE는 출고 사실이 그대로라 허용하고 분류만 바꾼다. EXCHANGE→NORMAL은 RETURN이 있으면 400이다. 롤백 지침도 고쳤다(6.3, 10절).
4. [high] 새 OR이 기존 채널 OR을 대체할 위험 → **반영**: AND로 결합하고 where 단언 테스트를 넣는다(6.1).
5. [medium] 처리 완료 덮어쓰기 → **반영**: X·R 처리 완료는 `X#`/`R#` 접두 orderKey로 저장한다. 스키마 변경이 없고, 양방향 테스트를 넣는다(6.1).
