# 공통 화면 모바일 사용성 개선

- 브랜치: `fix/mobile-common-ux` (origin/main `47a77f4a` 기준)
- 근거: 2026-12-03 360·412px 점검 `/tmp/wd-mobile-audit/REPORT.md`, 에디 실기기 캡처(권한 표 「의식/주의/님이/부여」 세로 쌓임)
- 시안: `docs/design/plans/mobile-common-ux/` (360px 현재/개선안 비교)

## 목표

1. 에이전트 추가·권한 수정 팝업의 권한 표가 360px에서 글자 단위로 끊기지 않고, 권한마다 44px 터치 영역을 갖는다.
2. `/settings/payments` 결제 내역에서 결제일·금액·상태가 가로 스크롤 없이 보인다.
3. 공통 머리글 버튼(테마·계정)·팝업 닫기·모바일 메뉴 닫기의 터치 영역을 44px 이상으로 넓힌다. 데스크톱(`sm` 이상) 시각 크기는 그대로 둔다.

범위 밖: 업무(deck) 안 화면, 툴팁의 터치 열기(아래 「알려진 한계」).

## 원인 (소스 대조)

| #   | 위치                                                        | 원인                                                                                                                                                                                                         |
| --- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A   | `src/components/integrations/agent-tokens-card.tsx:420,431` | `grid-cols-[8rem_5rem_1fr]` 고정. 팝업 본문 폭 ≈ 360−32(바깥)−48(패딩) = 280px → 셋째 열 ≈ 280−128−80−16 = 56px. 긴 머리글 `WRITE_LABEL`(69행)과 `grantNote`(81·455행)가 56px 안에서 한글 글자 단위로 줄바꿈 |
| A'  | 같은 파일 432·440행                                         | `Checkbox`가 `size-4`(16px)이고 `<label>`로 감싸지 않아 터치 영역 = 16×16                                                                                                                                    |
| A'' | 같은 파일 433·441행                                         | `aria-label={read}` → 스크린리더가 `sellerhub:read` 같은 내부 이름을 읽음                                                                                                                                    |
| B   | `src/components/billing/payment-settings-client.tsx:245`    | 5열 `Table` + 셀마다 `whitespace-nowrap`, `overflow-x-auto` 래퍼. 360px 카드 본문에서 결제일·청구 기간만 보이고 금액·상태·내역은 스크롤 밖                                                                   |
| C   | `src/components/layout/header.tsx:47`                       | 테마 버튼 `size="icon"`(36px)                                                                                                                                                                                |
| C   | `src/components/layout/header.tsx:57`                       | 계정 버튼 `h-8 w-8`(32px)                                                                                                                                                                                    |
| C   | `src/components/ui/dialog.tsx:66`                           | 닫기 버튼에 크기 없음 → 아이콘 16px = 터치 16px. 모든 `Dialog` 공용                                                                                                                                          |
| C   | `src/components/ui/sheet.tsx:69`                            | 같은 구조. 모바일 메뉴(`mobile-navigation.tsx:44`)가 사용                                                                                                                                                    |

## 같은 패턴 추가 검색 결과

검색 범위: `app/{settings,my-deck,approvals}`, `src/components/{integrations,billing,layout,settings}`. 검색어: `grid-cols-[…]`, 브레이크포인트 없는 `grid-cols-2+`, `<Table`/`<table`, `whitespace-nowrap`, 넓은 고정 `w-*`.

| 위치                                                                                   | 판정                                                                                             | 처리                                                                     |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| `agent-tokens-card.tsx:468` 비밀값 `grid-cols-2`                                       | 「쓰기(외부 API 호출은 OWNER 승인)」가 두 줄로 접힘(캡처 확인). 체크박스 16px                    | 이번에 함께: 모바일 1열 + 행 44px                                        |
| `agent-tokens-card.tsx:287` 토큰 목록 `<table>` 5열(발급일·마지막 사용·만료·상태·폐기) | 테스트 공간에 에이전트가 없어 미재현. 날짜가 `toLocaleDateString` 짧은 형식이라 넘침 가능성 낮음 | 이번 범위 밖. 구현 후 dev에서 에이전트 1개 만들어 360px 확인만           |
| `cafe24-connect-card.tsx:311` `Table`                                                  | 이미 `hidden sm:table-cell`·`break-all` 처리됨                                                   | 조치 없음                                                                |
| `settings/collection-history.tsx:305` `Table`                                          | 공통 화면이 아니라 `/d/coupang-ads/upload`에서만 씀                                              | 범위 밖(업무 화면 점검 때)                                               |
| `members-card.tsx:472`, `schedule-config.tsx:119` `w-40` 입력칸                        | `flex-wrap` 안이라 넘치지 않음                                                                   | 조치 없음                                                                |
| `space-switcher.tsx:205,286,305` `w-64/72` 팝오버                                      | 360px 안(256·288px). 캡처 `switcher-360.png` 정상                                                | 조치 없음                                                                |
| `break-keep`                                                                           | 공통 화면 중 3개 파일만 씀(`subscribe-dialog`, `app-legal-footer`, `create-space-dialog`)        | 이번에 고치는 문구에만 추가. 일괄 적용은 안 함(회귀 범위 대비 효과 작음) |

## 변경 설계

### A. 권한 표 — 한 DOM, 반응형 배치

모바일·데스크톱용 마크업을 두 벌 만들지 않는다(테스트의 `getByRole` 중복, 상태 두 곳 동기화 위험). 같은 요소의 클래스만 `sm:`로 바꾼다.

- 데스크톱(`sm` 이상)은 현행 그대로 둔다: 열 머리글 행(긴 `WRITE_LABEL` 포함)과 3열 grid를 바꾸지 않는다. 머리글 행에 `hidden sm:grid`만 붙인다.
- 모바일 전용 안내 한 줄(`sm:hidden text-xs text-muted-foreground break-keep`): 「쓰기: 워크덱 안 작업은 바로 실행, 외부 반영은 승인 후 실행」. 데스크톱 머리글 문구는 그대로라 기존 테스트 138행(`findByText(WRITE_LABEL)`)은 깨지지 않는다(jsdom은 CSS를 적용하지 않음).
- 행(`DECK_ROWS` 하나 = 행 하나):
  - 모바일: 업무명 한 줄 → 그 아래 [☐ 읽기] [☐ 쓰기] 두 칸(`grid grid-cols-2`), 각 칸은 `<label className="flex min-h-11 items-center gap-2">`로 체크박스+글자 전체가 터치 영역 → 부여자 문구는 쓰기 칸 아래 작은 줄(`text-xs break-keep`).
  - 데스크톱(`sm:`): `sm:grid sm:grid-cols-[8rem_5rem_1fr]`로 현행과 같은 배치, 「읽기」「쓰기」 글자는 `sm:sr-only`(머리글이 대신함), `label`은 `sm:min-h-0`. 부여자 문구는 지금처럼 쓰기 체크박스 옆.
  - 행 사이 구분: 모바일만 `border-b`(`sm:border-0`).
- 권한이 없는 칸(`hasScope` false, 예: 문의 관리 읽기)은 모바일에서 빈 자리만 유지(쓰기 칸 위치가 흔들리지 않게).
- 접근성 이름: `aria-label`을 내부 scope 대신 `${업무명} 읽기` / `${업무명} 쓰기`로. 비밀값은 보이는 글자를 포함해 `비밀값 읽기`, `비밀값 쓰기(외부 API 호출은 OWNER 승인)`, `개발 키(wd run)`. `aria-label`을 두는 이유: 데스크톱은 글자가 `sr-only`라도 이름이 「읽기」만 되어 어느 업무인지 모름.
- 비밀값 3개: `grid-cols-1 sm:grid-cols-2`, 각 `label`에 `min-h-11 sm:min-h-0`.
- 세로 공간: 모바일 행이 길어져(10행 × 약 70px) 팝업이 화면을 넘는다. 이 팝업의 `DialogContent`에만 `max-h-[90dvh] overflow-y-auto`를 준다(공용 `dialog.tsx`는 안 바꿈). 저장·취소는 스크롤 끝에 있다. 푸터 sticky는 하지 않음(현재 다른 팝업과 같은 동작, 필요하면 후속).
- 체크박스 자체 크기(16px)는 그대로. 공용 `checkbox.tsx`는 건드리지 않는다.

### B. 결제 내역 — 표 유지, 모바일 열 접기 (요청안 「모바일 카드」보다 작은 대안)

요청안은 모바일 카드 목록이다. 같은 결과를 더 작은 변경으로 낼 수 있어 아래를 1안으로 제안한다(시안에 두 안 모두 그림).

- 1안(권장) 열 접기: 모바일에서 「청구 기간」·「내역」 열을 `hidden sm:table-cell`로 숨기고, 결제일 칸 아래 `sm:hidden` 작은 줄로 옮긴다. 남는 열 = 결제일 / 금액 / 상태 → 360px 카드 본문(≈280px)에 들어감. `cafe24-connect-card.tsx:316`과 같은 패턴. DOM 한 벌, 표 접근성 유지.
  - 작은 줄: 청구 기간(짧은 형식 `11.12 ~ 12.11`) + 내역 항목을 툴팁 없이 글자로 그대로(`업무명 · ₩금액 (일할)`, 항목마다 한 줄). 결제 실패면 실패 사유도 빨간 작은 줄로. 모바일에서 상세가 사라지지 않고 터치·스크린리더로 읽힌다(데스크톱 툴팁은 현행 유지).
- 2안 카드 목록: `sm:hidden` 카드 목록 + `hidden sm:block` 표 두 벌. 1행 결제일·금액·상태, 2행 청구 기간, 3행 내역. DESIGN.md §8(12-02 문의함 「모바일은 행 목록」)과 같은 방식이지만 마크업이 두 벌.
- 데스크톱은 두 안 모두 현행 표 그대로.

### C. 터치 영역 — 보이는 크기는 그대로, 누르는 범위만 넓힘

- `dialog.tsx`·`sheet.tsx` 닫기: `after:absolute after:-inset-3.5 after:content-['']`(16+28=44px). 버튼은 이미 `absolute top-4 right-4`라 가상 요소는 팝업 가장자리에서 2px 안쪽까지만 퍼진다 → `overflow-hidden`/`overflow-y-auto` 팝업에서도 패딩 상자 안이라 잘리지 않는다. 보이는 아이콘·포커스 링·`data-[state=open]:bg-accent` 영역은 변하지 않는다.
  - 위험: 오른쪽 위 44px 안에 다른 클릭 요소가 있는 팝업은 그 요소의 일부를 가린다. `DialogContent`/`SheetContent`에 overflow 클래스를 직접 준 곳이 20개 파일 → 구현 때 오른쪽 위에 버튼을 둔 팝업을 grep(`showCloseButton`, 머리글 안 `Button`)으로 추려 hit-test. 가리는 곳이 있으면 그 팝업만 `[&>[data-slot=dialog-close]]:after:hidden`으로 끔.
- `sr-only` 「Close」의 한국어화는 하지 않는다: `hiring-posts` 테스트 3곳이 `name: 'Close'`로 찾고, 푸터 「닫기」 버튼이 있는 팝업(예: `agent-tokens-card.test.tsx:64`)에서 이름이 겹쳐 `getByRole`이 깨진다. 별도 작업으로 남김.
- `header.tsx` 테마 버튼: `size-11 sm:size-9`. 계정 버튼: `size-11 sm:size-8`, 안의 `Avatar`는 `h-8 w-8` 유지(모바일에서도 원은 32px). ghost 버튼이라 모바일에 보이는 배경 없음. 머리글 높이 56px 안에 들어감.
- 루트 `components/ui/dialog.tsx`(구본)는 `@/` 경로가 `src/` 먼저 해석돼 쓰이지 않는 것으로 보인다. 구현 때 import 여부만 확인하고 고치지 않는다(DESIGN.md §5 루트 `components/ui` 신규 추가 금지).

## 단계

1. A 권한 표 + 비밀값 (`agent-tokens-card.tsx`) + 테스트 전수 갱신(`__tests__/agent-tokens-card.test.tsx`): 145–147·170·180–181행 scope 이름 조회(`sellerhub:write`→`브랜드 운영 쓰기`, `secret:read`→`비밀값 읽기`, `secret:env`→`개발 키(wd run)`, `feedback:write`→`Workdeck 의견 보내기 쓰기`, `feedback:read` 부재 확인 유지). 138행 `WRITE_LABEL` 조회는 데스크톱 머리글을 유지하므로 그대로. 52행 `getByText('ads:read')`는 목록 카드의 scope 표시라 무관.
2. B 결제 내역 (`payment-settings-client.tsx`) — 승인된 안으로.
3. C 터치 영역 (`dialog.tsx`, `sheet.tsx`, `header.tsx`).
4. 검증 후 develop PR → main 릴리스(저장소 단계 정책).

## 검증

- `npx jest src/components/integrations src/components/layout src/components/billing` (기존 테스트 + 바뀐 이름), `npm run lint`, `npx tsc --noEmit`.
- 테스트 추가 1건: 권한 수정 팝업에서 보이는 글자 「쓰기」의 `label`(브랜드 운영 행)을 클릭 → 저장 → PATCH 본문 `scopes`에 `sellerhub:write`가 들어가는지(라벨 클릭 + 저장 scope 함께 검증).
- 결제 1안 렌더 테스트 1건(`payment-settings-client` 테스트 없음 → 신설): breakdown 2개·FAILED+failReason 대표 데이터로 모바일 줄에 항목명·금액·실패 사유 글자가 있는지.
- 로컬 dev(비 3000 포트)에서 360·412·1280px 캡처 비교 — 브라우저 조작은 Codex에 위임:
  - 에이전트 추가 팝업, 에이전트 1개 만든 뒤 권한 수정 팝업(부여자 문구), 토큰 목록 표
  - 권한 팝업은 360×640(짧은 화면)에서도 스크롤로 모든 권한과 저장·취소에 닿는지
  - `/settings/payments`: dev DB에 결제 내역이 있는 공간. 없으면 대표 데이터(breakdown 2개·실패 1건)를 API 응답 가로채기로 넣어 브라우저 확인
  - 닫기 터치 영역: 기본 팝업(에이전트 추가)·스크롤형 팝업(위 권한 수정)·`overflow-hidden` 팝업 1개·모바일 메뉴 `Sheet`에서 아이콘 기준 네 방향·네 모서리 14px 지점을 `elementFromPoint`로 찍어 닫기 버튼인지, 인접 요소(팝업 제목·첫 입력칸)는 여전히 눌리는지
  - 1280px에서 권한 표·결제 표·머리글이 현행 캡처와 같은지(데스크톱 회귀)
- 실기기: 맥미니 iPhone 미러링(Codex)로 운영 반영 후 권한 수정 팝업 확인.

## 위험과 롤백

- `dialog.tsx`·`sheet.tsx`는 모든 팝업 공용 → 닫기 가상 요소가 팝업 오른쪽 위 다른 버튼(있다면)을 덮을 수 있음. 구현 때 `DialogContent`에 오른쪽 위 요소를 직접 두는 곳을 grep으로 확인(`absolute top-` + `right-` in Dialog 자식).
- `aria-label` 변경은 e2e·외부 스크립트가 scope 이름으로 찾는 경우 깨짐 → `e2e/`에는 사용처 없음(확인함), jest만 갱신.
- 롤백: 화면 표시만 바꾸고 API·스키마·저장 값은 그대로라 PR revert로 끝남.

## 알려진 한계 (이번에 안 함)

- 데스크톱의 결제 실패 사유·내역 툴팁은 그대로 Radix `Tooltip`(키보드 포커스 불가 `span`/아이콘 트리거). 모바일은 1안에서 글자로 풀어 해결, 데스크톱 접근성은 후속.
- 키보드가 열린 상태: 이 팝업의 입력칸은 「이름」 하나(맨 위)라 키보드가 저장 버튼을 가려도 스크롤로 닿음. 실기기 미러링 때 확인.

## Codex 적대적 리뷰

Codex 리뷰(2026-12-03, needs-attention): 지적 5건 — 반영 5, 보류 0.

1. [high] 권한 행이 길어져 팝업이 화면을 넘음 → 이 팝업만 `max-h-[90dvh] overflow-y-auto`, 360×640 검증 추가.
2. [high] 결제 1안이 모바일에서 내역 상세를 없앰 → 모바일 작은 줄에 항목명·금액·일할·실패 사유를 글자로 풀어 표시.
3. [medium] 테스트 갱신 누락(feedback·WRITE_LABEL)·비밀값 이름 불일치 → 테스트 전수 목록화, 비밀값 접근성 이름에 보이는 글자 포함, 라벨 클릭+저장 scope 테스트.
4. [medium] 데스크톱 표 머리글을 바꿔 「데스크톱 현행 유지」와 충돌 → 안내 한 줄·짧은 머리글은 모바일 전용, 데스크톱 머리글 그대로.
5. [medium] 공용 닫기 영역 검증이 한 곳뿐 → 기본·스크롤형·overflow-hidden·Sheet 네 종류에서 8방향 hit-test + 인접 요소 클릭, 가리는 팝업만 끄는 탈출구.

## 추가 수정 (2026-12-03, develop 실기기 확인 후)

- 에디 안드로이드(약 412px) 확인: 권한 팝업 배치 정상. 다만 `DialogContent` 전체가 스크롤돼 제목·닫기가 같이 사라짐 → 이 팝업만 `flex max-h-[90dvh] flex-col`, 권한 목록 영역만 `min-h-0 flex-1 overflow-y-auto`. 공용 `dialog.tsx` 기본 동작은 그대로.
- 2단계 인증 화면 좌우 여백은 develop #1796(어드민 모바일)에서 이미 `px-4 sm:px-0`로 반영됨. 어드민 계정 설정은 부모 `main p-4`라 해당 없음.
