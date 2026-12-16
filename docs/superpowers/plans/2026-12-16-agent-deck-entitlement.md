# 에이전트 도구 Deck 이용권 검사 (v2 단계 1-1)

설계: `docs/superpowers/specs/2026-12-15-agent-product-v2-design.md` D10.

## 목표

에이전트 OS(무료)와 업무 Deck(유료) 경계를 에이전트 경로에도 적용한다. Deck 도구는 **Deck 활성(`DeckInstance.isActive`) + 현재 이용권(`canUseDeck`)** 일 때만 동작한다. 웹 화면은 이미 이렇게 막는다(`requireDeckAccess`: 이용권 없으면 구독 화면으로 보냄).

## 현재 상태 (origin/develop 071364bb 기준)

- `runTool`(`src/lib/agent/tools/run-tool.ts`)은 모든 도구 호출(MCP, Slack 에이전트 루프, router)의 단일 관문이지만 Deck 검사가 없다.
- 도구 핸들러 일부는 `requireDeck`(`src/lib/mcp/context.ts`, **활성만** 확인)를 각자 부른다: finance, seller-hub, coupang-ads(`resolveMcpWorkspace`), sales-content, recruiting. 이용권(구독 만료)은 안 본다 → **만료된 Space 도 에이전트로 조회가 된다.**
- browser 도구(seller-hub 쓰기)는 활성 검사도 없다.
- 제안 생성(`create.ts:224`)과 실행(`execute.ts:127`)은 `assertDeckWritable`(**이용권만**)로 막는다. 활성 검사는 없다.
- 도구 목록: Slack 에이전트 루프는 `buildAnthropicTools`(`agent-loop.ts:32`)에서 scope 로 거른다. MCP 는 모듈 로드 때 전체 도구를 정적으로 등록한다(호출자별 목록 없음).

## Deck 대상

- scope 접두로 Deck 을 정한다. 도구 파일은 고치지 않는다.

  | scope                             | Deck            |
  | --------------------------------- | --------------- |
  | `sellerhub:*` (browser 도구 포함) | `seller-hub`    |
  | `finance:*`                       | `finance`       |
  | `ads:*`                           | `coupang-ads`   |
  | `sc:*`                            | `sales-content` |
  | `hiring:*`                        | `recruiting`    |
  | `inquiry:*`                       | `inquiry`       |

- Deck 이 아닌 것(OS 기본·연동): `meta:*`, `google:*`, `naver:*`, `secret:*`, `feedback:write`, `whoami`, `slack_post`. 검사하지 않는다. 이들은 결제 카탈로그·`DeckInstance` 에 없는 연동이다. 유료화 여부는 이번 범위 밖(필요하면 카탈로그에 넣고 표에 한 줄 추가).
- 제안 실행·생성 쪽은 액션 정의의 `deckKey` 를 쓴다. `meta-ads`·`google-marketing`·`secrets` 는 위 Deck 목록에 없으므로 검사하지 않는다(현행과 같다: `canUseDeck` 이 카탈로그 밖이면 통과).

## 변경

1. `src/lib/billing/entitlement.ts`
   - `AGENT_DECK_BY_SCOPE_PREFIX`(위 표)와 `deckForScope(scope): DeckKey | null`.
   - `deckUnavailableReason(spaceId, deckKey, db = prisma): Promise<string | null>` — 위 Deck 목록 밖이면 null. `DeckInstance.isActive` 가 아니면 "‘○○’ 업무가 이 공간에서 켜져 있지 않습니다. 관리자가 업무 홈에서 켜야 합니다." `canUseDeck` 이 false 면 "‘○○’ 업무는 구독(또는 체험)이 필요합니다: <링크>". 링크는 기존 `buildAppUrl(subscribeLinkPath(deck, spaceId))` — 막힌 Space 를 지정해 다른 Space 결제 화면으로 가지 않게 한다. 이름은 `DECK_CATALOG_DEFAULTS` 이름.
   - 에이전트가 Deck 을 켜거나 체험을 시작하는 경로는 만들지 않는다(활성화는 기존 `enableDeckInTx` 만).
2. `src/lib/agent/tools/run-tool.ts` — scope 검사 바로 뒤, 입력 검증 전에 `deckForScope(def.scope)` → `deckUnavailableReason`. 거부면 scope 거부와 같은 방식으로 감사 기록(거부) 후 `ToolUserError`. 조회 실패는 예외 그대로 → 내부 오류로 거부(fail closed).
3. `src/lib/agent/llm/agent-loop.ts` — `buildAnthropicTools` 를 async 로 바꾸고, 쓰는 Deck 들을 한 번에 판정해(Space 당 쿼리 2~3회) 못 쓰는 Deck 도구를 목록에서 뺀다. 호출부 1곳(`:108`).
4. `src/lib/agent/actions/execute.ts:127`, `create.ts:224` — `assertDeckWritable` → `deckUnavailableReason`(활성 검사 추가). 실행 쪽은 지금처럼 게이트 전 BLOCKED 반환 → 제안은 **PENDING 유지**(이용권이 돌아오면 다시 승인 가능, 만료 기한은 기존 규칙).
   - **게이트 트랜잭션 안 재검사(Codex 3):** `runGate` 트랜잭션 안에서 PENDING→APPROVED 전이 전에 `deckUnavailableReason(…, tx)` 를 다시 부른다(pool=1 이라 tx 클라이언트만 쓴다). 거부면 전이하지 않고 BLOCKED → PENDING 유지. 남는 창: 구독·DeckInstance 행을 잠그지 않으므로 재검사와 커밋 사이(밀리초)에 바뀌는 것은 못 막는다. 이용권 변경은 대부분 시간 경과(체험·유예 만료)라 실질 위험이 작고, 구독 행 잠금은 결제 경로까지 바꿔야 해 범위 밖.
5. `assertDeckWritable` 은 다른 웹 mutation 라우트도 쓰므로 그대로 둔다. 핸들러별 `requireDeck` 호출도 그대로 둔다(중복이지만 무해, 지우면 파일 10여 개·테스트 mock 이 바뀜).

## 하지 않는 것

- **MCP 도구 목록 호출자별 필터링.** `mcp-handler` 는 서버 생성 때 도구를 정적으로 등록해 목록 시점에 호출자를 모른다. 호출 시점 거부 + 안내 문구로 대신한다. 개인 에이전트(Claude 등)는 거부 문구를 사용자에게 그대로 전한다. 필요해지면 요청마다 서버를 만드는 구조로 바꾼다(별도 작업).
- 승인 화면 UI 변경. 실행 BLOCKED 메시지가 이미 승인 응답·Slack 버튼 응답으로 나간다. 문구만 새 안내로 바뀐다.

## Codex 검토 반영(2026-12-16, 4건 — 반영 2, 보류 2)

1. [high] `sellerhub_get_product_margin` 이 쿠팡 광고비(`adCost`)를 돌려준다 → **보류.** 웹 마진 화면(`app/api/sh/margin/route.ts`)도 seller-hub 이용권만 보고 같은 `queryProductMargin` 을 쓴다. 에이전트는 웹과 같게 둔다. 교차 Deck 지표 정책(광고 Deck 잠기면 광고비 빼기)은 웹·에이전트 공통 제품 결정이라 에디에게 따로 묻는다.
2. [high] router `태스크` 명령이 잠긴 Deck 제안도 보여준다 → **보류.** 이것은 승인 대기 목록이고, 설계(D10)상 잠긴 Deck 제안도 PENDING 으로 남아 승인 화면에 안내와 함께 보인다. 웹 승인 큐와 같다. 실행은 게이트가 막는다.
3. [high] 승인 전 검사와 실행 사이 경합 → **반영.** 게이트 트랜잭션 안 재검사(변경 4). 남는 창은 위에 명시.
4. [medium] 구독 링크에 Space 없음 → **반영.** `subscribeLinkPath(deck, spaceId)` + `buildAppUrl`.

## 테스트

- `entitlement` 단위: 미활성, 준비중(카탈로그 비활성 → 활성만 보면 통과), 체험 미시작(LOCKED), 체험 중, 체험 만료, 결제 중지(PAUSED), 무료 베타, 면제, Deck 목록 밖 키(null).
- `runTool`: 이용권 없는 Deck 도구 → `ToolUserError` + 거부 감사, handler 미호출. Deck 아닌 도구(meta 등)는 검사 안 함. 조회 예외 → 거부.
- `buildAnthropicTools`: 잠긴 Deck 도구 제외, OS 도구 유지.
- `approveAndExecute`: 체험 중 만든 제안을 만료 뒤 승인 → BLOCKED, 상태 PENDING 그대로. Deck 비활성화 뒤 승인 → BLOCKED. 바로 실행(autoGate) 경로도 같다. 진행 중 Job(턴 자격)의 제안도 같다.
- 게이트 안 재검사: 사전 검사 통과 후 tx 안에서 잠김으로 바뀌면 BLOCKED·PENDING 유지(재검사 mock 으로 두 번째 호출만 거부).
- 안내 링크에 `space` 파라미터 포함.
- 기존 테스트 중 `@/lib/billing/entitlement` 를 mock 하는 것들 갱신.
- 전체 `npm test`, `npx tsc --noEmit`(NODE_OPTIONS=--max-old-space-size=8192), lint.

## 운영 영향 확인 (배포 전, 읽기 전용)

- 운영에서 에이전트를 쓰는 Space(칼레오스, 의식주의, 워크덱)의 Deck 활성·이용권 상태를 조회해, 배포 뒤 지금 쓰는 도구가 갑자기 막히는 곳이 없는지 확인한다. 막히는 곳이 있으면 배포 전에 에디에게 알린다.

## 롤백

- 코드만 바뀐다(DB 변경 없음). 문제 시 revert 커밋 → release.

## 코드 리뷰 반영(2026-12-16, opus — critical·high 없음)

- [medium] Deck 판정 DB 오류가 Slack 턴 전체를 실패시킴 → 반영: 실패한 Deck 만 목록에서 뺀다.
- [low] runTool Deck 조회 오류에 감사 없음 → 반영: 턴 재검증과 같이 거부 감사 + 내부 오류 문구.
- [low] 게이트 안 재검사가 PENDING 아닌 액션에도 돎 → 반영: `pre.status === 'PENDING'` 일 때만.
- [low] 수동 승인 경로 재검사는 사전 검사와 사이가 거의 없어 효과 없음 → 삭제(사전 검사만).
- [low] inTxExec·재시도·turn 경로 tx 안 재검사 테스트 없음 → 보류: 세 경로 모두 같은 `gate === null` 분기를 지나고, 그 분기는 기존 테스트가 다룬다.
