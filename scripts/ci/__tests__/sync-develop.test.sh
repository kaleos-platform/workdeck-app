#!/usr/bin/env bash
# sync-develop.sh 시나리오 테스트. 임시 bare origin + 작업 clone(w) + CI clone(ci)로 돌린다.
set -uo pipefail

SCRIPT="$(cd "$(dirname "$0")/.." && pwd)/sync-develop.sh"
ROOT=$(mktemp -d)
trap 'rm -rf "$ROOT"' EXIT
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null

FAIL=0
T="" # 현재 케이스 디렉터리
w() { git -C "$T/w" "$@"; }
o() { git --git-dir="$T/origin.git" "$@"; }
# commit <file> <content> <msg>: 현재 브랜치에 파일 내용을 쓰고 커밋 (이미 같은 내용이면 빈 커밋)
commit() { printf '%s' "$2" > "$T/w/$1"; w add -A; w commit -q --allow-empty -m "$3"; }
push_all() { w push -q origin main develop; }

new_case() { # base 파일 a,b,c 가 있는 main, 거기서 분기한 develop
  T="$ROOT/$1"; mkdir -p "$T"
  git init -q --bare -b main "$T/origin.git"
  git clone -q "$T/origin.git" "$T/w" 2>/dev/null
  w checkout -q -b main
  commit a.txt 0 base; commit b.txt 0 base; commit c.txt 0 base
  w push -q origin main
  w checkout -q -b develop; w push -q origin develop
  BASE=$(w rev-parse HEAD)
}

run() { # 환경변수는 호출 전에 export; 출력은 $T/log
  rm -rf "$T/ci"; git clone -q "$T/origin.git" "$T/ci" 2>/dev/null
  (cd "$T/ci" && bash "$SCRIPT" >"$T/log" 2>&1)
  RC=$?
}

# check <name> <기대 exit> <yes|no|noop>: yes=기록 merge 1개(트리 불변), no/noop=develop 불변
check() {
  local name=$1 rc=$2 rec=$3 ok=1 before=$4 after parents
  after=$(o rev-parse develop)
  [ "$RC" = "$rc" ] || { ok=0; echo "  exit $RC (기대 $rc)"; }
  case $rec in
    yes)
      parents=$(o rev-list --parents -n1 "$after" | wc -w | tr -d " ")
      [ "$parents" = 3 ] || { ok=0; echo "  merge 커밋 아님"; }
      [ "$(o rev-parse "$after^1")" = "$before" ] || { ok=0; echo "  첫 부모가 이전 develop 아님"; }
      o diff --quiet "$before" "$after" || { ok=0; echo "  트리가 바뀜"; }
      o merge-base --is-ancestor "$(o rev-parse main)" develop || { ok=0; echo "  main 이 조상 아님"; };;
    *) [ "$after" = "$before" ] || { ok=0; echo "  develop 이 바뀜"; };;
  esac
  if [ $ok = 1 ]; then echo "PASS $name"; else echo "FAIL $name"; sed 's/^/    | /' "$T/log"; FAIL=1; fi
}

# 공통 "릴리스 후" 상태: develop 에 a=1 커밋, main 에 같은 a=1 (cherry-pick 흉내)
released() {
  w checkout -q develop; commit a.txt 1 "feat a (develop)"
  w checkout -q main; commit a.txt 1 "feat a (release)"
  push_all
}
run_case() { # <name> <rc> <rec>  (현재 상태에서 실행)
  local before; before=$(o rev-parse develop); run; check "$1" "$2" "$3" "$before"
}

unset REVIEWED_MAIN_SHA REVIEWED_DEVELOP_SHA DRY_RUN

new_case a
w checkout -q main; commit a.txt 1 "main only"; w checkout -q develop; w merge -q main -m "merge main"; push_all
run_case "(a) main 이 이미 조상 -> 종료" 0 noop

new_case b; released
run_case "(b) 같은 내용 cherry-pick, develop 미수정 -> 자동 기록" 0 yes

new_case b2; released
w checkout -q develop; commit a.txt 2 "develop later"; push_all
run_case "(b2) develop 이 그 파일을 더 고침 -> 검토 필요" 1 no
grep -q "a.txt" "$T/log" || { echo "FAIL (b2) 로그에 a.txt 없음"; FAIL=1; }

new_case c
w checkout -q main; commit a.txt hot "hotfix"; push_all
run_case "(c) main 직접 hotfix -> 검토 필요" 1 no

new_case d
w checkout -q develop; commit a.txt $'1x\n2\n3\n' "develop a"; commit a.txt $'1x\n2\n3\n' "noop"
w checkout -q main; commit a.txt $'1x\n2\n3y\n' "resolved combo"; push_all
run_case "(d) 충돌 해결로 새 조합이 된 파일 -> 검토 필요" 1 no

new_case e
w checkout -q -b feat main; commit c.txt 9 "feat c"
w checkout -q develop; commit c.txt 9 "develop c"
w checkout -q main; w merge -q --no-commit --no-ff feat; printf x > "$T/w/d.txt"; w add -A; w commit -q -m "merge with extra d.txt"; push_all
run_case "(e) merge commit 에만 있는 변경 -> 검토 필요" 1 no

new_case f
released; OLD_M=$(w rev-parse main); OLD_D=$(w rev-parse develop)
w checkout -q main; commit b.txt 5 "more main"; push_all
export REVIEWED_MAIN_SHA=$OLD_M REVIEWED_DEVELOP_SHA=$(o rev-parse develop)
run_case "(f1) 검토 main SHA != 현재 main -> 실패" 1 no
unset REVIEWED_MAIN_SHA REVIEWED_DEVELOP_SHA
export REVIEWED_MAIN_SHA=$(o rev-parse main) REVIEWED_DEVELOP_SHA=$OLD_D
w checkout -q develop; commit c.txt 5 "develop moved"; push_all
export REVIEWED_DEVELOP_SHA=$OLD_D
run_case "(f2) 검토 develop SHA != 현재 develop -> 실패" 1 no
unset REVIEWED_MAIN_SHA REVIEWED_DEVELOP_SHA

new_case g
w checkout -q main; commit a.txt hot "hotfix"; push_all
export REVIEWED_MAIN_SHA=$(o rev-parse main) REVIEWED_DEVELOP_SHA=$(o rev-parse develop)
run_case "(g) 검토 SHA 지정 -> 판정 건너뛰고 기록" 0 yes
unset REVIEWED_MAIN_SHA REVIEWED_DEVELOP_SHA

new_case h; released
# 첫 push 직전에 다른 클론이 develop 에 커밋을 밀어 넣어 push 를 거부시킨다(1회만)
cat > "$T/hook" <<HOOK
#!/bin/sh
[ -e "$T/injected" ] && exit 0
touch "$T/injected"
git clone -q "$T/origin.git" "$T/other" 2>/dev/null
cd "$T/other" && git checkout -q develop && echo z > z.txt && git add z.txt && git commit -q -m injected && git push -q origin develop
HOOK
chmod +x "$T/hook"
rm -rf "$T/ci"; git clone -q "$T/origin.git" "$T/ci" 2>/dev/null
mkdir -p "$T/ci/.git/hooks"; cp "$T/hook" "$T/ci/.git/hooks/pre-push"
before=$(o rev-parse develop); (cd "$T/ci" && bash "$SCRIPT" >"$T/log" 2>&1); RC=$?
after=$(o rev-parse develop); inj=$(o rev-parse "$after^1")
if [ $RC = 0 ] && [ -e "$T/injected" ] && [ "$(o rev-parse "$inj^")" = "$before" ] \
  && o diff --quiet "$inj" "$after" && o merge-base --is-ancestor "$(o rev-parse main)" develop; then
  echo "PASS (h) push 거부 후 재시도 -> 최신 develop 기준 기록"
else echo "FAIL (h)"; sed 's/^/    | /' "$T/log"; FAIL=1; fi

new_case i
w checkout -q develop; commit a.txt 1 "dev1"; commit a.txt 2 "dev2"
w checkout -q main; commit a.txt 1 "main revives old value"; push_all
run_case "(i) main 이 예전 develop 값을 되살림 -> 검토 필요" 1 no

new_case j
w checkout -q develop; commit a.txt 1 "t1"; commit a.txt 2 "t2 a"; commit b.txt 1 "t2 b"
w checkout -q main; commit a.txt 1 "main a=t1"; commit b.txt 1 "main b=t2"; push_all
run_case "(j) 서로 다른 시점 파일 조합 -> 검토 필요" 1 no

new_case k1
w checkout -q develop; commit s.sh 'echo' "s"; w checkout -q main; commit s.sh 'echo' "s"
chmod +x "$T/w/s.sh"; w add -A; w commit -q -m "chmod +x"; push_all
run_case "(k1) 실행 권한만 바뀜 -> 검토 필요" 1 no

new_case k2
w checkout -q develop; commit l.txt target "l"
w checkout -q main; commit l.txt target "l"; rm "$T/w/l.txt"; ln -s target "$T/w/l.txt"; w add -A; w commit -q -m "to symlink"; push_all
run_case "(k2) 심볼릭 링크 전환 -> 검토 필요" 1 no

new_case l; released
export REVIEWED_MAIN_SHA=$(o rev-parse main) REVIEWED_DEVELOP_SHA=$(o rev-parse develop)
w checkout -q develop; commit c.txt 7 "develop moved after approval"; push_all
run_case "(l) 승인 후 develop 이동 -> 승인 무효" 1 no
unset REVIEWED_MAIN_SHA REVIEWED_DEVELOP_SHA

new_case m
w checkout -q main; commit a.txt hot "hotfix"; push_all
export REVIEWED_MAIN_SHA=$(o rev-parse main) REVIEWED_DEVELOP_SHA=$(o rev-parse develop)
run; unset REVIEWED_MAIN_SHA REVIEWED_DEVELOP_SHA
w fetch -q origin; w checkout -q develop; w reset -q --hard origin/develop; commit b.txt n "develop b"
w checkout -q main; commit b.txt n "release b"; push_all
run_case "(m) 수동 기록 뒤 다음 릴리스 -> 새 B 기준 자동 기록" 0 yes

new_case n; released
export REVIEWED_MAIN_SHA=$(o rev-parse main) REVIEWED_DEVELOP_SHA=$(o rev-parse develop)
w checkout -q main; commit a.txt hot2 "hotfix on reviewed path"; push_all
run_case "(n) 승인 후 검토 경로에 hotfix 추가 -> 재검토 강제" 1 no
unset REVIEWED_MAIN_SHA REVIEWED_DEVELOP_SHA

exit $FAIL
