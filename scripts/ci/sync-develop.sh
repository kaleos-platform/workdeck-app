#!/usr/bin/env bash
# main 의 상태를 develop 이 이미 전부 갖고 있으면 "기록용 merge(-s ours)"만 develop 에 남긴다.
# 판정 규칙·절차: docs/superpowers/plans/2026-12-02-sync-develop-release-aware.md
# 입력(env): REVIEWED_MAIN_SHA, REVIEWED_DEVELOP_SHA (둘 다 또는 둘 다 없음), DRY_RUN=1, REMOTE(기본 origin)
set -euo pipefail

R="${REMOTE:-origin}"
MAX_ATTEMPTS=3

out() {
  echo "$*"
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then echo "$*" >> "$GITHUB_STEP_SUMMARY"; fi
}

if { [ -n "${REVIEWED_MAIN_SHA:-}" ] && [ -z "${REVIEWED_DEVELOP_SHA:-}" ]; } ||
  { [ -z "${REVIEWED_MAIN_SHA:-}" ] && [ -n "${REVIEWED_DEVELOP_SHA:-}" ]; }; then
  echo "REVIEWED_MAIN_SHA 와 REVIEWED_DEVELOP_SHA 는 둘 다 지정하거나 둘 다 비워야 한다" >&2
  exit 1
fi
reviewed=0
[ -n "${REVIEWED_MAIN_SHA:-}" ] && reviewed=1

entry() { # <rev> <path> -> "mode type id" 또는 "(없음)"
  local e
  e=$(git --literal-pathspecs ls-tree "$1" -- "$2" | cut -f1)
  echo "${e:-(없음)}"
}

for attempt in $(seq 1 "$MAX_ATTEMPTS"); do
  echo "== 시도 $attempt/$MAX_ATTEMPTS"
  git fetch "$R" main develop
  M=$(git rev-parse "$R/main")
  D=$(git rev-parse "$R/develop")

  if [ "$reviewed" = 1 ] && { [ "$M" != "$REVIEWED_MAIN_SHA" ] || [ "$D" != "$REVIEWED_DEVELOP_SHA" ]; }; then
    out "검토 후 main/develop 이 움직임 — 재검토 필요 (검토: main $REVIEWED_MAIN_SHA develop $REVIEWED_DEVELOP_SHA / 현재: main $M develop $D)"
    exit 1
  fi

  if git merge-base --is-ancestor "$M" "$D"; then
    echo "main($M)이 이미 develop 의 조상 — 할 일 없음"
    exit 0
  fi

  if [ "$reviewed" = 0 ]; then
    B=$(git merge-base "$D" "$M")
    flagged=()
    while IFS= read -r -d '' p; do
      if [ "$(git --literal-pathspecs ls-tree "$M" -- "$p")" != "$(git --literal-pathspecs ls-tree "$D" -- "$p")" ]; then
        flagged+=("$p")
      fi
    done < <(git diff --name-only --no-renames -z "$B" "$M")
    if [ "${#flagged[@]}" -gt 0 ]; then
      out "## develop 동기화: 검토 필요 ${#flagged[@]}개 경로 (base ${B:0:8}, main ${M:0:8}, develop ${D:0:8})"
      for p in "${flagged[@]}"; do
        out "- $p"
        out "  - main: $(entry "$M" "$p")"
        out "  - develop: $(entry "$D" "$p")"
        git log --format='  - main 커밋: %h %s' "$B..$M" -- "$p" | while IFS= read -r l; do out "$l"; done
      done
      exit 1
    fi
  fi

  git checkout -q -B develop "$R/develop"
  git merge -s ours "$M" -m "chore: record main ${M:0:8} in develop (tree unchanged)"
  if ! git diff --quiet "$R/develop" HEAD; then
    echo "기록 커밋이 트리를 바꿨다 — 중단" >&2
    exit 1
  fi
  if [ "${DRY_RUN:-}" = 1 ]; then
    echo "DRY_RUN: 기록 가능 (push 생략)"
    exit 0
  fi
  if git push "$R" develop; then
    echo "기록 완료: main ${M:0:8} -> develop"
    exit 0
  fi
  echo "push 거부 — 처음부터 다시 시도"
done

out "push 가 ${MAX_ATTEMPTS}회 모두 거부됨 — 다음 main push 나 수동 실행으로 재시도"
exit 1
