# 오류 처리 현황(3단계) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 어드민 오류 화면에 「처리 현황」 탭(`/admin/errors?tab=status`)을 추가해 최근 30일 오류 처리 결과(발생·해결·자동 수정 PR·제외·긴급 회차별 감지→해결 시간)와 처리 완료 목록을 보여 준다.

**Architecture:** 데이터는 Sentry 조회 + 서명 메모 파싱뿐(새 DB 테이블·새 비밀값 없음). PR 사실(이슈↔PR 번호↔상태)은 어드민이 GitHub 를 부르지 않고, publish 러너(맥미니, `gh` 보유)가 `gh pr view` 로 확인한 뒤 **서명 메모** `autofix:pr-open|merged|pr-closed pr=<n>` 로 남긴다. 기존 서명 없는 `autofix:pr <url>` 은 「미검증」으로만 보인다. 해결 시각은 목록 API 에 없어 필요한 이슈만 이슈 상세 `activity[]` 의 `set_resolved*` 로 얻는다(호출 예산·동시 실행·타임아웃·429 중단·5분 캐시, 실패 칸은 「—」).

**Tech Stack:** Next.js 16 · TypeScript · jest(어드민) / Node.js ESM · `node --test`(러너) · Sentry REST API · `gh` CLI

**Spec:** `docs/superpowers/specs/2026-12-18-sentry-urgent-lessons-status-design.md` (3단계 절, 제약 절)

**검토 반영:** Codex adversarial review(2026-12-20) 지적 5건 — 반영 4(서명 PR 사실, 공정한 PR 확인 순서, 지표 이름·여러 긴급 회차, Sentry 호출 상한·429), 수용된 위험 1(맥미니 단일 호스트, 에디 12-19 결정 — 위험 절에 기록). 에디 결정(12-20): 2단계(교훈)는 2027-01-01 비공개 전환 뒤로 미룸 → 3단계는 2단계에 의존하지 않는다.

## 목표

1. `?tab=status` 에 최근 30일 지표(아래 정의)를 실제 의미 그대로의 이름으로 보여 준다.
2. 긴급 회차별 감지→해결 시간과 처리 완료 목록을 보여 준다.
3. publish 러너가 자기가 만든 자동 수정 PR 의 상태를 `gh` 로 확인해 서명 메모로 남긴다(어드민은 메모만 읽음).
4. 「Sentry 무료 요금제는 30일만 보관 — 그 전 기록은 보이지 않음」과 집계 한계를 화면에 명시한다.

## 비목표

- 30일 넘는 장기 통계·추세 그래프.
- 어드민에 GitHub 토큰, GitHub API 직접 호출.
- 영향 사용자 기반 지표 — `userCount` 는 수집 단계에서 지워져 항상 0이다.
- 교훈 항목 링크 — 2단계가 비공개 전환 뒤로 미뤄져 이번엔 넣지 않는다(2단계 때 열 추가).
- 새 DB 테이블·새 cron·새 launchd.

## 설계와 다른 점

- **PR 상태 메모 3종(`pr-open`·`merged`·`pr-closed`), 모두 서명.** 설계는 `autofix:merged` 만 적었다. 기존 `autofix:pr <url>` 은 서명이 없어(`publish.mjs:218`, 어드민 `isAuthentic` 은 `pr` 를 검증하지 않음 `api.ts:90-117`) Sentry 접근권만 있으면 위조할 수 있으므로 사실로 세지 않는다. 닫힘 메모가 없으면 머지 없이 닫힌 PR 이 계속 「열림」으로 남는다.
- **「감지→해결」 끝 = 그 회차 안의 첫 Sentry 해결 또는 운영자 「긴급 해제」 중 이른 것.** 설계는 "긴급 메모 시각 → Sentry 해결 시각"이다. 실제 긴급 대부분은 러너의 24시간 조용함 해제(`analyze.mjs:375-382`)로 끝난다. 이 해제는 실제 종료보다 최소 24시간 늦게 찍혀 해결 시간으로 쓰면 숫자가 부풀려진다 → 「자연 소멸」로 따로 센다. 운영자 해제는 사람이 끝났다고 판단한 시점이라 해결로 본다.
- **「해결 수」를 두 지표로 나눈다.** 목록 API 에 해결 시각이 없어서 ① 「최근 30일 안에 발생한 오류 중 현재 해결됨」(목록만으로 계산) ② 「최근 30일 안에 해결 처리됨」(상세 조회한 이슈만, 예산 안에서)으로 이름을 정확히 붙이고 한계를 화면에 적는다.

## 지표 정의

조회 대상 = `environment:production lastSeen:-30d` 이슈(웹·워커). `is:` 없이 한 번 조회하면 모든 상태가 온다(2026-12-20 실측: 28건 = 미해결 19 · 해결 7 · 제외 2).

| 화면 이름                         | 정의                                                                                                                                                         |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 최근 30일 처음 발생               | `firstSeen` 이 30일 안                                                                                                                                       |
| 최근 30일 발생 중 현재 해결됨     | `status === 'resolved'`                                                                                                                                      |
| 최근 30일 안에 해결 처리됨        | 상세를 조회한 이슈 중 `set_resolved*` 가 30일 안에 하나라도 있는 것(재발해 지금 미해결이어도 포함). 예산을 넘어 못 본 후보가 있으면 「n건 이상」 + 한계 문구 |
| 최근 30일 발생 중 현재 제외됨     | `status === 'ignored'`                                                                                                                                       |
| 자동 수정 PR — 열림 · 머지 · 닫힘 | 서명 검증된 `pr-open`·`merged`·`pr-closed` 메모의 PR 번호별 최신 상태(merged/closed 가 open 보다 우선)                                                       |
| 자동 수정 PR — 미검증             | 서명 없는 `autofix:pr <url>` 만 있고 같은 이슈에 서명 상태 메모가 없는 이슈 수(링크 없이 「러너 확인 대기」)                                                 |
| 긴급 회차                         | 아래 회차 규칙. `since` 가 30일 안인 회차만. 요약 = 회차 수 · 해결 · 자연 소멸 · 진행 중 · 확인 불가 + 해결 회차 걸린 시간 중앙값                            |

**긴급 회차 규칙**(메모 파싱만, 이슈당 여러 회차): 서명 검증된 `urgent`·`urgent-clear` 메모를 시각순으로 훑는다. 열린 회차가 없을 때 `urgent since` 가 회차를 연다(열린 회차 중 다시 나온 `urgent` 는 무시). `urgent-clear` 가 회차를 닫는다. 회차 구간 = `[since, 닫힘 또는 다음 회차 시작 또는 지금]`.

- 구간 안 첫 `set_resolved*` 시각과 `by=admin` 해제 시각 중 이른 것이 있으면 **해결**, 걸린 시간 = 그 시각 − since.
- 그게 없고 `by=runner` 해제로 닫혔거나, 다음 회차 시작으로 닫혔으면 **자연 소멸**(시간 없음).
- 열려 있으면 **진행 중**. 상세를 못 본 이슈(`resolvedTimes = null`)이고 admin 해제도 없으면 **확인 불가**.

**알려진 한계(화면 각주):** 30일 동안 발생이 없던 오류를 오늘 해결 처리하면 조회 대상(`lastSeen:-30d`)에 없어 집계되지 않는다. 「해결 처리됨」은 상세 조회 예산 안의 이슈만 센다.

## 처리 완료 목록 컬럼

포함: 현재 해결·제외, 또는 서명 PR 메모·미검증 `autofix:pr`·`autofix:analysis`·`autofix:analyzed` 메모가 있는 이슈. 정렬 = 마지막 처리 시각 내림차순.

| 컬럼        | 내용                                                                                                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 오류        | `shortId` + 제목(한 줄 말줄임), Sentry `permalink` 링크, 웹/워커 작은 배지                                                                                               |
| 결과        | Sentry 상태 배지(해결/제외/미해결, 해결 이력이 있는 미해결은 「재발」) + 자동 수정 배지(PR 머지/열림/닫힘 — 고정 저장소+번호로 만든 링크, PR 미검증 — 링크 없음, 분석만) |
| 걸린 시간   | 현재 해결 이슈만: 시작(30일 안 최신 긴급 회차 `since`, 없으면 `firstSeen`) → 최신 `set_resolved*`. 상세 미조회·실패면 「—」                                              |
| 마지막 처리 | 최신 `set_resolved*`·마지막 autofix 메모 시각 중 최신(상대 시간)                                                                                                         |

## 빈 상태 · 부분 상태

- 지표는 0도 숫자로 보인다.
- 목록 0건: 「최근 30일 처리 완료 기록이 없습니다. 자동 수정·해결 기록이 쌓이면 여기에 보입니다.」 + 「오류 목록 보기」 링크. 첫 주엔 서명 PR 메모가 거의 없고 「미검증」이 많을 수 있다 — 러너 반영 뒤 몇 회차 안에 기존 PR 이 확인된다(Task 2).
- 일부 조회 실패·예산 초과·429: 지표 위 「일부만 집계(n건 확인 못 함)」 한 줄, 해당 칸 「—」.
- 목록 조회 자체 실패: 「Sentry 기록을 불러오지 못했습니다」(`text-destructive`). 이때도 헤더·탭은 그린다.
- 상단 고정 문구: 「최근 30일 · Sentry 무료 요금제는 30일만 보관해 그 전 기록은 보이지 않습니다」.

## 성능(Sentry 호출 상한)

캐시 미스 1회당 최대 **92회**, 전부 기존 `sentryFetch` 의 10초 타임아웃(`api.ts` `AbortSignal.timeout(10_000)`):

| 단계 | 상한                    | 동시 | 우선순위                                                            |
| ---- | ----------------------- | ---- | ------------------------------------------------------------------- |
| 목록 | 2(웹·워커, `limit=100`) | 2    | —                                                                   |
| 메모 | 60(`numComments > 0`)   | 6    | `lastSeen` 최신순                                                   |
| 상세 | 30                      | 4    | ① 30일 안 긴급 회차가 있는 이슈 ② 현재 해결 이슈(`lastSeen` 최신순) |

- 429 또는 연속 실패 3회면 그 단계의 남은 호출을 시작하지 않는다 → 남은 칸 「—」, `partial`.
- 전체를 `unstable_cache`(키 `['sentry-status-30d']`, `revalidate: 300`)로 감싼다(기존 사례 `src/lib/coupang-ads/cache.ts:22`). 목록 실패는 throw(캐시 안 됨).
- 목록 탭은 현황 조회를 안 하고, 현황 탭은 기존 `buildErrorRows` 를 안 부른다.

## 변경 파일

| 파일                                                      | 변경                                                              | 배포    |
| --------------------------------------------------------- | ----------------------------------------------------------------- | ------- |
| `scripts/sentry-autofix/lib.mjs` · `lib.test.mjs`         | PR 상태 서명 메모 헬퍼                                            | develop |
| `scripts/sentry-autofix/publish.mjs` · `publish.test.mjs` | PR 상태 확인 패스(라운드로빈·백오프·예산)                         | develop |
| `scripts/sentry-autofix/README.md`                        | publish 절에 PR 상태 메모·로컬 상태 파일 설명                     | develop |
| `src/lib/sentry/autofix-sig.ts`                           | `NoteKind` 에 `pr-open`·`merged`·`pr-closed`                      | main    |
| `src/lib/sentry/api.ts` · `__tests__/api.test.ts`         | `isAuthentic` 확장, `listIssues30d`, `getResolvedTimes`, 429 구분 | main    |
| `src/lib/sentry/status-metrics.ts`(신규) · 테스트         | 순수 함수: PR 사실·긴급 회차·지표·완료 목록                       | main    |
| `src/lib/sentry/status-data.ts`(신규) · 테스트            | 조회 예산·동시 실행·429 중단·캐시                                 | main    |
| `app/admin/errors/page.tsx`                               | `?tab=status` 분기, 탭 링크                                       | main    |
| `src/components/admin/errors-status.tsx`(신규)            | 현황 화면                                                         | main    |

## Global Constraints

- 서명 = 기존 `noteSig(kind, issueId, id, sha)` = HMAC(`kind|issueId|id|sha`) 앞 32 hex (`lib.mjs:247`, `autofix-sig.ts`). 새 kind `pr-open`·`merged`·`pr-closed`, `id = String(prNumber)`, `sha = '0'.repeat(16)`. 이슈 id 가 서명에 들어가 다른 이슈의 메모를 복사해도 통과하지 않는다.
- PR 번호는 고정 저장소(러너 `cfg.repoUrl`, 어드민 `kaleos-platform/workdeck-app`)의 번호다. 어드민 링크는 번호로만 만든다(메모 속 URL 을 링크로 쓰지 않음).
- 새 메모는 `KNOWN`(`lib.mjs:37`, `autofix-status.ts:42`)에 **넣지 않는다** — 단계 계산·publish `latestNoteLine`(`publish.mjs:54`)에 영향 금지. `autofix:pr-open`·`pr-closed` 가 `pr(\s|$)` 에 안 걸리는 것도 테스트로 고정.
- 러너 스크립트는 develop 에만. main 릴리스에서 `git rm -r --cached scripts/sentry-autofix`.
- 새 라우트 없음 — `app/admin/errors/page.tsx` 의 `requireAdminPermission('ERRORS')`(page.tsx:15) 아래.
- UX 가 바뀌는 새 화면 → Task 6 구현 전 `ui-plan` 미리보기 합의. UI 는 루트 `DESIGN.md` §5(수량은 Badge·pill, 카드 그리드 금지), §6(390px), §7(상태 화면).

## Review Focus

- 위조: 서명 없는 `autofix:merged`, 다른 이슈 서명 재사용, `autofix:pr <url>` 수기 작성 → 어느 것도 PR 사실로 세지 않음(Task 3·4 테스트).
- 공정성: 오래 열린 PR 이 많아도 뒤에 있는 머지 PR 이 몇 회차 안에 기록됨(Task 2 테스트).
- 회차: 한 이슈의 긴급 여러 회차, 재발 이슈, 러너 해제를 해결로 세지 않음(Task 4 테스트).
- Sentry 429·타임아웃이 페이지를 깨지 않음(Task 5 테스트).

---

### Task 1: 러너 lib — PR 상태 서명 메모

**Files:** Modify `scripts/sentry-autofix/lib.mjs`(`urgentSig` 1281행 뒤) · Test `scripts/sentry-autofix/lib.test.mjs`

**Interfaces (Produces):**

- `prStateSig(kind, issueId, pr: number, secret)` = `noteSig(kind, issueId, String(pr), ZERO16, secret)`(`ZERO16` 1242행)
- `prStateNote({ kind, pr, sig })` → `autofix:<kind> pr=<n> sig=<32hex>`(형식 어긋나면 throw, `urgentNote` 방식)
- `PR_STATE_NOTE = /^autofix:(pr-open|merged|pr-closed) pr=(\d{1,7}) sig=([0-9a-f]{32})$/`
- `hasPrStateNote(comments, { kind, pr, issueId, secret }): boolean` — 서명 검증한 같은 kind·번호 메모 존재 여부

- [ ] **Step 1: 실패 테스트**
  - 왕복: 만든 메모가 정규식에 맞고 `verifyNoteSig` 통과.
  - `hasPrStateNote`: 맞는 서명 → true / 서명 0×32 · 서명 없음 · 다른 이슈 id 로 만든 서명 · 다른 번호 → false.
  - `KNOWN` 이 세 메모 어느 것에도 안 맞는다.
- [ ] **Step 2:** 구현 → `node --test scripts/sentry-autofix/lib.test.mjs` 통과.

### Task 2: publish — PR 상태 확인 패스

**Files:** Modify `scripts/sentry-autofix/publish.mjs` · Test `scripts/sentry-autofix/publish.test.mjs` · Modify `scripts/sentry-autofix/README.md`(publish 절 55–67행)

**Interfaces:**

- Consumes: Task 1, 기존 marker(`published/<pendingId>.json`, `{status:'pr', url, commit, at}`, publish.mjs:211-221), `pending/<id>/manifest.json` 의 `sentryIssueId`, `deps.run`·`deps.fetchJson`·`deps.addComment`·`deps.now`.
- Produces: 로컬 상태 파일 `<stateDir>/pr-check.json` = `{ [pendingId]: { checkedAt, fails, nextAt } }`(mode 0600, Sentry 아님). `results` 에 `{ id, status: 'pr-open'|'merged'|'pr-closed', pr }`.

**위치:** pending 루프(publish.mjs:106) 뒤, `return { exitCode: 0, results }`(422행) 앞, 같은 run lock 안. marker 건너뛰기 조건(107행)은 `merged`·`closed` 도 건너뛰므로 그대로.

**동작:**

1. 후보 = marker `status === 'pr'` 이고 `now - marker.at < 30일`(`at` 은 PR 노트 때 쓴 값, 이 패스는 비종결 marker 를 다시 쓰지 않아 보존됨). `pr-check.json` 의 `nextAt > now` 는 제외.
2. 정렬 = `checkedAt` 오름차순(없으면 맨 앞) → **회차당 gh 호출 예산 20**.
3. `gh pr view <marker.url> --json number,state,headRefName`. 검증: `headRefName === 'autofix/<pendingId>'` 이고 `number` 가 URL 번호와 같음 — 아니면 실패 처리.
4. 실패(gh 오류·파싱·검증 불일치·manifest 없음·Sentry 조회/쓰기 실패) → `fails+1`, `nextAt = now + min(10분 × 2^fails, 6시간)`, `checkedAt = now`. 다음 후보로.
5. 성공 → OPEN→`pr-open`, MERGED→`merged`, CLOSED→`pr-closed`. 메모 조회 후 `hasPrStateNote` 가 false 일 때만 `addComment(prStateNote)`. `fails = 0`, `checkedAt = now`. MERGED/CLOSED 면 marker `status: 'merged'|'closed'` 로 바꾸고 `pr-check.json` 항목 삭제.
6. 러너 업데이트 전 PR(marker `pr`)은 자동으로 후보 → 소급 확인.

- [ ] **Step 1: 실패 테스트**(기존 `deps.run` 가짜)
  - marker `pr` + gh `MERGED`(head 일치) → 서명 `autofix:merged pr=<n>` 1번, marker `merged`, 다음 run gh 호출 없음.
  - gh `OPEN` → `pr-open` 1번, 다음 run 에 다시 OPEN 이어도 메모 추가 없음, marker 파일 바이트 그대로.
  - gh `CLOSED` → `pr-closed` 1번.
  - `headRefName` 다름 → 메모 없음, `fails=1`, `nextAt` 설정.
  - 이미 같은 서명 메모 있음 → 안 씀.
  - `addComment` 실패 → marker `pr` 유지, 백오프 뒤 회차에 1번 씀.
  - **공정성:** 오래 열린 PR 25개 + 그보다 뒤(가장 최근 `at`)의 머지 PR 1개 + 항상 실패하는 3개 → 회차당 gh 호출 ≤ 20, **2회차 안에** 머지 PR 의 `merged` 메모가 기록되고, 실패 3개는 백오프로 바로 다음 회차에 다시 불리지 않음.
  - 30일 넘은 marker → 호출 없음. lock 이 잡혀 있으면 호출 없음(기존 452행 테스트 확장).
- [ ] **Step 2:** 구현 → `node --test scripts/sentry-autofix/publish.test.mjs scripts/sentry-autofix/lib.test.mjs` 통과. README 에 메모 형식·예산·백오프·`pr-check.json`·소급 한 단락.

### Task 3: 어드민 서명·Sentry 조회

**Files:** Modify `src/lib/sentry/autofix-sig.ts`(5행 `NoteKind`) · `src/lib/sentry/api.ts` · Test `src/lib/sentry/__tests__/api.test.ts`

**Interfaces (Produces):**

- `NoteKind` += `'pr-open' | 'merged' | 'pr-closed'`
- `isAuthentic`(api.ts:90-117): 정규식에 `pr-open|merged|pr-closed` 추가, `sha = ZERO16`, `id = f.pr`.
- `listIssues30d(service): Promise<{ issues: StatusIssue[]; truncated: boolean }>` — `query = environment:production lastSeen:-30d [!]service:worker`(is: 없음), `statsPeriod=30d`, `sort=date`, `limit=100`. `StatusIssue = SentryIssue & { status: 'resolved'|'ignored'|'unresolved' }`(`toIssue` 45행 재사용). `truncated = length >= 100`.
- `getResolvedTimes(issueId): Promise<string[]>` — `GET /organizations/{org}/issues/{id}/` 의 `activity[]` 중 `type` 이 `/^set_resolved/` 인 `dateCreated` 오름차순(`getIssueLastSeen` 120행과 같은 호출).
- `sentryFetch` 실패 오류에 `status` 를 붙여 429 를 구분할 수 있게 한다(기존 호출부 동작은 그대로 — 어차피 throw).

- [ ] **Step 1: 실패 테스트**
  - 서명 맞는 `autofix:merged pr=12` 는 `listComments` 결과에 남고, 서명 없음·0×32·**다른 이슈 id 서명 재사용**은 빠진다. `pr-open`·`pr-closed` 도 같음.
  - 서명 없는 `autofix:pr <url>` 은 기존처럼 통과(호환) — 사실 여부 판단은 Task 4.
  - `listIssues30d` 요청 URL 에 `lastSeen:-30d` 포함·`is:` 미포함, `status` 매핑, 100건이면 `truncated`.
  - `getResolvedTimes`: `set_resolved`·`set_resolved_in_release` 포함, `set_unresolved`·`note` 제외, 정렬.
  - 응답 429 → `status === 429` 오류.
- [ ] **Step 2:** 구현 → `npx jest src/lib/sentry` 통과.

### Task 4: 순수 지표 함수

**Files:** Create `src/lib/sentry/status-metrics.ts` · Test `src/lib/sentry/__tests__/status-metrics.test.ts`

입력은 `listComments` 가 서명 검증한 메모. crypto·fetch 없음. 서명 없는 `autofix:pr` 은 형식만 보고 「미검증」 표시에만 쓴다.

**Interfaces (Produces):**

- `parsePrFacts(comments): { verified: { pr: number; state: 'open'|'merged'|'closed'; at: string }[]; unverified: boolean }` — `PR_STATE_NOTE` 형식만 `verified`(번호별 최신, merged/closed 우선). 서명 상태 메모가 하나도 없고 `autofix:pr <url>` 만 있으면 `unverified: true`.
- `urgentEpisodes(comments, resolvedTimes: string[] | null, now): Episode[]` — `Episode = { since, end?, outcome: 'resolved'|'faded'|'ongoing'|'unknown', ms? }`, 회차 규칙 그대로. 정규식은 `autofix-status.ts:499-500` 의 `URGENT_NOTE`·`URGENT_CLEAR_NOTE` 를 export 해 재사용.
- `buildStatus({ issues, comments: Map, resolved: Map<string, string[] | null>, now }): StatusView` — `{ counts: { firstSeen30d, resolvedNow, resolvedIn30d: { n, complete }, ignoredNow, prs: { open, merged, closed, unverified } }, urgent: { episodes, resolved, faded, ongoing, unknown, medianMs?, rows }, done: DoneRow[] }`. `lastSeen` 으로 다시 거르지 않는다(대상 선정은 로더 책임).

- [ ] **Step 1: 실패 테스트**
  - 위조: 서명 상태 메모 없이 `autofix:pr <url>` 만 → verified 0, unverified true. 메모 속 URL 은 링크·번호에 쓰지 않음.
  - PR: 같은 번호 `pr-open` 후 `merged` → merged 1개. 번호 2개 → 2개.
  - 회차: since → set_resolved 2h → 해결 2h / since → admin 해제 30분, set_resolved 2h → 30분 / since → runner 해제만 → 자연 소멸 / since 이전 set_resolved 무시 / 해제 없음 → 진행 중 / `resolvedTimes=null` → 확인 불가.
  - **여러 회차:** urgent(1일) → runner 해제(2일) → urgent(5일) → set_resolved(5일+3h) → 회차 2개: 자연 소멸 · 해결 3h. 열린 회차 중 중복 urgent 는 회차를 늘리지 않음.
  - **재발 이슈:** status unresolved + 30일 안 set_resolved → 「30일 안 해결 처리됨」 포함, 「현재 해결됨」 제외, 결과 배지 「재발」.
  - **오래 조용하다 오늘 해결:** `firstSeen`·`lastSeen` 40일 전, status resolved, set_resolved 오늘 → 「처음 발생」 아님, 「30일 안 해결 처리됨」 포함(입력에 들어온 경우 — 실제 로더 쿼리엔 안 들어와 화면 각주로 안내).
  - 31일 전 회차 → 제외. 중앙값 1·2·3건 경계. `userCount` 를 읽지 않는다.
  - 완료 목록: 미해결 + autofix 메모 없음 → 제외, 해결 + 상세 없음 → 걸린 시간 없음, 최신순.
- [ ] **Step 2:** 구현 → `npx jest src/lib/sentry/__tests__/status-metrics.test.ts` 통과.

### Task 5: 조회·예산·캐시

**Files:** Create `src/lib/sentry/status-data.ts` · Test `src/lib/sentry/__tests__/status-data.test.ts`(`error-rows.test.ts` 처럼 `@/lib/sentry/api` mock, `next/cache` 는 `unstable_cache: (f) => f` mock)

**Interfaces (Produces):** `loadErrorStatus(): Promise<StatusView & { partial: boolean; missed: number; generatedAt: string }>`

**구현 요지:** 목록 2회(하나라도 실패하면 throw → 페이지가 오류 문구) → 메모 60건(동시 6) → 상세 30건(동시 4, 성능 절 우선순위) → `buildStatus`. 예산·동시 실행·중단은 파일 안 작은 헬퍼 하나(`runLimited(items, { limit, concurrency })` — 429 또는 연속 실패 3회면 남은 항목을 시작하지 않고 `undefined`). 새 의존성 없음. 개별 실패: 메모 → 빈 배열, 상세 → `null`. `missed` = 시작 못 한 + 실패 건수, `partial = truncated || missed > 0`. 전체를 `unstable_cache(fn, ['sentry-status-30d'], { revalidate: 300 })`.

- [ ] **Step 1: 실패 테스트**
  - 메모 있는 이슈 80개 → `listComments` 60회, `partial`.
  - 상세 후보 40개 → `getResolvedTimes` 30회, 긴급 회차 이슈가 먼저.
  - 동시 실행 최대 6 / 4(호출 중 카운터).
  - 상세 3번째 호출이 429 → 이후 상세 호출 없음, 나머지 행 「—」, 데이터는 반환.
  - 상세 한 건 타임아웃(reject) → 그 행만 `null`.
  - `listIssues30d` reject → `loadErrorStatus` reject.
- [ ] **Step 2:** 구현 → `npx jest src/lib/sentry` 통과.

### Task 6: 화면 — 탭과 현황

**Files:** Modify `app/admin/errors/page.tsx` · Create `src/components/admin/errors-status.tsx`

**선행:** `ui-plan` 으로 현황 탭 와이어프레임(데스크톱·390px) 에디 합의.

**구현 요지:**

- page.tsx: `searchParams` 타입(13행)에 `tab?: string`. 헤더(18-25행) 아래 탭 링크 「오류 목록」(`/admin/errors`) · 「처리 현황」(`?tab=status`), 현재 탭 `aria-current="page"`. `tab === 'status'` 면 `loadErrorStatus()` 만 호출(try/catch → 오류 문구, 헤더·탭 유지), 아니면 기존 흐름(36행 이하) 그대로. 권한 검사(15행)는 분기 전.
- errors-status.tsx(서버 컴포넌트): ① 지표 줄 — 숫자 + 라벨 pill/Badge(카드 그리드 금지), PR 은 「열림 n · 머지 n · 닫힘 n · 미검증 n」 ② 긴급 요약 한 줄 + 회차 행(오류·감지 시각·결과·걸린 시간) ③ 처리 완료 표(컬럼 표 그대로, 390px 은 가로 스크롤 + 오류 열 고정 — DESIGN §6, `docs/rules/02-architecture.md` §3.2, 숫자 `tabular-nums`) ④ 빈·부분·오류 상태 ⑤ 각주: 30일 보관·알려진 한계·「자연 소멸」 정의 ⑥ 「집계 hh:mm(5분마다 갱신)」.
- 배지 색은 `errors-table.tsx` 기존 관행 재사용(새 색 금지). PR 링크 = `https://github.com/kaleos-platform/workdeck-app/pull/<n>`.

- [ ] **Step 1:** `npx tsc --noEmit`, `npm run lint` 통과.
- [ ] **Step 2:** 화면 QA(아래).

## 검증

- 러너: `node --test scripts/sentry-autofix/lib.test.mjs scripts/sentry-autofix/publish.test.mjs` 전부 통과(기존 포함).
- 어드민: `npx jest src/lib/sentry`, `npx tsc --noEmit`, `npm run lint`, `npm run build`.
- 화면 QA(로컬 dev, 운영 Sentry 읽기 전용 토큰): 1440px · 390px `?tab=status` 캡처 — 「현재 해결됨」「현재 제외됨」이 Sentry 화면 최근 30일 수와 맞는지, 표 넘침 없음, 토큰 비움·429 흉내(mock)에서 페이지 유지. 390px 실기기 확인은 아이폰 미러링을 Codex 에 위임(CLAUDE.md 모바일 검증 규칙).
- 러너 실측: develop 머지 → 맥미니 `workdeck-autofix` pull → 다음 publish 회차들 로그에서 기존 PR 확인 → Sentry 이슈에 서명 상태 메모 1건씩, 이후 회차 중복 없음, `pr-check.json` 생성.
- 호출 수: 개발 중 임시 카운터로 캐시 미스 92회 이내, 5분 안 재로드 0회.

## 위험과 롤백

| 위험                                                                              | 대응                                                                                                                                   |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 상세 조회 다발로 Sentry 429                                                       | 예산 30·동시 4·429 즉시 중단·5분 캐시, 현황 탭에서만 호출. 실패는 「—」                                                                |
| publish 회차가 길어져 lock 점유 증가                                              | gh 예산 20/회(건당 ~1초), 실패 백오프. 04:30 보호 구간 로직은 그대로                                                                   |
| 위조 메모로 PR 숫자 조작                                                          | PR 사실은 서명 메모만, 서명에 이슈 id 포함. 서명 없는 `autofix:pr` 은 「미검증」으로만                                                 |
| 「자연 소멸」 정의가 직관과 다름                                                  | 화면 각주로 정의 표시                                                                                                                  |
| **[수용] 맥미니 한 대 — 호스트 전체가 멈추면 PR 상태 메모·긴급 판정·알림이 멈춤** | 에디 결정(2026-12-19): Sentry 알림 규칙을 따로 만들지 않음. 이번 작업 없음. 현황 화면의 「미검증」 증가·긴급 회차 공백으로 간접 확인만 |

롤백: 어드민은 main 커밋 revert(테이블·마이그레이션 없음, 탭만 사라짐). 러너는 develop revert 후 맥미니 pull — 이미 쓴 서명 상태 메모는 `KNOWN` 밖이라 단계·publish 에 영향 없음. marker `merged`/`closed` 는 기존 코드가 건너뛰는 값, `pr-check.json` 은 지워도 됨.

## 배포 순서

1. Task 1–2 → develop 머지 → 맥미니 pull(서명 메모 소급 시작. 어드민 구버전은 모르는 메모라 무시).
2. Task 3–6 → develop → main(에디 확인). main 릴리스에서 `scripts/sentry-autofix` 제외.

## 열린 질문(에디 결정)

- [ ] 러너의 24시간 조용함 해제를 「해결」이 아닌 「자연 소멸」로 따로 세는 정의에 동의하나? — 아니면 감지→해결 시간이 최소 24시간으로 부풀려진다.
- [ ] 현황 5분 캐시(방금 해결한 건이 최대 5분 늦게 반영) 괜찮은가? — 더 짧으면 Sentry 호출이 는다.
