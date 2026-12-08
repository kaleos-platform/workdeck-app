# Hermes 연결기

메신저 전용 Hermes(`emily-hermes-messenger`)와 같은 네트워크 네임스페이스(`network_mode: "service:emily-hermes-messenger"`)에서 도는 사이드카다. 계획: `docs/superpowers/plans/2026-12-08-hermes-connector-netns.md`, 계약: `docs/agent/messenger-gateway.md`.

하는 일: Workdeck 에서 작업 하나를 claim → Hermes `/v1/runs` 로 실행 → 결과를 제출. 작업이 도는 동안에만 Hermes 의 MCP 호출을 `127.0.0.1:RELAY_PORT` 중계로 받아 그 작업의 자격(`wdk_turn_`)을 붙여 Workdeck `/api/mcp/*` 로 넘긴다. 활성 작업이 없으면 중계는 409.

## 실행

```bash
cd worker && npm run hermes-connector   # tsx src/hermes-connector/index.ts
```

환경 변수: `WORKDECK_API_URL`, `HERMES_CONNECTOR_TOKEN`(에이전트에 묶인 `wdw_`), `HERMES_API_URL`(기본 `http://127.0.0.1:8642`), `HERMES_API_KEY`, `RELAY_PORT`(기본 18765, 바인드는 `127.0.0.1` 고정), `RELAY_SECRET`(32바이트 이상, 아니면 시작 실패), `HERMES_CONNECTOR_WORKER_ID`, `STATE_DIR`(기본 `/state`, 영속 볼륨).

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
- `STATE_DIR/active-run.json` 은 `start` 요청 **전에** `runId:null` 로 쓰고(fsync) run_id 를 받으면 채운다. 시작 시 남아 있으면: runId 가 없으면 같은 키·본문으로 재전송해 run 을 확정 → stop → 종료 확인 → 작업을 실패로 제출 → 파일 삭제. 확정하지 못하면(Hermes 응답 없음) claim 하지 않고 로그만 남긴다. 연결기가 스스로 파일을 지우는 경우는 종료를 확인했을 때뿐이다.
- Hermes 에 연속 10회(약 30초) 닿지 않으면 exit(1) — 메신저 Hermes 가 재생성돼 네임스페이스가 바뀐 경우 연결기가 옛 네임스페이스에 남지 않는다.
- SIGTERM: 새 claim 중단, 진행 중 작업은 제출 후 종료(롤백 drain).
- 폴링 3초. submit 은 네트워크 실패 시 같은 본문으로 최대 3회.

## 운영 절차

- 메신저 Hermes 를 재시작·재생성할 때는 항상 두 서비스를 함께: `docker compose -f docker-compose.hermes.yml up -d --force-recreate emily-hermes-messenger emily-hermes-connector`. 연결기만 재시작하는 것은 허용.
- 확정 불가 복구: 두 서비스를 함께 재생성(Hermes 재시작 시 run 은 사라진다) → `STATE_DIR/active-run.json` 삭제.
