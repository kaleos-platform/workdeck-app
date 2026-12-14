# 서비스 상단 안내 배너 (장애·점검 공지)

## 목표
장애·점검·중요 변경을 로그인한 사용자 화면 맨 위에 띄운다. 운영자가 어드민에서 켜고 끄며, 재배포 없이 1분 안에 반영된다.
에디 결정(2026-12-13): 장애 안내 방식 = "서비스 상단 안내 배너 만들기".

## 범위
- 대상 화면: `DeckShell` 을 쓰는 모든 앱 화면(대시보드·업무·설정·내 워크덱·승인). 마케팅 사이트·로그인 화면·어드민은 제외(1차).
- 한 번에 하나만 표시: 활성 + 기간 안의 공지 중 가장 최근 시작한 것 1개.

## 변경
1. 스키마 `ServiceNotice` (migrate dev)
   - id, level(`INFO`|`WARNING`|`OUTAGE` enum `ServiceNoticeLevel`), message(≤200, 필수), linkUrl(선택, https 만), startsAt(기본 now), endsAt(선택), active(bool), createdById/updatedById(User), createdAt/updatedAt.
   - RLS: 저장소의 기존 신규 테이블 규칙(rls-lockdown CI)대로 잠금.
2. 조회 `src/lib/service-notice.ts` — `getActiveServiceNotice()`: `unstable_cache`(태그 `service-notice`, revalidate 60초). DB 오류 → null(배너 때문에 화면이 깨지지 않게).
3. 표시 `src/components/layout/service-notice-banner.tsx` — `DeckShell` 우측 컬럼 맨 위(헤더 위)에 한 줄 배너.
   - INFO 파랑 톤·닫기 가능(localStorage `notice-dismissed:<id>`), WARNING 노랑·닫기 가능, OUTAGE 빨강·닫기 불가.
   - 아이콘 + 메시지 + (링크 있으면) 「자세히」. 모바일은 줄바꿈 허용, 닫기 버튼 44px.
   - 닫기 상태는 클라이언트 컴포넌트, 데이터는 서버에서 prop 으로.
4. 어드민 `app/admin/notices/page.tsx` + API `app/api/admin/notices/route.ts`(GET 목록·POST 생성), `[id]/route.ts`(PATCH 수정·켜기/끄기, DELETE)
   - 권한: `AdminPermission` 에 `NOTICES` 추가(migrate) → `requireAdminPermission('NOTICES')`, 기존 운영자 전원 기본 부여 여부는 OPERATORS 화면 관례 따름.
   - 저장 후 `revalidateTag('service-notice')` 로 즉시 반영.
   - 감사 기록 `notice.create/update/delete`.
   - 화면: 목록(상태·단계·기간·메시지) + 새 공지 폼(단계 선택, 메시지, 링크, 시작·종료 시각, 켜기) + 미리보기(실제 배너 컴포넌트 재사용).
   - 어드민 사이드바에 「서비스 공지」 메뉴.
5. 테스트: 조회(기간·active·최신 1개·DB 오류 null), API(권한·검증·revalidate 호출·감사), 배너(단계별 닫기 가능 여부, 닫은 id 재방문 숨김).

## 한계·결정
- DB 자체 장애(Supabase 다운)면 앱 화면이 대부분 안 뜨므로 배너도 무의미 → 그때는 Slack·메일 공지(FAQ 내부 절차). Edge Config 등 DB 밖 저장소는 의존성 추가라 보류.
- 마케팅 사이트·로그인 화면 노출은 수요 생기면 같은 조회 함수 재사용.

## 검증
- 단위 테스트, tsc, eslint, CI(rls-lockdown·migration-lint).
- preview 에서 어드민으로 공지 생성 → 앱 화면 상단 노출(데스크톱·모바일 미러링) → 끄기 → 1분 안에 사라짐.

## 롤백
코드 revert + 테이블은 남겨도 무해(다음 마이그레이션에서 drop). enum 값 추가는 되돌리지 않음.

## Codex 적대적 검토 반영 (2026-12-14, needs-attention: high 3 · medium 2)
1. [high] 열린 화면 미반영 → 반영: 배너 클라이언트 컴포넌트가 초기값은 서버 prop, 이후 60초마다(+탭 다시 보일 때) `GET /api/service-notice` 로 재조회. 최대 지연 ≈ 60초.
2. [high] 신규 권한 부여 단계 없음 → 반영: 같은 마이그레이션에서 `OPERATORS` 권한 보유 운영자에게 `NOTICES` 를 추가하는 데이터 UPDATE 포함(migrate dev 로 생성한 SQL 에 추가, 직접 prod SQL 아님). `src/lib/admin/permissions.ts` 정본 목록·라벨·테스트 갱신.
3. [high] 캐시 무효화 → 반영(단순화): `unstable_cache`·`revalidateTag` 쓰지 않음. 인덱스(active, startsAt) 단건 조회라 비용 무시 가능, 다중 인스턴스 일관성 문제도 없어짐. DB 오류는 null(캐시 안 하므로 일시 오류가 고정되지 않음).
4. [medium] 수정 후 dismiss 가림 → 반영: 닫기 키 = `notice-dismissed:<id>:<updatedAt>` — 수정하면 다시 보임.
5. [medium] 감사 원자성 → 반영: 생성·수정·삭제와 `writeAuditLog(..., tx)` 를 같은 `$transaction` 으로.

## 화면 결정 (frontend-design 검토, DESIGN.md 기준)
- 위치: `DeckShell` 오른쪽 열 맨 위(헤더·모바일 메뉴 줄 위). 사이드바 위로 넘지 않음 — 로고 줄 정렬 유지, 모바일은 자연히 전체 폭.
- 모양: 모서리 없는 띠 + `border-b`. 카드·그림자·그라데이션 없음(셸 일부이지 본문 콘텐츠가 아님).
- 색(DESIGN §2.2 고정 색조 + dark 짝): 안내 `bg-blue-50 border-blue-200 text-blue-700 dark:bg-blue-950 dark:border-blue-800 dark:text-blue-400`, 주의 amber 같은 조합, 장애 red 같은 조합. 장애만 메시지 `font-medium`.
- 글자: `text-sm`(본문 관행), 왼쪽 정렬, 좌우 여백은 본문과 같은 `px-4 md:px-8` 로 본문 첫 글자와 세로선 맞춤. 줄바꿈 허용·자르지 않음(200자 상한).
- 아이콘(lucide, 장식이라 `aria-hidden`): 안내 `Info`, 주의 `TriangleAlert`, 장애 `OctagonAlert`. 화면낭독용 `sr-only` 접두 「안내:」「주의:」「장애:」.
- 링크: 메시지 뒤 「자세히 보기」 밑줄 텍스트(새 탭, 화살표 붙이지 않음).
- 닫기: 안내·주의만 `X` 아이콘 버튼 `aria-label="공지 닫기"`, 모바일 터치 영역 44px. 장애는 닫기 없음.
- 접근성: 띠 전체 `role="status"`(polite) — 페이지 이동마다 alert 로 끊지 않고, 폴링으로 새 공지가 들어오면 읽힘. 키보드 포커스 링 기본 유지.
- 움직임: 없음(나타날 때 애니메이션 없음).
- 어드민 미리보기: 같은 배너 컴포넌트를 폼 아래에 그대로 렌더.
