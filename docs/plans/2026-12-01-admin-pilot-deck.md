# 어드민 「준비중 업무 시범 켜기」

- 작성: 2026-12-01
- 배경: 문의 관리(`inquiry`)는 `released:false`(준비중)다. 운영 AML Space에서 시범(단계 4)을 하려면 이 Space에만 업무를 켜야 한다. 그런데 `enableDeckInTx`가 준비중 업무를 `DECK_CLOSED`로 막고, 운영 DB에 직접 SQL을 쓰는 것은 금지다. 에디 결정(12-01): 어드민 기능으로 만든다.

## 목표

운영자가 어드민 「구독 현황」에서 특정 Space에 준비중 업무를 켠다. 기록이 남고, 결제·체험 상태는 바꾸지 않는다.

## 범위 밖 (YAGNI)

- 시범 끄기 전용 기능: Space 쪽 기존 「사용 중지」와 어드민 기존 면제 해제로 충분하다.
- 공개(released) 업무 켜기: 기존 고객 흐름과 어드민 Space 생성 경로가 있다.
- 시범 대상 목록 관리 테이블: 감사 로그와 `SpaceDeckAccess.exemptNote`로 추적한다.

## 설계

- API: `POST /api/admin/subscriptions/pilot-decks`, 본문 `{ spaceId, deckAppId, note }`(note 1~200자, 필수). 기존 `app/api/admin/subscriptions` prefix(SUBSCRIPTIONS)에 둔다(Codex #3: `app/api/admin/spaces`는 BILLING 매핑). 같은 층의 `[spaceId]`보다 정적 세그먼트가 우선한다.
  - 권한: `requireAdminPermission('SUBSCRIPTIONS')`. 같은 함수가 운영자 MFA를 강제한다.
  - Origin 검사: 기존 어드민 POST 라우트와 같은 방식을 따른다(구현 시 확인).
  - 가드 커버리지 테스트는 기존 subscriptions prefix로 자동으로 맞는다(테스트 통과 확인).
- 코어: `src/lib/spaces/enable-pilot-deck.ts`의 `enablePilotDeck(actorId, spaceId, deckAppId, note)`. 한 트랜잭션 안에서 이렇게 처리한다.
  1. `SELECT … FROM "Space" WHERE id=$1 FOR UPDATE`로 잠근다. `updateSubscriptionAccess`와 같은 잠금이다.
  2. Space·`BillingDeckProduct`가 없으면 404를 돌려준다.
  3. 공개 업무(`isDeckReleased`)면 409 「공개된 업무는 일반 경로로 켜 주세요」를 돌려준다. 체험이 생략되면 안 되기 때문이다.
  4. 결제 상태를 건드리지 않도록 거절한다(Codex #2). 다음 중 하나라도 있으면 409를 돌려준다.
     - 그 업무의 `SpaceDeckAccess` 행(체험·면제 이력)
     - 그 업무의 `SubscriptionItem`(상태 무관)
     - Space의 PENDING `BillingCharge`
       덮어쓰지 않으므로 이전 상태 복구 문제가 없다.
  5. 활성 `DeckInstance`가 이미 있으면 409, 비활성이면 다시 켜고, 없으면 만든다.
  6. `pricingMode==='SUBSCRIPTION'`이면 `SpaceDeckAccess`를 만든다(`exemptFlag:true`, `exemptNote:"시범: <note>"`, `trialEndsAt` 없음). 그러면 체험 1회 권리를 쓰지 않고 `EXEMPT`로 허용된다. FREE_BETA는 `DeckInstance`만 만든다. FREE_BETA는 면제 없이도 허용되므로 면제 행을 만들지 않는다(Codex #4). dev에서는 모든 상품이 FREE_BETA이고, 운영 값은 확인하지 못해 둘 다 처리한다.
  7. `writeAuditLog(actor, 'deck.pilot_enable', 'space', spaceId, { deckAppId, note, pricingMode, reactivated, exemptCreated }, tx)`를 남긴다.
- UI: `subscriptions-client.tsx` 위쪽에 접힌 카드 「준비중 업무 시범 켜기」를 둔다. Space 선택, 준비중 업무 선택, 사유 입력, [켜기] 순서다. 성공하면 목록을 다시 불러온다. 켠 행은 기존 목록 규칙에 따라 표시된다(이용 사유 「면제」).
  - Space 목록은 기존 overview 응답의 `spaces`를 쓴다.
  - 준비중 업무 목록은 overview 응답에 `closedDecks: {id,name}[]`를 추가해 받는다(`released:false`인 상품).

## 변경 파일

- `src/lib/spaces/enable-pilot-deck.ts`(신규) + 테스트
- `app/api/admin/subscriptions/pilot-decks/route.ts`(신규) + 테스트
- `src/lib/billing/subscription-admin.ts`, `subscription-admin-types.ts`: `closedDecks` 추가
- `src/components/admin/subscriptions-client.tsx`(+테스트): 카드
- `src/lib/admin/__tests__/admin-guard-coverage.test.ts`(변경 없음, 기존 매핑으로 통과)

## 단계

1. 코어와 단위 테스트(prisma mock): 공개 업무 거절, 활성 중복 409, 재활성, 신규 생성, 면제 upsert, 감사 로그, 없는 Space·상품 404를 확인한다.
2. 라우트와 테스트: 권한 실패, 검증 400, 오류 코드 매핑을 확인한다.
3. overview에 `closedDecks`를 넣고 UI 카드와 테스트를 만든다.
4. tsc, lint, 관련 jest를 돌린다. dev 어드민에서 직접 확인한다(로컬 어드민 QA는 3개 URL env를 같게, `ADMIN_REQUIRE_MFA=false`).

## 검증

- 단위·라우트 테스트.
- 로컬 어드민 QA: 「QA 재무테스트」에 준비중 업무(예: sales-content)를 켠다. 구독 현황에 「면제」 행이 생기고, 그 Space에서 업무에 들어갈 수 있으며, 감사 로그가 남는지 본다. QA 데이터는 끝나면 정리한다.
- 운영(main 배포 뒤): AML Space에 `inquiry`를 켠다.

## Codex 리뷰 반영 (12-01, 지적 4건 — 반영 3, 보류 1)

- #1 보류: 시범으로 생긴 설치 이력 때문에 회수 뒤에도 준비중 제한을 통과한다. 이는 기존 released 규칙(설치한 Space는 계속 사용)과 같은 의미다. 시범 대상 AML은 공개 뒤 고객으로 이어질 Space라 회수 흐름이 필요 없다. 회수가 필요해지면 DeckInstance 삭제와 면제 제거를 하는 별도 기능으로 만든다.
- #2 반영: 기존 정책·구독 항목·진행 중 청구가 있으면 409.
- #3 반영: 경로를 subscriptions prefix로 옮겼다.
- #4 반영: FREE_BETA는 면제 행을 만들지 않는다. 회수는 범위 밖(#1).

## 구현 메모

- Origin 검사는 넣지 않았다. 같은 SUBSCRIPTIONS 권한의 이웃 라우트(`subscriptions/[spaceId]/[deckAppId]` PATCH)도 검사하지 않고, 어드민 쿠키는 SameSite=Lax다. 어드민 전체에 Origin 검사를 넣을 때 함께 적용한다.
- 비활성 상품(`isActive=false`)은 404로 거절한다.
- 코드 리뷰(opus, 12-01): HIGH 1건(테스트 데이터 `isActive` 누락)을 반영했다.

## 위험·롤백

- 위험: 운영자가 실수로 준비중 업무를 고객 Space에 켜는 것. 권한이 SUBSCRIPTIONS 보유 운영자로 한정되고, 사유 필수와 감사 로그가 있다.
- 면제 플래그는 그 Space·업무 하나에만 걸린다(Space 단위 `SpaceSubscription.exemptFlag`는 건드리지 않는다).
- 롤백: PR revert. 스키마 변경은 없다. **한계:** 켜진 시범은 Space에서 「사용 중지」하고 면제를 해제해도 업무가 실제로 닫히지 않는다. DeckInstance 이력이 남아 다시 켤 수 있고, SUBSCRIPTION 업무는 체험도 새로 시작될 수 있다(Codex #1·리뷰 MEDIUM). 완전히 닫으려면 DeckInstance와 SpaceDeckAccess를 지우는 회수 기능이 필요하다(범위 밖).
