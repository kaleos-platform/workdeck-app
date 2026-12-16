# 업무 사이드바 업무 전환 메뉴 (A안 보완) — 구현 계획 초안

시안: `docs/design/plans/sidebar-deck-switcher/` (에디 결정 2026-12-16)

## 목표

업무 안 사이드바 맨 위 업무 이름 줄에서 「내 워크덱 홈」·사용 중인 다른 업무로 바로 이동한다(데스크톱 펼침·접힘, 모바일 시트).

## 변경 파일

1. `src/lib/deck-meta.ts` — `DECK_ENTRY`·`getDeckHref(id)`·`getDeckMeta(id)`(메타 없으면 null)를 여기로 모은다.
   - 중복 제거: `src/components/layout/sidebar.tsx:141,270`, `src/components/my-deck/my-deck-client.tsx:105-121`.
2. `src/lib/workspace-shell.ts` + `src/components/layout/deck-shell.tsx` — 업무 목록 공급(Codex 지적 1 반영).
   - `listActiveDecks(spaceId)`(react `cache`)를 새로 두고 `loadShellContext`도 이것을 쓴다.
   - DeckShell은 이미 검증된 `ctx.space.id`로 `listActiveDecks`만 부른다. workspace 조회는 추가하지 않는다(업무 화면당 추가 쿼리 1개).
   - 조회 실패 시 `[]`로 떨어뜨린다. 그러면 메뉴에는 「내 워크덱 홈」만 남고 화면은 정상으로 뜬다.
   - prop으로 받은 `activeDecks`가 있으면 그것을 우선한다(my-deck·settings·approvals 레이아웃은 그대로).
3. `src/components/layout/deck-switcher.tsx`(신규) — `DropdownMenu`.
   - 트리거(펼침): 테두리 없는 한 줄 `[색칩] 업무 이름 ▾`, `h-11`.
   - 트리거(접힘 w-16): 업무 아이콘 버튼 44px, `aria-label="업무 전환"`, 메뉴 `side="right"`.
   - 내용: 「내 워크덱 홈」(`/my-deck`) → `DropdownMenuSeparator` → 사용 중인 업무(색칩+이름, `min-h-11`). 머리글 없음.
   - 현재 업무는 ✓ 표시 + `disabled`. 메타 없는 업무 id는 `LayoutGrid` + 회색 칩.
   - 목록이 길면 `max-h-[min(70vh,26rem)] overflow-y-auto`.
4. `src/components/layout/sidebar.tsx`
   - 업무 variant(workdeck 제외): 로고 `Link`(`:497-519`)를 `DeckSwitcher`로 바꾼다. 업무 홈 링크 역할은 업무 안 메뉴 「홈」이 같은 주소라 뺀다.
   - 접힘: `DeckSwitcher` 아이콘 버튼을 펼치기 버튼 위에 둔다.
   - workdeck variant(my-deck·settings·approvals)는 로고 그대로 둔다(이미 「사용 중인 업무」 목록이 있음).
5. `src/components/layout/header.tsx:41` — `[내 워크덱]`을 `h-11 sm:h-8`로 바꾼다.
6. 모바일 시트 닫힘(Codex 지적 3 반영): 포털 이벤트 전파에 기대지 않는다.
   - `Sidebar`에 `onNavigate?` prop을 두고, `MobileNavigation`이 `() => setOpen(false)`를 넘긴다.
   - `DeckSwitcher` 항목의 `onSelect`에서 이를 부른다. 이동은 항목의 `Link`가 맡는다.
   - 경로가 바뀌어 `MobileNavigation`이 다시 그려질 때 닫히는 기존 동작은 그대로 둔다.

## 테스트

- `src/lib/__tests__/deck-meta.test.ts`: `getDeckHref`(seller-hub → `/d/seller-ops`, 기타 → `/d/<id>`), `getDeckMeta`(미등록 → null).
- `src/components/layout/__tests__/deck-switcher.test.tsx`: 내 워크덱 홈 + 업무 목록 순서, 현재 업무 ✓·disabled, href, 접힘 트리거 aria-label.
- `sidebar-*.test.tsx`: 업무 variant 맨 위가 전환 트리거, workdeck variant 로고 유지.
- `mobile-navigation.test.tsx`: 메뉴 항목 클릭 시 시트 닫힘.
- `deck-shell-inquiry.test.tsx`: `listActiveDecks` mock 추가 — 업무 목록 전달·조회 실패 시 빈 목록으로 화면 유지.
- `my-deck-client.test.tsx`: 공용 함수로 바꾼 뒤에도 기존 통과.
- 실행: `npm test -- <위 파일> --runInBand`, `npm run typecheck`, `npm run lint`, `npm run build`.
- 실제 브라우저(Codex)에서 모바일 시트 안 메뉴의 터치 선택·Escape·바깥 탭·포커스 복귀와, 접힌 레일 버튼의 접근 가능한 이름·키보드 열기를 확인한다.
- 라이브 작업대에서 데스크톱(펼침·접힘)·390px 모바일 시트를 확인한다(ego 브라우저, QA 계정).
- 모바일 실기기는 미러링으로 확인한다(Codex 위임).

## visual-smoke 영향

`e2e/visual-smoke.spec.ts`는 로그인 없는 `/login`·`/signup`만 찍으므로 기준 스크린샷 갱신이 필요 없다.

## 위험·롤백

- 업무 화면마다 조회가 1번 늘어난다(deckInstance findMany, 작업 공간 단위 소량). DeckShell 자체가 이미 멤버십을 조회하고 있고, 그 조회는 `cache`로 공유된다.
- 롤백은 PR revert만으로 된다(스키마·API 변경 없음).

## 정리

develop에서 가져온 라이브 작업대 파일은 구현 전에 되돌렸다. 브랜치는 develop 기준으로 다시 잡아서, develop에 이미 있는 작업대 파일이 그대로 쓰인다.
`.env.local`은 이 워크트리에 원래 없던 파일이다. 메인 체크아웃 사본을 복사했다가 지운 것이라 원본은 유실되지 않았다(Codex 지적 2 — 해당 없음). 로컬 확인 때 다시 복사하고 끝나면 지운다.

## Codex 계획 검토 (2026-12-16, adversarial-review)

지적 3건 — 반영 2, 해당 없음 1

- [high] 공통 셸 조회 실패 범위 → 반영: `ctx.space.id` 기반 `listActiveDecks`만 부르고, 실패하면 `[]`로 둔다.
- [high] `.env.local` 복구 → 해당 없음: 이 워크트리에 원래 없던 사본이라 원본은 메인 체크아웃에 그대로 있다.
- [medium] 포털 전파 가정 → 반영: `onNavigate` 콜백으로 시트를 명시적으로 닫고, 실제 브라우저 검증 항목을 추가했다.
