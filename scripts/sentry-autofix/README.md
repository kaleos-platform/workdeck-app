# Sentry 오류 자동 수정 러너 (dry 경로)

맥미니에서 매일 미해결 Sentry 이슈를 골라 Codex 로 수정안(patch)을 만들고, **승인 대기 묶음(pending)** 으로만 남긴다.
`run.mjs` 에는 push·PR 코드가 **없다**. Sentry 는 조회(GET)와 이슈 노트(comment) 쓰기만 한다. PR 생성은 별도 `publish.mjs`(아래 'publish')가 승인된 pending 에만 한다.
명세: `docs/superpowers/plans/2026-11-21-sentry-autofix-loop.md` Phase 3.

## 구조

| 파일           | 역할                                                                                                                            |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `run.mjs`      | 오케스트레이터(호스트, 토큰 보유, LLM 없음). 사전 점검 → lock → 선정 → 이슈별 컨테이너 단계 → Slack 요약                        |
| `publish.mjs`  | 승인된 pending → PR 올리는 호스트 전용 poller(10분, Codex·docker 없음). `assertPublishRef` 로 `autofix/<pendingId>` 만 push     |
| `lib.mjs`      | 순수 함수(선정·scrub·컨텍스트·patch 검사·유출 대조·리뷰 JSON·템플릿)                                                            |
| `lib.test.mjs` | `node --test` (단위 + docker·slack·fetch·gitleaks 대역 통합 테스트)                                                             |
| `docker/proxy` | 인증 프록시(Node 내장만, `check.mjs` 순수 검사 + `server.mjs`). 전용 `auth.json` 을 읽기 전용 파일로 **이 컨테이너에만** 마운트 |
| `docker/codex` | 샌드박스 이미지(codex CLI 고정, 비 root). 토큰·auth 파일·프록시 환경 변수 없음                                                  |
| `prompts/`     | 수정·리뷰 프롬프트(보안 경계 아님)                                                                                              |
| `fixtures/`    | 주입 검증용 가짜 이슈 4종(`--fixture`)                                                                                          |

이슈당 흐름: `git clone`(호스트, `.git` 은 컨테이너에 안 줌) → `git archive` export → 설치(외부망, `npm ci --ignore-scripts`) → `patch-package --error-on-fail`(망 없음)
→ 수정(내부망, 인증 프록시만 도달 가능. 컨테이너에는 토큰이 없고 CODEX_HOME 은 빈 tmpfs, 커스텀 model_provider) → patch 생성(망 없음, 별도 컨테이너) → 호스트 검사(금지 경로·200줄·억제 주석·인코딩 문자열·기존 테스트 변경·원문 조각·토큰 조각·gitleaks)
→ 독립 검증(새 export + patch, 망 없음, eslint·tsc·jest 결과: 종료 코드와 jest 결과 JSON) → 리뷰(새 세션, JSON 스키마 검사, 파싱 실패 = blocking; blocking 이면 1회 재시도).

산출물은 `~/.local/state/workdeck-autofix/pending/<runId>-<shortId>/` 에 읽기 전용으로 남는다
(`patch.diff`·`pr-title.txt`·`pr-body.md`·`analysis.md`·`verify.json`·`manifest.json`; 검사에 걸리면 `manifest.status = blocked`, 토큰 조각이 나오면 `quarantine/` 로 격리).
이미 pending 이 있는 이슈는 다음 실행에서 다시 선정하지 않는다(그 뒤에 운영자가 `autofix:request` 를 남기면 다시 선정). 처리 후 작업 export 는 망 없는 정리 컨테이너가 지우고(호스트는 컨테이너가 만진 디렉터리를 `rmSync` 하지 않는다), 로그만 최근 3개 run 보존한다.

## AI 판단(triage)과 Sentry 노트

일일 선정은 미해결 이슈를 Link 헤더 cursor 로 최대 200건 수집(넘으면 Slack 경고)한 뒤, **수정 후보 선정과 별개로 모든 이슈**를 40건 단위 배치로 Codex 에 판단시킨다
(`prompts/triage.md`, 수정 단계와 같은 격리: 내부망·인증 프록시·토큰 없음·repo 없음. 입력은 `lib.triageInput` 이 scrub·절단한 필드뿐). 출력은 `lib.parseTriageOutput` 이 엄격히 검사해
알려진 shortId·고정 코드(`p`=P1~P3, `cat`, `act`)만 받는다. 실패한 배치는 판단 없음으로 두고 run 은 계속하며, 판단 없는 이슈는 기존 방식으로 후보에 남는다.
수정 대상은 운영자 요청(`autofix:request` 최신) 또는 `act=fix` 이면서 P1·P2 이다(정렬: 운영자 요청 → p → 사용자 수 → 발생 수).

Sentry 이슈에 쓰는 노트는 고정 코드·숫자·id 로만 만든다(제목·메시지·분석 문구 없음). 쓰기 실패는 Slack 경고만 내고 계속한다.
`autofix:triage p=.. cat=.. act=..`(같은 판단이 7일 안에 있으면 생략), `autofix:ready id=<pending 폴더> sha=<patch 해시 16자> files=.. lines=.. verify=ok|fail review=approve|blocking sig=<HMAC 32자>`(서명 키 `SENTRY_AUTOFIX_NOTE_SECRET` 은 러너 env 파일에, 32자 이상. 없으면 ready 노트만 생략하고 Slack 경고),
`autofix:failed <사유 코드>`(실패 기록이 남은 경우). `ready`·`approve` 상태 이슈는 다시 선정하지 않는다(뒤의 `autofix:request` 가 있으면 다시 선정).
러너 토큰에 이슈 코멘트 쓰기 권한이 필요하다. `--no-write`(또는 cfg.noWrite)는 모든 Sentry 쓰기를 끄고 쓸 내용을 로그로만 낸다. `--fixture` 는 쓰지 않는다.

## 설치

```bash
cd scripts/sentry-autofix
docker build -t workdeck-autofix-proxy:latest docker/proxy
docker build -t workdeck-autofix-codex:latest docker/codex
# 망(workdeck-autofix-ext / workdeck-autofix-int)은 run.mjs 사전 점검이 없으면 만든다(이름이 겹치지 않는 자기 망만)
```

- 전용 Codex 로그인: `CODEX_HOME=~/.config/workdeck/autofix-codex codex login --device-auth` (호스트 `~/.codex` 는 읽지도 마운트하지도 않는다). 프록시는 토큰을 갱신하지 않는다. 대신 러너가 run lock 을 잡은 뒤·프록시 기동 전에 호스트 `codex app-server` 의 `account/read {refreshToken:true}` 로 갱신한다(access token 수명 약 10일, 남은 시간 7일 이하일 때만 → 약 3일마다). 자식 환경은 PATH·HOME·CODEX_HOME 만, 출력 원문은 버리고 고정 코드만 남긴다. 갱신 실패는 Slack 경고(`토큰 자동 갱신 실패(<코드>)`)만 내고 run 은 계속한다 — 경고가 이어지면 재로그인. 만료 72시간 전부터 경고, 3시간 미만이면 사전 점검 실패. 사람이 직접 재로그인할 때는 04:30 실행 시간대를 피한다(lock 밖)
- 비밀값: `~/.config/workdeck/sentry-autofix.env`(600) — `SENTRY_API_TOKEN`(필수), `SENTRY_ORG`·`SENTRY_PROJECT`(선택, 기본 kaleos / workdeck-app)
- 필요 도구: Docker(OrbStack), `gitleaks`, `slack-post`, Node 22+
- launchd: `mkdir -p ~/Library/Logs/workdeck-autofix && cp ai.workdeck.sentry-autofix.plist ~/Library/LaunchAgents/ && launchctl load ~/Library/LaunchAgents/ai.workdeck.sentry-autofix.plist`
  (plist 의 경로는 전용 체크아웃 `~/projects/kaleos/workdeck-autofix` 기준 — 이 스크립트가 develop 에 들어간 뒤 맞춘다)

## publish (승인 후 PR 생성)

`publish.mjs` 는 10분마다 `pending/` 중 `manifest.status=ready` 이고 아직 처리 안 한 묶음을 본다(처리 표시: `~/.local/state/workdeck-autofix/published/<pendingId>.json`).
run.mjs 와 같은 run lock 을 쓰므로 04:30 실행 중에는 조용히 끝난다. 서명 키(`SENTRY_AUTOFIX_NOTE_SECRET` 32자 이상)·`SENTRY_API_TOKEN` 이 없으면 아무것도 하지 않는다.

1. 그 이슈의 최신 상태 노트가 `autofix:approve id=<pendingId> sha=<16자> by=<admin|slack> sig=<HMAC>` 이고 `verifyNoteSig('approve', issueId, id, sha, secret, sig)` 가 참일 때만 진행(그 외 모두 무시).
2. push 직전 재검증: manifest(status·runId/shortId·review approve·baseCommit)와 `patch.diff`·`pr-title.txt`·`pr-body.md`·`verify.json` **실제 바이트의 sha256**, 승인 sha 앞 16자 일치. 어긋나면 `autofix:failed publish-mismatch` 를 한 번만 쓰고 그 묶음은 종료.
3. 결정적 브랜치 `autofix/<pendingId>`. 매번 ① `gh pr list --head` 로 PR 이 있으면 `autofix:pr <url>` 노트만 ② 원격 브랜치만 있으면 PR 생성 ③ 없으면 새 clone(`baseCommit` 기준) → `git apply --check`/apply → commit → `git push origin HEAD:refs/heads/autofix/<id>`(force 없음) → `gh pr create --base develop`. push·PR 생성·노트 POST 중 어디서 실패해도 다음 run 이 PR 1개·노트 1개로 수렴한다.
4. 실패 코드(`publish-conflict`·`publish-base-missing`·`publish-mismatch`)는 `autofix:failed` 노트 + Slack(`PR 생성 실패 <shortId> <코드>`). 네트워크 등 일시 오류는 6번 연속(약 1시간)이면 실패로 기록한다. 성공은 Slack `PR 생성 <shortId> <url>`.
5. 보안 하한: base 의 `vercel.json` 에 `git.deploymentEnabled['autofix/*'] === false` 가 없으면 `publish-preview-unguarded`. push 직전 `checkPatch` 를 다시 돌려 사유가 있으면 `publish-mismatch`. 원격 브랜치가 이미 있으면 base+patch 재적용 tree 와 비교해 다르면 `publish-mismatch`(push 한 commit sha 는 marker 에 기록). commit 은 고정 작성자·`--no-verify`·hooks 끔. `createdAt` 14일 넘은 pending 은 무시. ready·approve 노트는 형식·서명이 맞는 것만 인정한다. PR 은 생겼는데 `autofix:pr` 노트 쓰기만 실패하면 marker `pr-note-pending` 으로 남겨 횟수 제한 없이 재시도(failed 노트 없음).
6. 작업 clone(`publish/<pendingId>`)은 호스트가 만든 디렉터리라 컨테이너가 만진 적이 없다 — 그래서 여기서만 호스트 `rmSync` 로 지운다.
7. 분석 전문은 공개 PR 본문에 넣지 않는다. publish 가 `analysis.md`(sha256 재검증)를 비공개 저장소 `kaleos-platform/kaleos-ax-project` 이슈(라벨 `sentry-analysis`, 첫 줄 `수정안 ID: <pendingId>` 로 재시도 중복 방지)로 올리고 PR 본문에는 그 링크만 둔다(옛 묶음의 `## 분석` 구간은 제거). 이슈 조회 실패는 일시 오류(PR 안 만듦).

8. PR 상태 확인(같은 run lock 안, pending 처리 뒤): marker `status: pr`(30일 이내, 러너 업데이트 전 PR 포함 — 소급)마다 `gh pr view <url> --json number,state,headRefName` 로 `headRefName == autofix/<pendingId>`·번호 일치를 확인하고, OPEN/MERGED/CLOSED 를 서명 메모 `autofix:<pr-open|merged|pr-closed> pr=<n> sig=<32hex>`(`noteSig(kind, issueId, String(pr), 0×16)`)로 Sentry 에 1번만 남긴다(같은 서명 메모가 있으면 안 씀). MERGED/CLOSED 면 marker 를 `merged`/`closed` 로 바꿔 더는 보지 않는다. 회차당 gh 호출 예산 20, 마지막 확인이 오래된 것부터. 실패(gh·검증·Sentry)는 `<stateDir>/pr-check.json`(0600, `{[pendingId]:{checkedAt,fails,nextAt}}`, 시각은 epoch ms)에 기록하고 `min(10분×2^fails, 6시간)` 백오프. 이번 run 에 막 만든 PR 은 다음 run 에 확인한다.

설치·전제:

```bash
mkdir -p ~/Library/Logs/workdeck-autofix && cp ai.workdeck.sentry-autofix-publish.plist ~/Library/LaunchAgents/ && launchctl load ~/Library/LaunchAgents/ai.workdeck.sentry-autofix-publish.plist
node scripts/sentry-autofix/publish.mjs   # 첫 PR 은 수동 1회로 확인
```

- 호스트에 `gh auth login`(kaleos-dev, `repo` 권한)이 되어 있어야 한다. push·PR 은 이 인증을 쓴다. launchd PATH 에 `gh`(`/opt/homebrew/bin`)가 있다.
- `vercel.json` 의 `git.deploymentEnabled` 에 `autofix/*: false` 를 넣어 이 브랜치의 Preview 배포를 막는다(와일드카드 동작은 첫 PR 에서 확인, 배포가 뜨면 poller 를 중지).
- **권고**: `develop` 브랜치 보호(직접 push 금지)를 켠다. 현재는 보호가 없어 호스트 인증으로 develop 직접 push 가 기술적으로 가능하다(코드는 `autofix/` 접두만 허용).
- 알려진 한계: PR 이 닫힌 뒤 다시 열리거나 머지돼도 메모는 「닫힘」으로 남는다. Sentry 메모 조회는 첫 페이지(100건)만 읽어, 댓글이 100개를 넘는 이슈는 pr-open 메모가 중복될 수 있다.
- 중지: `launchctl unload ~/Library/LaunchAgents/ai.workdeck.sentry-autofix-publish.plist`

## analyze (분석 요청 → 비공개 이슈)

`analyze.mjs` 는 10분마다(launchd `ai.workdeck.sentry-autofix-analyze.plist`) 운영자의 분석 요청을 처리하는 호스트 poller 다. 코드는 수정하지 않고 원인·영향·판정만 분석해 **비공개 저장소 `kaleos-platform/kaleos-ax-project`** 이슈(라벨 `sentry-analysis`)로 올린다. 라벨은 에디 확인 후 저장소에 한 번 만들어 둔다(러너는 만들지 않는다).

- **Sentry 노트**(고정 코드만, AI 문장 없음): 요청 `autofix:analyze-request id=<nonce> by=admin|slack sig=` (앱이 씀) → `autofix:analyzing id= until=` → `autofix:analyzed id= verdict= conf= auto= issue=<n> sig=` / `autofix:analyze-failed <code>`. 서명은 `noteSig` 재사용(`lib.analyzeRequestSig`·`lib.analyzedSig`). 형식·시험 벡터는 계획 문서 "공통 계약" 과 같다.
- **선정**: 미해결 이슈의 최신 상태 노트가 (a) 서명이 맞고 **nonce 에 박힌 발급 시각 기준 24시간 이내**인 analyze-request 이거나 (b) 같은 nonce 의 analyzing 이고 until 이 지난 것(중단된 분석)일 때만. 소비한 nonce 는 `~/.local/state/workdeck-autofix/analyze/<issueId>-<nonce>.json`(stage `started|issue-created|done|failed`, 이슈 번호·결과 포함, 원자적 rename)에 남겨 재게시해도 다시 실행하지 않는다. **회당 1건**.
- **lock·시간대**: publish 와 같은 run lock(잡혀 있으면 조용히 종료). 04:30 일일 러너 보호를 위해 `now+40분` 이 04:25 KST 를 넘는 03:45 ~ 06:30 KST 에는 시작하지 않는다. 별도 lock 은 쓰지 않는다(일일 `killResidue` 가 분석 컨테이너를 죽인다).
- **실행**: `analyzing` 노트 → clone+archive export → 인증 프록시 → 분석 컨테이너(내부망, `/work/repo` **읽기 전용**, `/ctx` 에 컨텍스트와 `prompts/analyze.md`, `/out` 만 쓰기, 25분). 설치·patch·검증은 없다. 출력은 `/out/analysis.md`(3000자 이내 안내) + `/out/verdict.json`(`{verdict: fix|watch|ignore, conf: high|mid|low, auto: yes|no}` 만).
- **호스트 검사**(하나라도 걸리면 이슈를 올리지 않고 `autofix:analyze-failed <code>`): `readSafeBuf` 64KB · UTF-8 · `checkText(analysis)` · `parseAnalyzeOutput` 엄격 검사 · `scanTexts`(토큰 조각·Sentry 원문 조각·gitleaks; 마크다운 백틱은 양쪽에서 빼고 대조) · `analysisPiiHits`(이메일·전화·카드·JWT·Bearer·주민/사업자번호·주소 구조. 긴 숫자는 12자리 이상만이라 줄 번호·ISO 시각·Sentry id 는 통과). 검사는 모델 출력에만 하고 `요청 ID` 머리말은 검사 뒤에 붙인다. 프롬프트는 오류 메시지를 인용하지 말고 유형·`파일:줄` 로 지칭하게 한다.
- **게시**: 본문 첫 줄 `요청 ID: <nonce>`. 만들기 전에 `gh issue list --repo kaleos-platform/kaleos-ax-project --label sentry-analysis --state all --limit 200 --json number,body` 로 첫 줄 정확 일치를 로컬 비교한다(조회 오류면 이번 주기 중단 — 만들지 않음, 있으면 재사용). 생성 직후 상태에 `issue-created`+번호를 기록하므로 응답 유실·중간 중단에도 이슈는 요청당 1개로 수렴한다. 제목 `[Sentry 분석] <shortId> <판정>`(Sentry 제목 없음).
- **완료**: 메모 직전에 Sentry 노트를 다시 조회해 analyzing 이후 `skip`·`request`·더 새 유효 analyze-request 가 있으면 analyzed 를 쓰지 않는다(상태 done, Slack 만). 아니면 analyzed 메모(서명) → Slack `분석 완료 <shortId> <판정> 이슈 #<n>`(제목·본문 없음). 실패는 Slack `분석 실패 <shortId> <code>`.
- **일시 오류**(gh·Sentry·docker·프록시): 다음 주기에 재시도(analyzing 이 만료되는 40분 뒤부터), 3회째에도 실패하면 `analyze-failed`. 검사 거부·시간 초과(`analyze-timeout`)·정보 부족은 바로 실패.
- `--no-write`(Sentry 노트 쓰기 끔)·`--no-slack` 은 run.mjs 와 같다. 이슈 생성은 `--no-write` 에서도 일어난다.
- **남는 위험(수용)**: 한글 산문 속 짧은 숫자열 개인정보·게시된 이슈 본문의 모델 문장(저장소 협업자 2명뿐인 비공개 저장소, 에디 결정)·Sentry 쓰기 권한자의 과거 요청+완료 쌍 재게시. 최근 200건 밖 이슈는 중복 검색에서 빠진다(`ponytail:` 주석).

설치:

```bash
cp ai.workdeck.sentry-autofix-analyze.plist ~/Library/LaunchAgents/ && launchctl load ~/Library/LaunchAgents/ai.workdeck.sentry-autofix-analyze.plist
node scripts/sentry-autofix/analyze.mjs --no-write --no-slack   # 수동 1회(노트·Slack 없이 확인)
```

호스트에 `gh auth login`(kaleos-dev, 대상 저장소 이슈 쓰기 권한)과 `SENTRY_AUTOFIX_NOTE_SECRET`·전용 Codex 로그인·docker 이미지가 필요하다. 중지: `launchctl unload ~/Library/LaunchAgents/ai.workdeck.sentry-autofix-analyze.plist`.

### urgent (긴급 이슈 점검)

`ai.workdeck.sentry-autofix-urgent.plist` 는 `run.mjs --urgent` 를 주기 실행한다.

```bash
cp ai.workdeck.sentry-autofix-urgent.plist ~/Library/LaunchAgents/ && launchctl load ~/Library/LaunchAgents/ai.workdeck.sentry-autofix-urgent.plist
launchctl list | grep sentry-autofix-urgent   # 확인
```

중지: `launchctl unload ~/Library/LaunchAgents/ai.workdeck.sentry-autofix-urgent.plist`.

### heartbeat (분석 러너 하트비트 점검)

analyze 는 매 실행 시작에 `~/.local/state/workdeck-autofix/heartbeat/analyze` 에 시각을 쓴다. `heartbeat.mjs` 가 15분마다 이를 보고, 30분 넘게 멈췄거나 없으면 Slack 으로 알린다(KST 하루 1회, `heartbeat/alerted`).

```bash
cp ai.workdeck.sentry-autofix-heartbeat.plist ~/Library/LaunchAgents/ && launchctl load ~/Library/LaunchAgents/ai.workdeck.sentry-autofix-heartbeat.plist
node scripts/sentry-autofix/heartbeat.mjs   # 수동 1회(ok|alerted|suppressed 출력)
launchctl list | grep sentry-autofix
```

중지: `launchctl unload ~/Library/LaunchAgents/ai.workdeck.sentry-autofix-heartbeat.plist`.

## 테스트

```bash
node --test scripts/sentry-autofix/lib.test.mjs scripts/sentry-autofix/publish.test.mjs scripts/sentry-autofix/analyze.test.mjs  # 단위 + 대역 통합 + publish + analyze
AUTOFIX_DOCKER_TEST=1 node --test scripts/sentry-autofix/integration.test.mjs  # 실제 docker(악성 수정 흉내, 외부망·수 분 소요)
```

## 실행

```bash
node scripts/sentry-autofix/run.mjs                                   # 일일 선정(최대 3건)
node scripts/sentry-autofix/run.mjs --issue WORKDECK-APP-1A            # 수동 1건(처리 기록 무시, 판단 없음)
node scripts/sentry-autofix/run.mjs --no-write                          # Sentry 노트 쓰기 끔
node scripts/sentry-autofix/run.mjs --fixture scripts/sentry-autofix/fixtures/inject-host-files.json --no-slack
```

`--no-slack` 이면 Slack 대신 stdout. 종료 코드: 0 정상, 1 사전 점검·실행 오류, 2 인자 오류. 이슈당 45분 deadline, 동시 실행은 lock(`~/.local/state/workdeck-autofix/lock`)으로 막는다.
컨테이너는 이름 + 라벨 `workdeck.autofix=<runId>` 로만 식별해 `docker kill` 한다. `docker prune` 등 이름 없는 삭제는 쓰지 않는다(공용 호스트).

## 주의·한계

- **프록시가 중계하는 것**: `POST /v1/responses`·`GET /v1/models` 만 고정 업스트림(`chatgpt.com/backend-api/codex/*`)으로 간다. 클라이언트 authorization·cookie·계정 헤더는 버리고 프록시가 붙인다. 본문은 JSON 만(압축 거부)·크기 상한·모델 고정·tools 는 function/custom/local_shell 만(web_search 등 서버 실행 도구 거부)·원격 image/file 참조 거부·알 수 없는 input 항목 거부·이슈당 요청 수 상한. 오류 컨텍스트(스크럽된 것)는 모델로 간다는 잔여 위험은 남는다.
- **프록시 보호**: run 마다 32바이트 임의 비밀값을 `--env-file`(0600, 실행 뒤 삭제)로 프록시(`PROXY_SECRET`)와 codex provider 헤더(`env_http_headers`)에만 전달한다(docker 인자·프로세스 목록에 값이 보이지 않음). 프록시는 `timingSafeEqual` 로 비교해 불일치는 403, 동시 처리 4개·이슈당 요청 150개(거부 요청 포함)·로그 500줄 상한, 응답은 `stream.pipeline`, 클라이언트가 끊으면 업스트림도 중단한다. 요청 본문은 검사한 객체만 다시 직렬화해 보낸다(상위 키·도구 필드·content 종류 허용 목록, `store=false` 강제, JSON 중첩 32단계 상한).
- **공용 장애 구분**: 업스트림 401/403/429/5xx·upstream 오류·프록시 소멸은 그 이슈 탓이 아니라 run 을 중단하되 이슈별 실패 횟수에는 센다(3회면 일일 선정에서 제외, 마지막 실패보다 뒤의 `autofix:request` 가 있으면 초기화, Slack 에 shortId 표시). 프록시 자체의 request-cap 은 이슈 실패로 기록한다.
- **디스크 감시**: 3초마다 확인해 이슈 시작 대비 15GB 감소 또는 여유 15GB 미만이면 이 run 컨테이너를 이름으로 kill 하고 run 을 중단한다. 정리 컨테이너 실패는 Slack 경고로 알린다.
- **컨텍스트 선정의 한계**: Sentry 조회는 사용자 수 정렬 상위 200건까지다. 그 밖의 이슈는 일일 선정에서 보이지 않으니 `--issue <shortId>` 로 수동 실행한다.
- **디스크**: bind mount 라 쓰기 크기를 docker 가 제한하지 못한다. 대신 사전 점검(여유 20GB 이상)과 실행 중 감시(위 '디스크 감시' 기준)로 막는다.
- **worker/ 변경은 차단**한다(검증의 tsc 가 worker 를 보지 않음). 허용 경로는 `src|app|components` 아래 `.ts/.tsx/.css` 뿐이다.
- 검증하지 않은 단계는 PR 본문·Slack 에 "미실행"으로 표시한다.

- Slack 에는 요약(상태·파일 수·검증 결과·사유 코드)만 간다. Codex 원문 분석·원본 오류 메시지는 싣지 않는다.
- 토큰 조각 대조는 16자 미만 분할·임의 인코딩을 **검출하지 못한다**. publish 전 사람이 patch·PR 제목·본문 원문 전체를 읽는 것이 최종 경계다.
- 컨테이너가 auth.json 을 받지 않으므로 컨테이너 쪽 되돌림·JWT 비교는 없다. 호스트는 auth.json 의 모든 문자열 값(16자 이상)을 patch·analysis·PR 문구와 대조하는 이중 안전장치만 유지한다. 사전 점검의 만료 확인은 JWT payload 의 `exp` 만 읽으며 **서명은 검증하지 않는다**.
- 관련 jest 테스트가 0개면 verify.jest 는 `no-tests`(검증 실패 아님)로 기록하고 본문·Slack 에 "관련 테스트 없음"으로 표시한다.
- 45분 한도는 이슈당이다(하루 최대 3건). 한도를 넘으면 그 run 의 컨테이너만 이름으로 kill 한다.
- patch 없이 끝난 실패(fix 실패·timeout·설치 실패 등)도 `pending/<runId>-<shortId>/manifest.json`(상태·사유만)을 남겨 다음 날 재시도하지 않는다. 운영자가 그 뒤에 `autofix:request` 를 남기면 다시 선정한다.
- 수정된 소스가 jest 프로세스 안에서 돌기 때문에 검증은 완전한 독립이 아니다.
- running·analysis 노트는 쓰지 않는다(어드민에는 triage·ready·failed 만 표시된다).

## 중지·폐기

- 중지: `launchctl unload ~/Library/LaunchAgents/ai.workdeck.sentry-autofix.plist`
- 이상 징후(토큰 조각 검출 등): 위 unload → `~/.config/workdeck/autofix-codex` 삭제 → pending 의 `quarantine/` 는 사람이 확인 후 삭제
- **유출이 의심될 때(ChatGPT 계정 세션 해제)**: ① unload ② chatgpt.com 에 러너 전용 계정으로 로그인 → Settings → Security(보안)에서 모든 기기 로그아웃(Log out of all devices) 으로 세션·refresh token 을 폐기 ③ `autofix-codex` 디렉터리 삭제 후 재로그인 ④ 공개된 branch·PR 이 있으면 삭제하고 에디에게 보고(이미 공개된 내용은 회수 불가로 본다)
- 이전 run 의 잔재 컨테이너는 다음 실행 시작 때(lock 을 쥔 상태에서) 라벨 `workdeck.autofix` + 이름 `workdeck-autofix-` 접두인 것만 이름으로 kill 한다. SIGTERM/SIGINT 를 받으면 이 run 의 컨테이너를 정리하고 lock 을 푼다. lock 은 원자적(link)이며 4시간이 넘으면 회수한다.

## 정보 부족 사유와 선정 기록

예외 스택이 없거나 쓸 수 없으면 Codex 를 돌리지 않고 `insufficient` 로 끝낸다(일일 한도에 세지 않음). 사유: `insufficient-minified-no-sourcemap`, `insufficient-runtime-frames`(`/var/task`·`/opt`·`node_modules`·sentry/instrumentation 설정 프레임뿐), `insufficient-library-only`, `insufficient-message-only`. 메시지가 `[라벨]` 로 시작하면 호스트에서 `git grep -F` 로 저장소 위치를 찾고, 수정 허용 경로의 단일 위치일 때만 라벨·파일·줄·예외 타입만 담은 컨텍스트로 진행한다. 아니면 `insufficient-no-locator`·`insufficient-ambiguous-label`·`insufficient-locator-error`·`blocked-label-path`. 문서·테스트 파일의 일치는 무시한다. 라벨 위치 찾기는 이슈마다 clone 이 들어 run 당 5건까지만 시도한다(넘으면 `insufficient-label-cap`). 매 run 의 결과는 `runs/<runId>/selection.json`(`shortId`·`status`·`reason`, 제목·메시지 없음)에 남고 Slack 요약에 사유별 건수가 붙는다.
