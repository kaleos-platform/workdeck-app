# 체험 종료·파기 안내 메일 구독 링크에 작업 공간 지정

작성 2026-12-01 · 브랜치 `feat/purge-notice-space-link` (develop → main, 12/19 전)

## 문제

안내 메일 두 종(체험 종료 `trial-notice.ts:364`, 파기 안내 `data-purge.ts:413`)의 구독 링크가 `/settings/billing?subscribe={deckAppId}`뿐이다. 결제 화면은 쿠키(`wd_space`)의 현재 작업 공간 기준이라, 공간이 여럿인 OWNER가 다른 공간에서 링크를 열면 엉뚱한 공간에서 구독하고 파기 대상 공간 데이터는 그대로 지워질 수 있다.

## 변경

1. 두 메일 링크에 `&space={spaceId}` 추가.
2. 새 클라이언트 컴포넌트 `src/components/billing/space-param-switch.tsx` — `app/settings/billing/page.tsx`에서 `RoleRequired` **바깥**에 렌더(현재 공간에서 MEMBER여도 대상 공간 OWNER면 전환돼야 함). props `currentSpaceId`(`loadShellContext().spaceId`).
   - `space` 파라미터 없음 → 아무것도 안 함.
   - `space === currentSpaceId` → URL에서 `space`만 지우고(`router.replace`, 다른 파라미터 유지) 끝.
   - 다르면 **화면을 연 뒤 1회만**(useRef) 기존 `POST /api/spaces/current {spaceId}` 호출 — 멤버십 검사는 그 API가 그대로 한다(목록에 없으면 404, 없는 공간과 남의 공간을 구별하지 않음).
     - 성공 → `window.location.replace(현재 경로 + space 뺀 쿼리)` 전체 새로고침(쿠키 반영). 쿼리에 `space`가 없으므로 다시 전환하지 않음 → 무한 리다이렉트 없음.
     - 실패(404·422·네트워크) → 전환하지 않고 현재 공간 유지, URL에서 `space`와 `subscribe`를 함께 지움(다른 공간에서 구독 창이 열리지 않게), 안내 한 줄: 「링크의 작업 공간으로 바꾸지 못해 지금 작업 공간에서 열었어요. 구독할 작업 공간이 맞는지 왼쪽 위에서 확인하세요.」 존재 여부를 드러내지 않는 같은 문구.
3. `subscription-settings-client.tsx`의 `?subscribe=` 확인 창 effect는 `space` 파라미터가 남아 있는 동안 열지 않는다(전환 처리 끝난 뒤 열림).

## 검증

- 단위 테스트(`space-param-switch` RTL): 파라미터 없음·같은 공간(제거만, fetch 없음)·다른 공간 성공(POST 1회 + location.replace에 space 없음)·실패 404(전환 없음, subscribe·space 제거, 안내 표시)·리렌더 시 POST 1회만.
- `subscription-settings-client` 테스트: `space` 있으면 확인 창 안 열림.
- 메일 빌더 테스트: 두 링크에 `space=` 포함.
- tsc·eslint·관련 jest.

## 롤백

revert PR. 링크에 남은 `space` 파라미터는 구버전 화면에서 무시된다.

## Codex 적대적 검토 반영 (2026-12-01) — 지적 4건: 반영 3, 부분 반영 1

1. [high] 로그인 리다이렉트에서 `space`·`subscribe` 유실 → 미인증 진입 경로(middleware·`app/settings/layout.tsx`·billing page)가 **원래 경로+쿼리**를 `redirectTo`로 넘기게 고친다(경로는 내부 경로만 허용하는 기존 검증 재사용). 로그아웃 상태 링크 → 로그인 → billing 복귀 흐름 테스트.
2. [high] 쿠키만 믿어 다른 공간 구독 → 서버 렌더 시점의 `currentSpaceId`를 클라이언트가 구독 시작(`/api/billing/subscription/start`)·업무 추가(`/decks`) 요청 본문 `expectedSpaceId`로 보내고, 서버는 현재 공간과 다르면 409 「작업 공간이 바뀌었어요. 화면을 새로고침한 뒤 다시 확인하세요」. 필드가 없으면 기존 동작(하위 호환). 카드 등록 왕복 `returnTo`에도 `&space={currentSpaceId}`를 붙여 복귀 시 같은 전환 처리를 거친다.
3. [high] 전환 대기 중 기존 공간 조작 → `space` 파라미터가 남아 있는 동안 `SubscriptionSettingsClient` 대신 「작업 공간 확인 중…」만 렌더(모든 구독 조작 차단). 실패 시 파라미터를 지운 뒤에만 화면 표시.
4. [medium] 사이드바 전환과 경쟁 → **부분 반영**: 공유 잠금은 만들지 않는다. 경쟁으로 쿠키가 바뀌어도 2번 서버 검사(expectedSpaceId 불일치 409)가 잘못된 공간 결제를 막는다. 자동 전환은 화면 진입 직후 1회라 동시 수동 전환 가능성도 낮다.

## 코드 리뷰(opus) 반영 (2026-12-01)

- [medium] 업무 화면(my-deck) 구독 시작·업무 추가·해제 요청에도 `expectedSpaceId`(화면이 보여 주는 공간 `space.id`) 추가 — Codex 4번 부분 반영 근거가 이 경로에서도 성립하게.
- [low] 결제 화면 업무 해제(DELETE `/api/billing/subscription/decks`)에도 같은 409 검사.
- [low] `space-param-switch`의 1회 처리 표시를 마지막 처리 값으로 바꿔, 다른 `space` 값이 붙으면 다시 처리(「확인 중」 고착 방지).
- 보류: 카드 등록(`/api/billing/setup`·토스 콜백)은 공간 확인 안 함 — 바뀐 공간에 카드가 등록돼도 복귀 주소의 `space`가 원래 공간으로 되돌려 결제 실패로 끝나고 다른 공간 결제는 일어나지 않음.
- 해당 없음: `app/settings/layout.tsx`·billing page의 로그인 이동은 proxy가 먼저 원래 경로+쿼리로 처리해 도달하지 않음(테스트로 확인).
