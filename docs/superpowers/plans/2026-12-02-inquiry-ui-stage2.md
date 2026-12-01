# 문의 관리 UI 2단계 — 모바일 문의함·답장 화면·설정 공통 탭·폼 편집

- 작성: 2026-12-02, 브랜치 `design/inquiry-ui-stage2`(1단계 #1760 develop 머지 뒤 rebase)
- 시안·결정: `docs/design/plans/inquiry-ui-stage2/plan.md`(에디 승인 2026-12-02: 모바일 문의함 A안, 답장 액션 바 하단 sticky, 삽입 코드 한 줄 접기, 나머지 시안대로)
- 1단계 계획: `docs/superpowers/plans/2026-12-01-inquiry-ui-safety.md`

## 목표

운영자가 모바일에서도 문의를 훑고 열 수 있게 하고, 답장 화면에서 본문과 [발송]이 경고에 밀리지 않게 하며, 설정·폼 편집에서 무엇을 어디서 저장하는지 분명하게 한다. 데이터·API·스키마는 바꾸지 않는다.

## 변경

### 1. 문의함 — `src/components/inquiry/inquiry-inbox.tsx`

- ① `sm` 미만: 상태 탭 대신 `Select`(「답장 필요 (3)」처럼 건수 포함). `sm` 이상은 지금 탭 유지.
- ② `sm` 미만: 브랜드·분류 `Select` 2열(`grid grid-cols-2`), 검색 `Input`은 아래 전체 폭.
- ③ `sm` 미만: 표 대신 행 목록(`divide-y rounded-md border`). 행 전체가 상세 링크. 1줄: 이름 · 회사(왼쪽) + 상태 배지·분석 실패·초안 만료 배지(오른쪽), 2줄: 요약(최대 2줄 `line-clamp-2`), 3줄: `text-xs text-muted-foreground` 접수 시각 · 브랜드 · 분류. 스팸 탭에서는 요약 대신 걸린 이유. 로딩·빈·오류 문구는 표와 같다.
- ④ `sm` 이상 표: 행 전체 클릭으로 상세 이동(`TableRow` `onClick` → `router.push`, `cursor-pointer hover:bg-muted/50`). 키보드 접근은 기존 접수 시각·요약 `Link` 유지(행 onClick은 마우스 편의). 링크 클릭이 행 onClick과 이중 이동하지 않게 `e.target.closest('a')`면 무시.
- 같은 데이터·URL 파라미터를 쓰고 두 배치는 CSS(`hidden sm:block`/`sm:hidden`)로만 나눈다(이중 fetch 없음).

### 2. 답장 화면 — `src/components/inquiry/inquiry-draft-panel.tsx` (편집 상태: 답장 필요·초안 준비)

- ⑤ 카드 머리에 상태 한 줄: 기존 배지 + 짧은 문장(초안 준비·Slack 승인 대기 / Slack 승인됨 / 발송 중 / 초안 만료 중 하나).
- ⑥ 본문 위 「항상 보이는 영역」 규칙(Codex 반영 — 버튼을 막는 이유는 절대 접지 않는다):
  - 잠금 원인은 항상 표시: 결과 불명(`UnknownSendAlert`, 복구 버튼 포함) / 발송 중(SENDING) / Slack 승인됨 — 이 셋은 [발송]을 막으므로 해당하면 접지 않고 본문 위에 그대로 둔다(동시에 둘 이상이면 모두).
  - 잠금이 아닌 막는 경고는 하나만: 메일함 재연결(`replyMailbox` REAUTH) > 마지막 발송 실패(지금처럼 `notice`가 있으면 숨김) 중 높은 것 하나만 위에, 나머지는 ⑨로.
  - `notice`(방금 한 작업 결과)는 지금처럼 맨 위 유지.
  - 표로 고정한 조합 테스트: (UNKNOWN+REAUTH) (SENDING+FAILED) (Slack 승인+REAUTH) (REAUTH+FAILED) (FAILED+notice) (경고 없음).
- ⑦ 「확인이 필요한 내용」 amber는 `Textarea` 바로 위로 이동(1단계 스타일 유지).
- ⑧ 액션 바([발송]·[초안 다시 만들기]·[답장 없이 완료])를 `sticky bottom-0 z-10 border-t bg-background py-2`로. 1단계의 버튼 활성 조건·확인창 그대로.
- ⑨ 나머지 정보(분석 실패 상세, 초안 만료 설명, ⑥에서 밀린 하위 순위 경고)는 액션 바 아래 `Collapsible`「알림 N건」(기본 닫힘, 0건이면 안 보임). `src/components/ui/collapsible.tsx`가 없으면 `npx shadcn@3.8.5 add collapsible`.
- 편집 상태가 아닌 화면(답장 완료·처리 완료·스팸)은 바꾸지 않는다.

### 3. 응대 설정 공통 탭 — `inquiry-settings.tsx`, `inquiry-mailbox-card.tsx`

- ⑩ 「기본」 구역(제목 `text-lg font-semibold`): AI 사용·보관 기간·Slack 채널 + 구역 끝 [저장] 하나. 1단계 보관 기간 확인창 유지.
- ⑪ 「발송 메일함」 구역: 바깥 `Card` 제거. 연결된 메일함 행(주소 + 연결됨/다시 연결 필요 배지 + [다시 연결] [연결 해제])을 먼저, 그 아래 [Gmail 연결].
- ⑫ 「Google 연동 정보」 구역: `Collapsible`. Client secret 저장됨이면 기본 닫힘 + 요약 줄「Client ID …끝 6자 저장됨」, 아니면 기본 열림. 안에 Client ID·secret·redirect URI 복사·만드는 방법·[연동 정보 저장]. 메일함이 없고 연동 정보도 없으면 열림 상태로 먼저 보이게(처음 설정 흐름 유지).
- 구역 사이 `Separator`, 카드 안 카드 없음. 각 [저장]은 자기 구역 값만 저장(지금 API 그대로).

### 4. 폼 편집 — `inquiry-form-editor.tsx`, `inquiry-embed-code.tsx`, `public-inquiry-chat.tsx`

- ⑬ 상단 고정 머리줄(`sticky top-0 z-10 bg-background border-b`): [← 폼 관리] · 제목 · dirty면「저장하지 않은 변경 있음」 · [저장]. 1단계 dirty·이탈 확인 그대로. 사이드바 레이아웃의 스크롤 컨테이너 안에서 sticky가 동작하는지 확인.
- ⑭ 「대화 시작」 구역은 지금 기능(인사말·유형 칩 최대 6·분류 연결·대체 연락처)을 그대로 두고 배치만 시안대로(칩 행 = 라벨 `Input` + 분류 `Select` + 삭제).
- ⑮ 미리보기에 `Tabs`「대화창 | 폼」. 대화 시작이 켜져 있으면 기본 「대화창」, 꺼져 있으면 탭 없이 폼만. 대화창 미리보기는 `PublicInquiryChat` `preview` prop:
  - 첫 화면(인사말·칩·입력칸)만 그리고 **네트워크 요청 없음**(칩·입력·전송 비활성 + 「미리보기에서는 대화가 진행되지 않습니다」 한 줄).
  - 최상위 `h-dvh` 대신 미리보기 컨테이너 높이(예: `h-[560px]`)를 쓰고, mount·갱신 시 `scrollIntoView`를 하지 않는다(편집 화면 main 스크롤이 움직이지 않게).
  - 인사말·칩 편집이 바로 반영된다(props로 다시 그림 — reducer 초기값 고정 문제 확인, 필요하면 preview에서는 reducer 없이 form 값으로 직접 그림).
  - 공개 경로(preview 아님)는 동작·마크업 그대로 — 기존 public-inquiry-chat 테스트 전부 통과로 고정.
- ⑯ 삽입 코드: 한 줄「삽입 코드 · [링크 복사] [코드 복사] [펼치기]」, 펼치면 지금 내용(삽입 방식·코드·링크·출처 값). 방식·출처 상태는 접힘과 무관하게 한곳(편집기)에서 관리하고, 접힌 줄의 복사도 **현재 선택한 방식·출처**로 만든다(Codex 반영). 테스트: inline+출처 선택 → 접기 → 코드 복사 결과에 둘 다 반영.

### 5. 기록

- `DESIGN.md` §8에 한 줄: 2026-12-02 — 문의 관리 운영 화면 — 고른 안 / 버린 안: 이유.

## 하지 않는 것

- Slack 채널 이름 선택(연동 API 필요), 공개 폼·대화창 말투 통일, 오류 화면 [다시 시도] 일괄 추가 — 별도.

## 단계

1. 위 1~4 구현(sonnet 서브에이전트), 검토(opus).
2. 테스트(기존 `src/components/inquiry/__tests__/` 확장):
   - 문의함(두 배치를 `within(목록)`/`within(표)`로 범위 지정): 모바일 목록 행이 상세 링크·요약·상태 배지를 가진다, 상태 Select 변경이 `status` 파라미터를 바꾼다, 표 행 클릭이 상세로 이동하고 링크 클릭은 한 번만 이동.
   - 답장: 결과 불명+재연결+발송 실패가 같이 있으면 결과 불명만 위에, 나머지는 「알림」 안. 경고 없으면 「알림」 없음. 확인 필요는 본문 위.
   - 설정: secret 저장됨이면 연동 정보 접힘·요약 줄, 없으면 펼침.
   - 폼 편집: 대화 켜짐이면 미리보기 기본 대화창 탭, preview 대화창은 fetch를 부르지 않는다(`global.fetch` mock 호출 0), 삽입 코드 접힘에서 복사 동작.
3. jest·typecheck·eslint·prettier·build(1단계와 같은 명령).
4. 실제 브라우저 확인(화면 조작은 GPT 위임, 미리보기 배포 또는 라이브 작업대):
   - deck `main`(overflow-y-auto)을 스크롤하며 긴 본문 답장 화면의 액션 바, 긴 폼 편집의 머리줄이 붙는 위치·카드 경계에서 동작하는지(스크롤 전·중·끝 캡처 3장씩).
   - 데스크톱·390px 문의함에서 Tab 순서, 접근성 트리 링크 수(숨겨진 배치의 링크가 노출되지 않는지 — `hidden`은 display:none이라 제외되는지 확인).
   - 대화창 미리보기 탭 전환 시 편집 화면 스크롤이 움직이지 않는지.
   - 공개 `/f/<uuid>` 대화형 폼 질문→접수 흐름 회귀(미리보기 QA Space).
5. develop PR → 머지 → main 릴리스.

## 검증

- 위 테스트 + 캡처로 겹침·넘침·sticky 동작 확인.

## 롤백

UI 전용(스키마·API 변경 없음). PR revert.

## Codex 리뷰 반영 (2026-12-02)

- 지적 4건 — 반영 4, 보류 0: 잠금 원인 항상 표시·조합 테스트(⑥), 접힌 복사도 현재 방식·출처(⑯), 미리보기 높이·자동 스크롤 억제·공개 경로 회귀(⑮), 실제 스크롤·접근성 트리 검증(단계 4·테스트 범위 지정).
