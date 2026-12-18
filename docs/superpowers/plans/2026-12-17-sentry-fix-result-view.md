# Sentry 분석 실패 대응 + 수정 결과 확인

작성 2026-12-17. 브랜치 `feat/sentry-fix-result-view`(origin/develop 기준). 이전 작업: #1923·#1928.

## 배경 (조사 결과)

- 12-16 에디가 APP-1S·APP-1X 에 [다시 요청]을 눌렀다. 두 건 모두 `analyze-failed source-fragment-analysis-md` 로 끝났다(`~/.local/state/workdeck-autofix/analyze/*`, analyze.log 「분석 검사 실패: source-fragment:analysis.md」).
- 원인은 #1923 의 제한 분석이다.
  - 프롬프트가 「제목 단어로 저장소를 검색하라」고 해서, 모델이 오류 제목 문구(예: "operation was aborted due to timeout")를 분석문에 인용했다.
  - 호스트의 원문 조각 검사(`run.mjs scanTexts` → `lib.findFragments`)는 원문 메시지의 8자 조각이 저장소 코드나 허용 목록에 없으면 막는다.
  - 제한 분석에서는 이미 허용 목록으로 정리해 모델에 준 제목·메시지가 이 허용 목록에 없었다.
- 어드민의 실패 사유 문구는 `insufficient-no-context` 하나뿐이다. 그래서 다른 코드는 사유가 「알 수 없음」으로 보인다. 같은 사유로 반복 실패해도 [다시 요청]만 계속 보인다.
- 수정 요청 결과(`autofix:ready`)는 어드민에 파일 수·줄 수·검증·리뷰 배지만 보인다. 분석문과 변경 내용(patch.diff)은 맥미니 `~/.local/state/workdeck-autofix/pending/<id>/` 에만 있다. 비공개 이슈는 승인 뒤 publish 때 처음 만들어진다(`publish.mjs createPr`). 그래서 운영자는 내용을 보지 못한 채 [PR 올리기]를 승인해야 한다.

## 변경

### ① 제한 분석의 원문 조각 검사 (러너)

- `run.mjs scanTexts` 에 선택 인자 `allowedExtra: string[]` 를 추가하고 `known` 에 포함한다.
- `analyze.mjs` 는 limited 모드에서만 `allowedExtra` 로 다음을 넘긴다: `facts.title`, `facts.message`, `facts.culprit`, `facts.label`, `facts.libFrames`. 이 값들은 이미 `extractLimitedFacts` 의 허용 목록 정리를 거쳐 모델에 전달된 값이다.
  - full 모드는 바꾸지 않는다. full 모드의 title 은 패턴 scrub 만 거친 값이라 허용하지 않는다.
- 결과: 정리된 문구를 인용하면 통과한다. 정리 과정에서 잘린 부분(따옴표 뒤 값·토큰·숫자 ID)을 인용하면 계속 막힌다.
- 프롬프트 `analyze-limited.md` 에 한 줄 추가: "오류는 컨텍스트의 title 문구까지만 지칭하고, 그 밖의 원문은 추측해 쓰지 않는다."
- 테스트: (a) limited 분석문이 정리된 title 조각을 인용 → 통과. (b) 잘린 뒤쪽 원문(예: lock 이름·숫자 ID)을 인용 → `source-fragment` 실패 유지. (c) full 모드 → 동작 불변.

### ② 실패 사유 표시와 반복 실패 처리 (어드민 + 러너 문구)

- `src/lib/sentry/autofix-status.ts` 에 분석 실패 코드를 세 그룹으로 나누고 사람 말 문구를 붙인다(코드는 `analyzeFailCode` 정규화 후 값).
  - **정보 부족** `insufficient-*`
    - 문구 예: 「오류에 코드 위치·경로·제목 정보가 거의 없어 분석할 근거가 없습니다. 다시 요청해도 결과가 같습니다.」
    - 동작: [다시 요청]을 숨긴다. 「직접 확인 필요」를 표시하고 [제외]만 둔다.
  - **안전 검사 차단** `source-fragment-*` · `token-leak-*` · `pii-*` · `gitleaks-*` · `analysis-*` · `verdict-invalid` · `env-file-in-export`
    - 문구 예: 「분석 결과에 오류 원문이나 민감해 보이는 값이 들어 있어 게시하지 않았습니다. AI 결과는 매번 달라서 다시 요청하면 통과할 수 있습니다.」
    - 동작: 연속 1회까지만 [다시 요청]을 보인다. 직전 분석 시도 2회가 연속으로 이 그룹 실패이면 「반복 실패 — 직접 확인 필요」로 바꾸고 [다시 요청]을 숨긴다. 운영자가 어떻게든 다시 요청하면 러너는 받는다(러너 정책은 바꾸지 않음).
  - **일시 오류** 나머지(`analyze-timeout`, `analyze-exec-failed`, `proxy-start-failed`, `sentry-*`, `source-prepare-failed`, `disk-low`, `note-write-failed`, `analyze-error` 등)
    - 문구 예: 「분석 실행 중 일시적인 오류가 났습니다. 다시 요청하면 됩니다.」
    - 동작: [다시 요청]을 유지한다.
- 연속 실패 횟수는 `history` 에서 계산한다. 마지막 분석 성공(analyzed) 이후의 analyze-failed 를 센다. 수정 흐름 메모는 무시한다.
- 상세 시트의 「분석 실패」 섹션에 그룹 문구, 코드 원문(작은 글씨), 「직접 확인 필요」 안내(어디를 보면 되는지: Sentry 이슈 링크)를 넣는다.
- 테스트: 그룹 분류, 반복 실패 판정(안전 2연속 → 숨김, 정보 부족 1회 → 숨김, 일시 2연속 → 유지), 문구 렌더링.

### ③ 수정안이 만들어지면 비공개 이슈로 내용 공개 (러너 + 어드민)

- `findOrCreateAnalysisIssue` 를 `analyze.mjs` 에서 `lib.mjs` 로 옮긴다. `run` 을 인자로 받는 순수 함수라 의존이 없다. analyze·publish·run 이 모두 lib 의 것을 쓴다.
- `run.mjs` 의 ready 메모 쓰기 직전에, 다음 내용으로 ax-project 비공개 이슈를 찾거나 만든다.
  - header `수정안 ID: <id>`(publish 와 같은 header 라 publish 가 같은 이슈를 재사용, 중복 없음)
  - 제목 `[Sentry 수정안] <shortId>`
  - 본문 `buildFixPreviewIssueBody({ id, shortId, verify, review, files, lines, analysis, diff })`:
    - `## 요약`: 검증 통과/실패, 리뷰 승인/차단, 파일·줄 수
    - `## 분석`: 모델 작성 신뢰 불가 표시 + fence
    - `## 변경 내용(diff)`: fence(diff)
    - 크기 상한은 GitHub 이슈 본문 한도보다 작은 60000자다. diff 가 넘치면 「이하 생략(맥미니 pending/<id>/patch.diff)」으로 자른다.
  - 게시 전 검사: 분석문과 diff 에 `scanTexts`(토큰 조각·원문 조각·gitleaks)를 다시 돌린다. ready 를 만들 때 이미 같은 검사를 했지만, 공개 범위가 비공개 이슈로 넓어지므로 한 번 더 한다. 걸리면 이슈를 만들지 않고 ready 메모만 쓴다(게시 실패 경고를 Slack 요약에 남긴다).
  - 이슈 생성 실패(gh 오류)는 치명이 아니다. ready 메모는 그대로 쓰고, 이슈 번호 없이 진행한다.
- ready 메모에 선택 필드 `issue=<n>` 을 추가한다: `autofix:ready id=… sha=… files=… lines=… verify=… review=… issue=<n> sig=…`.
  - 서명 대상(`noteSig('ready', issueId, id, sha)`)은 바꾸지 않는다. issue 는 링크 표시용이고, 비공개 저장소 번호라 위조해도 노출이 없다.
  - 러너 `parseNotes` 와 어드민 `autofix-status.ts` 의 ready 정규식을 `( issue=\d{1,7})?` 를 허용하도록 고친다. 옛 메모(issue 없음)도 계속 유효하다.
  - 러너 쪽 ready 파싱·서명 검증(publish.mjs `approve` 처리)이 새 형식에서도 통과하는지 테스트한다.
- `publish.mjs createPr`: 같은 header 로 찾으므로 바꿀 것은 없다. 다만 기존 이슈 본문(수정안 미리보기)을 덮어쓰지 않는지 확인한다(find 는 재사용만 한다).
- 어드민 `errors-table.tsx`: ready(승인 대기)와 pr 단계의 상세 시트 「수정안」 섹션에 `수정안 보기(비공개 이슈 #n) ↗` 링크를 둔다. 기존 `analysisIssueUrl(n)` 을 재사용한다. 표의 「승인 대기」 배지 옆에는 작은 링크 아이콘을 둔다.
- 수정 실패(failed 사유) 쪽은 ②의 사유 문구와 이미 있는 처리 이력으로 보인다. 정보 부족은 UNFIXABLE_REASONS 문구, 그 외는 그룹 문구를 쓴다.

## 하지 않는 것

- 실패한 수정 시도(검증 실패 전 단계)의 diff 공개. ready 가 아니면 pending 이 없거나 불완전하다.
- 러너의 자동 재시도 정책 변경.
- 이슈 본문 덮어쓰기와 갱신. 같은 id 로 재실행되면 기존 이슈를 재사용한다.

## 단계

1. ① 러너 + 테스트.
2. ② 어드민 + 테스트.
3. ③ 러너(lib 이동·이슈 생성·메모 필드) + 어드민(정규식·링크) + 테스트.
4. `node --test scripts/sentry-autofix/*.test.mjs`, `npx jest src/components/admin src/lib/sentry`, tsc, eslint, prettier.
5. develop PR → CI → 머지 → 운영 러너 체크아웃 pull(docker 변경 없으면 재빌드 불필요).
6. 운영 확인:
   - APP-1S 에 분석 요청을 다시 넣어 analyzed 가 나오는지 본다.
   - ③은 다음 ready 발생 때 확인한다. 실제 ready 가 드물기 때문에 fixture 통합 테스트(대역 gh)로 대신 검증한다.
7. main 릴리스(앱 ②③)는 에디가 이미 승인했다(「셋 다 진행」). 그래도 CI 통과 뒤 머지한다.

## 위험과 롤백

- ① 허용 확대로 정리된 값 이상이 새어 나갈 위험이 있다. 허용 대상은 이미 모델에 준 값으로 한정하고, 잘린 원문은 계속 막는 테스트로 고정한다.
- ③ 비공개 이슈에 diff 를 올린다. 대상 저장소가 PUBLIC 이고 diff 는 PR 이 되면 어차피 공개되는 코드라, 비공개 이슈에 미리 두는 것이 더 보수적이다. 게시 전 scanTexts 를 재검사한다.
- 롤백:
  - 러너는 운영 체크아웃을 이전 커밋 `882d3ad0` 으로 되돌린다.
  - 어드민은 revert 한다. 새 ready 메모의 `issue=` 필드는 옛 어드민 정규식에서 무효가 될 수 있으므로, 러너를 먼저 롤백하거나 어드민과 함께 롤백한다.
- 배포 순서: 어드민(main)이 `issue=` 를 받아들이도록 먼저 배포한다. 운영 러너 pull 은 그 뒤에 한다. 옛 어드민은 새 ready 메모를 무효로 보아 「승인 대기」가 사라진다. ready 는 04:30 실행에서만 생기므로, 같은 날 04:30 전에 둘 다 반영하면 된다.

## Codex 리뷰 반영 (2026-12-17, 지적 6건 — 반영 6) — 이 절이 위 본문보다 우선

1. **[high] ① 허용 확대 = 정리 안 된 임의 문구 게시 허가 → 설계 변경.**
   - `allowedExtra` 는 하지 않는다. 대신 분석 경로(analyze.mjs, full·limited 모두)에서 원문 조각을 지운다.
   - `lib.redactFragments(text, raws, known)` 를 추가한다.
     - 분석문에서 원문 메시지의 8자 창 가운데 저장소 코드(`known`)에 없는 것이 나오는 위치를 모두 표시한다.
     - 표시가 이어진 구간을 `[원문 생략]` 으로 바꾼다.
   - 바꾼 뒤 `scanTexts` 를 다시 돌려 0건이어야 게시한다. 그래도 걸리면 지금처럼 실패한다.
   - token-leak·pii·gitleaks 는 지우지 않고 계속 실패시킨다(지우기는 원문 조각에만 적용).
   - 프롬프트에는 "오류 원문을 인용하지 말고 유형·파일:줄로만 지칭" 강조를 유지한다.
   - 테스트:
     - 이름·짧은 ID(예: 「홍길동 고객 A12 주문」)가 든 원문을 인용한 분석문이 게시 본문에 남지 않는다.
     - 저장소 코드에 있는 문자열은 남는다.
     - 지운 뒤 재검사가 0건이다.
2. **[high] publish.mjs 의 독립 READY 정규식 → 형식 변경 자체를 하지 않는다.**
   - ready 메모 형식은 그대로 둔다. 링크는 별도 메모로 남긴다:
     `autofix:preview id=<pendingId> sha=<sha16> issue=<n> sig=<noteSig('preview', sentryIssueId, id, sha+':'+n)>`
   - 러너 `KNOWN`(parseNotes)에는 넣지 않는다. 그러면 judge·publish·옛 러너가 이 메모를 무시한다.
   - 어드민 `KNOWN` 에도 넣지 않아 단계 계산에서 무시되게 하고, 별도 파서 `parsePreview(comments)` 로만 읽는다. 옛 어드민도 무시한다.
   - 롤백해도 ready 와 publish 경로는 영향이 없다.
3. **[high] 미리보기 실패 시 내용 없는 승인 → 막는다.**
   - 러너 순서는 다음과 같다: pending 완성 → 비공개 이슈 찾기·만들기 → preview 메모 → ready 메모.
   - 이슈 게시나 검사가 실패하면 ready 를 쓰지 않는다. 대신 `autofix:failed preview-failed` 를 쓰고 Slack 요약에 사유를 남긴다. 어드민 문구: 「수정안을 비공개 이슈에 올리지 못했습니다. [수정 요청]으로 다시 시도」. 이 경우 [수정 요청]을 노출한다.
   - preview 는 성공했지만 ready 메모 쓰기에 실패하면 지금과 같다. 노트 쓰기 실패로 기록되고 다음 run 에서 재선정된다.
   - 어드민 [PR 올리기]는 `isApprovable && 유효한 preview(id·sha 가 ready 와 같고 서명 검증 통과)` 일 때만 보인다. preview 없는 ready 는 「수정안 내용 미게시 — 수정 요청으로 다시 생성」이다. 지금 운영에 승인 대기 ready 는 없다(pending 에 FIXTURE 와 이미 적용된 1J 뿐).
4. **[high] 서명 없는 issue 번호 → 서명에 포함하고 대조한다.**
   - preview 메모 서명은 `noteSig('preview', issueId, id, `${sha}:${n}`)` 이다. 어드민은 `SENTRY_AUTOFIX_NOTE_SECRET` 로 이를 검증한다(`src/lib/sentry/api.ts` 의 ready 검증과 같은 함수).
   - 이슈 본문 첫 두 줄 `수정안 ID: <id>` · `patch sha: <sha16>` 를 운영자가 보고 대조할 수 있게 한다. 화면에도 sha16 을 표시한다.
   - 테스트: issue 번호 변조, 다른 id 의 preview 를 ready 와 섞기 → 링크 미표시·승인 불가.
5. **[medium] 200건 검색 중복 → 이슈 번호를 저장해 재사용한다.**
   - 이슈 번호는 `pending/<id>/preview.json`(`{issue, sha}`)에 저장한다. 같은 pending 의 재실행과 publish `createPr` 는 이 번호를 먼저 쓰고, 없을 때만 header 검색으로 돌아간다.
   - 생성은 성공했는데 응답을 잃은 경우는 header 검색이 구제한다(최근 200건 안이라는 한계는 ponytail 주석 그대로).
6. **[medium] 롤백 뒤 새 ready 무효 → 2번으로 해소.** ready 형식이 바뀌지 않으므로 옛 publish 와 호환된다.
   - 롤백하면 preview 메모만 무시된다.
   - 옛 어드민은 preview 를 요구하지 않으므로 승인 경로가 원래대로 돌아간다.
   - 배포 순서 제약도 없어진다. 다만 어드민의 승인 조건 강화가 먼저 들어가도 지금 대기 중인 ready 는 없다.
