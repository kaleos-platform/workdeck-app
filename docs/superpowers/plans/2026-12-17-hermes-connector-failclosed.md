# Hermes 연결기 fail-closed — 복구·취소 전파·신뢰 등급 claim (2026-12-17)

상위 계획: kaleos-ax-project `docs/plans/2026-12-17-emily-onprem-stage2.md`(2단계 A, 3-2·3-3·3-4). 운영 에밀리(도구 있는 Hermes)를 게이트웨이에 붙이기 전 연결기·claim 을 도구 있는 실행기 기준으로 바꾼다. 에디 결정(12-17): 호환 H1 — 신뢰 턴은 운영 Hermes, 비신뢰 턴은 도구 없는 메신저 Hermes.

## 목표

1. 복구 시 새 run 을 만들지 않는다. runId 를 잃으면 그 Hermes 실행 칸을 **서버에서** 막고, 관리자가 풀 때까지 어떤 연결기도 그 칸으로 claim 하지 못한다.
2. 취소·기한 만료·상태 확인 불가면 Hermes run 을 시작하지 않거나 멈춘다.
3. 신뢰 등급별 claim(H1)이 에이전트의 명시적 분리 모드로 서버에서 갈린다.
4. Hermes 인스턴스 하나에 실행 중 run 은 하나 — 에이전트별 advisory 잠금과 칸 행 잠금으로 보장한다.

## 하지 않는 것

- 운영 에밀리 설정·compose 변경(`~/aml`, 별도 단계), 중계 변경(운영 연결기는 중계를 끄는 설정만 추가).
- Hermes 패치. 스파이크 결과(상위 계획 "진행 기록"): run 을 키로 찾는 API 없음, stop 은 hard interrupt + 백그라운드 프로세스 정리, 재시작 뒤 stop 은 409 `run_not_active`.

## 핵심 불변식(Codex 12-17 구현 계획 리뷰 반영)

- **실행 칸(lane):** Hermes 인스턴스 하나 = 칸 하나. 칸 키 = `(agentId, lane)`, lane = `'trusted' | 'untrusted'`(분리 모드) 또는 `'all'`(분리 모드 아님). 토큰이 아니라 칸에 묶으므로 토큰 교체·같은 토큰 여러 프로세스로 우회되지 않는다.
- 칸 상태는 새 표 `AgentExecutorLane`(`agentId`, `lane`, `busyTurnId String?`, `uncertainAt DateTime?`, `uncertainTurnId String?`, `updatedAt`, `@@id([agentId, lane])`)에 둔다.
- **칸이 비는 때는 연결기가 "run 종료 확인"을 알릴 때뿐이다.** 턴이 취소·기한 만료로 FAILED 가 돼도 칸은 그대로 busy. 연결기가 죽어 영영 알리지 않으면 칸은 막힌 채로 남는다(fail-closed) → 관리자 해제 스크립트 + 30분 이상 busy 이고 턴이 끝난 칸은 크론이 Slack 알림(`AGENT_ALERT` 기존 경로가 있으면 재사용).
- **잠금 순서:** 에이전트 advisory(`pg_advisory_xact_lock(hashtext('agent-hermes-lane:' + agentId))`) → 칸 행(`FOR UPDATE`) → 스레드 advisory → Job → 턴 → 자격. claim·관리자 clear·mode·trust 가 동일한 에이전트별 key 를 공유한다. 에이전트 존재 검사는 잠금 뒤 별도로 한다. `runGate` 가 스레드 잠금 안에서 `SpaceAgentIdentity` 행을 UPDATE 하므로 lane 진입에서 에이전트 행을 잠그면 교착한다. 취소·기한 정리는 칸을 건드리지 않으므로 기존 순서와 충돌하지 않는다.
- **분리 모드:** `SpaceAgent.hermesLaneMode String @default("all")` — `'all' | 'split'`. 토큰의 `WorkerToken.turnTrust`(`'trusted'|'untrusted'|null`)와 맞아야 claim: split 이면 등급 있는 토큰만(등급이 lane), all 이면 등급 없는 토큰만. 불일치 403. 토큰 만료·폐기로 모드가 바뀌지 않는다. 전환은 관리자 스크립트가 **에이전트 advisory 잠금 아래에서** 칸 행을 모두 확인(모두 idle·uncertain 없음)한 뒤 한다. claim 도 같은 에이전트 advisory 잠금 아래에서 모드·토큰 등급을 **다시 읽어** 판정한다(인증 시점 값은 쓰지 않음, Codex 2차 1). 칸 행은 claim 이 에이전트 잠금 아래에서 upsert 하므로 "아직 없는 칸" 경합도 같은 잠금으로 막힌다.

## 변경

### A. 서버

- 스키마(마이그레이션 1개, 추가만): `AgentExecutorLane` 표, `SpaceAgent.hermesLaneMode`(기본 'all'), `WorkerToken.turnTrust`(null).
- `requireAgentWorker`: `turnTrust`, 에이전트 `hermesLaneMode` 를 함께 돌려주고 불일치면 403 `'연결기 토큰 등급이 에이전트 설정과 맞지 않습니다'`.
- `claimHermesTurn(agentId, workerId, tokenId)`: 트랜잭션 첫 문장으로 에이전트 advisory 잠금 → 에이전트 존재·모드·토큰 등급 재확인(없음·불일치 → 403 신호) → lane 결정 → 칸 행 upsert + `FOR UPDATE`. busy 이거나 uncertain 이면 null. 후보 조회에 lane 조건(`trusted` → `untrustedContext=false`, `untrusted` → true, `all` → 조건 없음). 기존 `claimTurn` 규칙(스레드 잠금 이후 동일)으로 RUNNING 전환하고 같은 트랜잭션에서 `busyTurnId` 기록. 기존 `claimInTx` 를 칸 잠금 아래에서 부르도록 구조만 바꾼다.
- 턴 상태 API `GET /api/agent-turns/[turnId]`(새): 그 에이전트 턴만 `{ status }`, 아니면 404, no-store.
- 칸 해제 `POST /api/agent-turns/[turnId]/run-ended`(새): body `{ uncertain?: boolean }`. 칸 행 잠금 → `busyTurnId === turnId` 일 때만 처리. **`uncertainAt` 이 있는 칸은 이 API 로 바꾸지 않는다(200 no-op)** — 해제는 감사되는 관리자 스크립트만(Codex 2차 3). `uncertain` 이면 `uncertainAt`·`uncertainTurnId` 기록하고 busy 유지, 아니면 busy 해제. 멱등.
- claim 라우트의 claim 뒤 재확인(에이전트·요청자 허용) 실패나 예외로 턴을 연결기에 넘기지 않을 때: 턴을 FAILED 로 닫은 뒤 서버가 직접 칸을 해제한다(`busyTurnId === turnId` 이고 uncertain 아님일 때만, try/finally). 연결기는 턴을 받은 적이 없어 run 이 없음이 보장된다(Codex 2차 2). 해제 자체가 실패하면 칸은 막힌 채 남고 크론 알림으로 잡는다.
- **결과·첨부 권한 경계:** `requireAgentWorker` 가 계산한 `lane: HermesLane` 을 반환하고 result/files 의 턴 조회에도 적용한다(`all` 조건 없음, `trusted` → `untrustedContext=false`, `untrusted` → true). 상대 등급은 turnId 를 알아도 404, `finishTurn`·Slack 자격 조회·첨부 다운로드 전에 거부한다. active 칸에서는 모드 전환이 금지되므로 인증 시점 lane 을 이 경계에 사용한다. status/run-ended 의 `resolveLane` 재확인과 unknown mode 기존 판정은 유지한다.
- 결과 API 의 같은 lane 제출 계약은 유지(늦은 제출은 지금처럼 200 duplicate/상태 응답). 칸 해제와 분리.
- 관리자 스크립트 `scripts/agent-lane.ts`: 칸 조회, uncertain 해제(사유 필수, 감사 기록), 분리 모드 전환(위 조건). `--force-busy` 는 uncertain 아닌 busy 칸의 턴이 RUNNING 이 아니고 `updatedAt` 이후 30분 이상일 때만 해제한다. uncertain 관리자 해제에는 이 두 조건을 적용하지 않는다. 모든 clear 는 Hermes run 종료를 먼저 확인해야 한다는 경고를 출력한다. clear·mode 대상 에이전트가 없으면 `에이전트 없음`을 반환한다.
- 토큰 등급 변경: `lastUsedAt` 이 있으면 폐기 후 새 발급을 안내하며 거부한다. 사용 안 한 토큰은 칸이 모두 idle 이면 변경 가능하다.

### B. 연결기 — `worker/src/hermes-connector/`

- `workdeck-client.ts`: `turnStatus(turnId)`, `runEnded(turnId, { uncertain })`.
- 시작 전 확인: 첨부를 받은 뒤 `hermes.start` 직전에 `turnStatus` 가 RUNNING 인지 본다. 아니면 start 하지 않고 `runEnded` 후 다음으로. 남는 경쟁(확인과 start 사이, 수백 ms)은 알려진 한계로 README 에 적고, start 직후 첫 상태 확인을 바로 한다.
- `waitForRun`: 매 폴링(3초)마다 Hermes 상태, 10초마다 턴 상태. **완료를 관측하면 제출 전에 턴 상태를 한 번 더 본다** — RUNNING 이 아니면 결과 제출 안 함. 턴이 RUNNING 아님 → stop. 턴 상태 3번 연속 실패 → stop(확인 불가).
- 종료 후 처리:
  - 정상 완료: 결과 제출 → `runEnded`.
  - 서버가 닫은 턴(취소·만료): 제출 생략 → `runEnded`.
  - 확인 불가로 멈춤: Hermes 종료 확인 후 실패 결과 제출(지금 `submit` 재시도) → `runEnded`. 서버가 이미 닫았으면 200 duplicate 로 끝난다.
  - `runEnded` 실패는 재시도, 끝내 실패하면 로컬 상태 유지·claim 안 함(서버 칸도 busy 라 어차피 못 함).
- `recover()`:
  - runId 있음: stop → 종료 확인(409 `run_not_active` 도 종료) → 실패 제출 → `runEnded`.
  - runId 없음: `start` 하지 않는다. 실패 제출 → `runEnded({ uncertain: true })` → 로컬 기록 삭제. 이후는 서버 칸이 막는다(이 연결기·다른 연결기 모두). 30분마다 "칸 막힘" 로그.
- `RELAY_DISABLED=1` 이면 중계를 띄우지 않는다(운영 Hermes 용).
- ponytail 주석("자격·도구가 없어 무해") 삭제.

## 테스트

- 단위 `routes.test.ts`: split 각 등급 result/files 의 `findFirst` 필터, 같은 lane 성공, 상대 등급 거부 시 `finishTurn`·다운로드 미호출, all 모드 등급 필터 없음 검증.
- 서버(실제 DB, 병렬 연결 — 기존 큐 테스트 방식):
  - split trusted·untrusted RUNNING 턴을 각각 만들고 반대 토큰의 result/files 는 모두 404, 턴 RUNNING·`finishedAt=null`·칸 busy 유지. 다운로드 전 거부하므로 실제 Slack 자격 불필요. 기존 Space 범위 cleanup 으로 턴·칸 정리.
  - 같은 칸 claim 2개 동시(서로 다른 스레드) → RUNNING 하나.
  - 칸 busy 인 채 턴이 기한 만료·취소 → 칸 그대로 busy, 다음 claim null. `run-ended` 뒤 claim 가능.
  - `run-ended {uncertain}` → 같은 칸 어떤 토큰으로도 claim null, 다른 lane 은 가능. 스크립트 해제 후 가능.
  - 분리 모드: split + trusted 토큰은 `untrustedContext=false` 만, untrusted 토큰은 true 만, 등급 없는 토큰 403. all + 등급 토큰 403. 마지막 등급 토큰 폐기해도 모드 유지.
  - 모드 전환: 칸 busy 면 거부, claim 과 동시 실행해도 불일치 claim 없음.
  - `run-ended` 에 다른 턴 id → 무시(200, 칸 그대로).
  - uncertain 처리 뒤 같은 턴의 일반 `run-ended` 재전송 → 칸 그대로 막힘.
  - all 토큰 인증 직후 split 전환(전환이 먼저 커밋) → 그 claim 403, 비신뢰 턴 미배정. 아직 칸 행이 없는 상태에서 전환·claim 동시.
  - claim 뒤 요청자 허용 재확인 실패·예외 → 턴 FAILED, 칸 해제, 다음 claim 가능.
  - 턴 상태 API: 다른 에이전트 턴 404, 인증 없음 401.
- 연결기(`loop.test.ts`):
  - claim 응답 뒤·첨부 다운로드 중·start 직전 취소 → start 0회, `runEnded` 1회.
  - start 응답 직후 취소 → 즉시 확인에서 stop.
  - 완료 관측과 취소 경쟁 → 결과 제출 0회, `runEnded` 1회.
  - 턴 상태 3회 실패 → stop → 실패 제출 → `runEnded`.
  - runId null 복구 → start 0회, `runEnded({uncertain:true})`.
  - start 응답 유실(Hermes 는 run 생성) 후 재시작 → 위와 같음.
  - Hermes 409 `run_not_active` 복구 → 종료로 처리.
  - `runEnded` 실패 재시도·영구 실패 시 claim 0회.
  - `RELAY_DISABLED=1` → 중계 미개방.

## 배포·운영 반영

1. develop PR(squash) → `release/hermes-connector-failclosed` cherry-pick → main PR. 마이그레이션 포함이라 프리뷰 배포 뒤 이름 변경 금지.
2. **서버 먼저, 연결기 나중.** 서버가 배포되면 옛 연결기도 claim 은 되지만 `run-ended` 를 보내지 않아 칸이 busy 로 남는다 → 서버 배포 직후 메신저 연결기를 새 이미지로(`~/aml/operations/build-hermes-connector.sh <main sha>`) 바꾼다. 그 사이 첫 턴 하나 뒤로 막힐 수 있음(스크립트로 해제). 메신저 연결기는 도구 없는 Hermes 라 그 사이 위험 없음.
3. 분리 모드 전환은 운영 에밀리 연결기 추가 때(상위 계획 전환 절차, 에디 승인): untrusted 토큰 발급 → 메신저 연결기 교체 → trusted 토큰 발급 → 스크립트로 split 전환 → 운영 연결기 기동 → 등급 없는 토큰 폐기.

## 롤백

- **도구 있는 연결기(운영 에밀리)가 떠 있으면 코드 revert 전에 먼저 멈추고 진행 중 run 종료를 확인한다.** 옛 서버는 lane·모드를 모르므로 운영 연결기가 비신뢰 턴을 받을 수 있다.
- 그 뒤 main revert. 마이그레이션은 추가만이라 남겨도 무해. 메신저 연결기는 옛 이미지 태그로.
- 분리 모드만 끄기: 운영 연결기 중지 → 스크립트로 all 전환 → 등급 없는 토큰 재발급.

## 검증

- `npm test -- worker/src/hermes-connector app/api/agent-turns src/lib/agent/turns`, `NODE_OPTIONS=--max-old-space-size=8192 npx tsc --noEmit`(tsbuildinfo 삭제 후), Vercel 빌드.
- 프리뷰: dev QA Space 에이전트에 연결기 붙여 정상 턴 1건, 카드 취소 1건(stop 로그·칸 해제), 연결기 강제 종료로 runId 유실 재현 1건(uncertain·claim 중단·스크립트 해제).

## Codex 리뷰 (2026-12-17, 지적 5건 — 반영 5)

1. [critical] uncertain 이 로컬뿐 → 서버 칸 `uncertainAt`, 관리자 해제 전 모든 연결기 차단.
2. [high] 토큰당 1턴 재확인이 스레드 잠금이라 직렬 안 됨 → 칸 행 `FOR UPDATE` 를 잠금 순서 맨 앞에.
3. [high] claim 직후 취소 → start 직전 확인 + start 직후 즉시 확인, 남는 창은 한계로 명시.
4. [high] 확인 불가 stop 뒤 결과 경로 → 실패 제출 + `run-ended`, 늦은 제출은 실제 200 duplicate 기준.
5. [high] 분리 모드가 토큰 존재로 판정 → `SpaceAgent.hermesLaneMode` 명시 상태, 전환은 칸 잠금 아래, 롤백 순서 명시.

## Codex 2차 리뷰 (2026-12-17, 지적 3건 — 반영 3)

1. [critical] 인증 시점 모드와 claim 사이 전환 경합 → 에이전트 advisory 잠금 아래에서 모드·등급 재확인, 전환도 같은 잠금.
2. [high] claim 뒤 서버 거부 시 칸 영구 점유 → 서버가 조건부 해제.
3. [high] 일반 `run-ended` 가 uncertain 을 풂 → uncertain 칸은 관리자 스크립트만.

## 후속 리뷰 및 로컬 검증 (2026-12-17)

- migration의 컬럼 추가·FK 대상을 실제 `SpaceAgentIdentity` 테이블로 수정했다.
- claim·관리자 변경은 에이전트별 advisory lock을 공유한다. 기존 runGate의 행 잠금과 순서를 뒤집지 않는다.
- uncertain 아닌 busy 강제 해제는 턴 종료 및 칸 갱신 후 30분 조건을 검사한다. 두 관리자 해제 경로 모두 Hermes run 종료 확인 경고를 출력한다.
- 이미 사용한 토큰의 등급 변경을 거부한다. 없는 에이전트는 관리자에게 별도 오류를 반환한다.
- 최종 리뷰에서 result/files의 교차 신뢰 등급 접근 누락을 추가로 찾아 차단했다. 재검토에서 새 blocker는 발견하지 못했다.

검증은 credential/env 파일을 읽지 않는 임시 설정과 로컬 Postgres에서 수행했다.

- 단위 테스트: 15 suites, 261 tests 통과(연결기·턴 API·크론·worker auth).
- 실제 DB: 7 suites, 79 tests 통과(실행 칸·교차 등급 접근·claim·queue·inbox·reply·schema·기존 lock-order).
- 이전 develop Prisma schema를 baseline migration으로 만든 뒤 실제 이번 migration을 `migrate deploy`로 적용했다. 현재 schema와 `migrate diff --exit-code` 차이 없음. 전체 과거 migration 이력을 재생한 검증은 아니다.
- `tsc --noEmit --incremental false` 통과. 변경 경로 ESLint 통과.
- 전체 `npm run lint`는 기존 `src/lib/agent/jobs/__tests__/card.e2e.test.ts:172`의 `prefer-const` 오류 1건으로 실패했다(origin/develop 동일).
- 추가 `execute-auto-gate-tx.e2e.test.ts`는 대기가 길어 중단했다. 통과 개수에 포함하지 않는다.

Vercel preview 빌드와 실제 QA 연결기의 정상·취소·uncertain 복구 시험은 아직 수행하지 않았다. 운영 에밀리 호환·성능 비교도 남아 있다. 운영 DB·설정·서비스 및 credential은 변경하지 않았다. develop draft PR로 검토하며 병합·운영 전환은 기존 승인 경계를 유지한다.
