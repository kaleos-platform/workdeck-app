# 오류 긴급 대응(1단계) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 심각한 오류를 10분 안에 긴급으로 표시·알리고, 자동 분석을 시작하며, 긴급 오류의 「즉시 수정」을 04:30 대기 없이 처리한다.

**Architecture:** 알림은 Sentry 기본 알림 규칙(맥미니 독립, 에디가 화면에서 생성). 긴급 판정·자동 분석은 맥미니 10분 러너(`analyze.mjs`)가 서명 메모(`autofix:urgent`)로 상태를 남기고, 활성 긴급 이슈마다 분석 상태를 매 주기 재조정한다(없으면 러너가 서명된 `analyze-request` 를 씀). 즉시 수정은 분리 프로세스 기동 대신 **새 launchd `ai.workdeck.sentry-autofix-urgent`(10분)가 `run.mjs --urgent` 를 실행** — 공유 run lock 을 잡은 상태에서 서명된 즉시 수정 요청을 다시 조회·검증하고 아직 처리 안 된 1건만 수정한다. 실패하면 다음 주기가 자연히 재시도(최대 3회). 어드민은 메모를 읽어 「긴급」 칸을 그린다.

**Tech Stack:** Next.js 16 · TypeScript · jest(어드민) / Node.js ESM · `node --test`(러너) · Sentry REST API · launchd

**Spec:** `docs/superpowers/specs/2026-12-18-sentry-urgent-lessons-status-design.md` (1단계 절)

## Global Constraints

- 긴급 기준: 최근 1시간 영향 사용자 ≥ 3 또는 최근 1시간 발생 ≥ 50, 또는 AI 판단 P1 이면서 최근 24시간 안에 재발, 또는 운영자 지정.
- 긴급 해제: Sentry 해결(목록에서 빠짐) · 「긴급 해제」 메모 · 24시간 재발 없음(`lastSeen` 기준). 해제 메모 뒤 24시간은 러너가 다시 지정하지 않는다.
- 즉시 수정 결과도 기존 승인 절차(ready → 「PR 올리기」 → publish)를 거친다. AI 패치 허용 경로(`lib.mjs` `ALLOWED`) 변경 금지.
- 보호 구간 03:45–06:30 KST 에는 긴급 판정·즉시 수정 기동을 하지 않는다(기존 `inBlackout` 재사용).
- 서명 메모 형식은 기존 `noteSig(kind, issueId, id, sha)` = HMAC(`kind|issueId|id|sha`) 앞 32 hex. 새 kind: `urgent`, `urgent-clear`, `urgent-request`. 모두 `sha='0'.repeat(16)`. 즉시 수정 요청은 **서명 필수**: `autofix:request urgent id=<NONCE> sig=<32hex>`(NONCE = 기존 analyze-request 와 같은 `YYYYMMDD-HHMMSS-<8hex>`), 러너는 서명·24시간 유효·이슈 일치를 검증한다. 서명 없는 `autofix:request urgent` 는 일반 수정 요청으로만 취급(04:30).
- 러너 스크립트(`scripts/sentry-autofix/**`)는 develop 에만 — main 릴리스에서 `git rm -r --cached scripts/sentry-autofix`.
- 새 DB 테이블·새 비밀값 없음. Slack 은 러너 기존 `deps.slack`(#agent-dev) 사용.
- 어드민·러너 규칙은 양쪽 파일에 같은 정규식으로 이식(기존 관례: `lib.mjs` "autofix-status.ts 규칙 이식").

## Review Focus

- 긴급 판정이 매 10분 반복될 때 메모·Slack 이 중복으로 쌓이는 것 → 활성 긴급 메모가 있으면 다시 쓰지 않는다(Task 2 테스트).
- 「긴급 해제」 직후 다음 주기에 러너가 즉시 재지정 → 해제 후 24시간 재지정 금지(Task 1·2 테스트).
- 즉시 수정 중복·누락 → `run.mjs --urgent` 가 lock 안에서 "요청 뒤 수정 러너 메모 없음"을 다시 확인한 것만 처리, lock 사용 중이면 조용히 종료(다음 주기 재시도), 일일 러너가 먼저 처리했으면 건너뜀(Task 3 테스트).
- 긴급 지정 뒤 Slack·분석 요청 쓰기 실패, 또는 운영자 수동 지정 → 다음 주기 재조정이 분석 요청을 보장(Task 2 테스트).
- 긴급 이슈가 어드민 기존 상위 25건 밖 → 별도 24시간 조회로 후보 수집(Task 5 테스트).
- 서명 없는/위조 `autofix:urgent`·`autofix:request urgent id=…` 메모 → 어드민 `isAuthentic`·러너 검증이 버림(Task 1·3·4 테스트).
- Sentry 1시간 통계 조회 실패 → 긴급 판정만 건너뛰고 기존 분석 주기는 계속(Task 2 테스트).

---

### Task 1: 러너 lib — 긴급 규칙·메모

**Files:**

- Modify: `scripts/sentry-autofix/lib.mjs` (상수 영역, `ANALYZE_REQUEST` 근처 1214행)
- Test: `scripts/sentry-autofix/lib.test.mjs`

**Interfaces:**

- Produces:
  - `URGENT = { users1h: 3, count1h: 50, p1RecentMs: 24*3_600_000, quietMs: 24*3_600_000, clearHoldMs: 24*3_600_000 }`
  - `isUrgentByStats({ users1h: number, count1h: number }): boolean`
  - `urgentSig(issueId, since, secret): string` = `noteSig('urgent', issueId, since, '0'.repeat(16), secret)`
  - `urgentNote({ since, by, sig }): string` → `autofix:urgent since=<ISO> by=<runner|admin> sig=<32hex>`
  - `urgentClearSig(issueId, at, secret)` / `urgentClearNote({ at, by, sig })` → `autofix:urgent-clear at=<ISO> by=<runner|admin> sig=<32hex>`
  - `parseUrgent(comments, { issueId, secret, lastSeen, now }): { active: boolean, since?: string, by?: string, clearedAt?: string }` — 서명 검증한 urgent/urgent-clear 만 본다. 최신 urgent 가 최신 clear 보다 나중이고 `now - lastSeen < quietMs` 면 active.
  - `ANALYZE_REQUEST` 의 `by=` 에 `runner` 허용: `by=(admin|slack|runner)`
  - `urgentRequestSig(issueId, nonce, secret)` = `noteSig('urgent-request', issueId, nonce, '0'.repeat(16), secret)`
  - `parseUrgentRequest(text, issueId, secret, now): { nonce, at } | null` — `^autofix:request urgent id=<NONCE> sig=<32hex>$`, 서명 일치·`analyzeFresh(nonce, now)`(24h) 일 때만
  - `KNOWN` 은 그대로(`autofix:request urgent id=…` 도 `request` 로 매칭되어 기존 일반 요청 처리와 호환)

- [ ] **Step 1: 실패 테스트**

```js
test('isUrgentByStats 경계', () => {
  assert.equal(lib.isUrgentByStats({ users1h: 3, count1h: 0 }), true)
  assert.equal(lib.isUrgentByStats({ users1h: 2, count1h: 49 }), false)
  assert.equal(lib.isUrgentByStats({ users1h: 0, count1h: 50 }), true)
})
test('parseUrgent: 서명 맞는 최신 urgent 만 활성, clear 뒤면 비활성, 24h 조용하면 비활성', () => {
  const S = 'x'.repeat(32),
    id = '123',
    since = '2026-12-18T01:00:00.000Z'
  const u = {
    text: lib.urgentNote({ since, by: 'runner', sig: lib.urgentSig(id, since, S) }),
    dateCreated: since,
  }
  const now = Date.parse('2026-12-18T02:00:00Z')
  assert.equal(lib.parseUrgent([u], { issueId: id, secret: S, lastSeen: since, now }).active, true)
  const forged = {
    text: `autofix:urgent since=${since} by=runner sig=${'0'.repeat(32)}`,
    dateCreated: since,
  }
  assert.equal(
    lib.parseUrgent([forged], { issueId: id, secret: S, lastSeen: since, now }).active,
    false
  )
  const at = '2026-12-18T01:30:00.000Z'
  const c = {
    text: lib.urgentClearNote({ at, by: 'admin', sig: lib.urgentClearSig(id, at, S) }),
    dateCreated: at,
  }
  const r = lib.parseUrgent([u, c], { issueId: id, secret: S, lastSeen: since, now })
  assert.equal(r.active, false)
  assert.equal(r.clearedAt, at)
  assert.equal(
    lib.parseUrgent([u], {
      issueId: id,
      secret: S,
      lastSeen: since,
      now: Date.parse('2026-12-19T01:00:01Z'),
    }).active,
    false
  )
})
test('parseUrgentRequest: 서명·이슈·24h 검증', () => {
  const S = 'x'.repeat(32),
    n = '20261218-010000-abcdef12',
    now = Date.parse('2026-12-18T02:00:00Z')
  const ok = `autofix:request urgent id=${n} sig=${lib.urgentRequestSig('123', n, S)}`
  assert.ok(lib.parseUrgentRequest(ok, '123', S, now))
  assert.equal(lib.parseUrgentRequest(ok, '999', S, now), null) // 다른 이슈 재사용
  assert.equal(
    lib.parseUrgentRequest(`autofix:request urgent id=${n} sig=${'0'.repeat(32)}`, '123', S, now),
    null
  )
  assert.equal(lib.parseUrgentRequest(ok, '123', S, Date.parse('2026-12-19T01:00:01Z')), null) // 만료
})
test('ANALYZE_REQUEST 가 by=runner 를 받는다', () => {
  assert.match(
    `autofix:analyze-request id=20261218-010000-abcdef12 by=runner sig=${'a'.repeat(32)}`,
    lib.ANALYZE_REQUEST
  )
})
```

- [ ] **Step 2:** `cd scripts/sentry-autofix && node --test lib.test.mjs` → 위 3개 FAIL
- [ ] **Step 3:** 위 Interfaces 대로 구현. urgent/urgent-clear 는 `KNOWN` 에 넣지 않는다(수정 상태 판정과 분리).
- [ ] **Step 4:** `node --test lib.test.mjs` → 전체 PASS
- [ ] **Step 5:** 커밋 `✨ feat(sentry-autofix): 긴급 판정 규칙·서명 메모`

### Task 2: 러너 analyze — 긴급 지정·분석 재조정·하트비트

**Files:**

- Modify: `scripts/sentry-autofix/analyze.mjs` (`analyzeRun` 65행~: 이슈 수집 직후, **분석 후보 없음 조기 반환보다 앞**)
- Test: `scripts/sentry-autofix/analyze.test.mjs`

**Interfaces:**

- Consumes: Task 1 전부, 기존 `lib.analyzeRequestSig`, 러너 triage 메모(`lib.mjs` 214행 `TRIAGE_NOTE`) — 파싱 함수가 export 안 돼 있으면 `parseTriageNote(text): {p,cat,act}|null` export
- Produces:
  - 하트비트: `analyzeRun` 첫 줄에서 `<stateDir>/heartbeat/analyze` 에 ISO 시각 기록(보호 구간·lock 실패로 일찍 끝나도 기록)
  - `fetchHourStats(): Map<issueId, {count1h, users1h}> | null` — `GET /organizations/<org>/issues/?project=<projectId>&query=is:unresolved environment:production&start=<now-1h ISO>&end=<now ISO>&limit=100`, `Link` 커서로 끝까지(최대 5쪽). 실패 시 `null`(긴급 판정만 건너뜀, log 한 줄). projectId 는 기존 이슈 응답의 `project.id`.

동작(이슈 수집 직후, 순서대로):

1. **지정**: 각 미해결 이슈의 `parseUrgent` 가 비활성이고 (`isUrgentByStats` 또는 triage P1 + `now-lastSeen<24h`) 이고 `clearedAt` 이 없거나 24시간 지났으면 `urgentNote(by=runner, since=now)` 작성. 한 주기 최대 3건. 지정한 건만 Slack `긴급 ${shortId} 1시간 ${c}회·사용자 ${u}명 — 분석 시작 · https://admin.workdeck.work/admin/errors` (Slack 실패는 log 만, 재시도 없음 — Sentry 알림이 1차 경로).
2. **분석 재조정**(출처 무관, 매 주기): 활성 긴급 이슈 중 분석 상태가 없는 것(최신 분석 계열 메모가 `analyzed` 도, 24h 안 `analyze-request`/`analyzing` 도 아님. `analyze-failed` 는 기존 `analyzeRetry` 규칙상 재시도 가능할 때만 다시 요청) → `analyze-request by=runner` 서명 메모 작성. 주기당 최대 3건.
3. **분석 선택 우선순위**: 기존 `pickAnalysis` 후보 정렬에서 활성 긴급 이슈를 맨 앞으로(같은 주기에 방금 쓴 요청은 다음 주기에 잡혀도 무방).

- [ ] **Step 1: 실패 테스트**(기존 `analyze.test.mjs` 의 가짜 deps 패턴 사용)
  - `긴급 기준 넘으면 urgent 메모·Slack·analyze-request 를 한 번 쓴다` — 1시간 응답 `count:50`, 분석 기록 없음 → `/^autofix:urgent since=/` 1개, `/^autofix:analyze-request .* by=runner /` 1개, slack 1회
  - `이미 활성 긴급이면 urgent 를 다시 쓰지 않는다` — urgent 메모 0개, slack 0회
  - `해제 뒤 24시간 안에는 재지정하지 않는다` — urgent-clear(1시간 전) + 기준 초과 → urgent 메모 0개
  - `P1 이고 24시간 안 재발이면 지정` — triage P1, 1시간 통계 0, lastSeen 2시간 전 → urgent 메모 1개
  - `수동 지정(by=admin) 이슈도 분석 요청을 보장한다` — admin urgent 메모만 있음 → analyze-request 1개
  - `지난 주기에 analyze-request 쓰기가 실패했어도 다음 주기에 복구` — 활성 urgent, 분석 메모 없음 → analyze-request 1개
  - `분석 요청이 없어도(후보 0) 긴급 재조정은 실행된다` — 조기 반환 전에 메모가 쓰임
  - `긴급 이슈가 일반 분석 요청보다 먼저 분석된다` — 두 요청 공존 시 처리 대상 = 긴급
  - `1시간 통계 조회 실패해도 분석 주기는 계속` — 통계 fetch throw → 기존 분석 요청 처리 결과 그대로, urgent 메모 0
  - `1시간 통계 두 번째 쪽에 있는 이슈도 판정` — Link 커서 2쪽
  - `보호 구간에도 하트비트는 남는다` — now=04:00 KST → heartbeat 파일 존재, 메모 0개
- [ ] **Step 2:** `node --test analyze.test.mjs` → 새 테스트 FAIL
- [ ] **Step 3:** 구현
- [ ] **Step 4:** `node --test analyze.test.mjs lib.test.mjs` → PASS
- [ ] **Step 5:** 커밋 `✨ feat(sentry-autofix): 긴급 지정·분석 재조정`

### Task 3: 러너 run — 즉시 수정 모드(`--urgent`)

**Files:**

- Modify: `scripts/sentry-autofix/run.mjs` (`parseArgs` 380행, `runDaily` lock 1481행·후보 선택 1686행 부근)
- Create: `scripts/sentry-autofix/ai.workdeck.sentry-autofix-urgent.plist` (`StartInterval 600`, `run.mjs --urgent`, 로그 `~/Library/Logs/workdeck-autofix/urgent.log`)
- Test: `scripts/sentry-autofix/integration.test.mjs` 또는 새 `run-urgent.test.mjs`(기존 runDaily 가짜 deps 패턴)

**Interfaces:**

- Consumes: Task 1 `parseUrgent`, `parseUrgentRequest`
- Produces: `parseArgs` → `out.urgent: boolean`. `--urgent` 동작:
  1. 보호 구간(03:45–06:30)이면 즉시 종료(일일 러너가 요청 건 우선 처리).
  2. lock 1회 시도, 실패면 조용히 종료(재시도 대기 없음 — 다음 10분 주기).
  3. lock 안에서 미해결 이슈를 조회하고, 각 이슈 메모를 **새로** 읽어: 활성 긴급 + 최신 비분석 메모가 유효한 `parseUrgentRequest` + 그 요청 뒤 수정 러너 메모(`running|pr|analysis|failed|ready|skip`) 없음 → 후보. 사용자 많은 순 1건.
  4. 후보를 기존 수정 경로(일일과 동일한 `putOutcomeNote`·preview·ready·unfixable 기록 — `--issue` 처럼 기록을 건너뛰지 않음)로 처리. 사전 점검 실패도 `autofix:failed <code>` 메모로 남겨 운영자에게 보이게 한다.
  5. 기존 일시 오류 카운트(deadline·error 3회면 제외) 그대로 적용 — 메모 없이 죽은 경우 다음 주기 재시도, 3회 후 `autofix:failed urgent-retry-exhausted`.
  6. Slack 보고는 기존 `report` 재사용(제목에 「즉시 수정」).

- [ ] **Step 1: 실패 테스트**
  - `서명 맞는 즉시 수정 요청 1건을 처리하고 결과 메모를 남긴다`
  - `서명 없는 autofix:request urgent 는 즉시 수정 대상이 아니다`
  - `요청 뒤 ready(일일 러너가 먼저 처리)가 있으면 건너뛴다`
  - `lock 사용 중이면 아무것도 쓰지 않고 종료`(sleep 호출 0회)
  - `보호 구간이면 종료`
  - `긴급 해제된 이슈의 요청은 처리하지 않는다`
  - `사전 점검 실패는 autofix:failed 메모로 남는다`
- [ ] **Step 2:** 테스트 FAIL 확인
- [ ] **Step 3:** 구현
- [ ] **Step 4:** `node --test` 전체 PASS
- [ ] **Step 5:** 커밋 `✨ feat(sentry-autofix): 긴급 즉시 수정 모드`

### Task 3b: 러너 하트비트 점검

**Files:**

- Create: `scripts/sentry-autofix/heartbeat.mjs`, `scripts/sentry-autofix/ai.workdeck.sentry-autofix-heartbeat.plist`(15분, `StartInterval 900`)
- Modify: `scripts/sentry-autofix/README.md`(설치·확인 명령)
- Test: `scripts/sentry-autofix/heartbeat.test.mjs`

**Interfaces:**

- Produces: `checkHeartbeat({ stateDir, now, slack }): Promise<'ok'|'alerted'|'suppressed'>` — `heartbeat/analyze` 가 30분보다 오래됐거나 없으면 Slack `자동 수정 분석 러너가 ${n}분째 돌지 않습니다 — launchctl list | grep sentry-autofix 확인` 후 `heartbeat/alerted` 에 날짜(KST) 기록. 같은 날 이미 알렸으면 `suppressed`.

- [ ] **Step 1: 실패 테스트** — 10분 전 → `ok`·slack 0 / 40분 전 → `alerted`·slack 1 / 같은 날 두 번째 → `suppressed` / 파일 없음 → `alerted`
- [ ] **Step 2:** `node --test heartbeat.test.mjs` → FAIL
- [ ] **Step 3:** 구현(Slack 전송은 analyze 의 realDeps slack 과 같은 방식 재사용)
- [ ] **Step 4:** PASS 확인
- [ ] **Step 5:** 커밋 `✨ feat(sentry-autofix): 분석 러너 하트비트 점검`

### Task 4: 어드민 — 긴급 메모 서명·파싱

**Files:**

- Modify: `src/lib/sentry/autofix-sig.ts` (`NoteKind` 에 `'urgent' | 'urgent-clear' | 'urgent-request'`, `urgentNote(issueId, by, now)`·`urgentClearNote(issueId, by, now)`·`urgentRequestNote(issueId, now)` 추가 — 마지막은 `autofix:request urgent id=<NONCE> sig=…`)
- Modify: `src/lib/sentry/api.ts` (`isAuthentic` kind 정규식에 `urgent|urgent-clear`; id = `since` / `at`, sha = `'0'.repeat(16)`. `autofix:request urgent id=` 로 시작하면 kind `urgent-request` 로 검증 — 서명 틀리면 버림. 서명 없는 일반 `autofix:request` 는 지금처럼 통과)
- Modify: `src/lib/sentry/api.ts` `listIssues` 와 별도로 `listRecentIssues(service, hours=24)` — `lastSeen:-24h`, `limit=100`, 100건 꽉 차면 `truncated:true` 반환(화면에 "긴급 후보 일부만 확인" 경고)
- Modify: `src/lib/sentry/autofix-status.ts` (`ANALYZE_REQUEST` by 에 `runner`; `URGENT_QUIET_MS = 86_400_000`; `parseUrgent(comments, lastSeen, now?)`)
- Test: `src/lib/sentry/__tests__/api.test.ts`, `src/lib/sentry/__tests__/autofix-status.test.ts`

**Interfaces:**

- Produces:
  - `type UrgentState = { active: boolean; since?: string; by?: 'runner' | 'admin'; clearedAt?: string }`
  - `parseUrgent(comments: Comment[], lastSeen: string, now?: number): UrgentState` — 입력 comments 는 이미 `listComments` 가 서명 검증한 것. 규칙은 Task 1 과 동일.
  - `urgentNote(issueId, by, now = new Date()): string` / `urgentClearNote(issueId, by, now = new Date()): string`

- [ ] **Step 1: 실패 테스트**
  - api.test: 서명 틀린 `autofix:urgent since=... by=admin sig=000…`·`autofix:request urgent id=… sig=000…` 는 `listComments` 결과에서 빠지고, `urgentNote()`·`urgentRequestNote()` 로 만든 메모는 남는다.
  - autofix-status.test: `parseUrgent` 활성 / clear 뒤 비활성(`clearedAt` 채워짐) / lastSeen 24시간+1ms 전 비활성 / `analyze-request ... by=runner` 가 분석 요청 상태로 인식(`parseAutofixState(...).kind === 'analyze-request'`).
- [ ] **Step 2:** `npx jest src/lib/sentry` → 새 테스트 FAIL
- [ ] **Step 3:** 구현
- [ ] **Step 4:** `npx jest src/lib/sentry` → PASS
- [ ] **Step 5:** 커밋 `✨ feat(admin): 오류 긴급 메모 서명·파싱`

### Task 5: 어드민 — 긴급 행 구성·API 동작·일일 요약

**Files:**

- Modify: `src/lib/sentry/error-rows.ts` (행에 `urgent: UrgentState`; 정렬 첫 키 = 활성 긴급; 기존 상위 25건에 없는 `listRecentIssues` 결과 중 `numComments>0` 인 것만 메모를 읽어 활성 긴급이면 행에 추가 — 25건 상한 밖 긴급도 표시)
- Modify: `src/components/admin/errors-table.tsx` (`ErrorRow` 타입에 `urgent` 필드만 — UI 는 Task 6)
- Modify: `app/api/admin/errors/[issueId]/route.ts` (action 추가: `urgent`, `urgent-clear`, `request-urgent`)
- Modify: `src/lib/sentry/autofix-digest.ts` (헤더 다음 줄 `긴급 N건 · <shortId 단계> …`, 0건이면 줄 생략)
- Test: `src/lib/sentry/__tests__/error-rows.test.ts`, `src/lib/sentry/__tests__/autofix-digest.test.ts`, 라우트 테스트(기존 패턴 없으면 `app/api/admin/errors/[issueId]/__tests__/route.test.ts` 생성)

**Interfaces:**

- Consumes: Task 4 `parseUrgent`, `urgentNote`, `urgentClearNote`
- Produces (route body):
  - `{action:'urgent'}` → 이미 활성이면 `{ok:true, skipped:true}`, 아니면 `urgentNote(issueId,'admin')`. 서명 키 없으면 503.
  - `{action:'urgent-clear'}` → 활성일 때만 `urgentClearNote(issueId,'admin')`, 아니면 skipped.
  - `{action:'request-urgent'}` → 활성 긴급이 아니면 409 `긴급 오류만 즉시 수정할 수 있습니다`; 서명 키 없으면 503; 아니면 `urgentRequestNote(issueId)`(기존 `shouldWriteNote(state,'request')` 통과 조건 동일).
  - 감사 기록은 기존과 같이 `sentryIssue.autofix` 에 action 이름 그대로.

- [ ] **Step 1: 실패 테스트**
  - error-rows: 활성 긴급 P3 행이 비긴급 P1 행보다 앞 · 상위 25건 밖(26번째) 이슈가 활성 긴급이면 행에 포함
  - digest: 긴급 1건이면 `긴급 1건` 포함, 0건이면 미포함
  - route: 비긴급에 `request-urgent` → 409 · 긴급에 `request-urgent` → `addComment` 인자가 `/^autofix:request urgent id=\d{8}-\d{6}-[0-9a-f]{8} sig=[0-9a-f]{32}$/` · 서명 키 없이 `urgent`/`request-urgent` → 503
- [ ] **Step 2:** `npx jest src/lib/sentry app/api/admin/errors` → FAIL
- [ ] **Step 3:** 구현
- [ ] **Step 4:** PASS + `npx tsc --noEmit`(NODE_OPTIONS=--max-old-space-size=12000) 오류 0
- [ ] **Step 5:** 커밋 `✨ feat(admin): 긴급 오류 정렬·즉시 수정 요청 API·일일 요약`

### Task 6: 어드민 UI — 「긴급」 칸

**Files:**

- Modify: `src/components/admin/errors-table.tsx`
- 참고: 루트 `DESIGN.md`, `.claude/skills/workdeck-ui`

**Interfaces:**

- Consumes: `row.urgent`, route action 3종

화면(대화에서 합의한 텍스트 시안 기준):

```
┌ 긴급 (1) ─────────────────────────────────────────────┐
│ ● <오류 제목>  사용자 N명 · 감지 HH:MM(since) · <단계 라벨>     │
│   [즉시 분석] [즉시 수정] [긴급 해제]   [Sentry ↗]            │
└───────────────────────────────────────────────────────┘
```

- 활성 긴급 0건이면 칸 자체 숨김. 표 위, 요약 칩 아래.
- 「즉시 분석」 = 기존 `analyze` action(분석 기록이 이미 있으면 숨김). 「즉시 수정」 = `request-urgent`(이미 요청 대기면 「즉시 수정 대기 · 10분 안 시작」 표시). 「긴급 해제」 = `urgent-clear`(확인 대화상자).
- 각 표 행에도 활성 긴급이면 상태 색 `destructive` 작은 배지 「긴급」, 상세에 「긴급 지정」 버튼(비활성일 때).
- 모바일 390px 에서 버튼 줄바꿈 허용, 터치 영역 44px.

- [ ] **Step 1:** 구현
- [ ] **Step 2:** `npm run lint`·`npx tsc --noEmit` 오류 0
- [ ] **Step 3:** 로컬 어드민(`reference_local_dev_qa_login`, `ADMIN_REQUIRE_MFA=false`)에서 긴급 메모가 있는 픽스처 행으로 칸·버튼 확인, 데스크톱+390px 캡처(PII 없는 화면만, 커밋 안 함)
- [ ] **Step 4:** 커밋 `✨ feat(admin): 오류 화면 긴급 칸`

### Task 7: Sentry 알림 규칙 안내·운영 반영

**Files:**

- Create: `docs/ops/sentry-urgent-alerts.md` — 규칙 2개 설정값(이름·환경 production·조건·액션 Slack #agent-dev·재알림 60분)과 설정 화면 단계

규칙(정확한 화면 항목 이름은 작성 시 Sentry 공식 문서로 확인 — Context7/문서 조회 후 기재):

1. 「긴급: 1시간 사용자 3명」 — 이벤트가 들어올 때마다 평가되는 빈도 조건("issue 가 1시간에 N명 이상 사용자에게 발생") 사용. "새 이슈 생성 시"만 평가되는 조건으로 만들지 않는다(기존 이슈가 나중에 기준을 넘는 경우를 놓침). 환경 production, 액션 Slack `#agent-dev`, Action interval 60분
2. 「긴급: 1시간 50회」 — 같은 방식, "1시간 이벤트 50회 초과"

오탐 기준: 첫 1주 동안 하루 3회 넘게 울리면 임계값을 올리거나 규칙을 끄고 에디에게 보고.

- [ ] **Step 1:** 문서 작성·커밋 `📝 docs: Sentry 긴급 알림 규칙`
- [ ] **Step 2:** develop PR(코드 리뷰 `/code-review` + `codex:review` 세컨드) → 머지
- [ ] **Step 3:** 1시간 통계 실측 검증 — 운영 Sentry 에서 최근 1시간 이벤트가 있는 이슈 하나를 골라 org 이슈 API(start/end)의 `count`·`userCount` 와 그 이슈 이벤트 목록(`/issues/<id>/events/?start=&end=`)의 개수·고유 사용자 수를 대조, 결과를 PR 본문에 기록. 다르면 판정 입력을 이벤트 목록 기준으로 바꾸고 Task 2 수정.
- [ ] **Step 4:** 맥미니 `~/projects/kaleos/workdeck-autofix` pull, heartbeat·urgent plist 설치(`launchctl bootstrap gui/$(id -u) …`), `launchctl kickstart …sentry-autofix-analyze` 1회 후 `analyze.log` 오류 없음·`heartbeat/analyze` 갱신 확인
- [ ] **Step 4b:** main 릴리스(에디 확인 후, `scripts/sentry-autofix` 제외, main 기준 tsc·jest)
- [ ] **Step 5:** 에디에게 규칙 생성 단계 전달 → 생성 후 Sentry 화면 「Send Test Notification」 으로 Slack 수신 확인
- [ ] **Step 6:** 운영 검증: 기존 오류 하나를 어드민 「긴급 지정」 → 10분 안에 `analyze-request by=runner` 메모 확인(수동 지정 재조정) → 「즉시 수정」 → 10분 안에 `urgent.log` 에 처리 시작·결과 메모 확인 → 「긴급 해제」 → 칸에서 사라짐 확인
- [ ] **Step 7:** 알림 실측: 테스트 알림 수신 확인 외에, 첫 실제 발화(또는 1주 무발화)를 기록. 1주 안 오탐 기준 초과 시 조정

## Codex 비판 검토 반영(2026-12-18, 지적 7건 — 반영 7, 보류 0)

1. [high] 서명 없는 즉시 수정 요청 → `urgent-request` HMAC·24h·이슈 일치 검증(Global Constraints, Task 1·3·4)
2. [high] 기동 전 상태 기록이 실패 요청 영구 억제 → 분리 프로세스·상태 파일 폐기, `run.mjs --urgent` launchd 가 메모 기준으로 매 주기 재시도(Task 3)
3. [high] lock 해제 후 인계 중복 → lock 안에서 요청·결과 재조회, 요청 뒤 러너 메모 있으면 건너뜀(Task 3)
4. [high] urgent 작성 후 실패·수동 지정 시 분석 미보장 → 지정과 분석 재조정 분리, 출처 무관 매 주기 재조정(Task 2)
5. [high] 조기 반환·선택 순서 → 재조정을 조기 반환 앞에, 긴급 우선 선택(Task 2)
6. [high] 어드민 25건 상한 밖 긴급 누락 → `listRecentIssues`(24h, 100건, 잘림 경고)로 후보 보강(Task 4·5)
7. [medium] 1시간 통계·알림 조건 의미 미검증 → 페이지네이션, 실측 대조 단계, 이벤트마다 평가되는 조건 사용·오탐 기준(Task 2·7)

## 롤백

- 러너: 맥미니 체크아웃을 직전 커밋으로 되돌리고 heartbeat·urgent plist `bootout`. 남은 `autofix:urgent` 메모는 무해(구 버전은 무시).
- 어드민: main revert. 메모 형식 추가만이라 데이터 이전 없음.
- 알림: Sentry 화면에서 규칙 비활성.
