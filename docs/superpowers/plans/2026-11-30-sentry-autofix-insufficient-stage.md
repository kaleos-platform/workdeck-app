# Sentry 자동 수정 — 「자동 수정 불가」 단계와 재시도 억제

작성 2026-11-30 · 브랜치 `fix/sentry-autofix-insufficient-stage` (develop 대상)

## 목표

- 어드민 `/admin/errors` 에서 러너가 정보 부족으로 손대지 못한 이슈가 「수정 예정」에 머무는 문제를 없앤다.
- 러너는 정보 부족으로 끝난 이슈를 새 이벤트가 없으면 다시 시도하지 않는다.

## 원인

- `deriveStage()` 는 상태 메모가 없고 triage act=fix 이면 「수정 예정」을 보여 준다.
- 러너 `run.mjs` 의 `putOutcomeNote` 는 ready 와 「기록이 남은 실패」만 메모로 쓴다. insufficient 는 메모를 남기지 않는다.
- 그 결과 APP-1C 는 11-25~11-29 매일 `insufficient-message-only` 였고, 1P·1E 도 같은 방식으로 되풀이됐다.

## 결정 (관리 세션 11-30 승인)

- **메모 형식:** 새 kind 를 만들지 않고 기존 `autofix:failed <코드>` 를 다시 쓴다. 이렇게 하면 러너만 먼저 반영돼도 운영 어드민이 「수정 예정」 대신 「실패」로 바로 바뀐다. main 릴리스 뒤에는 「자동 수정 불가」로 보인다.
- **선택지 A안:** 새 단계에서 [분석 요청]은 보여 주지 않는다.
  - 이유: `analyze.mjs` 의 `runAnalysis` 가 `!cls.usable` 이면 곧바로 실패한다. 그래서 이 단계의 이슈는 분석해도 항상 `analyze-failed` 로 끝난다.
  - 단계 표시는 「확인 필요」와 같은 주의 색(amber)으로 강조한다.
  - 버튼은 [수정 요청]·[제외] 두 개다. [수정 요청]을 누르면 재시도 억제를 무시하고 다시 시도한다. 이것은 지금 동작 그대로다(request 메모가 최신이면 우선 선정).
- **B안 보류:** analyze 가 message-only·라벨 이슈도 받도록 넓히는 일은 입력과 보안 범위가 바뀐다. 그래서 이번 범위에서 뺀다.
- **서명:** 이 메모로 실행되는 동작이 없으므로 서명하지 않는다. 기존 `failed` 와 같은 수준이다.

## 기록 대상 코드 (허용 목록 `UNFIXABLE`)

| 코드                                 | 고정 문구                                                                       |
| ------------------------------------ | ------------------------------------------------------------------------------- |
| `insufficient-message-only`          | 스택 없음 — 호출부가 err 객체를 넘겨야 함                                       |
| `insufficient-library-only`          | 라이브러리 내부 스택만 있음 — 앱 코드에서 감싸 다시 던지거나 호출부를 남겨야 함 |
| `insufficient-runtime-frames`        | 앱 프레임이 런타임·빌드 파일뿐 — 원본 위치를 알 수 없음                         |
| `insufficient-minified-no-sourcemap` | 소스맵 없는 압축 코드 — 소스맵 업로드 확인 필요                                 |
| `insufficient-no-locator`            | 로그 라벨 위치를 찾지 못함                                                      |
| `insufficient-ambiguous-label`       | 같은 로그 라벨이 여러 곳에 있음                                                 |
| `blocked-label-path`                 | 로그 위치가 자동 수정 금지 경로(워커 등) — 사람이 직접 수정                     |

- 기록하지 않는 코드도 있다. `insufficient-label-cap`(run 상한)과 `insufficient-locator-error`(grep 오류)는 일시 사유라 다음 실행에서 그대로 다시 시도한다.
- 문구는 어드민 코드에 고정 문자열로 둔다. 메모에는 코드만 쓰고, AI 가 만든 문장은 넣지 않는다.

## 위치 힌트 (있을 때만)

- `judgeLabelHits` 는 실행 코드 라벨이 딱 1곳에만 걸렸는데 그곳이 금지·비허용 경로일 때 `blocked-label-path` 를 낸다. 이 경우에는 `hint: {path, line}` 도 함께 돌려준다.
- 메모 형식은 `autofix:failed blocked-label-path loc=worker/src/foo.ts:12` 이다.
- `loc` 은 엄격한 정규식 `^[A-Za-z0-9_][\w./-]{0,150}:\d{1,6}$` 를 통과해야 하고 `..` 가 들어 있으면 안 된다. 어긋나면 `loc` 없이 쓴다.
- 이 저장소는 PUBLIC 이고 경로는 저장소 안 코드 위치라 공개해도 되는 정보다.
- 어드민 파서는 `failed` 의 reason 을 첫 토큰으로 바꾸고, 같은 정규식으로 `loc` 을 읽는다. 기존 `failed boom` 형식은 계속 읽힌다.
- `ambiguous-label`(여러 곳)·`no-locator`(0곳)에는 힌트가 없다.

## 재시도 억제 (러너)

- 최신 메모가 `failed` 이고 사유가 UNFIXABLE 이면 `judgeIssue` 는 선정 가능으로 본다. 새 이벤트 여부는 `pickCandidates` 의 `unfixableSeen` 이 거른다. 사유가 그 밖인 failed 는 지금처럼 영구 제외다.
- `stateDir/unfixable.json` 에 `{ [shortId]: 그때 이슈 목록의 lastSeen }` 을 저장하고, `issue.lastSeen > 저장값` 일 때만 다시 시도한다. 게이트가 Sentry 시계만 쓰므로 호스트 시계 차이 영향이 없다(리뷰 1번).
- 최신 메모가 운영자 `request` 이면 게이트를 무시한다.
- `--no-write`·픽스처 실행은 상태를 남기지 않는다. 그래야 다음 정식 실행이 메모를 쓴다.
- 결과 메모는 쓰기 직전에 댓글을 다시 읽고, 다음 경우에는 쓰지 않는다.
  - 선정 뒤 새 autofix 메모가 생긴 경우
  - 직전 메모와 사유·위치가 같은 경우
- 사유가 일시적인 insufficient 이면 상태를 그대로 둔다. 다른 결과가 나오면 상태를 지운다.

## blocked 범위

- `status: 'blocked'` 경로는 모두 수정안 이후 단계다. 대상은 patch-unsafe, verify-failed, review-blocking, finalize 이다.
- 이 경로들은 pending 기록이나 RECORD_REASONS 로 이미 `failed` 메모를 남긴다. 그래서 이번 요구에서 말하는 blocked 는 사실상 `blocked-label-path`(status insufficient) 하나다.
- 기존 수정 실패 `failed` 메모는 그대로 영구 제외이고, 어드민에도 「실패」로 남는다.
- quarantined(token-leak)는 의도적으로 메모를 쓰지 않는다. 이 동작은 바꾸지 않는다.

## 변경 파일

1. `scripts/sentry-autofix/lib.mjs`
   - `UNFIXABLE` 집합을 추가한다.
   - `unfixableNote(code, hint)` 를 추가한다.
   - `parseNotes` 가 failed 의 reason·loc 을 분리하도록 바꾼다.
   - `judgeIssue` 에 lastSeen 억제를 넣는다.
   - `pickCandidates` 에 `lastTry` 인자를 추가한다.
   - `judgeLabelHits` 가 hint 를 돌려주게 한다.
2. `scripts/sentry-autofix/run.mjs`
   - `processIssue` 가 hint 를 결과에 싣게 한다.
   - `putOutcomeNote` 의 insufficient 분기를 추가한다. 직전 메모와 같으면 생략한다.
   - `unfixable.json` 을 읽고 쓴다.
3. `src/lib/sentry/autofix-status.ts`
   - Stage `unfixable` 「자동 수정 불가」를 추가한다.
   - `UNFIXABLE_REASONS` 고정 문구를 추가한다.
   - `failed` 의 reason 은 첫 토큰으로 읽고 `loc` 을 파싱한다.
   - `deriveStage` 는 `failed` 이면서 reason ∈ UNFIXABLE 일 때 `unfixable` 을 돌려준다.
4. `src/components/admin/errors-table.tsx`
   - 단계 배지를 amber 로 하고, 아래에 짧은 사유를 보여 준다.
   - Sheet 에는 문구 전체와 위치를 보여 준다.
   - `actionsFor('unfixable')` 은 [수정 요청, 제외] 를 돌려준다.
5. 테스트: `lib.test.mjs`, `src/lib/sentry/__tests__/autofix-status.test.ts`, errors-table 관련 jest(있으면).

## 검증

- `node --test scripts/sentry-autofix/*.test.mjs`
- `npx jest src/lib/sentry src/components/admin`
- `npx tsc --noEmit`
- `npm run lint`
- 새 테스트로 다음을 확인한다.
  - message-only 결과에 메모를 쓴다. 같은 메모가 이미 있으면 쓰지 않는다.
  - label-cap·locator-error 는 메모를 쓰지 않는다.
  - lastSeen ≤ gateAt 이면 선정하지 않고, lastSeen > gateAt 이면 선정한다.
  - request 가 나중에 오면 선정한다.
  - RECORD_REASONS 로 남은 failed 는 계속 제외한다.
  - loc 정규식이 `..`·공백·셸 문자를 거부한다.
  - 어드민 stage 를 바르게 고른다. 옛 `failed boom` 은 「실패」로 둔다.

## 운영 반영과 기존 이슈 확인 (요구 3)

1. develop PR 이 CI 를 통과하면 머지한다.
2. 관리 세션 승인 뒤 운영 체크아웃 `~/projects/kaleos/workdeck-autofix` 에서 `git pull` 한다. 이미지(docker/proxy·codex)는 바뀌지 않으므로 다시 빌드하지 않아도 된다(호스트 스크립트만 변경).
3. 쓰기 없이 확인한다: `node scripts/sentry-autofix/run.mjs --issue WORKDECK-APP-1C --no-write`. 로그에 `[no-write] <id>: autofix:failed insufficient-message-only` 한 줄이 나오면 된다. message-only 는 컨테이너를 띄우기 전에 끝난다.
4. 다음 04:30 실행 뒤 다음을 확인한다.
   - selection.json
   - Sentry 1C·1P·1E 댓글에 `autofix:failed insufficient-*` 가 생겼는지
   - 이 시점 운영 어드민은 「실패」로 보임
5. main 릴리스는 관리 세션이 확인한 뒤에 한다. 릴리스하면 어드민에 「자동 수정 불가 · 사유」가 보인다.
6. 그다음 날에는 새 이벤트가 없는 이슈가 selection.json 에서 빠졌는지 확인한다.

## 롤백

- 러너는 운영 체크아웃을 이전 커밋으로 되돌린다.
- 남은 `failed insufficient-*` 메모는 옛 러너 기준으로 영구 제외가 되므로, 필요하면 어드민에서 [수정 요청]으로 풀 수 있다.
- 어드민은 main revert 한다.

## 남는 것

- digest(07:30)에 「자동 수정 불가」를 넣을지는 12-01 검토 때 정한다. 지금은 넣지 않는다.
- B안(analyze 확장)은 보류한다.

## Codex adversarial-review (11-30) — 지적 5건, 반영 5

1. **[high] 시도 시각 게이트의 이벤트 유실·시계 차이** → 반영. 게이트를 시도 시각이 아니라 **이슈 목록에서 읽은 `lastSeen` 값(Sentry 시계)** 으로 바꾼다. `unfixable.json` 에 `{ [shortId]: lastSeen ISO }` 를 저장한다. 다음 실행에서 `Date.parse(issue.lastSeen) > Date.parse(저장값)` 일 때만 다시 시도한다. 조회 뒤 도착한 이벤트는 lastSeen 을 키우므로 놓치지 않는다. note.at 은 게이트에 쓰지 않는다(메모는 어드민 표시용). 로컬 값이 없으면 다시 시도한다(상태 파일을 지운 뒤 1회).
2. **[high] 결과 메모가 처리 중 들어온 운영자 요청을 덮음** → 반영. unfixable 메모를 쓰기 직전에 댓글을 다시 읽는다. 선정 때 본 최신 autofix 메모보다 새로운 autofix 메모가 있으면 쓰지 않는다. 게이트는 최신 메모가 `request` 이면 적용하지 않으므로, 요청이 결과보다 늦게 와도 다음 실행에서 다시 시도한다.
3. **[medium] API·Slack 은 분석 요청을 계속 받음** → 의도로 유지. 새 이벤트에 스택이 생겼으면 분석이 성공할 수 있으므로 서버는 막지 않는다. 어드민 단계 버튼에서만 숨긴다.
4. **[medium] 롤백 뒤 영구 제외** → 반영. 옛 러너는 `failed` 를 영구 제외로 읽는다. 그래서 롤백 절차에 「`unfixable.json` 키 = 메모를 받은 이슈 목록 → 어드민 [수정 요청]으로 풀기」를 적는다.
5. **[medium] 위치 힌트가 여러 차단 경로 중 하나일 수 있음** → 반영. 필터를 거친 전체 hit 가 정확히 1곳일 때만 hint 를 둔다. 차단 경로가 여러 곳인 경우의 테스트도 추가한다.
