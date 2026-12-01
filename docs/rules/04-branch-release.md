# Branch & Release Rules

- scope: 브랜치·릴리스·develop 동기화
- priority: 100
- strength: MUST

## 1. 브랜치 흐름

- 모든 변경은 develop PR 로 먼저 들어간다. 릴리스는 develop 커밋을 `release/<기능>` 에 cherry-pick 해 main 으로 squash 병합한다.
- **금지**: main 직접 수정. hotfix 도 develop PR → release cherry-pick 으로 한다.
- 릴리스 cherry-pick 에서 충돌을 풀며 동작을 바꿨다면 그 수정을 develop PR 로도 넣는다. 안 넣으면 develop 이 main 보다 뒤처져 sync 가 검토 필요로 멈춘다.

## 2. develop 동기화 (`.github/workflows/sync-develop.yml`)

- main push 마다 `scripts/ci/sync-develop.sh` 가 돈다. `merge-base(develop, main)..main` 이 바꾼 모든 경로가 develop 현재 트리와 (mode, type, id) 까지 같으면 develop 에 기록용 merge(`-s ours`, 트리 불변)만 남긴다.
- 하나라도 다르면 실패하고 summary 에 "검토 필요" 경로(main/develop 항목, 그 경로를 바꾼 main 커밋)를 적는다. 자동 병합은 하지 않는다.

### 실패했을 때 (그 릴리스를 한 세션이 처리)

1. "검토 필요" 경로마다 `git diff <develop> <main> -- <경로>` 를 본다.
2. main 에만 있는 변경은 develop PR 로 먼저 반영한다.
3. 반영 후 main·develop SHA 를 고정하고, 남은 차이가 모두 "develop 이 더 새것"임을 경로별 한 줄 근거로 적는다.
4. 근거를 `docs/ops/sync-reviews/<날짜>-<main sha 8자리>.md` 에 남긴다(예: `2026-12-02-dc56df77.md`).
5. 기록한다. 두 SHA 는 현재 origin 과 같아야 하고, 다르면 승인은 무효다(재검토).

```bash
gh workflow run sync-develop.yml \
  -f reviewed_main_sha=<main 전체 SHA> \
  -f reviewed_develop_sha=<develop 전체 SHA> \
  -f reason=docs/ops/sync-reviews/<날짜>-<main sha>.md
```

### 잘못 기록한 경우의 복구

- 기록된 main SHA 의 검토 기록 파일을 다시 열어 경로를 확인한다.
- `git diff <기록 직전 develop> <기록된 main> -- <경로>` 로 누락된 변경을 찾아 develop PR 로 다시 적용한다.
- 조상 관계는 되돌리지 않는다. force push 금지.
