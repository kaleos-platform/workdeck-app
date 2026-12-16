# 채널 주문 대조 화면 + 주문별 처리 완료 — 계획 (2026-12-16)

## 목표

채널 주문 대조 결과를 지금은 Slack 리포트(#monitor-workdeck, 09시 전체·18시 신규만)로만 볼 수 있다. 사용자가 리포트 링크(배송 등록·배송 데이터)를 눌러도 해당 주문을 찾지 못한다. 이를 해결한다.

1. 브랜드 운영(seller-ops, deck key `seller-hub`) 배송 섹션에 「채널 주문 대조」 화면을 둔다. Slack 리포트와 같은 묶음(B → E → A → D → 오래된 미처리)으로 지금 할 일을 보여 주고, 주문별 상세(상품명·옵션·수량·결제일·채널 상태·송장 유무·발송일)는 `ChannelOrderLine`에서 읽는다. `ChannelOrderLine`에는 고객 개인정보(PII)가 없다. 이 화면도 `DelOrder`의 수령인 필드는 읽지 않는다.
2. 주문별 「처리 완료」(사유: 공장 직출고 / 테스트·더미 주문 / 기타+메모)와 「되돌리기」를 둔다. 처리 완료한 주문은 Slack 리포트에서 빠지고, 화면에서는 접힌 「처리 완료」 구역에 보인다. B 묶음 머리에 「배송 등록하러 가기」 링크를 하나 둔다(행마다 두지 않는다).
3. Slack 리포트의 링크가 이 화면(묶음 필터)을 가리키게 한다.

계기: 미닝랩 자사몰 주문 20261210-0000014(북커버 키트 62개). 공장에서 바로 출고했고, 재고는 수동 조정으로 맞췄으며, 배송에 등록하지 않았다. 그래서 리포트에 계속 B로 남는다.

## 범위 밖

- 채널 상태를 고객 언어로 바꾸는 상태 사전(지금은 범주 3개와 원문만 보여 줌).
- A·D 항목의 처리 완료. A·D는 배송 데이터 자체가 채널과 어긋났다는 뜻이라, 배송 데이터 화면에서 고친다.
- 처리 완료 자동 해제, 보관 기간 정리 작업. 아래 "결정 3"에 이유를 적었다.
- 사이드바 조건부 노출(관측이 켜진 Space에만 메뉴 보이기).

## 핵심 결정

### 결정 1 — 화면 데이터는 그 자리에서 계산한다(마지막 RECONCILE 기록을 읽지 않음)

- `reconcile-run.ts`의 `loadSettings`를 export하고, 기존 `reconcileChannel(s, now)`를 채널마다 `Promise.all`로 부른다. 게이트·diagnose·판정 경로가 cron과 똑같다.
- 이유: RECONCILE `counts`에는 건수와 `reportedKeys`만 있고 항목 상세가 없다. 상세를 저장하려면 스키마가 더 커진다. 채널 수가 적고(현재 Space당 1~3개) 채널당 쿼리는 5~6개(30일 관측 행, 31일 DelOrder, 별칭, OBSERVE, 마지막 FULL_SCAN, scan 행)라 화면 요청마다 계산해도 된다.
- 판정 시각은 `now`다. Slack(09·18시)과 결과가 다를 수 있으므로 화면 머리에 "기준: 지금 HH:mm"을 표시한다.
- 게이트에 걸린 채널(`unjudgeable`)은 기존 `REASON_KO` 문구를 그대로 써서 채널별 안내 줄로 보여 준다. `reconcileMode = diagnose`인 채널은 "판정 전(키 진단 중)" 한 줄만 보여 준다.

### 결정 2 — 묶음·중복 제거는 함수 하나를 Slack과 화면이 같이 쓴다

- `buildTodoReport` 안의 묶음·중복 제거 루프를 순수 함수 `collectTodos(outcomes, { skipKeys })`로 뽑는다. 이 함수는 `groups: Array<{ id, title, items: Item[] }>`를 돌려준다. 화면과 Slack이 같은 묶음을 보여 주는 것은 이 함수 하나로만 보장한다.
- 처리 완료 키 검사(Codex 지적 1 반영): B·E·OLD 묶음에서는 처리 완료 키를 **`seen.add(k)` 전에** 건너뛰고 `suppressed` 목록에 담는다. `seen`에 넣지 않으므로 같은 키가 A·D에 있으면 그대로 보인다. A·D 묶음에서는 처리 완료 키를 보지 않는다. B·E·OLD가 모두 숨겨지므로 B를 처리 완료한 주문이 E로 넘어가는 일도 없다. (B와 A·D는 판정상 함께 나올 수 없다. B는 미등록 주문이고 A·D는 등록된 주문이다. 반면 E·OLD와 A·D는 함께 나올 수 있다.)
- `collectTodos`는 `{ groups, suppressed }`를 돌려준다. 화면의 「처리 완료」 구역은 `suppressed`(지금도 B·E·OLD 후보인데 처리 완료 때문에 숨겨진 주문)로 그린다.
- 처리 완료 키 로드는 `loadAckedKeys(spaceId, now)` 하나로 한다(Codex 지적 3 반영). 조건은 `spaceId`, `createdAt ≥ now − 100일`이고 개수 제한(`take`)은 두지 않는다. 처리 완료는 결제 뒤에만 생기고 후보는 결제 90일 이내뿐이므로, 100일보다 오래된 처리 완료는 어떤 후보와도 맞을 수 없다. 화면과 Slack이 같은 함수를 쓰므로 숨김 결과가 어긋나지 않는다.
- Slack: `buildTodoReport({ ..., ackedKeys })`. 처리 완료 키는 오전·오후 회차 모두에서 뺀다. `runReconcile`이 Space마다 한 번 읽는다.

### 결정 3 — 처리 완료(ack) 모델과 적용 범위

```prisma
// 채널 주문 대조 「처리 완료」 — 이 주문은 워크덱 배송 등록·송장 없이 처리됨(공장 직출고 등).
// orderKey = 대조 판정 키(Finding.key, matchKeyRule 기준) — fullKey `${channelId}|${orderKey}` 의 오른쪽.
model ChannelOrderAck {
  id          String   @id @default(cuid())
  spaceId     String
  channelId   String
  orderKey    String
  orderRef    String   // 화면 표시용 주문번호(Finding.ref)
  productName String?  // 화면 표시용 스냅숏(PII 아님)
  group       String   // 처리 완료 당시 묶음 B | E | OLD — 표시용, 판정에 쓰지 않음
  reason      String   // FACTORY_DIRECT | TEST | OTHER
  memo        String?  // 최대 200자, OTHER 이면 필수
  userId      String
  createdAt   DateTime @default(now())

  channel Channel @relation(fields: [channelId], references: [id], onDelete: Cascade)

  @@unique([channelId, orderKey])
  @@index([spaceId, createdAt])
}
```

(`Channel`에 `orderAcks ChannelOrderAck[]` 관계 필드를 하나 추가한다. `ChannelOrderLine`처럼 Space 관계는 두지 않고 `spaceId` 문자열만 둔다.)

- **버튼은 B·E·OLD 항목에만** 둔다. **처리 완료하면 그 키는 B·E·OLD 셋 모두에서 빠진다.**
  - 계기 주문은 결제 30일이 지나면 B에서 OLD(`loadOldUnprocessed`, 30~90일)로 옮겨 간다. 묶음별로만 빼면 한 달 뒤 다시 나타난다.
  - 공장 직출고 주문은 채널에 송장을 넣지 않았으면 E에도 걸린다. "워크덱 밖에서 처리함"이라는 뜻이므로 B·E·OLD를 한 덩어리로 본다.
- **A·D에는 버튼이 없고, 처리 완료로 숨겨지지도 않는다.** 처리 완료한 주문을 나중에 배송에 등록했는데 수량이 다르거나(A), 채널에서 취소됐는데 묶음에 남으면(D) 그대로 보인다. 그래서 자동 해제 로직이 따로 필요 없다. 실제로 등록하면 B는 판정에서 저절로 사라진다.
- 알려진 한계(받아들임):
  - 채널의 `matchKeyRule.field`를 바꾸면 기존 처리 완료 키와 맞지 않아 그 주문이 다시 나타난다. 화면에서 다시 처리 완료하면 된다.
  - 처리 완료 후 배송에 등록했는데 송장이 채널에 안 들어가도 E는 숨겨진 채로 남는다. 「처리 완료」 구역의 되돌리기로 복구한다. `ponytail:` 주석으로 남긴다.
  - 행 정리 작업은 없다. 조회는 100일 창으로 묶이고(결정 2), 행 수는 Space당 수십 개 규모다. 많아지면 `purgeOldScanLines` 옆에 100일이 지난 행을 지우는 정리를 추가한다.
  - 화면에서 되돌릴 수 있는 것은 지금도 후보인 처리 완료뿐이다(`suppressed`). 후보에서 빠진 처리 완료(등록됨·90일 경과)는 숨길 대상이 없으므로 되돌릴 필요가 없다.
- 되돌리기는 행 삭제(하드 삭제)다. 감사 이력은 두지 않는다. 처리 완료 자체가 재고·배송 데이터를 바꾸지 않는 표시이기 때문이다.

### 결정 4 — URL·메뉴·필터

- 경로: `/d/seller-ops/shipping/channel-orders`. `deck-routes.ts`에 `SELLER_HUB_SHIPPING_CHANNEL_ORDERS_PATH`를 둔다. `inventory/reconciliation`(재고 조정)과 헷갈리지 않게 `reconcile`이라는 이름은 쓰지 않는다.
- 사이드바 배송 그룹: `배송 등록 / 배송 데이터 / 채널 주문 대조 / 배송 방식`. 항상 보이고, 관측이 켜진 채널이 없으면 화면이 빈 상태를 안내한다.
- 필터 쿼리: `?group=B|E|A|D|OLD`, `?channel=<channelId>`. 서버에서 거르고, 화면에는 칩으로 보이며 「전체」로 해제한다. 잘못된 값은 무시한다. `channelId`는 이 Space의 설정 목록 안에서만 맞춰 보므로 다른 Space 채널은 걸러지지 않고 그냥 무시된다.
- Slack 링크: 묶음 머리 링크를 `${path}?spaceId=<id>&group=<B…>`로 바꾼다. `OLD` 묶음도 링크를 갖는다. `proxy.ts`는 `spaceId`만 떼고 다른 쿼리는 남긴다(L96~110에서 확인함). 해시 앵커는 로그인 리다이렉트를 거치면 사라지므로 쓰지 않는다. 채널명 링크(채널 관리자 화면)는 그대로 둔다.

### 결정 5 — 권한·Space 경계

- 화면(Server Component): `resolveDeckContext('seller-hub')`로 `space.id`를 얻는다. spaceId는 URL에서 받지 않는다. layout(`requireDeckAccess`)이 이미 접근을 막고 있고, 페이지는 spaceId를 얻으려고 한 번 더 부른다(`app/d/inquiry/forms/page.tsx`와 같은 방식).
- API `POST`·`DELETE`: `resolveDeckContext('seller-hub', { write: true })`. 구독 만료 시 402가 난다. seller-hub는 `DECK_WRITE_MIN_ROLE`에 없으므로 구성원 누구나 쓸 수 있다.
  - `POST`(Codex 지적 4 반영 — 서버 재검증): 요청의 `channelId`는 믿지 않는다. `loadSettings(ctx.space.id)`에서 그 채널의 설정을 찾고, 없으면 404를 낸다(설정은 이 Space 것만 읽으므로 다른 Space 채널은 걸린다). 그 채널 하나만 `reconcileChannel(s, now)`로 다시 판정한다. `mode !== 'judge'`이면 409. 그다음 `collectTodos([outcome], { skipKeys: 빈 집합 })`의 B·E·OLD 후보에서 `orderKey`를 찾는다. 없으면 409("이미 처리됐거나 목록에서 빠진 주문 — 새로고침")를 낸다. 화면이 오래돼 지난 키를 보내거나 미래 키를 미리 숨기는 경우가 여기서 막힌다. `orderRef`·`productName`·`group`은 클라이언트에서 받지 않고 찾은 후보에서 꺼낸다. 저장할 때는 `spaceId: ctx.space.id`를 쓴다. 같은 키로 다시 누르면 upsert(`channelId_orderKey`)로 사유를 갱신한다.
  - `DELETE`: `deleteMany({ where: { id, spaceId: ctx.space.id } })`. 지운 행이 0개면 404.
- Zod 검증(라우트 파일 안): `channelId`는 1~64자, `orderKey`는 1~120자, `reason`은 enum 3개, `memo`는 trim 후 200자 이하이고 `OTHER`이면 필수.
- 메모 입력칸 placeholder: "고객 이름·연락처는 적지 마세요". 메모는 Slack으로 보내지 않는다.

## 화면 와이어프레임

> 구현 0단계에서 `ui-plan` 스킬로 PNG와 라이브 미리보기를 만들어 에디와 합의한다(새 화면 규칙). 아래 ASCII는 그 출발점이고, 합의를 대신하지 않는다.

### 데스크톱 (≥ sm)

```
채널 주문 대조                                              기준: 지금 14:32
판매채널 주문과 워크덱 배송 등록을 비교해 확인이 필요한 주문만 모았습니다.

[전체] [배송 등록 안 됨 3] [송장 미입력 1] [수량·주문 불일치 0] [취소인데 남음 0] [오래된 미처리 2]
채널: [전체 ▾]

⚠ 쿠팡(coupang) — 수집 지연으로 지금은 확인할 수 없습니다.          (게이트 걸린 채널만)
ⓘ 네이버(naver) — 판정 전(키 진단 중)                                (diagnose 채널만)

배송 등록 안 된 주문 3                                   [배송 등록하러 가기 →]
┌──────────┬─────────────────┬───────────────────────────┬────┬────────┬──────────┬──────┬────────┬──────────────┐
│ 채널     │ 주문번호        │ 상품 · 옵션               │수량│ 결제   │ 채널 상태│ 송장 │ 발송일 │              │
├──────────┼─────────────────┼───────────────────────────┼────┼────────┼──────────┼──────┼────────┼──────────────┤
│ 자사몰   │ 20261210-000001 │ 북커버 키트 · 네이비      │ 62 │ 12-10  │ 처리 전  │ 없음 │ -      │ [처리 완료]  │
│          │ ⚠ 출고 기한 3일 지남                                                                              │
│ 스마트.. │ 2026121512345   │ 노트 A5 · 크림            │  2 │ 12-14  │ 처리 전  │ 없음 │ -      │ [처리 완료]  │
│          │                 │ 노트 A5 · 블랙 (2번째 행) │  1 │        │          │      │        │              │
└──────────┴─────────────────┴───────────────────────────┴────┴────────┴──────────┴──────┴────────┴──────────────┘

등록했지만 채널에 송장이 안 들어간 주문 1                        [배송 데이터 열기 →]
  (같은 표, 결제 대신 「출고 기한 N일 지남」 배지)

등록 수량·주문이 채널과 다른 주문 0   → 0건 묶음은 숨김
채널에서 취소됐는데 배송 묶음에 남은 주문 0   → 숨김

오래된 미처리 2 — 결제 30~90일, 채널에서 직접 확인
  (같은 표, 채널명은 채널 관리자 링크)

▸ 처리 완료 4                                     (기본 접힘 — Collapsible)
  │ 자사몰 │ 20261210-0000014 │ 북커버 키트 │ 공장 직출고 │ 12-16 처리 │ 메모… │ [되돌리기] │
```

- 표: `table-fixed`와 첫 행 `TableHead w-[..]`(02-architecture §3.2). 상품·옵션 칸은 `truncate`와 `title`. 숫자는 `tabular-nums`.
- 채널 상태: `statusCategory()` 결과로 `처리 전`/`출고됨`/`취소`를 보여 주고, `title`에 원문 상태를 넣는다.
- 송장: `trackingNumber` 유무만 `있음`/`없음`으로 보여 준다. 송장번호 원문은 보여 주지 않는다.
- 배지 색(DESIGN §2.2): 기한 경과는 red, 처리 전은 amber, 출고됨은 emerald. 모두 `dark:` 짝을 붙인다.
- `excel_missing_in_obs`(A)는 채널 행이 없으므로 "채널 주문에 없음 · 등록 N개" 한 줄로 보여 준다.
- 「처리 완료」 Dialog: 사유 `Select`(공장 직출고 / 테스트·더미 주문 / 기타), 메모 `Textarea`(기타면 필수), [취소] [처리 완료]. 저장하면 `router.refresh()`와 토스트("처리 완료 — Slack 알림에서도 빠집니다").

### 모바일 (390px, < sm)

```
채널 주문 대조
기준: 지금 14:32
[묶음: 전체 ▾]  [채널: 전체 ▾]

⚠ 쿠팡 — 수집 지연으로 확인 불가

배송 등록 안 된 주문 3
[배송 등록하러 가기 →]
┌───────────────────────────────┐
│ 자사몰 · 20261210-0000014     │
│ 북커버 키트 · 네이비  ×62     │
│ 결제 12-10 · 처리 전 · 송장 없음│
│ ⚠ 출고 기한 3일 지남           │
│                  [처리 완료]  │
└───────────────────────────────┘
(행 목록 — 카드 중첩 없음, 구분선)

▸ 처리 완료 4
```

- 필터 칩은 모바일에서 `Select` 2개로 바꾼다(2026-12-02 문의 관리 결정과 같은 패턴).
- 버튼 높이는 최소 44px.

### 상태 화면

- 관측 채널 없음: "주문 관측을 켠 판매채널이 없습니다. 관측은 워크덱 운영자가 채널별로 켭니다." + [배송 등록으로].
- 할 일 0건(판정 채널 있음): "지금 확인할 주문이 없습니다" + 처리 완료 구역(있으면).
- 필터 결과 0건: "이 조건에 맞는 주문이 없습니다" + [필터 해제].
- 오류: Server Component라 `error.tsx` 경계로 처리한다. 채널 하나에서 난 예외는 그 채널을 "확인 실패" 줄로 바꾼다(채널마다 `try/catch`).
- 로딩: `loading.tsx`에 Skeleton 3줄.

## 데이터 흐름

```
page.tsx (Server)
  ctx = resolveDeckContext('seller-hub')
  view = loadTodoView(ctx.space.id, new Date(), { group, channel })
  <ChannelOrderTodo view={view} />           (Client — Dialog·되돌리기·refresh)

loadTodoView (src/lib/channel-orders/todo-view.ts)
  settings = loadSettings(spaceId)                         (export만 추가)
  outcomes = Promise.all(settings.map(s => reconcileChannel(s, now).catch(→ 'failed')))
  acks     = loadAckedKeys(spaceId, now)        (createdAt ≥ now−100일, take 없음 — Slack과 같은 함수)
  { groups, suppressed } = collectTodos(outcomes, { skipKeys: acks → `${channelId}|${orderKey}` })
  처리 완료 구역 = suppressed + ack 행(사유·메모·시각·id)
  lines    = channelOrderLine.findMany({
               where: { spaceId, channelId in judged, externalOrderId in refs },
               select: { channelId, externalLineKey, externalOrderId, productName, optionText,
                         quantity, paidAt, channelStatus, claimStatus, trackingNumber, dispatchedAt } })
  항목마다 lines 를 keyOf(line, rule.field) === item.key 로 맞춘다(규칙 없으면 normalizeOrderNumber(orderId))
```

- `f.ref`는 B·E·D·OLD·A(`qty_lt_excel`)에서 원래 주문번호(`externalOrderId`)다. `excel_missing_in_obs`는 ref가 정규화 키이고 행이 없다.
- `matchKeyRule`이 채널별로 다르므로 `loadTodoView`가 `parseMatchRule(s.matchKeyRule)`을 채널별로 들고 있다.
- 줄 select에 `trackingNumber`가 있지만 화면에는 유무만 내려보낸다(직렬화 전에 boolean으로 바꾼다).

## API

`app/api/sh/shipping/channel-order-acks/route.ts`

| 메서드   | 본문                                                                        | 응답                                                                                       |
| -------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `POST`   | `{ channelId, orderKey, reason: 'FACTORY_DIRECT'\|'TEST'\|'OTHER', memo? }` | `201 { ack: { id } }` / 400 검증 / 402 구독 만료 / 404 채널 없음 / 409 판정 불가·후보 아님 |
| `DELETE` | `?id=<ackId>`                                                               | `200 { ok: true }` / 404                                                                   |

조회 API는 없다. 화면이 서버에서 직접 읽는다.

## 변경 파일

| 파일                                                                    | 변경                                                                                                                                                                                                                            |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prisma/schema.prisma`                                                  | `ChannelOrderAck` 추가, `Channel.orderAcks` 관계                                                                                                                                                                                |
| `prisma/migrations/<ts>_channel_order_ack/migration.sql`                | `migrate dev --create-only`로 생성 → 끝에 `ALTER TABLE "ChannelOrderAck" ENABLE ROW LEVEL SECURITY;` 한 줄 추가(정책 없음 = anon·authenticated 차단, `20261121120000_channel_order_observe`와 같은 방식) → `migrate dev`로 적용 |
| `src/lib/channel-orders/reconcile-run.ts`                               | `collectTodos` 추출, `loadSettings` export, `buildTodoReport`에 `ackedKeys`, `runReconcile`에서 처리 완료 키 로드, 묶음 링크를 새 화면 `?group=`으로                                                                            |
| `src/lib/channel-orders/todo-view.ts` (신규)                            | `loadTodoView` — 판정·줄 상세·처리 완료 목록                                                                                                                                                                                    |
| `src/lib/deck-routes.ts`                                                | 경로 상수 1개                                                                                                                                                                                                                   |
| `src/components/layout/sidebar.tsx`                                     | 배송 그룹 항목 1개                                                                                                                                                                                                              |
| `app/d/seller-ops/shipping/channel-orders/page.tsx` (신규)              | Server Component                                                                                                                                                                                                                |
| `app/d/seller-ops/shipping/channel-orders/loading.tsx` (신규)           | Skeleton                                                                                                                                                                                                                        |
| `src/components/sh/shipping/channel-order-todo.tsx` (신규)              | Client: 필터 칩·표/행 목록·Dialog·처리 완료 구역                                                                                                                                                                                |
| `app/api/sh/shipping/channel-order-acks/route.ts` (신규)                | POST·DELETE                                                                                                                                                                                                                     |
| `src/lib/channel-orders/__tests__/todo-report.test.ts`                  | 처리 완료·링크 테스트 갱신                                                                                                                                                                                                      |
| `src/lib/channel-orders/__tests__/todo-view.test.ts` (신규)             | 줄 맞추기·필터                                                                                                                                                                                                                  |
| `app/api/sh/shipping/channel-order-acks/__tests__/route.test.ts` (신규) | Space 경계·검증                                                                                                                                                                                                                 |

## 단계

0. **UI 합의**: `ui-plan`으로 데스크톱과 모바일 와이어프레임 PNG·라이브 주소를 만들고 에디 승인을 받는다. 승인 전에는 1단계 이후로 넘어가지 않는다.
1. **스키마**: `ChannelOrderAck` 추가 → `npx prisma migrate dev --create-only --name channel_order_ack` → migration.sql 끝에 RLS 한 줄 추가 → `npx prisma migrate dev`. shadow DB 오류(storage.buckets)가 나면 memory `reference_migrate_shadow_bypass`의 우회법을 쓴다. `db push`는 금지다. migration.sql이 CREATE·INDEX·FK·RLS뿐인지 눈으로 확인한다.
2. **묶음 함수 추출(테스트 먼저)**: `todo-report.test.ts`에 아래 실패 테스트를 넣는다 → `collectTodos` 추출 → `ackedKeys` 반영.
   - 처리 완료 키는 오전·오후 모두 제외.
   - B를 처리 완료하면 E로 떨어지지 않는다.
   - 같은 키가 OLD에만 있어도 숨는다.
   - A·D는 처리 완료 키가 있어도 그대로 보인다.
   - 같은 키가 E+D, OLD+A에 함께 있고 처리 완료됐으면 D·A는 보이고 E·OLD는 숨는다(`seen` 순서 회귀 방지).
   - 숨겨진 항목은 `suppressed`에 나온다.
   - 기존 테스트 9개는 그대로 통과해야 한다.
3. **`loadTodoView` + API(테스트 먼저)**
   - route 테스트: 다른 Space 채널 404, diagnose·게이트 실패 채널 409, 후보에 없는 키 409(미래 키·오래된 화면), A·D에만 있는 키 409, OTHER에 메모 없으면 400, 표시값이 요청 본문이 아니라 후보에서 저장되는지, DELETE의 spaceId 조건.
   - view 테스트: 규칙별 줄 맞추기, `excel_missing_in_obs`는 행 없음, 필터, 채널 예외 격리, `loadAckedKeys`가 100일 창만 보고 개수 제한이 없는지.
4. **화면**: page·loading·client 컴포넌트, 사이드바, 경로 상수.
5. **Slack 링크**: `GROUPS[].link`를 새 화면 `?group=`으로 바꾼다. OLD도 링크가 생긴다. `todo-report.test.ts`의 L96(「오래된 미처리」 줄에 링크 없음)과 L145 근처 링크 단언을 고친다. 채널명 링크는 그대로.
6. **검증**(아래) → PR → develop → main 릴리스(memory `feedback_worktree_release_flow`).

## 검증

- 자동
  - `npm test -- src/lib/channel-orders app/api/sh/shipping/channel-order-acks --runInBand`
  - `npm run typecheck`, `npx eslint <바꾼 파일>`, `npm run build`
  - `npx prisma migrate diff`로 migration과 schema가 일치하는지 확인(`migrate dev` 뒤 `migrate status` clean)
  - RLS: dev DB에서 `select relrowsecurity from pg_class where relname='ChannelOrderAck'`가 `t`인지 본다. anon 키로 `/rest/v1/ChannelOrderAck`를 조회하면 빈 결과나 거부가 나와야 한다. 배포 뒤 운영 DB에서도 같은 select로 읽기만 해서 확인한다.
- 수동(로컬 dev, workdeck-ui 라이브 작업대)
  - dev DB에는 관측 데이터가 없을 수 있다. 그러면 테스트 Space에 `ChannelFulfillmentSetting(observeEnabled, reconcileMode=judge)`, `ChannelOrderLine`(결제 2영업일 전, 송장 없음), 성공한 `FULL_SCAN`·`OBSERVE` operation을 넣는 일회용 스크립트로 B 1건을 만든다(`scripts/`에 커밋하지 않고 `/tmp`에 둔다).
  - 확인 항목: B 1건 보임 → 처리 완료(공장 직출고) → 「처리 완료」 구역으로 이동 → 되돌리기 → 다시 B. 게이트 실패(관측 operation 삭제) → 채널 안내 줄. 빈 상태. 필터 칩·`?group=`·`?channel=`.
  - 데스크톱과 390px 캡처, axe serious·critical 0건(workdeck-ui "완료 전 자가 확인").
- 운영(배포 뒤)
  - AML Space에서 화면을 열어 20261210-0000014가 B(또는 OLD)에 보이는지 확인한다.
  - 이 주문을 「공장 직출고」로 처리 완료하는 것은 운영 데이터 쓰기다. 실행 전 에디(또는 관리 세션) 확인을 받는다.
  - 다음 Slack 회차(18시 또는 다음 날 09시)에서 이 주문이 빠졌는지, 묶음 링크가 새 화면으로 열리는지 확인한다.
  - 모바일: iPhone 미러링을 Codex에 맡기고, Claude가 캡처를 판정한다(CLAUDE.md 모바일 검증 규칙).

## 위험과 롤백

| 위험                                                   | 대응                                                                                                                                                                               |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 화면 요청마다 판정 계산이 느림                         | 채널별 병렬 실행. 채널이 늘어 2초를 넘으면 RECONCILE에 항목 상세를 저장하는 방식으로 바꾼다(`ponytail:` 주석). 처리 완료 POST도 채널 하나를 다시 판정한다(쿼리 5~6개, 클릭당 1회). |
| 처리 완료 누르는 사이 게이트가 실패(수집 지연)하면 409 | 안내 문구 "수집 상태 확인 중이라 지금은 처리할 수 없습니다"를 보여 준다. 잘못 숨기는 것보다 거부하는 쪽이 안전하다.                                                                |
| 처리 완료를 잘못 눌러 진짜 미처리가 숨음               | 「처리 완료」 구역에서 언제든 되돌릴 수 있다. A·D는 숨기지 않는다. 사유·처리자(userId)·시각을 남긴다.                                                                              |
| Slack 리포트 회귀                                      | 기존 `todo-report` 테스트를 유지하고 `collectTodos`를 추출할 때 동작을 바꾸지 않는다(링크 변경은 5단계로 분리).                                                                    |
| matchKeyRule 변경 시 처리 완료 고아화                  | 결정 3의 한계로 받아들인다. 주문이 다시 나타나므로 숨겨지는 쪽으로 틀리지 않는다.                                                                                                  |

- 롤백: PR revert. 마이그레이션은 테이블 하나를 추가할 뿐이라 되돌려도 기존 기능에 영향이 없다. 테이블은 남겨 두고, 지울 때는 새 마이그레이션(`DROP TABLE`)으로 지운다. 운영 DB에 직접 SQL을 실행하지 않는다.
- 처리 완료 데이터를 잃어도 결과는 Slack에 그 주문이 다시 나오는 것뿐이다.

## Codex 리뷰 반영

`codex:adversarial-review` 2026-12-16 — 지적 4건(high 4). 반영 4, 보류 0.

1. 처리 완료한 B·E가 같은 주문의 A·D까지 가림(`seen` 공유) → 반영. B·E·OLD에서 처리 완료 키를 `seen.add` 전에 건너뛰도록 하고, E+D·OLD+A 회귀 테스트를 넣었다(결정 2·단계 2).
2. 새 테이블에 RLS 없음 → 반영. migration에 `ENABLE ROW LEVEL SECURITY`를 넣고(관측 테이블과 같은 방식) dev·운영 확인을 추가했다.
3. `take 200` 때문에 처리 완료와 되돌리기가 끊김, 화면과 Slack이 어긋남 → 반영. `loadAckedKeys`를 공용으로 쓰고(100일 창, 개수 제한 없음), 처리 완료 구역은 `suppressed`로 그린다. 완료 목록 페이지네이션은 넣지 않았다. 되돌릴 대상이 지금도 후보인 주문으로 한정돼 Space당 수십 건 규모이기 때문이다.
4. 임의 키를 미리 처리 완료해 알림을 숨길 수 있음 → 반영. POST가 그 채널을 다시 판정해 B·E·OLD 후보에 있는 키만 받고, 표시값은 서버에서 꺼낸다.
