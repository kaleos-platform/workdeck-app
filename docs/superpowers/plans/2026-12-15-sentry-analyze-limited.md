# Sentry 분석 실패 원인 해결 + 정보 부족 이슈 분석 + 수정 요청 진행 표시

작성 2026-12-15. 브랜치 `feat/sentry-analyze-limited`(origin/develop `fc0aaac6` 기준).

## 배경 (조사 결과)

- 어드민 [분석 요청]·[수정 요청]과 Slack 버튼은 모두 정상이다. 운영 로그에서 `POST /api/admin/errors/*` 는 200이었고 Sentry 메모도 남았다. 분석 러너(launchd 10분)는 3분 안에 요청을 가져갔다.
- 그런데 11-27 이후 분석 요청 7건이 **전부** `analyze-failed insufficient-message-only|library-only` 로 끝났다. `analyze.mjs runAnalysis` 가 `lib.classifyEvent().usable`(예외 타입 + 저장소 in-app 프레임)이 아니면 Codex 를 돌리지 않기 때문이다.
- [수정 요청]은 메모만 남는다. 처리는 매일 04:30 배치(`ai.workdeck.sentry-autofix`)뿐이다. 화면에는 「요청됨」만 보이고, 언제 처리되는지와 처리 이력이 나오지 않는다.

### 근본 원인

1. **메시지 전용(message-only):** 서버의 `captureConsoleIntegration` 이벤트는 `captureMessage` 경로다. 설치된 `@sentry/core` 10.39 는 `attachStacktrace` 기본값이 false라 호출 위치 스택이 붙지 않는다(`node_modules/@sentry/core/build/esm/utils/eventbuilder.js` `eventFromMessage`). 그래서 `console.error('[라벨] 실패', err.message)` 같은 호출은 위치 정보가 전혀 없다.
2. **라이브러리 전용(library-only):** 예외는 있지만 프레임이 전부 `node_modules`/런타임이다(예: APP-24 Supabase `Cannot create property 'user' on string`, APP-1S Playwright Timeout). 스택만으로는 저장소 위치를 알 수 없다. 대신 route·culprit·라이브러리 함수명·제목으로 저장소를 검색하면 추정할 수 있다.
3. **성능 이슈(N+1 API Call 등):** 예외가 없다. 제목·culprit(route)만 있다.

## 목표

- A. 앞으로 생기는 console 오류 이벤트에 호출 위치 스택을 남긴다(원인 1 해결).
- B. 스택이 없는 이슈도 **분석**은 한다. 근거가 약하다는 표시를 하고, Codex 가 저장소를 직접 검색한다. 자동 **수정**(run.mjs)의 기준은 바꾸지 않는다.
- C. 어드민에서 [수정 요청]의 진행 상태를 알 수 있게 한다. 다음 처리 예정 시각과 처리 이력을 보여 준다. 분석 실패 사유도 보여 준다.

## 변경

### A. 호출 위치 스택 (앱)

- `sentry.server.config.ts`, `sentry.edge.config.ts`: `attachStacktrace: true`.
- `src/lib/sentry/scrub.ts` `scrubEvent`: 이제 console 이벤트에도 합성 예외(`mechanism.synthetic`)가 생긴다. 그러면 `hasException` 이 참이 되어 "첫 인자(라벨)만 남기기"를 건너뛴다. 이 경우 `exception.values[].value` 에 **모든 인자를 이어붙인 문자열**(detail JSON·이메일 등)이 실린다. 그래서 다음처럼 바꾼다.
  - `logger === 'console'` 이고 예외가 모두 synthetic 이면 라벨만 남긴다(기존 분기와 같음). 이때 `event.message`·`logentry` 와 synthetic 예외의 `value` 를 둘 다 라벨로 바꾼다.
  - 진짜 Error 인자가 있는 경우(captureException 경로)는 지금 동작을 유지한다.
  - 테스트: `src/lib/sentry/__tests__/scrub.test.ts` 에 synthetic 예외가 붙은 console 이벤트 케이스를 추가한다. value 에 뒤 인자가 남지 않는지, 스택 frames 는 남는지 본다.
- 클라이언트(`src/instrumentation-client.ts`)는 바꾸지 않는다. 클라이언트에는 captureConsole 이 없다. 바꾸면 브라우저 메시지 이벤트 그룹만 바뀐다.
- 워커(`worker/src/sentry.ts`)도 같은 문제가 있다. 하지만 배포 경로가 따로다(workdeck-runner 체크아웃 + kickstart). 이번에는 **하지 않는다**. 앱에서 효과를 확인한 뒤 하나 더 한다.
- 영향: 메시지 이벤트에 스택이 붙어 Sentry 그룹 기준이 바뀐다. 기존 메시지 전용 이슈와 별개로 새 이슈가 생길 수 있다. 한 번 정리가 필요하다(정상). 서버에는 release health 세션이 없으므로 영향이 없다.

### B. 정보 부족 이슈 분석 (러너, `scripts/sentry-autofix/`)

- `lib.mjs`:
  - `classifyEvent` 가 synthetic 예외(type 없음, `mechanism.synthetic`)의 in-app 프레임도 usable 로 본다. A 이후 이벤트가 바로 정상 분석 경로를 타게 하려는 것이다. run.mjs 선정 기준도 같은 함수를 쓴다. 따라서 자동 수정도 이 이벤트를 다룰 수 있게 된다. 금지 경로 검사와 검증 단계는 그대로다.
  - `extractLimitedFacts(issue, event)` 를 추가한다. 내용은 `extractFacts` 결과에 다음을 더한 것이다.
    - `culprit`(safeRoute 또는 safeName 통과분만)
    - 라이브러리 프레임 상위 8개의 `패키지명/파일 basename:함수명`(safeName 통과분만, 절대 경로 제거)
    - `count`·`userCount`·`firstSeen`·`lastSeen`
    - `classifyEvent` 의 label
    - 메시지 원문은 이미 scrubText 를 거친 `title`·`message` 만 넣는다.
  - `buildLimitedContext(facts)`: 같은 FENCE_NOTE 와 코드펜스를 쓰고, 맨 앞에 `근거 수준: 제한(스택 없음, 사유=<code>)` 을 적는다.
- `prompts/analyze-limited.md`(새 파일): `analyze.md` 와 출력 양식·보안 전제가 같다. 차이는 "스택 대신 route·culprit·라벨·라이브러리 함수명으로 `/work/repo` 를 검색(rg/grep)해 후보 위치를 찾는다"는 점이다. 그리고 다음을 지킨다.
  - 확신도는 최대 `mid` 다. 위치를 코드로 특정하지 못하면 `low` 다.
  - 후보 위치를 못 찾으면 판정은 `watch` 다.
  - `auto` 는 항상 `no` 다(호스트에서도 강제).
- `analyze.mjs runAnalysis`: `!cls.usable` 이면 바로 실패시키지 않고 limited 모드로 돈다. 실패는 다음 둘뿐이다.
  - 제목과 culprit 이 모두 비어 근거가 전혀 없으면 `insufficient-no-context`.
  - 호스트 검사(checkText, 토큰 누출, 원문 조각)를 통과하지 못하면 기존 실패 코드.
  - limited 결과는 호스트가 `conf` 를 최대 mid 로, `auto=no` 로 강제한다.
  - ax-project 이슈 본문 첫 줄에 `근거 수준: 제한(<사유>)` 을 붙인다.
- 테스트: `lib.test.mjs` 에 classify(synthetic)·extractLimitedFacts 정리(절대 경로·PII 패턴 제거)를 추가한다. `analyze.test.mjs` 에는 limited 경로를 추가한다(대역 deps). 확인할 것은 세 가지다: message-only 이벤트로 analyzed 가 나오는지, conf high → mid 로 강제되는지, 근거 없음이면 `insufficient-no-context` 인지.

### C. 진행 표시 (어드민)

- `src/components/admin/errors-table.tsx`:
  - 「수정 요청됨」 배지 옆(또는 아래)에 `다음 처리 04:30 · 약 N시간 뒤` 를 보인다. 처리 시각은 상수 `AUTOFIX_RUN_KST = '04:30'` 으로, 러너 plist 와 맞춘다. 상세 시트에도 같은 줄을 보인다.
  - 상세 시트에 **처리 이력** 섹션을 둔다. 이 이슈의 autofix 메모를 시간순으로 보여 준다(요청 → 처리 중 → 결과, 분석 요청 → 분석 중 → 완료/실패). 사람 말로 옮긴 라벨은 KIND_LABELS 를 쓰고, 실패 사유는 사유 문구를 쓴다. 데이터는 `buildErrorRows` 가 이미 가져오는 메모를 `parseNotes` 로 목록화해 `ErrorRow.history` 로 넘긴다(Sentry 호출 추가 없음).
  - 「분석 실패」 단계는 사유(`insufficient-*` 문구)와 「다시 요청」을 보여 준다. B 이후 대부분은 limited 로 성공한다.
  - `unfixable` 단계의 [분석 요청] 숨김 주석(분석도 실패하므로)을 B에 맞춰 바꾼다. 다시 `[분석 요청, 수정 요청, 제외]` 로 둔다.
- 와이어프레임: 기존 화면에 문구와 섹션 하나를 더하는 수준이다. UX 흐름은 바뀌지 않으므로 ui-plan 은 생략한다. DESIGN.md 의 상태 색과 간격을 따른다.

## 하지 않는 것

- [수정 요청]을 즉시(10분 주기) 처리하는 것. run.mjs 는 무거운 배치다(clone·설치·검증·리뷰 2회). 지금은 표시만 한다. 필요하면 별도 계획으로 한다.
- 워커 attachStacktrace(위 A 참고, 다음 단계).
- 분석 결과의 자동 수정 연결 변경.

## 단계

1. A 앱 변경 + scrub 테스트 → `npm run lint`·관련 jest·`npx tsc --noEmit`.
2. B 러너 변경 + `node --test scripts/sentry-autofix/*.test.mjs`(integration 은 대역).
3. C UI 변경 + 컴포넌트 테스트(`src/components/admin/__tests__/errors-table*.test.tsx` 있으면 확장).
4. 로컬 어드민 확인(memory 의 로컬 어드민 QA 방법): requested 표시와 이력 섹션.
5. develop PR → CI → 머지. 운영 러너 체크아웃 `~/projects/kaleos/workdeck-autofix` 에서 git pull 한다(러너 변경은 이 단계로 운영 반영). 프롬프트가 늘었으니 analyze 이미지 재빌드가 필요한지 README 를 확인한다.
6. main 릴리스(앱 A·C)는 에디 확인 후 한다.
7. 운영 검증:
   - APP-G 또는 APP-24 에 [분석 요청] → 10분 안에 `analyzed` + ax-project 이슈(근거 수준: 제한)가 생기는지 본다.
   - 배포 뒤 새 console 오류 이벤트에 stacktrace frames 가 있는지 Sentry API 로 본다. value 에 라벨 외 인자가 없는지도 본다.
   - 어드민에서 APP-24 의 처리 이력과 「다음 처리 04:30」을 본다.

## 검증 빈틈과 위험

- PII: A의 synthetic value 정리가 핵심 위험이다. 테스트로 막고, 배포 직후 실제 이벤트 1건을 API 로 확인한다. 문제가 생기면 즉시 롤백한다.
- limited 분석은 오판할 수 있다. 확신도 상한, auto=no, 「근거 수준: 제한」 표시로 사람이 걸러 보게 한다.
- 그룹 변경으로 새 이슈가 몰릴 수 있다. 배포 후 하루 동안 새 이슈 수를 본다.

## 롤백

- A: `attachStacktrace` 줄 제거 → main 재배포.
- B: 운영 러너 체크아웃을 이전 커밋(`eb14082a`)으로 되돌린다. limited 상태 파일은 무해하다.
- C: UI만이므로 revert.

## Codex 리뷰 반영 (2026-12-15, 지적 4건 — 반영 4)

위 본문보다 이 절이 우선한다.

1. **[high] synthetic 분류가 자동 수정 위치 검증을 우회 → 반영.**
   - `classifyEvent`/`hasUsableException` 은 바꾸지 않는다. synthetic 예외는 type 이 없어서 지금처럼 run.mjs 에서 message-only로 남고, 기존 라벨 locator·금지 경로·선정 상한을 그대로 거친다.
   - 분석 전용 `classifyForAnalysis(issue, event)` 를 새로 둔다. synthetic 예외의 in-app 프레임이 있으면 `{ mode: 'full' }`, 아니면 `{ mode: 'limited', reason }` 이다. analyze.mjs 만 이 함수를 쓴다.
   - 회귀 테스트: synthetic 프레임 이벤트가 `classifyEvent` 에서 계속 `usable:false` + label 경로인지 확인한다.
2. **[high] PII 경계 → 반영.** Codex 에 가는 입력은 허용 목록으로만 만든다.
   - 프레임: 경로를 저장소 상대 경로로 정규화한다(`app:///`, `/var/task/`, `webpack://` 등 접두어 제거). `src/`·`app/`·`scripts/`·`worker/` 로 시작하고 `^[\w@./()[\]-]+$` 인 것만 남긴다. 나머지는 버린다.
   - 라이브러리 프레임: npm 패키지명(`node_modules/<@scope/name>`)과 함수명(`^[A-Za-z_$][\w$.]{0,60}$`)만 남긴다. 파일 경로는 버린다.
   - culprit/route: `safeRoute` 통과분만. 실패하면 생략한다.
   - 제목·메시지(limited 모드):
     - 첫 따옴표·`{`·`=`·`<` 앞까지만 자른다.
     - `scrubText` 결과가 원본과 같아야 한다(바뀌면 생략).
     - `@` 나 4자리 이상 숫자가 있으면 생략한다.
     - 최대 120자.
   - 테스트: 이메일·토큰·JSON·절대 경로·숫자 ID 를 넣은 fixture 에서 만든 `context.md` 에 그 문자열이 하나도 없는지 단언한다.
   - Sentry 쪽 synthetic 스택 프레임(파일·함수·소스 줄)은 코드에서 나온 값이고 사용자 데이터가 아니다. `vars` 는 이미 지운다. 그 외 보장은 scrub 테스트로 한다. 메시지 value 는 라벨만 남긴다.
3. **[high] 그룹 분리 시 기존 요청·제외 이력 단절 → 반영.**
   - 배포 전 로컬 검증: Sentry dev DSN 없이 `scrubEvent` 단위 테스트와 SDK 실제 이벤트 형태를 맞춘다. 설치된 `eventbuilder.js` 대로 `exception.values[0] = {value, stacktrace}`, `mechanism.synthetic` 인 fixture 를 쓴다.
   - 운영 절차(배포 뒤 24시간):
     - 새로 생긴 console 이슈와 기존 메시지 전용 이슈를 라벨로 짝짓는다.
     - 기존 이슈에 skip 이 있으면 새 이슈에도 [제외]를 누른다.
     - 기존 이슈는 resolved 로 닫는다.
     - 대상은 지금 미해결 console 라벨 이슈다(배포 직전 목록을 `/tmp` 에 저장).
   - 중단 기준: 배포 후 24시간 안에 새 console 이슈가 15개를 넘거나, value 에 라벨 외 인자가 보이면 A를 롤백한다.
   - 이 기간에 자동 선정되는 새 그룹은 기존 경로(라벨 locator)를 타므로 범위는 넓어지지 않는다(1번).
4. **[medium] 04:30 표시 근거 → 반영.**
   - 문구를 「정기 처리 매일 04:30 시작 · 요청 건 우선, 한 번에 최대 3건」으로 쓴다. 개별 약속처럼 쓰지 않는다. 요청이 24시간 넘게 「요청됨」이면 「지연 — 러너 상태 확인 필요」로 보인다.
   - 실제 버그를 확인했다. `judgeIssue`(lib.mjs)는 최신 메모만 본다. 그래서 수정 요청 뒤에 분석 요청 메모가 생기면 수정 요청이 처리되지 않는다(latest = analyze-*).
     - 수정: `judgeIssue`·`pickCandidates` 의 수정 판단은 `analyze-*`·`analysis` 메모를 빼고 본다. 어드민 `autofix-status.ts` 의 단계 계산도 수정 요청 대기와 분석 상태를 따로 본다(ErrorRow 에 `fixPending` 추가).
     - 테스트: request → analyze-request → analyze-failed 순서에서 eligible·priority 0 인지 본다.
