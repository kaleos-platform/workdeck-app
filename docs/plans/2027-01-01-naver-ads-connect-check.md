# 네이버 광고 관리 — 켜는 즉시 연결 확인 + 수집 일정 안내 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** naver-ads 업무를 켜면 그 자리에서 그 Space 의 네이버 자격증명에 일일 점검을 한 번 돌려 연결을 확인·기록하고, 상태 줄에 연결 결과와 수집 일정을 보인다.

**Architecture:** `credential-health.ts`의 행 단위 점검(`checkOne`)을 `checkCredentialHealthFor(spaceId, provider)`로 내보내고, 업무 켜기 두 라우트가 응답 뒤 `after()`로 부른다. 판정·저장·알림은 일일 점검 코드 그대로다. 화면은 `SpaceCredential`의 `healthError`/`lastVerifiedAt`/`config`와 CAMPAIGN 엔티티로 연결 상태를 순수 함수에서 판정한다.

**Tech Stack:** Next.js 16 route handlers(`after` from `next/server`), Prisma 7, jest + @testing-library/react.

**Spec:** `docs/superpowers/specs/2027-01-01-naver-ads-connect-check-design.md` (설계 v3)

## Global Constraints

- 스키마·마이그레이션·cron 일정·`vercel.json` 변경 없음. 운영 DB 직접 SQL 금지.
- 새 판정 규칙을 만들지 않는다 — `checkOne`의 검증 범위·필드 갱신·알림 전이는 그대로. 바꾸는 것은 **버전 확인 하나**: 점검을 시작할 때 읽은 `iv`(키를 저장할 때마다 `encryptField`가 새로 만든다, space-credential.ts:13-20)가 결과를 쓸 때도 같을 때만 알림·저장한다. **naver-searchad 행에만** 적용한다(Cafe24·Google probe 는 토큰 갱신·승격 때 스스로 `iv`를 바꿔 가드가 정상 결과를 버리게 된다). 일일 점검의 네이버 행에도 같이 적용된다.
- 연결 확인은 캠페인·광고그룹 동기화, 백필, 보고서를 부르지 않는다.
- 키 저장(credentials PUT)에는 호출을 더하지 않는다(이미 같은 검증 수행).
- 업무 켜기 두 라우트 `export const maxDuration = 120`.
- 원문 오류를 deck 화면에 쓰지 않는다. 비밀값·복호화 값 로그 금지.
- 문구(그대로):
  - 연결됨: `연결됨 · 계정 ${accounts}개 · ${mdLabel(verifiedDate)} 확인` + (캠페인 있으면) ` · 쇼핑검색 캠페인 ${shoppingCampaigns}개`
  - 확인 중: `연결 확인 중`
  - 실패: `연결 실패 — 설정에서 API 키를 확인하세요`
  - 키 없음: `API 키 미연결 — 설정에서 네이버 검색광고를 연결하세요`
  - 일정: `광고 데이터는 매일 새벽 4시~7시에 자동으로 받습니다. 첫 수집 뒤 지난 1년 중 광고한 날을 며칠에 걸쳐 채웁니다.`
- 배지 색: 연결됨 `emerald`, 확인 중 `blue`, 실패·키 없음 `red`(기존 `StatusBadge` tone).
- `any` 금지, 용어는 `CONTEXT.md`.

## Review Focus

1. 다른 업무(예 `finance`) 켜기, 또는 naver-searchad 자격증명 없는 Space 에서 naver-ads 켜기 → 점검 호출 0. Task 2.
2. `checkCredentialHealthFor` 가 throw(DB·알림 실패) → 켜기 응답은 그대로 200. Task 2.
3. 일일 점검 실패 뒤 연결 확인 성공 → `healthError` null, 이 점검이 남긴 `lastError`만 지워짐(일일 점검과 동일) → 설정 화면 오류 표시도 사라짐. Task 1(기존 checkOne 성공 경로를 단일 행 진입점으로 검증).
4. `lastVerifiedAt` 있고 `healthError` 없음 + 오래된 `lastError`(보고서 실패 등) → 「연결됨」. Task 3.
5. config 에서 빠진 옛 계정의 캠페인은 개수·계정 수에 안 센다. Task 3.

---

### Task 1: 단일 자격증명 점검 진입점

**Files:**

- Modify: `src/lib/agent/integrations/credential-health.ts`
- Test: 기존 credential-health 테스트 파일(`src/lib/agent/integrations/__tests__/credential-health.test.ts`, 없으면 생성)

**Interfaces:**

- Produces: `export async function checkCredentialHealthFor(spaceId: string, provider: string): Promise<{ found: boolean; failed: boolean }>` — `spaceCredential.findUnique({ where: { spaceId_provider: { spaceId, provider } }, select: <checkCredentialHealth 와 같은 select> })`, 없으면 `{ found:false, failed:false }`; 있으면 `checkOne(row, out)` 후 `{ found:true, failed: out.failed > 0 }`. `PROBES`에 없는 provider 는 `{ found:false, failed:false }`.

- [ ] **Step 1: 실패 테스트** (prisma·probe·`sendSpaceNotification` mock — 기존 테스트 방식 따름)
  - 버전 확인(2-1): probe 진행 중 행의 `iv`가 바뀌면(알림 직전 `findFirst({ where: { id, iv: row.iv } })`가 null) 실패·복구 알림 0번, 저장은 `updateMany({ where: { id, iv: row.iv } })`라 0건 — 새 키의 상태를 덮어쓰지 않음. 일일 점검(`checkCredentialHealth`)에서도 같은 결과
  - 회귀(4차): Cafe24·Google 행은 probe 중 `iv`가 바뀌어도 기존대로 알림·`update` 수행
  - 행 없음 → `{ found:false }`, probe·update 미호출
  - naver-searchad 행, probe 성공, `healthError`=`lastError`='x', `healthAlertedAt` 있음 → update data `{ healthError:null, healthAlertedAt:null, lastVerifiedAt: Date, lastError:null }`, 복구 알림 1번
  - probe 실패, `healthAlertedAt` 없음 → 실패 알림 1번, update `{ healthError, healthAlertedAt, lastError }`, `{ failed:true }`
  - 성공인데 `lastError`≠`healthError` → `lastError` 키가 data 에 없음
  - 기존 `checkCredentialHealth` 테스트 그대로 통과
- [ ] **Step 2:** 해당 테스트 실행 → FAIL
- [ ] **Step 3:** 구현 — select 를 상수로 빼서 두 함수가 공유하고 `iv: true`를 더한다. `checkOne`은 `row.provider === NAVER`일 때만, probe 뒤 알림 전에 `findFirst({ where: { id: row.id, iv: row.iv }, select: { id: true } })`로 버전을 확인해 바뀌었으면 아무것도 안 하고 끝내며(결과 `out`에도 안 셈), 두 `update`의 where 에 `iv: row.iv`를 더한 `updateMany`를 쓴다(다른 provider 는 기존 `update` 그대로). 확인과 저장 사이의 좁은 창은 수용(ponytail 주석).
- [ ] **Step 4:** 실행 → PASS
- [ ] **Step 5:** Commit `✨ feat(credential-health): 단일 자격증명 점검 진입점`

### Task 2: naver-ads 켜기 직후 점검 호출

**Files:**

- Modify: `app/api/admin/subscriptions/pilot-decks/route.ts` (POST)
- Modify: `app/api/spaces/decks/route.ts` (POST)
- Test: `app/api/admin/subscriptions/__tests__/pilot-decks-route.test.ts`, `app/api/spaces/decks/__tests__/route.test.ts`

**Interfaces:**

- Consumes: `checkCredentialHealthFor` (Task 1), `PROVIDER` from `@/lib/agent/integrations/naver-searchad`, `NAVER_ADS_DECK_ID`, `after` from `next/server`.

- [ ] **Step 1: 실패 테스트** — `after`를 콜백 수집 mock으로(패턴 `app/api/public/leads/__tests__/route.test.ts:25-67`), credential-health mock.
  - `deckAppId:'naver-ads'` 성공 → 콜백 실행 시 `checkCredentialHealthFor(spaceId, 'naver-searchad')` 1번
  - `finance` 성공 → 0번 · 켜기 실패 응답 → 0번
  - mock 이 reject 해도 응답 200, 콜백이 throw 하지 않음(`.catch`로 삼키고 `console.error`에 spaceId 만)
  - (자격증명 없는 Space 는 `checkCredentialHealthFor`가 `found:false`로 네이버 호출 없이 끝남 — Task 1 테스트가 보장)
- [ ] **Step 2:** 실행 → FAIL
- [ ] **Step 3:** 성공 응답 직전 `if (deckAppId === NAVER_ADS_DECK_ID) after(() => checkCredentialHealthFor(spaceId, PROVIDER).then(() => undefined, (e) => console.error(...)))`. 두 파일 `export const maxDuration = 120`.
- [ ] **Step 4:** 실행 → PASS
- [ ] **Step 5:** Commit `✨ feat(naver-ads): 업무 켜기 직후 연결 점검`

### Task 3: 상태 줄 연결 배지 + 수집 일정 안내

**Files:**

- Modify: `src/lib/naver-ads/coverage.ts`, `src/lib/naver-ads/view-data.ts`
- Modify: `src/components/naver-ads/status-line.tsx`, `src/components/naver-ads/empty-state.tsx`
- Modify: `app/d/naver-ads/page.tsx`, `app/d/naver-ads/search-terms/page.tsx`
- Test: `src/lib/naver-ads/__tests__/coverage.test.ts`, `src/lib/naver-ads/__tests__/view-data.test.ts`, `src/components/naver-ads/__tests__/pieces.test.tsx`

**Interfaces:**

- Produces:
  - `export type ConnectionStatus = { state: 'NO_CREDENTIAL' } | { state: 'FAILED' } | { state: 'CHECKING' } | { state: 'OK'; accounts: number; shoppingCampaigns: number; verifiedDate: string }`
  - `export function buildConnectionStatus(input: { credential: { healthError: string | null; lastVerifiedAt: Date | null; customerIds: string[] } | null; campaigns: { customerId: string; campaignType: string | null }[] }): ConnectionStatus` — `verifiedDate = kstToday(lastVerifiedAt)`
  - page 데이터 타입에 `connection: ConnectionStatus`; `StatusLine({ status, connection })`; `export const SCHEDULE_TEXT`

- [ ] **Step 1: 실패 테스트**
  - `buildConnectionStatus`: null → NO_CREDENTIAL · healthError → FAILED(lastVerifiedAt 있어도) · 둘 다 없음 → CHECKING · lastVerifiedAt + healthError 없음 → OK, `accounts` = 중복 제거 `customerIds` 수, `shoppingCampaigns` = `customerIds` 소속 + `campaignType === 'SHOPPING'` 수(Review Focus 5)
  - view-data: `spaceCredential.findUnique({ where: { spaceId_provider: { spaceId, provider: 'naver-searchad' } }, select: { healthError: true, lastVerifiedAt: true, config: true } })`, `customerIds = Object.values(config.customers)`(없거나 모양 다르면 `[]`), `encryptedPayload`·`iv` 미선택, spaceId 격리. 캠페인은 이미 읽는 `entityRows`의 CAMPAIGN 사용(추가 조회 없음).
  - StatusLine: 네 상태 문구·tone 그대로, 배지 맨 앞, OK 에서 `shoppingCampaigns === 0`이면 캠페인 꼬리 없음. 일정 줄은 `status.lastCollectedDate === null || status.backfill !== null`일 때만.
  - EmptyState: `NO_ACCOUNT` 설명 = NO_CREDENTIAL 이면 키 없음 문구, 아니면 `SCHEDULE_TEXT`. `NOT_COLLECTED`는 `status.lastCollectedDate === null`이면 `SCHEDULE_TEXT`, 아니면 기존 R19 문구.
- [ ] **Step 2:** `npx jest src/lib/naver-ads src/components/naver-ads` → 새 테스트 FAIL
- [ ] **Step 3:** 구현. 일정 줄은 상태 줄 아래 `text-xs text-muted-foreground`(DESIGN.md).
- [ ] **Step 4:** `npx jest src/lib/naver-ads src/components/naver-ads app/d/naver-ads` → PASS
- [ ] **Step 5:** Commit `✨ feat(naver-ads): 상태 줄 연결 배지·수집 일정 안내`

### Task 4: 전체 검증

- [ ] `npx jest src/lib/naver-ads src/components/naver-ads app/d/naver-ads app/api/admin/subscriptions app/api/spaces src/lib/agent/integrations --runInBand` → PASS
- [ ] `NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck` → 0, 변경 파일 eslint → 0, `NODE_OPTIONS=--max-old-space-size=8192 npm run build` → 성공
- [ ] `git diff --stat origin/develop -- prisma vercel.json package.json` → 출력 없음
- [ ] 라이브(dev DB, 관리 세션, 표본 확인 후 삭제): 키 없음·확인 중·연결됨(날짜, 캠페인 있음/없음)·실패 배지와 일정 줄 캡처 대조.

## 배포·확인

- develop PR → CI → **에디 승인 후 main**. 코드 배포만.
- 배포 후: 의식주의는 기존 키 저장·일일 점검의 `lastVerifiedAt`으로 「연결됨 · 계정 N개 · M월 D일 확인」이 바로 보이고, 캠페인 수는 새벽 수집 뒤 붙는다.

## 롤백

PR revert. 연결 점검이 쓰는 필드는 일일 점검과 같아 되돌릴 데이터가 없다.

## 하지 않는 것

보고서 즉시 받기, 캠페인 즉시 동기화, 「지금 확인」 버튼, 새 Slack 메시지 종류(실패·복구 알림은 일일 점검의 기존 메시지 그대로), 스키마 변경, 열린 화면 자동 갱신, 설정 화면 링크.

## Codex adversarial review 반영 (gpt-6-astra, 2027-01-01)

1차 6건 → 설계 v2(캠페인 목록 조회 + 자격증명 필드 직접 기록). 2차 4건 → 설계 v3(일일 점검 재사용)로 다시 바꿈.

| 차수·#                | 지적                                                    | 반영                                                                                                                                                                  |
| --------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1-1 high              | sync 오류가 반환값으로 삼켜져 기록 안 됨                | v3: 일일 점검 `checkOne`이 실패를 명시 기록                                                                                                                           |
| 1-2 high              | 과거 한 계정 성공이 현재 실패를 가림                    | v3: `verifyNaverCred`가 manager+전 계정을 검증, 하나라도 실패면 healthError. 화면은 확인 날짜 표시                                                                    |
| 1-3 high              | after 가 요청 maxDuration 안, 키 저장 검증 시간 포함    | v3: 키 저장 경로 호출 제거(이미 검증), 켜기 경로만 + maxDuration 120                                                                                                  |
| 1-4 medium            | 오래된 healthError 가 새 성공을 가림                    | v3: 성공 시 일일 점검과 같이 healthError·healthAlertedAt 해제                                                                                                         |
| 1-5 medium            | 소재 전체 동기화 종속                                   | v3: 동기화 안 함(새벽 수집)                                                                                                                                           |
| 1-6 medium            | 열린 화면 갱신 경로 없음                                | 보류 — 켜는 화면과 deck 화면이 달라 새로고침으로 충분                                                                                                                 |
| 4-1 medium            | 공통 iv 가드가 Cafe24 토큰 갱신·Google 승격 결과를 버림 | 반영 — 가드를 naver-searchad 행에만, 다른 provider 회귀 테스트(Task 1)                                                                                                |
| 2-1 high (3차 재지적) | 옛 키 점검 결과가 재저장한 키 상태를 덮어씀             | 반영 — `iv`를 버전으로 확인해 바뀌었으면 알림·저장 안 함, 저장은 `updateMany` 조건부(Task 1). 일일 점검도 함께 고쳐짐                                                 |
| 2-2 medium            | healthError 만 지워 lastError 잔류                      | v3: 일일 점검 성공 경로(이 점검이 남긴 lastError 만 지움) 그대로                                                                                                      |
| 2-3 medium            | manager 미검증으로 판정이 경로마다 다름                 | v3: 같은 `verifyNaverCred`                                                                                                                                            |
| 2-4 medium            | 절대 마감이 429 재시도에 안 먹힘                        | 보류 — 일일 점검과 같은 호출. 실행 시간 초과 시 아무것도 안 쓰여 이전 상태 유지, 다음 일일 점검이 갱신. 켜기 경로는 응답 전 네이버 호출이 없어 120초 대부분이 점검 몫 |
