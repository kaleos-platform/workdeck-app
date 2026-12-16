# 사이드바 작업 공간·업무 위계 정리 + 드롭다운 색 통일

에디 요청·결정 2026-12-16: 「작업 공간(상위)이 업무(하위) 아래에 있어 위계가 맞지 않음」, 「PC 드롭다운도 사이드바처럼 어둡게, 작업 공간 메뉴는 모바일 색이 다름」 → A안(경로형 2단) 승인.

## 목표

```
┌ 사이드바(bg-slate-900) ─────────┐
│ [워] 워크덱 · 소유자      ⇅   │  ① 작업 공간 줄: 작게(text-xs/zinc-400 이름+역할), 테두리 카드 없음
│ [🟧] 쿠팡 광고 관리 ▾          │  ② 업무 줄: 지금 그대로(크게·굵게) — 강조는 여기 하나
│ ───────────────────────────  │
│  쿠팡 광고 홈 …                │
└─────────────────────────────┘
```

- 위에서 아래로 = 상위(작업 공간) → 하위(업무). 업무 사이드바(deck shell)에만 해당.
- workdeck 셸(설정·내 워크덱·승인, `isWorkdeckSidebar`)은 업무가 없으므로 [워크덱 로고 링크] → 작업 공간 줄 순서 유지, 작업 공간 줄 모양만 ①로 통일.
- 두 드롭다운(DeckSwitcher·SpaceSwitcher) 내용은 데스크톱·모바일 모두 사이드바와 같은 어두운 면: `border-white/10 bg-slate-900 text-white`, 항목 hover/focus `bg-white/10`, 보조 글자 `text-zinc-400`, 구분선 `bg-white/10`. 사이드바 자체가 `bg-slate-900` 하드코딩이라 같은 값을 쓴다(테마 토큰 `--popover`·`--sidebar`는 무채색 회색이라 남색 사이드바와 안 맞음).
- 모바일 시트의 업무 전환은 #1948 인라인 펼침 목록 그대로, 작업 공간 메뉴(Radix 드롭다운)는 위 어두운 면으로 → 모바일 색 불일치 해소.

## 변경 파일

1. `src/components/layout/sidebar.tsx`
   - 펼침 상태 업무 셸: 머리 영역을 세로 2줄로 — 위 `SpaceSwitcher variant="compact"`, 아래 기존 `DeckSwitcher` + (데스크톱) 접기 버튼. 현재 머리 아래 따로 렌더하는 `<SpaceSwitcher …/>`(약 555줄)는 업무 셸에선 제거.
   - 접힘(w-16) 상태: 위에서 작업 공간 이니셜 버튼 → 업무 아이콘 버튼 → 펼치기 버튼 순서.
   - workdeck 셸: 로고 링크 아래 작업 공간 줄(①).
2. `src/components/layout/space-switcher.tsx`
   - 펼침 트리거를 테두리 카드에서 한 줄로: `[이니셜 size-6] 이름(text-sm font-medium text-zinc-300, truncate) 역할 배지(text-[11px]) ⇅`, 높이 44px(h-11), 「작업 공간」 위 라벨 제거(aria-label은 유지 「작업 공간 전환 — 현재 …」).
   - DropdownMenuContent 어두운 면 클래스, `DropdownMenuLabel`·보조 글자 색 조정, 비활성(상한) 항목 대비 유지.
3. `src/components/layout/deck-switcher.tsx` — 데스크톱 DropdownMenuContent·항목·구분선 어두운 면 클래스. 현재 업무 ✓·비활성 항목 `data-[disabled]:opacity-100` 유지.
4. 테스트: `src/components/layout/__tests__/` 의 sidebar·space-switcher·deck-switcher 테스트 갱신(렌더 순서: 작업 공간이 업무보다 DOM 앞, aria-label 유지), `e2e/mobile-layout.spec.ts` 시트 상단 순서·넘침 0 확인 추가.

## 단계

1. 실패 테스트: 업무 셸에서 작업 공간 트리거가 업무 전환 트리거보다 문서 순서상 앞 / 드롭다운 내용에 `bg-slate-900`.
2. space-switcher 트리거 한 줄화 + 어두운 면.
3. sidebar 머리 재배치(펼침·접힘·모바일·workdeck 셸).
4. deck-switcher 어두운 면.
5. 검증 후 develop PR(squash).

## 검증

- jest: src/components/layout 전체, tsc, 변경 파일 eslint.
- playwright 모바일(360/390/412) 시트 상단 순서·가로 넘침 0, 1280 데스크톱 펼침·접힘 캡처(전/후), 두 드롭다운 열린 상태 캡처(밝은 테마·어두운 테마 둘 다).
- 대비: 드롭다운 본문 글자(흰색/zinc-300) vs slate-900 ≥ 4.5:1, 보조 글자 zinc-400 ≥ 4.5:1(zinc-400 on slate-900 ≈ 7:1).
- 키보드: 두 트리거 Tab 순서가 작업 공간 → 업무, Enter/↓로 열림, Esc 닫힘.
- 실기기: 운영 반영 후 에디 손가락 확인(미러링은 시트 안 버튼 오판 — memory reference_mirroring_sheet_button_false_close).

## 위험·롤백

- 접힘 레일 버튼 수 증가(1→2): 높이 여유 있음(아이콘 44px). 캡처로 확인.
- 작업 공간 1개뿐인 사용자도 줄은 보임(현재와 동일, 새 공간 만들기 진입점).
- 롤백: develop squash 커밋 revert → main 동일 cherry-pick revert. 스키마·API 변경 없음.

## Codex 계획 검토 반영 (2026-12-16, 지적 3건 — 반영 3)

1. [high] 모바일 첫 줄이 시트 닫기 X(top-4 right-4, 터치 영역 확장)와 겹침 → 모바일에서 작업 공간 줄도 DeckSwitcher처럼 오른쪽 공간 예약(`max-w-[calc(100%-3rem)]` 이상, X 확장 영역 포함). 검증: 360px·긴 공간 이름(30자)에서 작업 공간 트리거와 닫기 X의 bounding box가 겹치지 않음 + `elementFromPoint`로 트리거 오른쪽 끝 탭 대상이 트리거인지 확인.
2. [high] 공용 DropdownMenuItem/RadioItem의 `focus:bg-accent focus:text-accent-foreground`가 어두운 면과 충돌 → 사이드바 메뉴 인스턴스에서만 항목·라디오 항목에 `focus:bg-white/10 focus:text-white`, 보조 글자 `text-zinc-400`, 상한 안내 항목은 `aria-disabled:opacity-60` 대신 글자색 `text-zinc-500`류로 대비 확보(실측 4.5:1 이상). `SpaceMenuItems`는 SpaceContext 밝은 메뉴와 공유되므로 색은 prop(`tone="dark"`) 또는 부모 className으로만 주고 공유 기본값은 그대로. 검증: 밝은·어두운 테마 × 기본·포커스·현재 항목·상한 상태 대비 계산값 기록.
3. [medium] SpaceSwitcher 렌더 위치 분기 명시:
   | 분기 | 위치 | 개수 |
   |---|---|---|
   | 업무 셸·펼침(데스크톱) | 머리 1줄째 | 1 |
   | 업무 셸·접힘(w-16) | 머리 맨 위 이니셜 버튼(기존 collapsed 모드) → 업무 아이콘 → 펼치기 | 1 |
   | 업무 셸·모바일 시트 | 머리 1줄째(오른쪽 X 공간 예약) | 1 |
   | workdeck 셸·펼침/접힘/모바일 | 지금 위치(머리 아래) 유지, 펼침 모양만 한 줄형 | 1 |
   기존 머리 아래 렌더는 `isWorkdeckSidebar`일 때만 남긴다. 테스트: 각 분기 `getAllByRole('button', {name: /작업 공간 전환/})` 길이 1, DOM 순서(업무 셸에서 작업 공간 → 업무), 새 작업 공간 만들기 진입점 존재, SpaceContext와 함께 렌더하는 기존 테스트 전부 실행.
