# Hermes 연결기

메신저 전용 Hermes(`emily-hermes-messenger`)와 같은 네트워크 네임스페이스(`network_mode: "service:emily-hermes-messenger"`)에서 도는 사이드카다. 계획: `docs/superpowers/plans/2026-12-08-hermes-connector-netns.md`, 계약: `docs/agent/messenger-gateway.md`.

하는 일: Workdeck 에서 작업 하나를 claim → Hermes `/v1/runs` 로 실행 → 결과를 제출. 작업이 도는 동안에만 Hermes 의 MCP 호출을 `127.0.0.1:RELAY_PORT` 중계로 받아 그 작업의 자격(`wdk_turn_`)을 붙여 Workdeck `/api/mcp/*` 로 넘긴다. 활성 작업이 없으면 중계는 409.

## 실행

```bash
cd worker && npm run hermes-connector   # tsx src/hermes-connector/index.ts
```

환경 변수: `WORKDECK_API_URL`, `HERMES_CONNECTOR_TOKEN`(에이전트에 묶인 `wdw_`), `HERMES_API_URL`(기본 `http://127.0.0.1:8642`), `HERMES_API_KEY`, `RELAY_PORT`(기본 18765, 바인드는 `127.0.0.1` 고정), `RELAY_SECRET`(32바이트 이상, 아니면 시작 실패), `HERMES_CONNECTOR_WORKER_ID`, `STATE_DIR`(기본 `/state`, 영속 볼륨), `WORKDECK_PROTECTION_BYPASS`(선택 — Vercel 미리보기 SSO 우회. 있으면 Workdeck 호출과 중계 upstream 요청에 `x-vercel-protection-bypass` 로 붙인다. 클라이언트가 보낸 같은 헤더는 버린다).

실행기: 소스가 `.js` 확장자로 import 하므로 Node 의 strip-types(`--experimental-strip-types`)로는 돌지 않는다. `tsx` 가 필요하다(`node:22-alpine` 에 tsx 를 어떻게 넣을지는 Step 4 통합 때 정한다).

## Hermes api_server 계약 (`/opt/hermes-agent/gateway/platforms/api_server_runs.py`, 2026-12-08 읽기 전용 확인)

- `POST /v1/runs`: 본문 `{input, session_id}`(`input` 은 문자열 또는 메시지 배열). 응답 202 `{run_id, status, replayed}`.
- `Idempotency-Key`(1~255자 가시 ASCII): 같은 키 + **같은 본문(+세션 키 헤더)** 이면 같은 `run_id` 를 돌려준다(`Idempotency-Replayed: true`). 본문이 다르면 409(`idempotency_key_conflict`). 예약은 SQLite(`runs_idempotency.db`)에 24시간 남는다. 그래서 `run-state` 는 start 입력(프롬프트·이미지)까지 저장한다.
- `GET /v1/runs/{id}`: `status` = queued·running·stopping·waiting_for_approval(진행 중) / completed·failed·cancelled·interrupted(종료). 종료 시 `output`(completed) 또는 `error`(failed). 게이트웨이가 재시작돼 주인이 사라진 run 은 조회 시 `interrupted` 가 된다.
- `POST /v1/runs/{id}/stop`: 활성이면 `{status:"stopping"}`, 이미 종료면 현재 상태, 이 프로세스에서 활성이 아니면 409(`run_not_active`).
- 인증: `Authorization: Bearer <API_SERVER_KEY>`.
- 이미지: `input` 의 마지막 메시지 `content` 배열(`text`·`image_url` 파트)로 보낸다. `/v1/runs` 가 이 파트를 모델까지 전달하는지는 측정 전이다(Step 4 통합 확인).

## 동작 규칙

- 세션은 작업마다 새로(`session_id = turn:<turnId>`). `sessionKey` 는 로그에만 쓴다.
- 직렬 1개, fail-closed: run 종료를 확인하기 전에는 다음 작업을 claim 하지 않는다. deadline 이 지나면 stop 후 종료될 때까지 계속 폴링하고 작업은 실패로 제출한다.
- `STATE_DIR/active-run.json` 은 `start` 요청 **전에** `runId:null` 로 쓰고(fsync) run_id 를 받으면 채운다. 시작 시 남아 있으면: runId 가 있으면 stop → 종료 확인(409 `run_not_active` 도 종료) → 작업을 실패로 제출 → `runEnded` → 파일 삭제. runId 가 없으면 아래 "runId 를 잃은 복구". 연결기가 스스로 파일을 지우는 경우는 종료를 확인했을 때뿐이다.
- Hermes 에 연속 10회(약 30초) 닿지 않으면 exit(1) — 메신저 Hermes 가 재생성돼 네임스페이스가 바뀐 경우 연결기가 옛 네임스페이스에 남지 않는다.
- SIGTERM: 새 claim 중단, 진행 중 작업은 제출 후 종료(롤백 drain).
- 중단·실패로 끝난 run 은 5초 유예 뒤 상태를 한 번 더 확인하고 나서 제출·다음 claim 을 한다(Hermes 가 종료 상태를 에이전트 작업이 완전히 끝난 뒤에 기록하는지 확신할 수 없다. `_execute_run` 은 executor 반환 뒤에 기록하지만 CancelledError 경로는 스레드가 남을 수 있다).
- start 가 400·413·422 로 거절되면 run 이 없으므로 작업을 실패로 제출하고 state 를 지우고 계속한다. 409·5xx 는 확정 불가라 state 를 남긴다. status·stop·health 의 5xx 와 health 의 4xx 는 연결 실패와 같이 센다.
- **실행 칸(fail-closed, 2단계 A):** 서버는 에이전트(와 분리 모드의 신뢰 등급)마다 Hermes run 을 하나로 묶는다. 칸은 연결기가 `POST /api/agent-turns/:id/run-ended` 로 "run 종료 확인"을 알릴 때만 비고, 턴이 취소·기한 만료로 FAILED 가 돼도 busy 로 남는다. 그래서 연결기는 어떤 경로로 끝나든(정상·취소·거절·시작 전 중단) 마지막에 `runEnded` 를 보내고, 끝내 못 보내면 `endPending` 기록을 남겨 다음 claim 없이 그것만 재시도한다.
- **취소 전파:** `hermes.start` 직전에 서버 턴 상태(`GET /api/agent-turns/:id`)가 RUNNING 인지 확인하고(아니면 start 안 함), 실행 중에는 10초마다 확인하며 RUNNING 이 아니면 stop 한다. 완료를 관측하면 제출 전에 한 번 더 보고 RUNNING 이 아니면 결과를 제출하지 않는다. 턴 상태를 3번 연속 못 읽으면 stop 하고 실패로 제출한다.
- **알려진 한계:** 시작 전 확인과 `hermes.start` 사이(수백 ms)에 취소되면 막지 못한다. start 직후 첫 상태 확인이 바로 stop 하지만 그 사이 도구 호출이 일어날 수 있다.
- **pre-start 기록:** claim 직후 `{turnId, phase:'pre-start'}` 를 쓰고 start 직전에 `runId:null` 기록으로 바꾼다. 복구 시 pre-start 기록은 run 이 없음이 보장돼 실패 제출 + `runEnded(false)` 로 칸을 푼다.
- **Hermes 재시작 뒤 복구:** `status` 404(소유 기록 없음)는 종료 여부 미확인이라 stop 을 보낸다. stop 이 409·404 면 종료로 본다. 404 인데 stop 이 받아들여지면 확정할 수 없어 uncertain 으로 막는다.
- **runId 를 잃은 복구:** `start` 를 다시 보내지 않는다(도구 있는 Hermes 에서는 새 run 이 될 수 있다). 실패로 제출하고 `runEnded({uncertain:true})` 로 서버가 그 칸을 막게 한다. 관리자가 Hermes 쪽을 확인한 뒤 `scripts/agent-lane.ts clear` 로 푼다(사유 필수·감사 기록). 이 연결기는 30분마다 "칸 막힘" 로그를 남기고, 서버 크론(`agent-gateway-tick`)이 30분 넘게 막힌 칸을 Slack 으로 알린다.
- `RELAY_DISABLED=1`: 중계를 열지 않는다(도구 있는 운영 Hermes 용 — 작업 자격을 Hermes 에 넘기지 않는다). 이때 `RELAY_SECRET` 은 필요 없다.
- 폴링 3초. submit 은 네트워크 실패 시 같은 본문으로 최대 3회.

## 운영 절차

- compose 의 `emily-hermes-connector` 에는 `stop_grace_period: 22m` 가 필요하다(작업 deadline 20분 + 여유). 기본 10초면 `docker compose stop` 이 SIGKILL 로 SIGTERM drain 을 끊는다.
- 두 번째 SIGTERM/SIGINT 는 drain 을 포기하고 즉시 종료(130)한다.

- 메신저 Hermes 를 재시작·재생성할 때는 항상 두 서비스를 함께: `docker compose -f docker-compose.hermes.yml up -d --force-recreate emily-hermes-messenger emily-hermes-connector`. 연결기만 재시작하는 것은 허용.
- 확정 불가 복구: 두 서비스를 함께 재생성(Hermes 재시작 시 run 은 사라진다) → `STATE_DIR/active-run.json` 삭제.

## 통합 확인 결과 (2026-12-09, 맥미니 · Vercel 미리보기 · dev QA Space 검증 에이전트)

| 항목                      | 결과                                                                                                                                          |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 운영 에밀리 영향          | 없음 — `emily-hermes` 시작 시각 변화 없음(재시작 0회), 운영 config·auth 미변경                                                                |
| 모델 인증                 | 메신저 Hermes 홈에 별도 ChatGPT 기기 코드 로그인(`openai-codex`, label `messenger`)                                                           |
| 격리                      | 호스트·운영 에밀리·같은 네트워크·다른 네트워크 컨테이너에서 중계(18765)·Hermes API(8642) 모두 연결 거부. 메신저 컨테이너 안에서 비밀 없이 401 |
| MCP 유휴 연결             | 목록 전용 인증 적용 전: 유휴 409 → `workdeck_turn` 5분마다 parked. 적용 후: parked 0건                                                        |
| 작업 1건                  | claim → run → submit → DONE. `whoami` 감사 행(actor=검증 에이전트, requester=QA 사용자, outcome ok), 작업 자격 폐기됨                         |
| 세션 분리                 | 같은 스레드 두 번째 작업이 첫 작업 내용을 모름                                                                                                |
| fail-closed               | 긴 작업 중 `docker kill` → 재시작 후 남은 run stop·종료 확인 → 그 작업 FAILED, 상태 파일 삭제 → 그 뒤에야 대기 작업 claim(DONE)               |
| drain                     | 작업 중 `docker compose stop` → 작업 DONE 제출 후 19초 만에 종료                                                                              |
| 메신저 Hermes 단독 재생성 | 연결기 exit(1) 후 옛 네임스페이스라 자동 재시작 안 됨 → 운영 절차(두 서비스 함께 `--force-recreate`)로 복구, 도구 작업 DONE                   |

미확인: 이미지 첨부의 `/v1/runs` 통과(슬랙 파일이 필요해 미리보기에서 못 함), start 직후 강제 종료(runId 없는 상태 — 단위 테스트만), 맥미니 재부팅 후 자동 기동, untrusted 작업(서버 쪽 차단은 PR #1834 테스트로 확인됨).
후속 반영(12-09): 연결기 이미지 `aml-hermes-connector`(`~/aml/Dockerfile.hermes-connector`, node:22-alpine + tsx)로 바꿔 중계가 기동 1초 안에 뜬다. 재생성 후 작업 DONE, parked 0건.
