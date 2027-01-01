# 어드민 공개 상태·요금 방식 정리 + 시범 켜기 Dialog — 구현 계획

와이어프레임·결정: `docs/design/plans/admin-billing-status/` (안 A, 「무료 제공」 유지). 문구·배치만 바꾸고 API·스키마·권한·판정 로직은 건드리지 않는다.

## 목표

결제 관리의 업무 단위 설정(공개 상태·요금 방식)과 구독 현황의 Space×업무 결과(이용 상태)를 용어로 구분하고, 시범 켜기를 버튼+Dialog로 옮긴다.

## 변경 파일

1. `src/components/admin/billing-dashboard.tsx`
   - 카드 제목 「Deck 과금 상품」→「업무별 공개·요금 설정」, 설명을 용어 안내로 교체(①): 공개 상태 = 고객에게 보이고 새로 시작할 수 있는지 / 요금 방식 = 이 업무로 돈을 받는지 / Space별 결과는 구독 현황.
   - 열 「공개」→「공개 상태」, 「과금 모드」→「요금 방식」(②). SelectItem 표시 「무료 제공」/「유료 구독」(value는 FREE_BETA/SUBSCRIPTION 그대로). 라벨 상수 한 곳(`PRICING_MODE_LABEL`).
   - 모드 변경 확인 Dialog 문구의 FREE_BETA/SUBSCRIPTION을 라벨로 치환.
   - `released=false && pricingMode==='SUBSCRIPTION'` 행에 muted 한 줄: 「공개 전이라 신규 고객은 시작할 수 없습니다」.
2. `app/admin/billing/page.tsx` — 부제 「업무별 공개 상태·요금 방식·월 공급가와 최근 청구 내역을 관리합니다」(③, 'Deck' 제거).
3. `src/components/admin/subscriptions-client.tsx`
   - 인라인 접이식 시범 섹션 삭제 → 상단 한 줄: 왼쪽 판정 순서 안내(⑥) 「이용 상태 판정 순서: 무료 제공(업무 요금 방식) → 면제 → 구독 중 → 체험 중 → 유예·결제 준비 → 이용 제한」, 오른쪽 `Button variant="outline"` 「준비중 업무 시범 켜기」(④). `data.closedDecks`가 비면 버튼 disabled + title 안내.
   - 기존 `Dialog` 컴포넌트(같은 파일에서 이미 면제 변경에 사용)로 폼 이동: Space select, 업무 select(준비중만), 사유 Textarea(필수 200자), 기존 안내 문구 유지(결제·체험 상태 불변, 유료 업무는 면제 기록, 감사 로그). 취소/켜기. 오류는 Dialog 안 role=alert, 성공 시 Dialog 닫고 load() 후 페이지 상단 role=status 한 줄. 닫을 때 입력·결과 초기화. busy 중엔 닫기 막음.
   - accessReason==='FREE_BETA' 업무 행의 면제 칸 아래 muted 한 줄(⑤): 「무료 제공 업무라 지금은 면제 영향 없음 · 유료 전환 뒤 적용」. 스위치 유지.
   - 기존 `pilotOpen` 상태를 Dialog open으로 재사용, ChevronDown/Right import 정리.
4. `src/lib/admin/permissions.ts` — BILLING 라벨 「결제」→「결제 관리」(⑦). 라벨을 쓰는 테스트·스냅샷 있으면 같이 수정.

## 단계

1. sonnet 서브에이전트 구현(위 4파일 + 라벨 참조 테스트).
2. `npx tsc --noEmit`, `npm run lint`(변경 파일), 관련 jest(`permissions`, admin 컴포넌트 테스트 있으면).
3. opus 코드 리뷰.
4. 로컬 QA(dev DB, 운영자 권한 임시 부여 후 회수) — Codex 캡처: 결제 관리 데스크톱·390px, 구독 현황 Dialog 열림·검증 비활성·닫기. 실제 「켜기」는 누르지 않음.
5. develop PR → 머지 → main 릴리스는 에디 확인 후.

## 검증

- 결제 관리에 FREE_BETA/SUBSCRIPTION 원문이 화면에 없음(grep + 캡처).
- 시범 켜기: 필수값 없으면 켜기 비활성, Esc/취소로 닫힘, 포커스 트랩(shadcn Dialog 기본).
- 의식주의처럼 FREE_BETA+Space 면제 행에 ⑤ 안내가 보임.

## 위험·롤백

- 문구·배치만 변경, API 계약 불변 → 롤백은 revert 한 번.
- 네비 라벨 변경은 운영자 메뉴 권한 화면 라벨에도 반영됨(같은 상수) — 의도된 변경.

## Codex 검토 반영(지적 4건 — 반영 4)

1. 상태 분리: Dialog 입력·오류(`pilotError`)와 페이지 결과(`pilotNotice`)를 분리한다. POST 성공 → Dialog 닫고 입력 초기화 → `load()`가 실패 여부를 반환하게 바꿔, 갱신 실패면 페이지에 「시범 업무를 켰지만 목록을 새로 불러오지 못했습니다」 + 「다시 불러오기」 버튼. 닫기 초기화는 Dialog 상태만 지우고 페이지 결과는 유지. 복구: 잘못 켠 경우 구독 현황 해당 행에서 덱 면제 끄기·감사 로그 확인(기존 기능), 화면 revert로는 데이터가 되돌아가지 않음을 롤백 절에 명시.
2. 테스트: 기존 subscriptions-client 테스트에 mock으로 POST 본문(spaceId·deckAppId·note), 성공 후 Dialog 닫힘+재조회, 409 오류 메시지 Dialog 안 유지·입력 보존·재시도, 갱신 실패 안내, busy 중 중복 제출·닫기 차단 추가. 실제 성공 경로는 dev DB QA Space에서 한 번 켜고 결과 확인 후 덱 면제로 되돌린다(dev 한정).
3. 접근성: `DialogTrigger asChild`로 열어 닫힌 뒤 포커스 복귀. 준비중 업무가 없으면 버튼 disabled + 버튼 옆 보이는 muted 안내 「켤 준비중 업무가 없습니다」(title 금지).
4. 라벨 영향: `operators-table.test.tsx`, `app/admin/decks/__tests__/page.test.tsx` 등 「결제」 assertion 전수 grep 후 갱신, 해당 테스트 명시 실행.
