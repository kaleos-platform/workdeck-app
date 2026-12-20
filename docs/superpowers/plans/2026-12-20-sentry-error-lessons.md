# 오류 교훈 지식화(2단계) Implementation Plan

> **보류(2026-12-20 에디 결정): 저장소 비공개 전환(2027-01-01) 뒤 착수.** Codex 비판 검토(needs-attention)에서 남은 지적 — 착수 때 반영:
>
> 1. [critical] 자동 스캔만으로 이름·작업 공간·내부 호스트·따옴표 없는 코드 조각 유출을 못 막음(findFragments 는 8자 이상 정확 일치만). 비공개 전환 뒤에도 교훈 최종 문구를 사람이 보는 단계를 유지할지 결정.
> 2. [high] approve 서명이 patch sha만 덮어 교훈이 승인 내용과 결속되지 않음 → preview·approve 서명에 정규화된 교훈 digest 포함, publish 에서 재검증, 최종 커밋 diff 독립 검증, manifest+교훈 동시 변조 테스트.
> 3. [high] 무서명 `autofix:pr` 메모로 초안 억제(hasLessonOrPr) 가능 → 3단계의 서명 PR 메모만 사용.
> 4. [medium] 교훈 대기열 Sentry 조회에 회차 예산·동시성·429 backoff·만료 전 경고·복구 경로 필요.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 고친 오류마다 「증상·원인·규칙·해당 경로」 4~6줄 교훈을 `docs/rules/05-error-lessons.md` 에 남기고, 오류 수정·서버 API·Prisma 쓰기·워커·인증 경로를 바꾸는 코딩 AI 가 Rule Router 로 읽게 한다.

**Architecture:** 교훈은 **patch 밖 별도 산출물**이다. 수정·분석 컨테이너는 `/out/lesson.json`(고정 키 JSON)만 내고, 호스트가 엄격 파싱 → 문구 검사(lint) → 기존 스캔(`scanTexts`: 토큰 조각·원문 조각·gitleaks + `analysisPiiHits`)을 **수정안·분석 검사와 분리해서** 돌린다. 교훈이 걸리면 교훈만 버리고 수정·분석은 그대로 진행한다(토큰 조각만 예외 — 전체 격리/실패). 항목 렌더링(제목·`비공개 #<n>` 번호)은 호스트가 한다.

- **AI 수정 PR 경로**: `run.mjs` 가 검사 통과한 교훈을 pending 에 `lesson.md` 로 넣고 manifest sha256 에 고정, 비공개 미리보기 이슈에 함께 보인다. `publish.mjs` 가 승인 후 fix 커밋 다음에 **호스트가 만든 두 번째 커밋**으로 05 파일 끝에 붙인다. patch·`ALLOWED` 는 건드리지 않는다.
- **사람이 고친 경로**: `analyze.mjs` 가 판정 `fix` 인 분석에서 교훈 초안을 받아 호스트 로컬(`<stateDir>/lessons/`)에 보관한다. `publish.mjs`(호스트 전용 10분 poller)가 그 이슈가 Sentry 에서 해결되면 비공개 분석 이슈에 초안 댓글 + 서명 메모 `autofix:lesson-draft` 를 남기고(하루 3건), 어드민 「교훈 PR 올리기」 승인(`autofix:lesson-approve`) 뒤 develop 기준 교훈 전용 PR 을 연다.
- 상태 저장소는 Sentry 서명 메모(새 DB 테이블 없음). 새 메모 종류는 `KNOWN`(lib.mjs:37)에 넣지 않는다 — 수정 상태 판정(`latestNoteLine` publish.mjs:54)과 분리.

**Tech Stack:** Node.js ESM · `node --test`(러너) / Next.js 16 · TypeScript · jest(어드민) · `gh` CLI · Sentry REST API

**Spec:** `docs/superpowers/specs/2026-12-18-sentry-urgent-lessons-status-design.md` (2단계 절) · 1단계 계획 `docs/superpowers/plans/2026-12-18-sentry-urgent-response.md`

## 목표

1. AI 수정 PR 이 교훈 항목 1개를 같은 PR 에 별도 커밋으로 싣는다(교훈 검사 실패 시 수정만 올라감).
2. 분석만 된 뒤 사람이 고친 오류(Sentry 해결 + 분석 `fix`)는 교훈 초안 → 비공개 이슈 → 어드민 승인 → 교훈 PR. 하루 최대 3건.
3. `00-meta.md` 조건부 로드에 05 파일 추가.
4. 교훈 본문에 오류 원문·개인정보·사용자/작업 공간·내부 URL·소스 인용이 들어가지 않는다(프롬프트 + 호스트 검사 양쪽).

## 비목표

- 기존 항목 **병합**(같은 원인 합치기) — 2단계는 "같은 원인이 이미 있으면 교훈을 내지 않음"까지만(아래 「설계와 다른 점」 1).
- 300줄 넘을 때 영역별 파일 분리 — 300줄에 닿으면 교훈 추가를 멈추고 Slack 1회 알림만.
- 2단계 이전에 이미 분석·해결된 오류의 소급 교훈.
- `autofix:merged`·현황 탭(3단계). 단 `autofix:lesson` 메모는 이번에 남긴다(3단계 링크·중복 방지용).
- 패치 허용 경로 `ALLOWED`(lib.mjs:679) 확장.

## Global Constraints

- 교훈 JSON 키는 정확히 `summary, symptom, cause, rule, globs` 5개. `summary` ≤ 60자, 나머지 문자열 ≤ 160자 한 줄, `globs` 1~3개, 각 `^(src|app|components|worker|scripts|prisma)/[\w@.*/()[\]-]{1,100}$`.
- 교훈 문구 금지(lint, 걸리면 교훈 버림): 백틱·따옴표(`"` `'`)·`{` `}` `;` `=>`·`://`·`@`·`<` `>`·8자리 이상 연속 숫자·줄바꿈. 즉 **코드 인용·오류 메시지 인용·URL·이메일이 구조적으로 못 들어간다**. 식별자 이름(함수·모델명)을 따옴표 없이 쓰는 것은 허용 — 패턴 서술용.
- 스캔: 렌더링한 항목 텍스트(번호 자리는 `#0`)를 `scanTexts`(run.mjs:1226) + `lib.analysisPiiHits`(lib.mjs:1454) + `lib.checkText(…, {analysis:true})` 로 검사. `findFragments` 의 known 은 저장소 grep 이라 소스 인용은 스캔으로 못 잡는다 → lint(따옴표·백틱·기호 금지)가 그 역할.
- 실패 처리: lint·형식·원문 조각·PII·gitleaks → **교훈만 버리고 수정/분석 계속**, `manifest.lessonDropped = <사유코드>`(또는 분석은 로그) 남김. `token-leak:lesson` → 같은 컨테이너가 토큰을 흘린 보안 사건이므로 기존 규칙대로 수정은 `quarantined`(run.mjs:983), 분석은 `Fail('token-leak:lesson')`.
- 05 파일 쓰기는 **호스트만**, 경로 고정 `docs/rules/05-error-lessons.md`, 끝에 덧붙이기만. 교훈 커밋의 diff 가 그 파일 1개·추가 줄만인지 커밋 전에 확인(`git diff --cached --numstat` = `N\t0\tdocs/rules/05-error-lessons.md` 한 줄).
- 새 서명 메모(모두 `noteSig(kind, issueId, id, sha)`, lib.mjs:247 / autofix-sig.ts:29 동일 규칙):
  - `autofix:lesson-draft id=<NONCE> sha=<16hex> issue=<n> sig=…` — sha 자리 = `${sha16}:${n}` (preview 와 같은 방식, lib.mjs:278)
  - `autofix:lesson-approve id=<NONCE> sha=<16hex> by=admin sig=…` — sha 자리 = sha16
  - `autofix:lesson pr=<prNumber> sha=<16hex> sig=…` — id 자리 = prNumber
  - `autofix:lesson-skip id=<NONCE>` — 서명 없음(기존 `autofix:skip` 과 같은 수준: 억제만 함)
  - `sha16` = 렌더링 전 교훈 JSON 정규화 문자열(`JSON.stringify` 키 고정 순서)의 sha256 앞 16자.
  - 이름에 `request`·`approve`·`pr` 로 **시작**하는 kind 를 쓰지 않는다(KNOWN 정규식 `^autofix:(request|…|pr|approve)(\s|$)` 에 걸리지 않게 — `lesson-*` 는 안전).
- 교훈 전용 PR 브랜치 = `autofix/<YYYYMMDD-HHMMSS>-<4hex>-lesson-<shortId>` → 기존 `PUBLISH_REF`(publish.mjs:18)·Vercel `autofix/*` 배포 차단 가드(publish.mjs:352-357) 그대로 통과. shortId 33자 초과면 교훈 생략.
- 러너 스크립트는 develop 에만(main 릴리스에서 `scripts/sentry-autofix` 제외). 05 파일·00-meta 는 일반 문서라 main 에도 간다.
- 보호 구간·run lock: 교훈 단계는 모두 기존 analyze/publish 실행 안(lock 안)에서만 돈다. 새 launchd 없음.

## 설계와 다른 점

1. **병합 대신 "중복이면 생략"**: 설계는 "같은 원인은 기존 항목에 합친다(프롬프트가 병합 판단)". 호스트가 모델 출력으로 기존 줄을 고치면 덧붙이기 전용 검증(추가 줄만)이 깨지고, 공개 저장소 문서를 모델이 재작성하게 된다. 2단계는 프롬프트가 05 파일을 읽고 같은 원인이 있으면 `lesson.json` 을 쓰지 않게만 한다. 병합은 300줄 분리 때 사람이 함께 정리.
2. **교훈은 컨테이너가 쓴 텍스트가 아니라 JSON → 호스트 렌더링**: `비공개 #<n>` 은 publish 시점(미리보기 이슈 번호, publish.mjs:225-246)에야 확정되고, 형식 강제·lint 가 쉬워진다.
3. **「교훈 PR 올리기」 버튼 위치**: 설계는 "어드민 해당 오류에" 버튼. 그런데 어드민·러너 조회는 모두 `is:unresolved`(api.ts:62·76, analyze.mjs 이슈 수집)라 해결된 오류는 화면에 없다. 2단계에 오류 화면 위 「교훈 초안」 칸(해결된 최근 30일 중 메모 있는 50건만 조회)을 추가한다 — 3단계 현황 탭이 생기면 거기로 옮길 수 있다(열린 질문 1).
4. **사람 경로 초안의 근거**: 설계는 "러너가 분석 이슈를 근거로 초안". 별도 컨테이너 실행 대신 **분석할 때 같이** `lesson.json` 을 받아 호스트에 보관하고, 해결되면 게시한다(Codex 추가 실행 0, 원문 조각 검사에 필요한 원본 이벤트가 그때 손에 있음 — 해결 시점엔 30일 보관 때문에 없을 수 있음). 결과: 2단계 배포 전 분석된 오류는 초안이 없다(비목표).
5. **승인 서명 범위**: 기존 `approve` 서명은 patch sha16 만 덮는다(publish.mjs:155). 교훈은 `analysis.md` 와 같은 수준 — manifest `sha256['lesson.md']` 와 바이트 대조로 "미리보기에서 본 교훈 = 올라가는 교훈"을 보장한다. 승인 메모 형식은 바꾸지 않는다(어드민·Slack 승인 경로 무변경).

## Review Focus

- 교훈 문제로 수정 PR 이 막히지 않는가(Task 3 테스트: lint·원문 조각 hit → `status ready` 유지, `lesson.md` 빈 바이트).
- 모델이 `docs/rules/05-*.md` 를 직접 고치면 patch 에 들어가 `not-allowed-path` 로 **수정 전체가 버려진다** → fix.md 에 "저장소 파일로 쓰지 말고 `/out/lesson.json` 에만" 명시 + 테스트로 확인할 수는 없으니 첫 운영 1주 `not-allowed-path:docs/` 사유 모니터링(Task 9).
- 배포 전에 push 된 원격 브랜치 재시도: `remoteExists` tree 비교(publish.mjs:390-401)가 교훈 커밋 때문에 `publish-mismatch` 가 나지 않게(Task 4 테스트).
- 교훈 전용 PR 의 diff 가 05 파일 추가 줄뿐인지(Task 6 테스트).
- 서명 없는/위조 `lesson-draft`·`lesson-approve` → 어드민 `isAuthentic`·러너 검증이 버림(Task 2·7 테스트).
- 동시에 열린 여러 교훈 PR 이 모두 파일 끝에 붙어 develop 머지 충돌 → 위험 절 참고.

---

### Task 1: 규칙 파일·Rule Router

**Files:**

- Create: `docs/rules/05-error-lessons.md`
- Modify: `docs/rules/00-meta.md` (조건부 로드 목록, 15행 다음)

**내용:**

- 05 파일 머리말(고정, 항목 없음):

```
# Error Lessons (오류 교훈)

- scope: 오류 수정·서버 API·Prisma 쓰기·워커·인증 경로
- strength: SHOULD
- 운영 오류에서 얻은 코드 패턴 규칙. 오류 원문·사용자·작업 공간·내부 URL 은 쓰지 않는다. 상세는 비공개 이슈 번호로만.
- 항목은 자동 수정 러너가 끝에 덧붙인다. 사람이 고친 경우 같은 형식으로 직접 추가해도 된다.

## 항목
```

- 00-meta 추가 줄: `  - 오류 수정·서버 API·Prisma 쓰기·워커·인증 경로를 바꾸면: + docs/rules/05-error-lessons.md`

- [ ] **Step 1:** 두 파일 작성
- [ ] **Step 2:** `wc -l docs/rules/05-error-lessons.md` < 20, `npx prettier --check docs/rules/` 통과
- [ ] **Step 3:** 커밋 `📝 docs: 오류 교훈 규칙 파일·Rule Router`

### Task 2: 러너 lib — 교훈 파싱·검사·렌더링·메모

**Files:**

- Modify: `scripts/sentry-autofix/lib.mjs` (분석 요청 영역 뒤, 1454행 `analysisPiiHits` 근처)
- Test: `scripts/sentry-autofix/lib.test.mjs`

**Interfaces (Produces):**

- `LESSON_FILE = 'docs/rules/05-error-lessons.md'`, `LESSON_MAX_LINES = 300`
- `parseLessonOutput(text): { summary, symptom, cause, rule, globs } | null` — `parseAnalyzeOutput`(lib.mjs:1374) 와 같은 엄격 방식(키 집합 정확 일치, 타입·길이·glob 정규식).
- `lessonLintHits(lesson): string[]` — Global Constraints 의 금지 문자 규칙. 반환 코드 예: `lint-backtick`, `lint-quote`, `lint-code`, `lint-url`, `lint-digits`.
- `lessonSha(lesson): string` — 키 고정 순서 `JSON.stringify` 의 sha256 앞 16자.
- `renderLesson(lesson, { month: 'YYYY-MM', issue: number }): string` — 정확히 5줄:
  `### <summary> (<month>, 비공개 #<issue>)` / `- 증상: …` / `- 원인: …` / `- 규칙: …` / `- 해당: <globs 를 ', ' 로>`
- `appendLesson(fileText, entry): { text } | { error: 'lesson-file-missing' | 'lesson-file-full' }` — 머리말 `# Error Lessons` 없으면 missing, 결과가 300줄 넘으면 full. 끝 개행 보정 후 빈 줄 + entry + 개행.
- 서명·메모: `lessonDraftSig(issueId, nonce, sha, n, secret)` / `lessonDraftNote({nonce, sha, issue, sig})` / `lessonApproveSig(issueId, nonce, sha, secret)` / `parseLessonApprove(text, issueId, secret)` / `lessonNoteSig(issueId, pr, sha, secret)` / `lessonNote({pr, sha, sig})` / `LESSON_SKIP = /^autofix:lesson-skip id=(NONCE)$/`
- `latestLessonDecision(comments, issueId, nonce, secret): 'approve' | 'skip' | null` — 해당 nonce 의 서명 맞는 approve(sha 일치는 호출자가 확인) / skip 중 최신.
- `hasLessonOrPr(comments, issueId, secret): boolean` — 서명 맞는 `autofix:lesson ` 또는 `autofix:pr <PR_URL>` 존재.

- [ ] **Step 1: 실패 테스트**

```js
const L = {
  summary: '트랜잭션 밖 다건 쓰기 금지',
  symptom: '저장 중 일부만 반영',
  cause: '두 모델을 각각 update 함',
  rule: 'prisma.$transaction 으로 묶는다',
  globs: ['app/api/**/route.ts'],
}
test('parseLessonOutput: 정확한 키·길이·glob 만', () => {
  assert.deepEqual(lib.parseLessonOutput(JSON.stringify(L)), L)
  assert.equal(lib.parseLessonOutput(JSON.stringify({ ...L, extra: 1 })), null)
  assert.equal(lib.parseLessonOutput(JSON.stringify({ ...L, globs: ['/etc/passwd'] })), null)
  assert.equal(lib.parseLessonOutput(JSON.stringify({ ...L, summary: 'x'.repeat(61) })), null)
  assert.equal(lib.parseLessonOutput(JSON.stringify({ ...L, cause: 'a\nb' })), null)
})
test('lessonLintHits: 코드·인용·URL·숫자 차단', () => {
  assert.deepEqual(lib.lessonLintHits(L), [])
  assert.ok(lib.lessonLintHits({ ...L, cause: '`await x()` 누락' }).includes('lint-backtick'))
  assert.ok(lib.lessonLintHits({ ...L, symptom: '"Cannot read" 오류' }).includes('lint-quote'))
  assert.ok(lib.lessonLintHits({ ...L, rule: 'if (a) { b; }' }).includes('lint-code'))
  assert.ok(
    lib.lessonLintHits({ ...L, cause: 'https://admin.example/x 호출' }).includes('lint-url')
  )
  assert.ok(lib.lessonLintHits({ ...L, symptom: '주문 12345678 실패' }).includes('lint-digits'))
})
test('renderLesson 5줄·appendLesson 덧붙이기·상한', () => {
  const e = lib.renderLesson(L, { month: '2026-12', issue: 42 })
  assert.equal(e.split('\n').length, 5)
  assert.match(e, /^### 트랜잭션 밖 다건 쓰기 금지 \(2026-12, 비공개 #42\)\n- 증상: /)
  const head = '# Error Lessons (오류 교훈)\n\n## 항목\n'
  assert.ok(lib.appendLesson(head, e).text.endsWith(`${e}\n`))
  assert.deepEqual(lib.appendLesson('# 다른 파일\n', e), { error: 'lesson-file-missing' })
  assert.deepEqual(lib.appendLesson(head + 'x\n'.repeat(296), e), { error: 'lesson-file-full' })
})
test('lesson-draft/approve 서명: 다른 이슈·sha·위조 거부', () => {
  const S = 'x'.repeat(32),
    n = '20261220-010000-abcdef12',
    sha = lib.lessonSha(L)
  const ap = `autofix:lesson-approve id=${n} sha=${sha} by=admin sig=${lib.lessonApproveSig('123', n, sha, S)}`
  assert.deepEqual(lib.parseLessonApprove(ap, '123', S), { nonce: n, sha })
  assert.equal(lib.parseLessonApprove(ap, '999', S), null)
  assert.equal(
    lib.parseLessonApprove(ap.replace(/sig=\w+/, `sig=${'0'.repeat(32)}`), '123', S),
    null
  )
})
test('lesson-* 메모는 KNOWN 에 걸리지 않는다', () => {
  for (const t of [
    'autofix:lesson-draft id=x',
    'autofix:lesson-approve id=x',
    'autofix:lesson pr=1',
    'autofix:lesson-skip id=x',
  ])
    assert.equal(lib.KNOWN.test(t), false)
})
```

- [ ] **Step 2:** `cd scripts/sentry-autofix && node --test lib.test.mjs` → 새 테스트 FAIL
- [ ] **Step 3:** 구현
- [ ] **Step 4:** `node --test lib.test.mjs` → 전체 PASS
- [ ] **Step 5:** 커밋 `✨ feat(sentry-autofix): 교훈 파싱·검사·렌더링·서명 메모`

### Task 3: 러너 run — 수정 경로 교훈 산출·검사·pending·미리보기

**Files:**

- Modify: `scripts/sentry-autofix/prompts/fix.md` (할 일 5번 뒤에 6번)
- Modify: `scripts/sentry-autofix/run.mjs` — 산출 읽기(946-962행), 검사(970-985행), `finalize` content·manifest(1286-1316행), `previewIssue`(1519-1557행)
- Modify: `scripts/sentry-autofix/lib.mjs` `buildFixPreviewIssueBody`(1195행) — `lesson` 인자 추가
- Test: `scripts/sentry-autofix/integration.test.mjs`(기존 processIssue 가짜 docker 패턴), `lib.test.mjs`(미리보기 본문)

**fix.md 6번(요지):** "고친 원인이 앞으로도 반복될 수 있는 코드 패턴이면 `/out/lesson.json` 에 `{summary,symptom,cause,rule,globs}` 한 객체만 쓴다. 저장소 안 파일(특히 `docs/`)에는 쓰지 않는다 — 쓰면 수정 전체가 거부된다. 먼저 `/work/repo/docs/rules/05-error-lessons.md` 를 읽고 같은 원인 항목이 있으면 쓰지 않는다. 코드·오류 메시지를 인용하지 말고(따옴표·백틱·중괄호 금지) 패턴을 말로 서술한다. URL·숫자 id·사용자·작업 공간 이름 금지. globs 는 이번에 바꾼 파일을 포함하는 경로 패턴."

**Interfaces:**

- Consumes: Task 2 `parseLessonOutput`, `lessonLintHits`, `renderLesson`, `lessonSha`
- Produces:
  - `work.lesson: string` — 통과 시 정규화 JSON 문자열, 없거나 버리면 `''`. `work.lessonDropped?: string`
  - 검사 순서: `readSafeBuf(out/lesson.json, 8KB)` 없으면 `''`(사유 없음) → `parseLessonOutput` 실패 `lesson-invalid` → `lessonLintHits` → 렌더링(`issue:0`) 텍스트로 `checkText`·`analysisPiiHits` → **별도** `scanTexts({ texts: { 'lesson.md': rendered } })`. `token-leak:lesson.md` 는 `reasons` 에 넣어 기존대로 quarantine, 그 밖의 hit 는 `work.lessonDropped = <첫 코드>`, `work.lesson = ''`.
  - `finalize` content 에 `'lesson.md': work.lesson` 추가(빈 문자열이어도 sha 기록), manifest 에 `lessonDropped`(있으면).
  - 미리보기 본문 diff 앞에 `## 교훈 초안(승인 시 docs/rules/05-error-lessons.md 에 추가)` + 렌더링 결과(번호 `#<미리보기 이슈>` 는 아직 모르므로 `#?`) 를 펜스로. 교훈 없으면 `교훈 없음(<lessonDropped 또는 '모델이 내지 않음'>)` 한 줄. 미리보기 재검사(1532-1540행)에 lesson 도 `checkText`·`analysisPiiHits`.
  - Slack 요약은 바꾸지 않는다(교훈 문구를 Slack 에 싣지 않음).

- [ ] **Step 1: 실패 테스트**
  - `교훈 정상 → pending/lesson.md 가 정규화 JSON, manifest.sha256['lesson.md'] 일치, status ready`
  - `lesson.json 없음 → lesson.md 빈 바이트, lessonDropped 없음, status ready`
  - `교훈에 원문 조각(facts.message 8자) → status ready 유지, lesson.md 빈, lessonDropped=source-fragment:lesson.md`
  - `교훈 lint(백틱) → ready 유지, lessonDropped=lint-backtick`
  - `교훈에 토큰 조각 → quarantined`
  - `buildFixPreviewIssueBody: lesson 있으면 「교훈 초안」 절 포함, 없으면 '교훈 없음' 한 줄`
- [ ] **Step 2:** `node --test integration.test.mjs lib.test.mjs` → FAIL
- [ ] **Step 3:** 구현
- [ ] **Step 4:** `node --test` 전체 PASS
- [ ] **Step 5:** 커밋 `✨ feat(sentry-autofix): 수정안에 교훈 초안 산출·검사`

### Task 4: 러너 publish — 수정 PR 에 교훈 커밋 추가 + `--dry`

**Files:**

- Modify: `scripts/sentry-autofix/publish.mjs` — 필수 파일 검증(181-191행), 이슈 번호 결정(225-272행), apply·commit(366-389행), 원격 tree 비교(390-401행), `finish`(211-223행), CLI(436-446행)
- Test: `scripts/sentry-autofix/publish.test.mjs`

**동작:**

1. `lesson.md` 는 **선택** 파일: manifest `sha256['lesson.md']` 가 있으면 바이트 대조(불일치 = `publish-mismatch`), 없으면(2단계 이전 pending) 교훈 없음.
2. 비공개 이슈 번호를 **push 전에** 확정: 지금 `createPr()` 안(255-266행)의 `previewIssueNumber() ?? findOrCreateAnalysisIssue(...)` 를 clone 전으로 옮기고 결과를 `createPr` 에 넘긴다.
3. 교훈 재검사(호스트에 원본 이벤트가 없어 원문 조각 검사는 run 시점 결과를 sha 로 신뢰): `parseLessonOutput` → `lessonLintHits` → 렌더링 → `checkText`·`analysisPiiHits`. 실패 시 교훈만 생략하고 log.
4. fix 커밋 뒤 `lib.appendLesson(read(repo/LESSON_FILE), renderLesson(l, { month: KST 기준 YYYY-MM, issue: n }))` → 쓰기 → `git add docs/rules/05-error-lessons.md` → `git diff --cached --numstat` 가 그 파일 1줄·삭제 0 인지 확인 → 커밋 `📝 docs: 오류 교훈 추가 (<shortId>)`. `lesson-file-missing|full` 이면 교훈 생략(full 은 Slack `교훈 파일 300줄 — 분리 필요` 하루 1회, `<stateDir>/lessons/full-alerted` 날짜).
5. `remoteExists` 일 때: 원격 tree 가 (fix+교훈) tree 와 같으면 그대로, (fix 만) tree 와 같으면 교훈 없이 진행(log `원격 브랜치에 교훈 없음`), 둘 다 아니면 `publish-mismatch`.
6. `finish` 에서 PR 노트 뒤 교훈을 실었으면 `lessonNote({ pr: <PR 번호>, sha })` 작성(실패는 log 만 — 3단계 링크·사람 경로 중복 방지용, 수정 흐름엔 영향 없음).
7. `--dry` (또는 `cfg.noWrite`): clone → apply → fix 커밋 → 교훈 커밋까지 하고 `git log --stat -2` 와 05 파일 diff 를 log 로 출력한 뒤 클론 삭제. push·PR·Sentry 메모·Slack·marker 쓰기 없음. `--id <pendingId>` 로 승인 노트 없이 한 묶음 지정 가능(dry 전용).

- [ ] **Step 1: 실패 테스트**(기존 `정상 경로` 테스트의 가짜 `run` 기록 패턴)
  - `lesson.md 있음 → commit 2회, 두 번째 전 05 파일 끝에 '### … (YYYY-MM, 비공개 #<미리보기 번호>)', lesson 노트 1회`
  - `manifest 에 lesson.md 없음(옛 pending) → commit 1회, 성공`
  - `lesson.md 바이트 변조 → publish-mismatch`
  - `교훈 lint 실패(재검사) → commit 1회, PR 은 생성`
  - `05 파일 300줄 → 교훈 생략, Slack '분리 필요' 1회`
  - `원격 브랜치 tree = fix 만 → push 없이 PR 생성(교훈 없음), mismatch 아님`
  - `--dry → push·gh pr create·addComment 호출 0, 로그에 05 diff`
- [ ] **Step 2:** `node --test publish.test.mjs` → FAIL
- [ ] **Step 3:** 구현
- [ ] **Step 4:** `node --test` 전체 PASS
- [ ] **Step 5:** 커밋 `✨ feat(sentry-autofix): 수정 PR 에 교훈 커밋·publish --dry`

### Task 5: 러너 analyze — 분석 때 교훈 초안 받아 보관

**Files:**

- Modify: `scripts/sentry-autofix/prompts/analyze.md`, `prompts/analyze-limited.md`(제한 분석은 교훈 금지 한 줄)
- Modify: `scripts/sentry-autofix/analyze.mjs` — `runAnalysis` 호스트 검사(552-600행), 이슈 게시 후(211-240행)
- Test: `scripts/sentry-autofix/analyze.test.mjs`

**동작:**

- 프롬프트: 판정이 `fix` 이고 반복될 코드 패턴이면 `/out/lesson.json`(fix.md 6번과 같은 규칙). 그 밖엔 쓰지 않는다.
- 호스트: `verdict === 'fix'` 이고 `limited` 가 아닐 때만 읽는다. 검사는 Task 3 과 같은 순서(분석문 검사와 분리). `token-leak` 은 `Fail('token-leak:lesson')`, 그 밖 hit 는 교훈만 버리고 log. 반환에 `lesson`(정규화 JSON 또는 '').
- 이슈 게시로 `n` 이 정해진 뒤(`st.issueNumber`) `lesson` 이 있으면 `<stateDir>/lessons/<issueId>-<nonce>.json`(0600) 에 `{ issueId, shortId, nonce, issue: n, lesson, sha: lessonSha, status: 'stored', createdAt }` 원자 기록(`writeJsonAtomic` 재사용). `cfg.noWrite` 면 기록 대신 log.
- 교훈은 분석 이슈 본문·Sentry 메모·Slack 에 싣지 않는다(해결 전엔 게시하지 않음).

- [ ] **Step 1: 실패 테스트**
  - `verdict fix + 정상 lesson.json → lessons/<id>-<nonce>.json status stored, issue=n`
  - `verdict watch → lesson.json 있어도 보관 안 함`
  - `limited 분석 → 보관 안 함`
  - `교훈 원문 조각 → 분석은 analyzed 메모까지 정상, 보관 안 함`
  - `교훈 토큰 조각 → analyze-failed token-leak-lesson`
  - `--no-write → 파일 없음, 로그에 교훈`
- [ ] **Step 2:** `node --test analyze.test.mjs` → FAIL
- [ ] **Step 3:** 구현
- [ ] **Step 4:** `node --test` 전체 PASS
- [ ] **Step 5:** 커밋 `✨ feat(sentry-autofix): 분석 시 교훈 초안 보관`

### Task 6: 러너 lessons — 해결 확인·초안 게시·승인 후 교훈 PR

**Files:**

- Create: `scripts/sentry-autofix/lessons.mjs` (`lessonsRun({ cfg, deps, env, secret, org, log })`)
- Modify: `scripts/sentry-autofix/publish.mjs` — `publishRun` 의 pending 루프 뒤(421행), 같은 lock 안에서 `await lessonsRun(...)` 호출. clone·Vercel 가드·push 부분(338-357·403행)은 `cloneGuarded({ run, repoUrl, branch: cfg.baseBranch, dir, commit? })` 로 뽑아 두 경로가 공유.
- Test: `scripts/sentry-autofix/lessons.test.mjs`

**동작(파일별 `status` 상태 기계, `<stateDir>/lessons/*.json`):**

- `stored`:
  - `createdAt` 30일 경과 → `expired`.
  - `GET /organizations/<org>/issues/<id>/` 의 `status !== 'resolved'` → 그대로(다음 주기).
  - 메모에 `hasLessonOrPr` → `superseded`(자동 수정 PR 경로가 맡음).
  - 하루 상한: `<stateDir>/lessons/daily.json` `{ date: KST YYYY-MM-DD, count }` 가 3 이상이면 대기.
  - 비공개 분석 이슈 `n` 에 댓글(`gh issue comment n --repo lib.ANALYZE_REPO --body-file`): 첫 줄 `교훈 초안 ID: <nonce>` + `sha: <sha16>` + 렌더링 항목(번호 = n) + "어드민 오류 화면 「교훈 초안」에서 승인하면 PR 이 열립니다". 재시도 중복 방지: 먼저 `gh issue view n --json comments` 에서 첫 줄 일치 댓글을 찾는다.
  - `lessonDraftNote` 서명 메모 작성 → `drafted`, daily count +1.
- `drafted`:
  - `latestLessonDecision` = `skip` → `skipped`.
  - `approve` 이고 sha 가 파일 sha 와 같으면: 재검사(Task 4-3) → `cloneGuarded`(develop 최신) → `appendLesson` → 05 파일 1개·추가 줄만 확인 → 커밋 `📝 docs: 오류 교훈 추가 (<shortId>)` → push `autofix/<runId>-lesson-<shortId>`(`assertPublishRef`) → `gh pr create --base <baseBranch>` 본문 = "Sentry 해결 오류의 교훈 항목 · 분석: 비공개 기록 https://github.com/<ANALYZE_REPO>/issues/<n>" → `lessonNote` → `done`. 일시 오류는 `attempts` 증가, 6회면 `failed` + Slack `교훈 PR 실패 <shortId> <code>`. 이미 같은 head PR 이 있으면 노트만(publish.mjs:298-322 패턴).
  - `lesson-file-missing|full` → `failed`(full 은 Task 4 와 같은 Slack).
- `cfg.noWrite`/`--dry`: 댓글·메모·push·PR 대신 log, 상태 파일 갱신 없음.

- [ ] **Step 1: 실패 테스트**(publish.test 의 가짜 deps 패턴)
  - `미해결이면 아무것도 안 함`
  - `해결 + 메모 없음 → 비공개 댓글 1회·lesson-draft 서명 메모 1회·drafted`
  - `해결 + autofix:pr 있음 → superseded, 댓글 0`
  - `하루 3건 게시 뒤 4번째는 대기, 다음 날 게시`
  - `댓글 이미 있음(첫 줄 일치) → 댓글 0, 메모만`
  - `approve(sha 일치) → commit 1·push ref autofix/…-lesson-<shortId>·PR 1·lesson 메모 1·done`
  - `approve 위조/sha 불일치 → 아무것도 안 함`
  - `skip → skipped`
  - `교훈 커밋 diff 에 다른 파일이 섞이면 실패(push 없음)`
  - `30일 지난 stored → expired`
- [ ] **Step 2:** `node --test lessons.test.mjs publish.test.mjs` → FAIL
- [ ] **Step 3:** 구현
- [ ] **Step 4:** `node --test` 전체 PASS
- [ ] **Step 5:** 커밋 `✨ feat(sentry-autofix): 해결된 오류 교훈 초안 게시·승인 후 PR`

### Task 7: 어드민 — 교훈 메모 서명·파싱·조회·API

**Files:**

- Modify: `src/lib/sentry/autofix-sig.ts` (`NoteKind` 5-13행에 `'lesson-draft' | 'lesson-approve' | 'lesson'`, `lessonApproveNote(issueId, id, sha)`)
- Modify: `src/lib/sentry/api.ts` — `isAuthentic`(90-117행): kind 정규식에 `lesson-draft|lesson-approve|lesson`(앞의 둘을 먼저 — `lesson` 이 접두어로 먹지 않게 `(\s|$)` 유지), sha 자리 lesson-draft = `${f.sha}:${f.issue}`, lesson-approve/lesson = `f.sha`, id 자리 lesson = `f.pr`. `listResolvedIssues()` 추가: `is:resolved environment:production lastSeen:-30d`, `sort=date`, `limit=50`.
- Modify: `src/lib/sentry/autofix-status.ts` — `parseLessonDraft(comments): { id, sha, issue, at, decision?: 'approve' | 'skip' | 'published' } | null` (최신 draft 기준, 그 뒤 같은 id 의 approve/skip, 또는 `autofix:lesson` 존재 시 published)
- Modify: `src/lib/sentry/error-rows.ts` — `buildLessonDrafts(): Promise<LessonDraftRow[]>`: `listResolvedIssues` 중 `numComments>0` 만 메모 조회(10개씩), `decision` 없는 draft 만.
- Modify: `app/api/admin/errors/[issueId]/route.ts` — schema(24-33행)에 `{ action: 'lesson-approve', id: NONCE, sha: 16hex }`, `{ action: 'lesson-skip', id: NONCE }`. approve 는 최신 draft 의 id·sha 일치 + decision 없음일 때만(아니면 409 `승인할 교훈 초안이 바뀌었거나 없습니다`), 서명 키 없으면 503. 감사 기록은 기존과 동일.
- Test: `src/lib/sentry/__tests__/api.test.ts`, `autofix-status.test.ts`, `error-rows.test.ts`, `app/api/admin/errors/[issueId]/__tests__/route.test.ts`

- [ ] **Step 1: 실패 테스트**
  - api: 위조 `lesson-draft`·`lesson-approve`·`lesson` 은 `listComments` 에서 빠지고, 러너와 같은 키로 만든 것은 남는다(러너 `lib.mjs` 서명값을 고정 벡터로 대조 — 양쪽 규칙 일치 확인).
  - status: draft 만 → decision 없음 / draft+approve → approve / draft+`autofix:lesson` → published / 다른 id 의 approve 무시.
  - error-rows: 해결 이슈 2건 중 draft 대기 1건만 반환, 메모 조회 실패 이슈는 건너뜀.
  - route: id·sha 일치 → `addComment` 인자 `/^autofix:lesson-approve id=\d{8}-\d{6}-[0-9a-f]{8} sha=[0-9a-f]{16} by=admin sig=[0-9a-f]{32}$/` · sha 불일치 409 · 서명 키 없음 503 · skip → `autofix:lesson-skip id=…`
- [ ] **Step 2:** `npx jest src/lib/sentry app/api/admin/errors` → FAIL
- [ ] **Step 3:** 구현
- [ ] **Step 4:** PASS + `NODE_OPTIONS=--max-old-space-size=12000 npx tsc --noEmit` 오류 0
- [ ] **Step 5:** 커밋 `✨ feat(admin): 교훈 초안 메모 서명·조회·승인 API`

### Task 8: 어드민 UI — 「교훈 초안」 칸

**Files:**

- Modify: `app/admin/errors/page.tsx` (`buildLessonDrafts()` 를 `buildErrorRows` 와 병렬 호출, 실패 시 빈 목록 + 경고 문구)
- Modify: `src/components/admin/errors-table.tsx` (`UrgentPanel`(150행) 옆에 같은 카드 패턴의 `LessonPanel`, `Action` 타입(122-124행)에 `lesson-approve`·`lesson-skip`)
- 참고: 루트 `DESIGN.md`, `.claude/skills/workdeck-ui` — 기존 긴급 칸과 같은 카드·버튼 패턴이라 `ui-plan` 미리보기 대상 아님(요소 추가 수준).

```
┌ 교훈 초안 (2) ──────────────────────────────────────────┐
│ <shortId> <오류 제목>  해결됨 · 초안 HH:MM                 │
│   [비공개 이슈에서 보기 ↗] [교훈 PR 올리기] [버리기]           │
└────────────────────────────────────────────────────────┘
```

- 0건이면 칸 숨김. 「교훈 PR 올리기」 는 확인 대화상자("공개 저장소에 올라갑니다. 비공개 이슈의 초안을 확인했나요?"). 교훈 문구는 어드민에 보이지 않고 비공개 이슈 링크로만(공개 화면·로그 노출 최소화).
- 모바일 390px 줄바꿈, 터치 44px.

- [ ] **Step 1:** 구현
- [ ] **Step 2:** `npm run lint`·`npx tsc --noEmit` 오류 0
- [ ] **Step 3:** 로컬 어드민(memory `reference_local_dev_qa_login`, `ADMIN_REQUIRE_MFA=false`)에서 `buildLessonDrafts` 를 픽스처로 바꾼 상태로 칸·버튼 확인, 데스크톱+390px 캡처(커밋 안 함)
- [ ] **Step 4:** 커밋 `✨ feat(admin): 오류 화면 교훈 초안 칸`

### Task 9: 문서·배포·운영 검증

**Files:**

- Modify: `scripts/sentry-autofix/README.md` — 교훈 흐름·상태 파일(`lessons/`)·메모 종류·`publish.mjs --dry --id` 사용법

- [ ] **Step 1:** README 갱신, 커밋 `📝 docs(sentry-autofix): 교훈 흐름`
- [ ] **Step 2:** develop PR(`/code-review` + `codex:review` 세컨드) → 머지
- [ ] **Step 3: 공개 저장소에 올리지 않는 종단 dry-run**(맥미니, 운영 체크아웃 대신 임시 체크아웃 `/tmp/autofix-dry` 에 develop, 같은 env·별도 `AUTOFIX_STATE_DIR=/tmp/autofix-dry-state`):
  1. `node run.mjs --fixture <fixtures/ 의 이슈 파일>` → fixture pending 에 `lesson.md`·manifest sha 확인(Sentry 쓰기 없음).
  2. 운영 state 의 최근 ready pending 하나를 dry state 로 복사 → `node publish.mjs --dry --id <pendingId>` → 로그의 `git log --stat -2`(fix 커밋 + 05 파일만 바뀐 교훈 커밋)·05 diff 확인. push·PR·메모 없음 확인(`gh pr list --head autofix/<id>` 빈 결과).
  3. `node analyze.mjs --no-write` 로 분석 요청 1건 → 로그에 교훈 초안(또는 생략 사유).
  4. 임의 `lessons/<id>-<nonce>.json`(해결된 실제 이슈, 가짜 교훈) 을 dry state 에 두고 `publish.mjs --dry` → 「게시할 것」 로그만, 댓글·메모 없음.
- [ ] **Step 4:** 맥미니 `~/projects/kaleos/workdeck-autofix` pull(새 launchd 없음). `launchctl kickstart …sentry-autofix-publish` 1회 → `publish.log` 오류 없음.
- [ ] **Step 5:** main 릴리스(에디 확인 후, `scripts/sentry-autofix` 제외, main 기준 tsc·jest) — 05 파일·00-meta·어드민 변경이 main 으로.
- [ ] **Step 6: 운영 검증**: 다음 자동 수정 PR 1건에서 ① 미리보기 이슈 「교훈 초안」 절 ② PR 커밋 2개, 두 번째가 05 파일 추가 줄만 ③ Sentry `autofix:lesson` 메모. 사람 경로는 첫 `lesson-draft` → 어드민 칸 → 승인 → 교훈 PR 확인.
- [ ] **Step 7: 1주 모니터링**: `lessonDropped` 사유 분포·`not-allowed-path:docs/` 발생 여부(fix.md 지시 무시 징후). 교훈 버림률이 절반을 넘으면 lint 규칙·프롬프트를 조정하고 에디에게 보고.

## 순서

Task 1 → 2 → (3 · 5 병렬 가능) → 4 → 6 → 7 → 8 → 9. 7 은 2 의 서명 규칙만 있으면 3~6 과 병렬 가능(서명 벡터 테스트로 맞춤).

## 검증

- 러너: `cd scripts/sentry-autofix && node --test` 전체 PASS(새 `lessons.test.mjs` 포함).
- 어드민: `npx jest src/lib/sentry app/api/admin/errors` PASS, `NODE_OPTIONS=--max-old-space-size=12000 npx tsc --noEmit` 0, `npm run lint` 0.
- 서명 호환: Task 7 의 고정 벡터 테스트(러너 `noteSig` 로 만든 값이 어드민 `isAuthentic` 통과).
- 종단: Task 9 Step 3 dry-run(공개 저장소 push·PR·Sentry 쓰기 0).
- 변경 파일에 `test.skip`/`.only`/TODO 없음 확인.

## 위험과 롤백

| 위험                                               | 대응                                                                                                                                                                                                                                                      |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 교훈에 원문·개인정보가 섞여 공개                   | lint(따옴표·백틱·기호·URL·숫자 금지) + 원문 조각·PII·gitleaks 스캔 + 수정 경로는 미리보기 이슈에서 승인 때 검토, 사람 경로는 어드민 명시 승인. 사후 발견 시 05 파일 해당 항목 삭제 PR + 저장소가 PUBLIC 인 동안은 커밋 이력에 남으므로 에디에게 즉시 보고 |
| 모델이 05 파일을 직접 수정 → 수정 전체 거부        | fix.md 명시, 1주 모니터링(Task 9-7)                                                                                                                                                                                                                       |
| 여러 PR 이 파일 끝에 동시 추가 → develop 머지 충돌 | 하루 자동 수정 ≤3·교훈 ≤3 이라 드묾. 충돌 시 운영자가 GitHub 화면에서 두 블록 모두 남기면 됨(줄 추가끼리). 잦으면 3단계에서 머지 확인 후 재기반(rebase) 고려                                                                                              |
| 교훈 파일 비대화                                   | 300줄에서 추가 중단 + Slack, 영역별 분리는 그때 결정                                                                                                                                                                                                      |
| 교훈 lint 가 너무 엄격해 대부분 버려짐             | 버림 사유 manifest·로그에 남김 → 1주 후 조정                                                                                                                                                                                                              |

**롤백:**

- 러너: 맥미니 체크아웃을 직전 커밋으로. `lessons/` 상태 파일·`lesson-*` 메모는 구 버전이 무시(KNOWN 밖). 열린 교훈 PR 은 닫으면 끝.
- 어드민: main revert(메모 형식 추가만, 데이터 이전 없음).
- 문서: 05 파일 항목 삭제 또는 00-meta 한 줄 제거.

## 열린 질문(에디 결정)

1. **사람 경로 승인 위치** — 2단계에 오류 화면 위 「교훈 초안」 칸(해결된 최근 30일 50건 조회)을 넣을지, 사람 경로 승인 UI 는 3단계 현황 탭으로 미루고 2단계는 AI 수정 PR 경로만 낼지. 기본안: 2단계에 칸 추가(Task 8).
2. **병합 생략** — "같은 원인이면 교훈 생략, 병합은 300줄 분리 때 사람이" 로 설계를 줄여도 되는지(설계와 다른 점 1).
3. **소급** — 2단계 이전에 분석·해결된 오류의 교훈은 만들지 않음(기본). 필요하면 별도 1회 작업.

## Codex 비판 검토 반영

(검토 후 기입: 지적 N건 — 반영 M, 보류 K)
