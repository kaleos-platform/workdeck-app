# Hermes 명령 승인 → Workdeck 작업 카드 버튼 (2026-12-18)

## 목표

운영 에밀리(온프렘 Hermes, trusted 칸)가 Workdeck 게이트웨이로 받은 작업에서 승인이 필요한 명령(예: Notion 쓰기 셸 명령)을 만나면,
기존 Slack 봇처럼 사람이 승인·거부할 수 있게 한다. 지금은 게이트웨이 경로에 승인 창구가 없어 Hermes `approvals.timeout`(60초) 뒤 자동 거부된다
(호환 테스트 1라운드 #4 실패).

범위 밖: `session`/`always` 승인(이번만 승인·거부만), untrusted 칸 승인(도구 없는 메신저 Hermes — 승인 요청이 와도 중계하지 않음 → Hermes 시간 초과 거부 유지),
웹 승인함 연동.

## Hermes 쪽 계약 (컨테이너 `/opt/hermes-agent` 소스로 확인)

- `GET /v1/runs/{id}` → `status: "waiting_for_approval"`, `approval: { command(마스킹됨), description(마스킹됨), pattern_key, pattern_keys, choices, request_id ... }`.
  `request_id` 는 `tools/approval_gateway_wait.py` `_ApprovalEntry` 가 요청마다 `uuid4().hex` 로 항상 붙인다. 같은 명령이 다시 와도 새 id.
- `POST .../approval` 에 `request_id` 를 주면 그 id 의 대기 항목에만 적용되고, 시간 초과로 빠진 항목이면 409 `approval_not_pending`(다음 요청에 잘못 적용되지 않음).
  다른 상태로 바뀌면 `approval` 필드가 빠진다(`_set_run_status`).
- `POST /v1/runs/{id}/approval {choice: "once"|"deny", request_id?}` → 200 / 409 `approval_not_active`·`approval_not_pending`(이미 시간 초과·처리됨).
- 응답 없으면 `approvals.timeout` 뒤 거부("Silence is not consent").

## 설계

### 데이터

- `AgentTurn.pendingApproval Json?` 1칸 추가(마이그레이션 `20261218xxxxxx_agent_turn_pending_approval`, 추가만).
  모양: `{ key, description, command, requestedAt, decision?: 'once'|'deny', decidedByUserId?, decidedAt? }`.
  - `key` = Hermes `request_id` **필수**(형식 `^[a-f0-9]{16,64}$`). 없으면 connector 는 중계하지 않는다(fail-closed → Hermes 시간 초과 거부). 대체 key 없음.
  - 한 턴에 동시에 한 건만(Hermes run 은 승인 대기 중 멈춤). 새 key 가 오면 덮어쓴다.
  - `outcome?: 'applied' | 'not_pending' | 'expired'` — connector 가 Hermes 적용 결과를 기록. outcome 이 있으면 더 이상 클릭 불가.

### Workdeck API (worker 토큰, 기존 caller-lane 범위 검사 재사용)

1. `POST /api/agent-turns/[turnId]/approval` body 두 가지:
   - `{ event: 'requested', key, description, command }` — 아래 규칙.
   - `{ event: 'resolved', key, outcome }` — key 가 현재 것과 같을 때만 outcome 기록(이미 있으면 무시). `expired` = 결정 없이 Hermes 대기가 끝남(시간 초과).
   - 토큰 `turnTrust === 'trusted'` 아니면 403. 턴이 이 토큰 칸에서 RUNNING 이 아니면 409.
   - 같은 key 면 그대로(멱등), 다른 key 면 덮어씀(decision 지움). description 은 ≤ 300 으로 자른다(실행되지 않는 설명). **command 는 자르지도 바꾸지도 않는다**(백틱 제거·escape 없음, rich_text 로 표시): 원문 2,500자 넘으면 400 → connector 는 중계 포기(fail-closed, Hermes 시간 초과 거부). 사람이 보는 명령과 승인되는 명령이 항상 같아야 한다.
   - 저장과 **같은 트랜잭션에서** 기존 `touchJobCardByWorkId` 와 같은 방식으로 `stateVersion + 1`, `cardDirtyAt` 설정
     (진행 중 발신이 옛 내용을 읽었어도 complete 가 `stateVersion > v` 로 더러움을 남긴다). 그 뒤 `deliverJobCard` 1회(실패해도 tick 이 이어받음).
     결정·outcome 기록도 모두 같은 방식으로 stateVersion 을 올린다.
   - Job 카드가 `cardStatus = 'FAILED'` 또는 jobId 없음이면 저장하지 않고 `{ relay: false }` 응답 → connector 는 로그만 남기고 중계 포기(Hermes 시간 초과 거부, fail-closed).
   - 응답 `{ relay: true, decision: null | 'once' | 'deny' }`.
2. `GET /api/agent-turns/[turnId]` 응답에 `approval: { key, decision } | null` 추가(기존 `status` 유지, 하위 호환).

### 카드 (`src/lib/agent/jobs/card.ts`)

- `renderJobCard` 에 선택 인자 `approval: { turnId, key, description, command } | null`.
  있으면 섹션 `🔐 승인 필요: <description>`(mrkdwn escape·멘션 제거) 다음에 **명령은 별도 `rich_text` 블록의 `rich_text_preformatted`(text 요소 1개)** 로 원문 그대로 넣는다.
  rich_text 는 mrkdwn 파싱을 하지 않아 백틱·`&`·`<@U..>` 가 글자 그대로 보이고 escape 하지 않는다(Slack 문서 rich-text-block / rich-text-preformatted-element 확인. 명시적 한도 없음).
  그 아래 버튼 `이번만 승인`(`job_approval_once`) · `거부`(`job_approval_deny`, style danger), value = `turnId:key`. 취소 버튼은 유지.
- deliver 시 이 Job 의 RUNNING 턴 중 `pendingApproval` 이 있고 decision 이 없는 것을 조회해 넘긴다.
  결정 뒤 버튼 없이: decision 만 있으면 `승인 전달 중…`/`거부 전달 중…`, outcome `applied` → `승인됨`/`거부됨`, `not_pending`·`expired` → `시간 초과로 거부됨`.
  감사 로그는 클릭(결정)과 적용 결과를 따로 남긴다.
- 같은 렌더 생략 조건(`cardRenderedVersion === v && cardApprovalCount === approvals`)은 더럽힘(=0)으로 우회되므로 그대로 둔다.

### Slack 버튼 (`app/api/slack/interactive/route.ts`)

- `handleJobApproval(payload, value, choice)` — 취소 버튼과 같은 가드(team 설치·원본 채널·Slack 연결 구성원)를 `after()` 에서 처리.
- 권한: **턴 요청자 본인만**(H1: trusted 턴 = 본인 요청). ADMIN 대리 승인 없음.
- 카드 결합: 턴의 `jobId` 로 Job 을 읽어 `payload.channel.id === job.channelId` 이고 `payload.message.ts === job.cardTs` 일 때만 처리(다른 카드에서 value 를 옮겨 붙인 클릭 차단).
- 원자적 결정: `UPDATE "AgentTurn" SET "pendingApproval" = "pendingApproval" || jsonb_build_object('decision', $c, 'decidedByUserId', $u, 'decidedAt', now())
WHERE id = $t AND "jobId" = $job AND status = 'RUNNING' AND "deadlineAt" > now() AND "pendingApproval"->>'key' = $k
AND NOT ("pendingApproval" ? 'decision') AND NOT ("pendingApproval" ? 'outcome')` — 0행이면 "이미 처리됐거나 만료된 요청입니다." ephemeral.
  같은 트랜잭션에서 stateVersion + 1.
- 감사 로그 1줄(`agent-turn.approval` + choice, key). 카드 더럽힘 + `deliverJobCard`.

### Connector (`worker/src/hermes-connector`)

- `hermes-client.status()` 가 `waiting_for_approval` 일 때 `approval` 을 함께 돌려준다(state 는 계속 running 취급).
- `hermes-client.approve(runId, choice, requestId?)` 추가: 200 → 'ok', 409 → 'not_pending'(무시), 그 외 throw.
- `workdeck-client.reportApproval(turnId, body)` / `turnStatus` 가 approval 을 같이 반환.
- `waitForRun`: env `APPROVAL_RELAY=1`(trusted connector 만)일 때
  - 승인 대기를 보면 key 계산 → 처음 보는 key 면 `reportApproval`. 실패는 로그만(다음 poll 재시도).
  - `request_id` 가 없거나 형식이 틀리면 중계하지 않음(로그).
  - 승인 대기 중에는 턴 상태 확인 간격을 `turnCheckMs` 대신 3초로 줄이고, 응답의 `approval.key === 현재 key && decision` 이면:
    직전에 턴 상태를 한 번 더 읽어 RUNNING 일 때만 `approve(runId, choice, request_id)` 1회(같은 key 재호출 안 함). 결과 200 → `resolved/applied`, 409 → `resolved/not_pending`.
  - Hermes 상태가 결정 없이 `waiting_for_approval` 을 벗어나면 → `resolved/expired`.
  - **결과 보고 내구성**: approve 호출 **전에** run-state 기록(`active-run.json`, 기존 fsync 쓰기)에 `approvalPending: { key, choice }` 를 남기고,
    호출 뒤 `approvalReport: { key, outcome }` 로 바꿔 쓴다(응답 유실·네트워크 오류면 outcome `unknown`). `resolved` 보고는 2xx 받을 때까지 매 poll 재시도하고 성공하면 기록에서 지운다.
    connector 가 approve 전후로 죽으면 재시작 `recover()` 가 기록을 읽어: `approvalPending` 만 있으면 approve 를 다시 부르지 않고 `unknown` 으로 보고, `approvalReport` 가 있으면 그대로 재전송.
    새 key 의 `requested` 보고는 이전 key 의 `resolved` 보고가 성공한 뒤에만 보낸다(덮어쓰기 전에 이전 결과 확정).
  - `resolved` 는 **턴 상태와 무관하게**(종료 뒤에도) 같은 턴·같은 key 면 받는다. 권한은 기존 caller-lane 범위(이 토큰 칸이 claim 한 턴)로 검사. 카드 갱신은 종료 카드면 생략.
  - 미보고 결과(`approvalReport`)가 남아 있으면 `finishRun` 이 run-state 를 지우지 않고 `endPending` 처럼 다음 claim 을 막은 채 보고를 먼저 재시도한다.
    영구 거절(400·403·404)은 로그 남기고 기록을 버린다(무한 차단 방지). 5xx·네트워크 오류만 재시도.
  - 서버 `resolved` 는 멱등: 같은 key·outcome 이 이미 있으면 200. outcome 값 `applied | not_pending | expired | unknown`. 카드에 `unknown` → `승인 결과 확인 안 됨`.
  - 남는 경합: 재확인과 approve 사이(수십 ms)에 카드 취소가 들어오면 명령 1회가 실행될 수 있다. 사용자가 직접 승인한 명령이고 다음 poll 에서 stop 되므로 수용. Hermes 에 조건부 승인 계약이 없어 더 좁힐 수 없다.
  - 기존 취소·deadline·stop 흐름은 그대로(승인 대기 중 카드 취소 → 턴 CANCELED → stop).
- untrusted connector 는 env 없음 → 아무것도 안 함(시간 초과 거부).

### 운영 설정 (`~/aml`, 별도 승인)

- `config/hermes/config.yaml` `approvals.timeout: 60 → 300`. Slack 봇 승인 대기도 5분으로 늘어남(더 관대한 방향). Hermes 재시작 필요 → 밤 시간.
- trusted connector env 에 `APPROVAL_RELAY=1`.

## 변경 파일

- `prisma/schema.prisma`, `prisma/migrations/20261218xxxxxx_agent_turn_pending_approval/migration.sql`
- `app/api/agent-turns/[turnId]/approval/route.ts`(신규), `app/api/agent-turns/[turnId]/route.ts`
- `src/lib/agent/jobs/card.ts`, `app/api/slack/interactive/route.ts`
- `worker/src/hermes-connector/{hermes-client,workdeck-client,index}.ts`
- 테스트: 위 각각의 `__tests__`

## 추가 테스트 (Codex 리뷰 반영)

- request_id 없음 → 중계 안 함. 같은 명령 두 번(새 request_id) → 두 번째는 새 버튼, 첫 결정 재사용 안 함.
- 발신 진행 중(옛 내용 읽은 뒤) 승인 저장 → 최종 카드에 승인 버튼(stateVersion 경로).
- 다른 Job 카드의 message.ts 로 온 클릭 / 다른 턴 value → 무시.
- deadline 지난 턴 클릭, outcome 기록 뒤 클릭 → 거부 안내. 이중 클릭 → 결정 1회.
- 결정 읽은 뒤 턴 CANCELED → approve 안 부름. 409 → not_pending 기록.
- 카드 FAILED → relay:false, connector 무동작.
- command 2,501자 → 400, connector 중계 안 함. 긴 명령 전체가 카드에 그대로 보임(잘림 없음). 백틱·명령 치환(`echo `id``)·`&<>`·`<@U123>`·연속 백틱 포함 명령이 프리뷰 Slack 카드에서 원문과 글자 단위로 같게 보이는지 캡처로 확인. description 300자 + escape 최대치에서 section 3,000자 안 넘는지 단위 테스트(렌더 결과 길이 assert).
- resolved 보고 실패 → 다음 poll 재시도로 기록. 보고 실패 뒤 턴 취소·만료 → 종료 턴에도 resolved 200, finishRun 이 보고 전 state 를 안 지움. 영구 4xx → 기록 버리고 다음 작업 진행. approve 직후 connector 재시작 → unknown 보고, approve 재호출 없음. 연속 승인 요청에서 이전 resolved 확정 전 새 requested 안 보냄.

## 단계

1. 스키마·마이그레이션 + approval API + status 확장(테스트: 토큰 trust 403, 다른 칸 403/404, RUNNING 아님 409, 멱등, 덮어쓰기).
2. 카드 렌더·deliver 조회(테스트: 버튼·escape·결정 후 문구).
3. Slack 버튼 핸들러(테스트: 요청자 아님 거부, 이중 클릭 1회만, 다른 채널·team 무시, key 불일치).
4. Connector(테스트: 승인 대기→보고 1회, decision→approve 1회, 409 무시, env 없으면 무동작, 대기 중 취소→stop).
5. `npm run lint`·`tsc`·관련 vitest, worker 테스트.

## 검증

- 프리뷰(dev): 임시 connector + dev Hermes 없이 → 가짜 Hermes(테스트 서버) 대신 실제 맥미니 trusted connector 를 dev 토큰으로 잠시 붙여
  승인 필요 명령 요청 → 카드 버튼 → 이번만 승인 → 명령 실행·답장 / 거부 → BLOCKED 답장 / 무응답 → 시간 초과 거부 / 다른 사람 클릭 → 거부 안내.
- 운영: 컷오버 뒤 호환 테스트 #4 재실행.

## 롤백

- connector env `APPROVAL_RELAY` 제거 후 재생성 → 기존 동작(시간 초과 거부). 앱 쪽 코드는 pendingApproval 이 없으면 카드 동일.
- 이미 떠 있는 승인 버튼: connector 가 없으면 Hermes 가 시간 초과로 거부 → 늦은 클릭은 결정만 기록되고 적용 안 됨. 턴이 끝나면 카드는 종료 상태로 다시 그려져 버튼이 사라진다(취소 버튼과 같은 규칙: 종료 상태는 actions 없음).
- Hermes timeout: `config.yaml.bak-<날짜>` 로 원복 후 emily-hermes 재시작(밤 시간).
- 컬럼은 추가만이라 남겨둬도 무해.

## 위험

- 승인 요청 문구에 비밀값: Hermes 가 이미 마스킹(`redact_sensitive_text`)해서 보냄. 카드는 Slack 채널 구성원에게 보이므로 추가로 길이 제한.
- 60초 안에 사람이 못 누름 → timeout 300 으로 완화. 늦게 누르면 Hermes 409 → connector 무시, 카드는 턴 종료 때 정리.
- 여러 승인이 연달아 오는 run: key 덮어쓰기로 최신 1건만 표시.

## Codex 리뷰 반영 (2026-12-18, needs-attention 5건 → 반영 5)

1. request_id 없으면 이전 승인 재사용 → Hermes 가 요청마다 uuid 를 붙임을 소스로 확인, request_id 필수·대체 key 제거·POST 에 항상 전달.
2. 카드 더럽힘 경합 → 같은 트랜잭션 stateVersion+1(기존 touchJobCardByWorkId 패턴).
3. 만료·취소 뒤 결정 → deadlineAt 조건, outcome(applied/not_pending/expired) 기록·표시, approve 직전 턴 재확인. 수십 ms 잔여 경합은 수용(이유 위 기재).
4. 카드 결합 검증 → message.ts === job.cardTs, 채널, turn.jobId 조건.
5. 카드 FAILED·롤백 → relay:false fail-closed, timeout 원복 절차 추가.

## Codex 2차 리뷰 반영 (needs-attention 2건 → 반영 2)

1. 잘린 명령 승인 → 명령 자르지 않음, 2,500자 초과는 중계 거부.
2. 적용 결과 유실 → run-state 에 approve 전후 기록, resolved 멱등 재시도, 재시작 시 unknown 보고, 새 요청 전 이전 결과 확정.

## Codex 3차 리뷰 반영 (needs-attention 3건 → 반영 3)

1. 백틱 제거로 표시 불일치 → 명령은 rich_text_preformatted 로 원문 그대로(escape·제거 없음).
2. 종료된 턴 resolved 무한 재시도 → 종료 턴에도 resolved 허용, finishRun 이 미보고 결과 동안 state 유지, 영구 4xx 는 버림.
3. escape 로 section 3,000자 초과 → 명령은 rich_text 라 escape 없음, description 섹션은 렌더 길이 테스트.

## 인계 후 코드 검토·수정 (2026-12-19)

- 재시작 복구에서 승인 결과 보고를 run 중단보다 먼저 시도해, 보고 API 장애 시 실행 중 run을 멈추지 못하는 결함을 수정했다. 복구는 run 중단·종료 확인부터 진행하고, 기존 `finishRun`이 결과 보고 성공 전까지 기록과 칸을 유지한다.
- `approvalReport`와 `approvalPending` 각각의 재시작 회귀 2건을 추가했다. 최초 `stop` 호출 0회로 실패를 확인한 뒤, 수정 후 run 중단·종료 확인·보고 실패 내구성·복구 후 칸 해제까지 통과했다.
- 직접 검증: 관련 8 suites 165 tests 통과, 루트 `tsc --noEmit --incremental false` 통과, worker index·loop test 명시 경로 strict tsc 통과, 수정 2파일 ESLint 통과. env 파일을 로드하지 않는 임시 SWC Jest 설정을 사용했다. loopback 서버 시험은 sandbox EPERM 후 권한 검토를 거쳐 재실행했다. Node localStorage ExperimentalWarning은 있었다.
- 독립 읽기 전용 코드 리뷰에서 추가 blocker 없음. 리뷰어는 테스트를 재실행하지 않았다.
- 실제 DB JSONB SQL·Slack 렌더·승인/거부/시간 초과·다른 사용자 클릭 프리뷰는 미실행. 이 검증 전에는 호환 시험 #4 해결이나 전체 전환 통과로 판정하지 않는다. credentials·운영 DB·서비스는 접근/변경하지 않았다.

## opus 코드 리뷰 반영 (2026-12-19, MEDIUM 1·LOW 5)

- MEDIUM 잠금 순서(턴→Job) 교착 → 결정·resolved 트랜잭션 첫 문장 `lockJob` + `withTxRetry`.
- LOW jsonb `?` → `->'x' IS NULL` 로 바꿈(의미 동일). 실제 DB 동작은 프리뷰에서 확인.
- LOW 공백 명령 → 400.
- LOW 카드 명령은 Hermes 가 마스킹(`redact_sensitive_text`)한 문자열 — 비밀값 부분만 실제 명령과 다르다(의도, 비밀 노출 방지).
- 보류: 401 영구 목록 미포함(run-ended 4xx 처리와 일관, 토큰 폐기는 사람 확인 대상), RUNNING 턴 여럿일 때 표시 우선순위(trusted 턴은 Job당 1개).

## 프리뷰 시험 결과 (2026-12-19, cf5e632b, dev DB)

가짜 Hermes(승인 계약 흉내) + 임시 connector(`APPROVAL_RELAY=1`, trusted 토큰) → PR 프리뷰. Slack 클릭은 운영 URL 고정이라 결정은 interactive 와 같은 SQL 스크립트로 실행.

- A 이번만 승인: Hermes 에 같은 request_id 로 1회 전달, 이중 결정 2번째 0행, outcome applied, stateVersion 증가. jsonb `||`·`->` SQL 실DB 동작 확인.
- B 거부 → deny 전달·applied. C 같은 run 연속 2건 → 새 request_id 마다 새 요청, 첫 결정 재사용 없음.
- D 무응답 → Hermes 시간 초과, outcome expired, 늦은 결정 0행. H 대기 중 카드 취소 → stop, 칸 10초 뒤 해제, 종료 턴에 expired 기록.
- E 2,500자 → 중계·승인. F 2,501자 → 400, 중계 포기(시간 초과 거부). G request_id 없음 → 중계 안 함. 카드 FAILED → relay:false.
- 카드 블록을 칼스 봇으로 #agent-dev 게시: Slack 이 두 카드(특수문자 97자·2,500자) 수락, 저장된 명령 텍스트가 보낸 원문과 동일. `<!channel>` 은 채널 알림 위험으로 게시 시험에서 제외.
- 남은 확인: 실제 버튼 클릭(요청자·타인)은 운영 배포 뒤 호환 테스트 #4 에서.
