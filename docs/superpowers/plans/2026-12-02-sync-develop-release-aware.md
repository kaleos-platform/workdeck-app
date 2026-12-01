# develop 동기화: 내용이 develop에 이미 있으면 기록만, 아니면 사람 검토 (2026-12-02)

## 배경

- `.github/workflows/sync-develop.yml`은 main push마다 `git merge origin/main`을 develop에 한다. 2026-11-21 이후 최근 100회 중 90회 실패했다.
- 원인은 릴리스 방식이다. develop squash 커밋을 `release/<기능>`에 cherry-pick해 main에 squash 병합한다. 같은 변경이 두 브랜치에 서로 다른 커밋으로 존재한다.
- 11-21 이후 merge-base(c8407f0e)가 고정돼 충돌이 쌓인다.
- 위원회 판정(2026-12-01, `~/.council/runs/council-20261201-2335-db34/verdict.md`)은 B안이다. 자동 병합을 없애고, main 전용 변경만 알리고, 1회 정렬한다.
- 이 계획은 B의 판정 기준을 다듬는다.
  - `git cherry`(patch-id)로는 충돌을 손으로 푼 릴리스마다 거짓 경보가 난다. 이번 조사에서 19개 중 14개가 그랬다.
  - PR 번호로는 내용을 증명할 수 없다(Codex 지적).
  - 그래서 **파일 내용**으로 판정한다.

## 판정 규칙 ("develop이 지금 main의 상태를 전부 갖고 있다")

- `B = merge-base(develop, main)`, `M = main HEAD`, `D = develop HEAD`.
- `git diff --name-only --no-renames B M`의 모든 경로 P에 대해, `git ls-tree M -- P`와 `git ls-tree D -- P`의 (mode, type, object id)가 **완전히 같아야**(둘 다 없음 포함) 자동 기록한다.
- 하나라도 다르면 "검토 필요"로 보고 자동 기록하지 않는다. 그 경로가 정상적으로 develop이 앞서간 경우여도 마찬가지다(사람 검토).
- 근거:
  - 이 조건이면 main이 B 이후 바꾼 모든 경로가 develop 현재 트리에 같은 값으로 동시에 존재한다. 그래서 `-s ours`로 develop 트리를 유지해도 main 상태 중 잃는 것이 없다.
  - 과거 이력의 blob을 근거로 쓰지 않으므로 값 되살림·파일 간 조합 문제가 없다(2차 지적 1).
  - mode·type까지 비교한다(2차 지적 4).
- 비용: develop이 릴리스 뒤 같은 파일을 더 고쳤으면 매번 사람 검토가 된다. 경보 빈도는 첫 4주 운영으로 본다.

## 사전 조사 결과 (2026-12-02, develop ed436b89 · main dc56df77, 정렬 직전 재확인 시 동일)

- `git cherry` 기준 main 전용 patch는 19개다.
  - 5개는 develop 위 cherry-pick 결과가 빈 변경이다.
  - 11개는 develop에 같은 PR 커밋이 있다.
  - 3개는 대응 커밋이 없다. 그러나 추가 줄의 98% 이상이 develop에 있고, 빠진 줄이 있는 파일 4개는 main과 develop이 지금 완전히 같다.
- 내용이 다른 파일은 84개다. 64개는 main 쪽 버전이 develop 이력에 존재한다(develop이 앞서감, 참고 근거). 나머지 20개는 main 쪽이 develop에 없던 조합이라 줄 단위로 검토했다. 새 판정 규칙으로는 84개 모두 "검토 필요"이므로 1회 정렬은 수동 경로다.
  - 모두 develop이 더 새것이다. 예: 결제 route 2개는 develop #1751이 새 기능, feedback policy·테스트는 develop의 재작성·서식 변경, workdeck-ui 스킬 문서·AGENTS.md는 develop의 개정, package-lock은 develop 의존성 갱신, vercel.json의 옛 브랜치 비활성 항목은 develop에서 삭제.
  - main에만 있는 실제 hotfix는 없다.
- 그래서 1회 정렬은 **검토한 SHA dc56df77**을 대상으로 한 수동 경로로 한다.

## 변경 파일

- `scripts/ci/sync-develop.sh`(신규): 판정과 기록을 한다. 워크플로와 로컬 테스트가 같은 스크립트를 쓴다.
  - 입력: `REVIEWED_MAIN_SHA`·`REVIEWED_DEVELOP_SHA`(선택, 둘 다 있거나 둘 다 없음).
  - 동작:
    1. `git fetch origin main develop`. 매 시도마다 다시 한다.
    2. `M=origin/main`, `D=origin/develop`. 검토 SHA가 있으면 `M`과 `D`가 **둘 다** 검토 SHA와 같아야 한다. 다르면 실패("검토 후 main/develop이 움직임 — 재검토"). 재시도에서도 매번 확인하므로, 경합으로 develop이 움직이면 수동 승인은 무효가 된다(2차 지적 3).
    3. `git merge-base --is-ancestor M origin/develop`이 참이면 종료(할 일 없음).
    4. 입력이 없으면 판정 규칙을 적용한다. "검토 필요" 경로가 있으면 목록(경로, main·develop의 mode/id, B..M에서 그 경로를 바꾼 main 커밋)을 `$GITHUB_STEP_SUMMARY`와 로그에 쓰고 `exit 1`.
    5. 통과했거나 검토 SHA가 지정됐으면 `git checkout -B develop origin/develop && git merge -s ours <M의 SHA> -m "chore: record main <sha> in develop (tree unchanged)"`.
    6. 검증: `git diff origin/develop HEAD`가 비어 있어야 한다(트리 불변). 그다음 `git push origin develop`.
    7. push가 거부되면 1부터 다시 한다(최대 3회). 소진하면 `exit 1`과 "다음 main push나 수동 실행으로 재시도" 메시지를 남긴다.
- `.github/workflows/sync-develop.yml`: 교체한다.
  - `on: push: [main]`과 `workflow_dispatch`(input `reviewed_main_sha`, `reviewed_develop_sha`, `reason` 모두 필수).
  - `concurrency: { group: sync-develop, cancel-in-progress: false }`.
  - `permissions: contents: write`. checkout은 `fetch-depth: 0`이고, 스크립트를 실행한다.
  - 수동 실행이면 `reason`을 summary에 남긴다.
- `docs/rules/`의 배포·브랜치 규칙 파일(구현 때 파일 확인)에 다음을 넣는다.
  - main 직접 수정 금지. hotfix도 develop PR → release cherry-pick으로 한다.
  - 릴리스 cherry-pick에서 충돌을 풀며 동작을 바꿨다면 그 수정을 develop PR로도 넣는다.
  - sync 워크플로가 실패하면 그 릴리스를 한 세션이 처리한다.
    1. "검토 필요" 경로마다 `git diff <develop> <main> -- <경로>`를 본다.
    2. main에만 있는 변경은 develop PR로 먼저 반영한다.
    3. 반영 후 main·develop SHA를 고정하고, 남은 차이가 모두 "develop이 더 새것"임을 경로별 한 줄 근거로 적는다.
    4. 근거는 검토 기록 파일 `docs/ops/sync-reviews/<날짜>-<main sha>.md`에 남긴다(2차 지적 2의 증거 보관).
    5. `gh workflow run sync-develop.yml -f reviewed_main_sha=… -f reviewed_develop_sha=… -f reason=<검토 기록 경로>`로 기록한다.
  - **잘못 기록한 경우의 복구:** 기록된 main SHA의 검토 기록을 다시 열어 경로를 확인한다. `git diff <기록 직전 develop> <기록된 main> -- <경로>`로 누락 변경을 찾아 develop PR로 재적용한다. 조상 관계는 되돌리지 않는다.
- 계획 파일(이 문서).

## 1회 정렬 절차

1. **SHA 고정:** 정렬 직전 `origin/main`과 `origin/develop`이 승인 SHA인지 확인한다(아래 3).
2. **기준 기록:** 정렬 시도마다 기준 develop SHA를 기록한다(`git tag develop-pre-align-<시각> <sha>` 후 push).
3. **정렬:** 스크립트를 `REVIEWED_MAIN_SHA=<승인 main SHA> REVIEWED_DEVELOP_SHA=<승인 develop SHA>`로 로컬에서 실행한다. 새 워크플로가 main에 없는 단계라 로컬에서 한다.
   - 승인 SHA는 기본이 dc56df77·ed436b89다. 어느 쪽이든 움직였으면 `git diff --name-only <이전 승인 main> <새 main>`과 `git diff --name-only <이전 승인 develop> <새 develop>`에 나온 **모든 경로**(기존 검토 경로 포함)를 새 main·develop 조합으로 다시 검토한다. 검토 기록을 갱신한 뒤 승인 SHA를 바꾼다(2차 지적 5, 3차 지적 1).
   - 실행 직전 또 움직이면 중단하고 반복한다.
   - 검토 근거는 `docs/ops/sync-reviews/2026-12-02-dc56df77.md`(사전 조사 결과 요약)로 이 PR에 포함한다.
   - 결과: develop에 merge commit 1개가 생기고, 트리는 같다.
   - 검증: `git merge-base --is-ancestor dc56df77 origin/develop`가 참이고, `git diff <기준 develop SHA> <병합 커밋>`이 비어 있다.
4. **CI:** develop에 직접 push하면 PR용 CI(ui-smoke·db-security, `pull_request` 트리거)는 돌지 않는다. 트리가 같으므로 따로 돌리지 않는다. 이 점을 근거로 남긴다.

## 배포

1. 스크립트·워크플로·규칙을 develop PR로 넣는다. PR CI(ui-smoke·db-security)가 돈다.
2. `release/sync-develop-release-aware`로 main에 cherry-pick 릴리스한다.
3. 이 릴리스 push가 새 워크플로의 첫 실행이다. 기대 결과는 "자동 기록"이다. 릴리스 파일(스크립트·워크플로·규칙 문서)의 main 버전이 develop 이력에 있다.
4. 결과를 Actions 로그와 develop 이력으로 확인한다. 실패하면 위 규칙의 수동 경로로 처리하고, 판정 규칙 버그 여부를 본다.

## 위험·대응

- **자동 기록이 main 전용 변경을 묻는 경로:** 자동 기록은 main이 바꾼 모든 경로가 develop 현재 트리와 같을 때만 일어나므로 없다. 남는 위험은 수동 기록의 검토 실수다. 검토 기록 파일과 복구 절차로 대응한다.
- **수동 경로 남용:** `reviewed_main_sha`는 지금 main HEAD와 같아야 하고, `reason`이 필수다. 검토 없이 쓰는 것은 규칙으로만 막는다. 실행 기록은 Actions에 남는다.
- **동시 실행:** `concurrency` 그룹으로 직렬화한다. develop 경합은 fetch부터 재시도한다.
- **GITHUB_TOKEN push:** 다른 워크플로를 트리거하지 않는다. 기록 커밋은 트리가 같아 CI가 필요 없다.
- **이력:** 기록용 merge commit이 develop에 쌓인다(릴리스 1회당 1개).

## 검증

- **스크립트 테스트**(`scripts/ci/__tests__/sync-develop.test.sh` 또는 bats가 없으면 셸 함수 테스트): 임시 git 저장소에서 다음을 만든다.
  - (a) main이 이미 조상 → 종료
  - (b) develop squash + main cherry-pick 같은 내용, develop이 그 뒤 해당 파일 미수정 → 자동 기록, 트리 불변
  - (b2) 같은 상황에서 develop이 그 파일을 더 고침 → exit 1(검토 필요)
  - (i) main이 예전 develop 값을 되살림 → exit 1
  - (j) 서로 다른 시점의 develop 파일 2개를 main이 조합 → exit 1
  - (k) 실행 권한(mode)만 바뀜, 심볼릭 링크 전환 → exit 1
  - (l) 수동 승인 후 develop 이동 → exit 1(승인 무효)
  - (m) 수동 기록 뒤 다음 릴리스 → 새 B 기준으로 정상 판정
  - (n) 승인 후 기존 검토 경로에 main hotfix 추가 → 검토 SHA 불일치로 exit 1(재검토 강제)
  - (c) main 직접 hotfix(develop에 없는 blob) → exit 1, 병합 없음
  - (d) 충돌 해결로 새 조합이 된 파일 → exit 1
  - (e) merge commit에만 있는 변경 → exit 1
  - (f) 검토 SHA ≠ 현재 main 또는 develop → exit 1
  - (g) `REVIEWED_MAIN_SHA` 지정 → 기록
  - (h) push 거부 후 재시도 → 최신 develop 기준 기록
- **실제 저장소 건식 실행:** `DRY_RUN=1`(push 생략)로 현재 상태에 돌리면 develop과 다른 경로(조사 기준 84개 전후, B..M 범위 안의 것)가 "검토 필요"로 나와야 한다. 사전 조사와 대조한다.
- **정렬 후:** 위 3의 검증. 첫 릴리스 뒤에는 자동 기록 경로를 확인한다.

## 롤백

- **워크플로:** 이전 파일로 되돌리는 릴리스를 한다.
- **정렬·기록 커밋:** 트리를 바꾸지 않으므로 되돌릴 내용이 없다. 조상 관계는 force push 없이는 되돌릴 수 없고, force push는 하지 않는다. 문제가 생기면 develop에 반영 PR을 추가하는 방식으로 고친다.

## Codex 적대적 검토

1차(2026-12-02) needs-attention, 지적 7건(high 4·medium 3) — 전부 반영.

1. PR 번호로는 내용 증명 불가 → 파일 내용(blob이 develop 이력에 있는지) 판정으로 교체
2. `--no-merges`가 merge commit 변경 누락 → 커밋이 아니라 `merge-base..main` 트리 차이로 판정
3. 1회 정렬이 조사 이후 main을 검토 없이 포함 → 검토 SHA 고정, main이 움직이면 증분 재판정
4. 재시도가 오래된 ref 사용 → 매 시도 fetch부터, `concurrency` 직렬화
5. "develop CI 통과" 검증이 실제 트리거와 불일치 → 직접 push는 PR CI가 안 돈다는 점과 트리 불변 근거 명시, `[skip ci]` 제거
6. 백업 태그가 재시도 시 기준을 잃음 → 시도마다 기준 SHA 태그, 롤백은 force push 없이 반영 PR로
7. 수동 복구가 탐지 우회 → `reviewed_main_sha`가 현재 main과 같아야 하고 `reason` 필수, 검토 절차를 규칙에 명시

2차(2026-12-02) needs-attention, 지적 5건(high 4·medium 1) — 전부 반영.

1. 과거 blob 일치는 증거 아님(값 되살림·조합) → 자동 기록은 develop **현재** 트리와 경로별 완전 일치일 때만
2. 잘못된 기록이 이후 검사에서 영구 제외 → 수동 기록에 검토 기록 파일 필수, 누락 재적용 복구 절차
3. 수동 승인이 develop 상태 미고정 → main·develop SHA 둘 다 입력, 매 시도 확인
4. mode 변경 누락 → ls-tree의 mode·type·id 비교, 테스트 추가
5. 정렬 중 main 이동 시 지침 충돌 → 승인 SHA 갱신 절차, 직전 이동 시 중단

3차(2026-12-02) needs-attention, 지적 1건(high) — 반영. SHA 이동 시 새로 걸린 경로만 보던 증분 검토를 → 이전 승인 SHA와 새 SHA 사이에서 양쪽 브랜치가 바꾼 모든 경로 재검토로 변경. 자동 판정 조건 자체에는 추가 지적 없음.
