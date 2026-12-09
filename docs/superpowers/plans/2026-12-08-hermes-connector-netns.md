# Hermes 연결기 (Task 8, 대안 C: 메신저 전용 Hermes + 네임스페이스 공유 사이드카) 구현 계획

> 상위 계획: `docs/superpowers/plans/2026-12-07-messenger-agent-gateway-phase1.md` Task 8. 이 문서가 그 Task 8 을 대체한다.
> 측정 근거: `docs/agent/spikes/2026-12-hermes-relay-network.md` (Task 0, 2026-12-08). 에디 결정(2026-12-08): 대안 C 채택, 메신저 전용 Hermes 분리.

**Goal:** 맥미니에 메신저 전용 에밀리 Hermes 를 하나 더 띄워 Workdeck 의 hermes 실행기 작업을 실행하고 결과를 돌려준다. 맥미니로 들어오는 연결은 열지 않고, 작업 자격은 그 전용 컨테이너 안에서만 닿는 중계를 거친다. 운영 에밀리(`emily-hermes`)의 설정·컨테이너는 바꾸지 않는다.

## 구조

- `emily-hermes-messenger`: 운영 에밀리와 같은 이미지(`aml-emily-hermes:latest`), **별도 Hermes 홈**(`~/aml/config/hermes-messenger`). 켜는 플랫폼은 api_server 하나, MCP 는 `workdeck_turn` 하나, Hermes 고유 도구(터미널·파일·웹) 없음. 슬랙·텔레그램 토큰, gws·notion·작업 폴더 마운트 없음. 페르소나 파일만 읽기 전용으로 마운트.
- `emily-hermes-connector`: `network_mode: "service:emily-hermes-messenger"`. 중계는 `127.0.0.1` 에만 바인드. 같은 compose 의 `emily-hermes-cli` 가 이미 같은 방식(`service:emily-hermes`)을 쓴다.
- 분리 이유(Codex 리뷰): 운영 에밀리 안에 붙이면 슬랙·크론 경로의 터미널 도구가 메신저 작업이 도는 동안 그 요청자 자격을 빌려 쓸 수 있고, 중계 비밀이 Hermes 설정에 있어 막을 수 없다. 전용 컨테이너에는 터미널이 없고 다른 경로도 없다.
- 남는 비용: 컨테이너 하나 더(메모리), 메신저 에밀리는 운영 에밀리의 장기 기억·대화·웹 검색을 쓰지 않는다. 각 작업은 서버가 만든 입력만 본다(아래 세션 결정).

## 결정

- **세션은 작업마다 새로**: Hermes `session_id` = `turn:<turnId>`. claim 의 `sessionKey`(스레드 단위 재사용)를 Hermes 세션으로 쓰지 않는다. runbook 의 "실행기는 이번 turn 입력 외 저장 대화를 불러오지 않는다" 계약을 지키고, 이전 작업의 지시·도구 결과가 다시 들어오지 않게 한다. `sessionKey` 는 로그에만 쓴다(`X-Hermes-Session-Key` 로 보내지 않는다 — 장기 기억 범위가 묶이고 Idempotency 지문이 바뀐다).
- **실패 시 닫힘(fail-closed)**: 진행 중 run 이 끝났음(completed/failed/cancelled/interrupted)을 확인하기 전에는 다음 작업을 claim 하지 않는다. deadline 경과 → stop 요청 → 종료 상태가 될 때까지 계속 폴링(작업은 FAILED 제출, 중계는 비활성).
  - 상태 파일(`/state/active-run.json`)은 **`start` 요청 전에** `{turnId, idempotencyKey, runId: null}` 로 먼저 쓰고(fsync), run_id 를 받으면 채운다. 그래서 run 생성 직후 연결기가 죽거나 응답이 유실돼도 파일이 남는다.
  - 시작 시 파일이 있으면: runId 가 있으면 그 run 의 종료를 확인한다. runId 가 없으면 같은 Idempotency-Key 로 `/v1/runs` 를 다시 보내 같은 run_id 를 돌려받는지로 확정한다 — Hermes 가 키 재사용을 같은 run 으로 처리하는지는 구현 때 `api_server_runs.py` 로 확인하고, 아니면 이 경로는 아래 "확정 불가" 로 간다.
  - 확정 불가(Hermes 응답 없음, run 을 특정할 수 없음): claim 을 멈추고 중계를 비활성으로 둔 채 로그만 남긴다. 복구는 README 절차: 메신저 Hermes·연결기를 함께 재생성(Hermes 재시작 시 run 은 사라진다) → 파일 삭제. 연결기가 스스로 파일을 지우지 않는다.
- **중계는 run 과 결합하지 않는다**: Hermes MCP 헤더는 정적이라 run 별 자격을 줄 수 없다. 대신 전용 컨테이너 + 직렬 1개 + 위 fail-closed 로 "활성 자격을 쓰는 run 은 항상 그 작업의 run" 을 보장한다. 활성 작업이 없을 때 중계는 409.
- **메신저 Hermes 모델 인증**: 운영 에밀리와 같은 provider(openai-codex)를 쓰되 **별도 ChatGPT 로그인**으로 한다(메신저 Hermes 홈의 `auth.json`, 기기 코드 로그인). 운영 `auth.json` 공유·프로필 fallback 은 금지 — refresh 토큰이 1회용이고 프로필/root 잠금 대상이 달라 갱신이 겹치면 운영 에밀리가 로그아웃될 수 있다(Hermes 소스 `hermes_cli/auth_codex.py:145`, `agent/credential_pool.py:1382` 근거). Orca 대체는 검토 후 제외(봇 결과 API·MCP 전용 도구 제한 문서가 없고 슬랙이 Orca Cloud 를 경유한다).
- Hermes 코드는 고치지 않는다. `~/aml` 설정·compose 만 추가한다.

## 선행 수정 (Workdeck, PR #1834 최종 리뷰 보류 항목)

연결기보다 먼저 같은 브랜치에 넣는다.

1. `app/api/agent-turns/claim/route.ts`: claim 뒤 재확인(`loadMessengerAgents`·`requesterStillAllowed`)이 예외를 던지면 `finishTurn(FAILED)` 후 `{turn:null}`. 지금은 500 이 나고 작업이 자격 발급된 채 RUNNING 으로 남는다.
2. 같은 곳: `agent.executor !== t.executor` 이면 FAILED. 에이전트가 없거나 비활성이면 공개 스레드에 "권한 없음" 대신 일반 실패 문구(`replyTextFor`).
3. `NOT_ALLOWED` 상수를 `src/lib/agent/turns/types.ts` 로 옮긴다(claim 라우트가 `inbound.ts` 전체를 끌어오지 않게).
4. `claim.e2e.test.ts`: 제출 뒤 `verifyTurnCredential(credential) === null` 단언 추가.
5. `agent-messenger-settings.test.tsx`: 이미 hermes 인 에이전트 저장 시 body 에 persona·model 이 없는지 테스트.
6. `AbortSignal.any` 는 Node 20.3 이상 — 배포 Node 버전 확인만(결과를 PR 에 적음).

## 연결기 파일

- Create: `worker/src/hermes-connector/{index,relay,hermes-client,workdeck-client,run-state}.ts`, `worker/src/hermes-connector/README.md`
- Test: `worker/src/hermes-connector/__tests__/{relay,loop,hermes-client}.test.ts`
- Modify: `worker/package.json` 에 `"hermes-connector": "tsx src/hermes-connector/index.ts"`
- 외부 의존성 없음(Node `http`·`fetch`·`crypto`·`fs`). 컨테이너는 `node:22-alpine` 에서 strip-types 또는 tsx — 구현 때 동작하는 하나로 정하고 README 에 적는다.

## 인터페이스

- **환경 변수**: `WORKDECK_API_URL`, `HERMES_CONNECTOR_TOKEN`(에이전트에 묶인 `wdw_`), `HERMES_API_URL=http://127.0.0.1:8642`, `HERMES_API_KEY`, `RELAY_PORT`(기본 18765, 바인드는 `127.0.0.1` 고정), `RELAY_SECRET`(32바이트 이상, 아니면 시작 실패), `HERMES_CONNECTOR_WORKER_ID`, `STATE_DIR`(기본 `/state`).
- **relay.ts**
  ```ts
  export function createMcpRelay(o: {
    upstreamOrigin: string
    secret: string
    getActive: () => { credential: string } | null
  }): http.Server
  // X-Relay-Secret 없음/불일치(timingSafeEqual) → 401. 활성 작업 없음 → 409.
  // 통과: authorization=Bearer <turn credential>, X-Relay-Secret 제거, hop-by-hop 제외, /api/mcp/* 만 전달(그 밖 404).
  export function startRelay(server, port): Promise<void> // listen(port, '127.0.0.1') 만
  ```
- **hermes-client.ts** (`gateway/platforms/api_server_runs.py`)
  ```ts
  export interface HermesClient {
    start(i: {
      sessionId: string
      idempotencyKey: string
      prompt: string
      images: Array<{ mediaType: string; base64: string }>
    }): Promise<string> // run_id
    status(runId: string): Promise<{
      state: 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted'
      output?: string
    }>
    stop(runId: string): Promise<void>
  }
  ```
  이미지 파트가 `/v1/runs` 를 통과하는지는 측정 전이다. 통합 확인에서 실패하면 이미지는 넘기지 않고 "이미지 n개 생략" 을 프롬프트에 붙인다(첨부가 있는 작업은 이미 untrusted).
- **run-state.ts**: `read()/write(runId, turnId)/clear()` — `STATE_DIR/active-run.json`.
- **workdeck-client.ts**: `claim(workerId)`, `file(turnId, fileId)`, `submit(turnId, body)`. 헤더 `x-worker-api-key`.
- **index.ts** `runOnce(deps)`:
  1. run-state 에 남은 기록이 있으면 위 복구만 하고 끝(종료 확인되면 clear). 확정 불가면 claim 안 함.
  2. claim → files → run-state.write({turnId, idempotencyKey, runId:null}) → `setActive(credential)` → `start(sessionId='turn:'+turnId, idempotencyKey=turnId)` → run-state.write(runId) → 2초 폴링.
  3. completed → submit ok. failed 계열 → submit ok:false. deadline → stop → submit ok:false.
  4. finally: `setActive(null)`. run-state.clear 는 **종료 상태를 확인한 뒤에만**.
  - 폴링 3초, 직렬 1개(ponytail: 중계가 run 을 구분할 수 없음 — run 별 격리가 필요하면 run 마다 Hermes 인스턴스). submit 네트워크 실패는 같은 본문으로 최대 3회.
  - SIGTERM: 새 claim 중단 → 진행 중 run 을 끝까지 처리·제출(deadline 까지) → 종료. 롤백 drain 에 쓴다.
  - Hermes(`127.0.0.1:8642`)에 연속 N회(기본 10회, 30초) 못 닿으면 exit(1) — 메신저 Hermes 가 재생성돼 네임스페이스가 바뀐 경우 연결기가 옛 네임스페이스에 남지 않게 한다(복구는 아래 운영 절차).

## 메신저 Hermes 설정 (`~/aml`, 새 파일만 — 적용 직전에 에디 승인)

- `config/hermes-messenger/config.yaml`: 모델 설정은 운영 에밀리와 같게, `platforms`: api_server 만(host 127.0.0.1, 키), `mcp_servers.workdeck_turn: { url: http://127.0.0.1:18765/api/mcp/mcp, headers: { X-Relay-Secret } }`, `platform_toolsets.api_server: [workdeck_turn]`. 크론 없음.
- 페르소나 파일(SOUL 등)은 운영 홈에서 읽기 전용 마운트. 정확한 파일 목록은 구현 때 Hermes 홈 구조를 보고 정한다.
- `.env.hermes-messenger`: 모델 API 키와 api_server 키만. **슬랙 등 플랫폼 토큰을 넣지 않는다**(넣으면 같은 슬랙 봇이 두 곳에서 접속해 이벤트가 갈린다). 비밀 파일이라 커밋하지 않는다.
- compose 에 서비스 2개(`emily-hermes-messenger`, `emily-hermes-connector`) 추가. 연결기: `depends_on`, `restart: unless-stopped`, 소스 읽기 전용 마운트, `/state` 볼륨, `stop_grace_period: 22m`(작업 deadline 20분 + 여유 — 짧으면 compose stop 의 SIGKILL 이 SIGTERM drain 을 끊는다).
- **재시작 운영 절차**(README): 메신저 Hermes 를 재시작·재생성할 때는 항상 두 서비스를 함께 `docker compose -f docker-compose.hermes.yml up -d --force-recreate emily-hermes-messenger emily-hermes-connector`. 연결기만 재시작하는 것은 허용.
- 운영 `emily-hermes` 서비스·`config/hermes`·크론은 건드리지 않는다. `~/aml` 의 기존 미커밋 변경(`config/hermes/cron/jobs.json`, 다른 작업)도 건드리지 않는다.

## 단계

- [ ] **Step 1: 선행 수정 1~5** — 테스트 먼저(RED 기록) → 구현. `npx jest app/api/agent-turns src/components/integrations` + `claim.e2e.test.ts` 통과.
- [ ] **Step 2: 연결기 실패 테스트**
  ```ts
  it('relay: X-Relay-Secret 없음 → 401, upstream 미호출')
  it('relay: 비밀 맞음 + 활성 작업 없음 → 409')
  it('relay: 활성 작업 → authorization 교체, 비밀 헤더 제거, hop-by-hop 없음')
  it('relay: /api/mcp 밖 경로 → 404')
  it('startRelay: 127.0.0.1 에만 listen')
  it('RELAY_SECRET 32바이트 미만 → 시작 실패')
  it(
    'runOnce: claim → start(sessionId=turn:<id>, idempotencyKey=<id>) → completed → submit ok → setActive(null) → state clear'
  )
  it('runOnce: failed → submit ok:false, state clear')
  it('runOnce: deadline → stop → submit ok:false; 종료 확인 전엔 state 유지')
  it('runOnce: state 에 남은 run 이 running 이면 claim 하지 않음')
  it('runOnce: state 의 run 상태 확인 실패 → claim 하지 않음')
  it('runOnce: start 전에 state(runId:null) 를 먼저 씀 — start 가 throw 해도 state 남음')
  it('runOnce: state 에 runId 없음 + 같은 키 재전송 확정 실패 → claim 하지 않음, 중계 비활성')
  it('SIGTERM: 새 claim 없음, 진행 중 run 은 제출 후 종료')
  it('Hermes 연속 미도달 N회 → exit(1)')
  it('runOnce: submit 네트워크 실패 → 같은 본문 최대 3회')
  ```
- [ ] **Step 3: 구현** → `npx jest worker/src/hermes-connector` 통과, `(cd worker && npx tsc --noEmit -p tsconfig.json)` 오류 0.
- [ ] **Step 4: 통합 확인 (맥미니, 검증용 에이전트만)** — 각 결과를 README 에 붙인다. 캡처·로그 없는 항목은 미확인. 0. 통합 확인 대상은 Vercel 미리보기(dev Supabase, QA Space)다. SSO 보호는 연결기 환경 변수 `WORKDECK_PROTECTION_BYPASS` 로 우회한다(Workdeck 호출과 중계 upstream 에 헤더로 붙는다).
  1. 운영 아닌 검증용 SpaceAgent(executor=hermes)와 그 에이전트에 묶인 토큰만 발급. 운영 에밀리 에이전트 토큰은 발급하지 않는다(연결기는 그 에이전트 작업만 claim 할 수 있다).
  2. 메신저 Hermes + 연결기 기동. 운영 `emily-hermes` 컨테이너·슬랙 봇 상태가 기동 전후 같은지(컨테이너 재시작 없음, 슬랙 접속 1개).
  3. 격리: 운영 에밀리·다른 컨테이너·호스트에서 `127.0.0.1:18765`·메신저 컨테이너 IP:18765·8642 → 실패. 메신저 컨테이너 안에서 비밀 없이 → 401.
  4. 도구: 메신저 Hermes 에 "도구 목록을 말해줘" 작업 → `workdeck_turn` 도구만 보이는지.
  5. 작업 1건: claim → run → submit → 답장. ToolAuditLog 의 actorTokenId 가 `turn:<id>`(trusted) 인지. 이미지 1건으로 이미지 통과 여부 기록.
  6. 세션: 같은 스레드에서 두 번째 호출 → 첫 작업 내용을 모르는지(세션 분리 확인).
  7. fail-closed: 긴 작업 중 연결기 강제 종료(`docker kill`) → 재시작 후 남은 run 종료 확인 전 claim 0건. start 직후 강제 종료(지연 주입)로 runId 없는 state 경로도 확인. 연결기 중지 → tick 이 시간 초과 안내.
  8. 재생성: 메신저 Hermes 만 `--force-recreate` → 연결기가 exit 후 재시작되는지, 안 되면 운영 절차(두 서비스 함께)로 relay·API 연결 복구 확인. 맥미니 재부팅 뒤 두 서비스 자동 기동·연결 확인.
  9. drain: 작업 진행 중 `docker compose stop emily-hermes-connector` → 그 작업이 정상 제출된 뒤 종료되는지.
- [ ] **Step 5: 커밋·PR** — develop 대상. 운영 에밀리 에이전트로 전환(토큰 발급, `executor=hermes`)은 별도 승인.

## 롤백

순서대로:
에이전트를 먼저 workdeck/비활성으로 바꾸면 `requireAgentWorker` 가 ACTIVE hermes 조건을 못 맞춰 진행 중 작업의 제출이 403 이 된다. 그래서 drain 을 먼저 한다.

1. `docker compose stop emily-hermes-connector`(SIGTERM) — 새 claim 중단, 진행 중 작업은 제출 후 종료. 종료 후 `AgentTurn` 의 해당 에이전트 RUNNING 0건 확인.
2. 남은 QUEUED hermes 작업: tick 의 대기 시간 초과 처리로 실패·안내되는지 확인. 처리 경로가 없으면 대상 id 를 SELECT 로 확인한 뒤 `finishTurn(FAILED)` 와 같은 상태 변경을 명시적으로 수행(구현 때 tick 코드로 어느 쪽인지 확정해 README 에 적는다).
3. 그다음 Workdeck 설정 화면에서 에이전트 실행기를 workdeck 으로 돌리거나 비활성. 열린 승인(`AgentPendingAction`)은 기존 만료 규칙을 따른다.
4. 이번에 발급한 토큰만 폐기: `UPDATE "WorkerToken" SET "revokedAt"=now() WHERE id = '<발급 id>' AND "revokedAt" IS NULL` — 실행 전 `SELECT id, "agentId", "createdAt" FROM "WorkerToken" WHERE id = '<발급 id>'` 로 대상 확인.
5. `docker compose ... stop/rm emily-hermes-connector emily-hermes-messenger`, compose 에서 두 서비스 블록 제거(추가분만 — 적용 전후 `git diff` 를 기록해 둔다), `config/hermes-messenger`·`.env.hermes-messenger` 삭제.
6. Workdeck 코드는 이 PR revert. 선행 수정은 동작을 좁히는 변경이라 되돌려도 안전하다.

운영 에밀리 설정을 바꾸지 않으므로 운영 쪽 되돌림은 없다.

## Codex 리뷰 반영 (2026-12-08, adversarial-review, 지적 5건)

- [critical] 이전 run 이 다음 작업 자격 사용 → 반영: fail-closed + run-state 파일 + 시작 시 복구, 테스트 3개.
- [high] 운영 에밀리 터미널이 작업 자격 차용 → 반영: 메신저 전용 Hermes 분리(에디 결정).
- [high] sessionKey 재사용으로 이전 대화 재유입 → 반영: 작업마다 새 세션, 통합 확인 6.
- [high] 설정 전 연결기가 운영 작업 claim → 반영: 검증용 에이전트 토큰만, 운영 전환은 별도 단계.
- [high] 롤백 SQL 전체 폐기·설정 덮어쓰기 → 반영: 발급 id 만 폐기, 추가분만 제거, 운영 설정 무변경, 순서 명시.

2차 검토(같은 날, 지적 3건 — 모두 반영):

- [critical] start 와 state 기록 사이 공백 → state 를 start 전에 기록, runId 없는 복구 경로·확정 불가 시 claim 중단, 강제 종료 통합 확인.
- [high] 롤백 첫 단계가 진행 중 제출을 막음 → 연결기 SIGTERM drain → QUEUED 처리 → 그다음 실행기 변경·토큰 폐기.
- [medium] Hermes 재생성 시 사이드카 복구 → Hermes 미도달 시 exit(1), 두 서비스 함께 재생성 운영 절차, 재생성·재부팅 통합 확인.

## 추가 결정: MCP 목록 전용 인증 (2026-12-09, Step 4 실측 후)

**실측:** 작업이 없을 때 중계가 409 를 주면 Hermes MCP 클라이언트는 `workdeck_turn` 을 parked 로 내려놓고 5분마다 재연결한다(`tools/mcp_tool.py` 초기 3회·재연결 5회·parked 300초). 재연결 시점도 대부분 유휴라 다시 409 → 계속 parked. Hermes 는 run 시작 때 도구 목록을 고정하므로(`tools/mcp_tool_agent.py` tools[] freeze) 작업이 와도 Workdeck 도구 없이 돈다. 외부에서 재연결을 요청하는 API 는 없다(`/reload-mcp` 는 메시징 슬래시 명령). 에디 결정: 목록 전용 인증 추가.

**설계:**

- Workdeck MCP 의 도구 목록은 인증 주체와 무관하게 `toolDefinitions` 전체이고 scope 는 실행 때만 본다(`app/api/mcp/[transport]/route.ts`). 그래서 목록 전용 주체는 "인증은 통과, 실행은 거절" 이면 된다.
- `src/lib/mcp/auth.ts` `verifyToken`: bearer 가 `wdw_` 이면 `authenticateWorker(..., { allowAgentBound: true })` 와 같은 검증(폐기·만료·미존재 → 401)을 하고, **에이전트에 묶인 토큰(agentId != null)이고 그 에이전트가 ACTIVE·executor=hermes 일 때만** `{ scopes: [], extra: { authError: '진행 중인 작업이 없어 도구를 실행할 수 없습니다.' } }` 를 돌려준다. 묶이지 않은 worker 토큰·조건 불일치 → 401. 기존 `authError` 경로라 `tools/call` 은 그 문구로 isError 를 받고, `initialize`·`tools/list`·`ping` 은 통과한다.
- 중계: 활성 작업이 없으면 409 대신 `authorization: Bearer <HERMES_CONNECTOR_TOKEN>` 로 upstream 에 보낸다(활성 작업이 있으면 지금처럼 turn 자격). Hermes 는 연결기 토큰을 보지 못한다(중계가 붙임). 그 밖 규칙(비밀 401, 경로 404, 헤더 정리)은 그대로.
- 연결기 토큰은 이제 MCP 로도 "목록 전용"으로 통한다 — claim 권한이 있는 토큰이지만 MCP 경로에서는 실행 불가. 토큰은 연결기 env 에만 있다.

**테스트:**

- `auth.test.ts`: 에이전트 묶인 wdw*(ACTIVE hermes) → authError 주체(scopes []); 묶이지 않은 wdw* → 401; 폐기·만료 → 401; 에이전트 DISABLED·executor≠hermes → 401.
- `mcp-route-turn.test.ts`(또는 새 라우트 테스트): 목록 전용 주체로 `tools/list` 성공, `tools/call` 은 isError + 거절 문구, ToolAuditLog 미기록.
- relay: 활성 작업 없음 → upstream 에 연결기 토큰 bearer, 409 아님; 활성 작업 → turn 자격(기존).
- 통합(Step 4-4 대체): 메신저 Hermes 재시작 후 유휴 상태에서 MCP 가 connected 로 남는지(로그에 parked 없음), 첫 작업에서 도구 호출이 turn 자격으로 감사되는지.

**롤백:** 이 커밋 revert(verifyToken 분기 제거 → wdw\_ 는 다시 401). 연결기 토큰 폐기로도 즉시 차단.
