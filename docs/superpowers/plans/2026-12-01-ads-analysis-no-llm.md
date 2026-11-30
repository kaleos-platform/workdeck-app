# 쿠팡 광고 분석에서 LLM 제거 (2026-12-01)

배경: kaleos-ax-project `docs/research/2026-11-30-gemini-ad-analysis-review.md`. 실제 판단은 코드(결정론)가 만들고, Gemini는 후보를 문장으로 다시 쓰며 일반론 규칙만 덧붙인다. Gemini 실패(11-20~23 크레딧 소진) 때는 코드 후보까지 저장되지 않았다. 에디 결정(2026-11-30): Gemini를 쓰지 않는다.

## 목표

쿠팡 광고 분석에서 Gemini·Ollama 호출을 없앤다. 코드가 계산한 판정 후보(`evaluateSignals`)를 그대로 suggestions로 저장하고, 요약·사유는 코드 템플릿으로 만들어 COMPLETED로 끝낸다. 30일 분석 기간, 14일 전환 귀속, 표본 가드(클릭 10·노출 100·광고비 1000원), 목표 ROAS 배수(0.5·1.2)는 바꾸지 않는다. LLM 프롬프트에만 있던 기준 중 "목표 없는 캠페인의 ROAS 100% 미만" 하나만 코드로 옮긴다(아래).

## 범위 밖

- LLM 프롬프트의 나머지 기본 기준(CTR<0.5% 입찰 조정, 고 CVR 증액 등)을 코드로 옮기는 일
- 자유 문장 규칙(AnalysisRule)을 구조화·코드 평가하는 일
- 제안을 실행(ExecutionTask·AgentPendingAction)에 연결하거나 적용 여부를 추적하는 일
- 같은 기간 중복 실행 방지, FAILED 후 매 정시 재시도(비용이 0에 가까워져 급하지 않음)
- 기존 AnalysisReport 행 수정(마이그레이션 없음)
- 다른 기능이 쓰는 `GEMINI_API_KEY`·`OLLAMA_*`, 맥미니 qwen3 모델·launchd 환경변수

## 현재 경로

1. PENDING 생성: 스케줄러 `worker/src/index.ts:57-62` → `worker/src/analysis-scheduler.ts:88-104`, 수집 후 `worker/src/orchestrator.ts:1116-1130`.
2. 폴러 `worker/src/analysis-poller.ts:503` → `/run`(`app/api/analysis/reports/[reportId]/run/route.ts:37-65`)이 `buildAnalysisContext`·`evaluateSignals`(`src/lib/analysis/data-builder.ts:86-168,173-375`)와 `getSystemPrompt`를 돌려준다.
3. `analysis-poller.ts:540-541` `buildUserPrompt` → `callAnalysisAI`(flash → pro → Ollama).
4. `:559` `/complete` 저장 → `:588` Slack.
- 사용자 규칙(`AnalysisRule.rule` 자유 문장, `prisma/schema.prisma:1287-1299`)은 LLM 프롬프트에만 들어간다(`src/lib/ai/prompts.ts:116-127`, `analysis-poller.ts:434-443`). 코드 평가 없음.
- improvementSuggestions는 `metadata` 안에 저장되는데(`analysis-poller.ts:568`) 목록 조회는 최상위 필드만 돌려주고(`src/lib/coupang-ads/queries.ts:582-601`) 화면은 최상위 필드를 읽는다(`page.tsx:420`). 지금도 화면에 나오지 않는다.

## 변경 파일

- `worker/src/analysis-poller.ts`
  - 삭제: 모델 상수(`:13-25`), `extractJSON`·`parseAnalysisResponse`·`callGemini`·`readOllamaStream`·`callOllama`·`isGeminiKeyError`·`callAnalysisAI`(`:94-312`), `buildUserPrompt`(`:341-446`).
  - 추가: `export function buildSuggestions(context)` — `deterministicSignals`를 Suggestion으로 옮긴다(type·priority·campaignId·target·reason·appliedRule, currentValue는 null이면 생략). 이미 제거된 키워드(`removedKeywords`의 campaignId+keyword)는 뺀다. HIGH→MEDIUM→LOW 안정 정렬.
  - 요약 템플릿 변경(`:556`): "N개 캠페인 분석. 캠페인 제안 A건 · 제외 키워드 후보 B건 · 목표 미설정 캠페인 C개". 화면·Slack이 REMOVE_KEYWORD를 빼고 세므로 둘을 나눠 적는다.
  - metadata = `{ campaignCount, inefficientKeywordCount, engine: 'deterministic', improvementSuggestions: [], rulesApplied: false, activeRuleCount }`. 기존 키(`improvementSuggestions`)는 빈 배열로 남겨 MCP `ads_get_latest_report` 응답 형태를 유지한다. `model`은 넣지 않는다.
  - `alertAnalysisProblem`: `recoveredBy`·키 오류 종류 제거, 실패 알림은 유지.
- `worker/src/slack-notifier.ts:286-321`: `notifyAnalysisFailed`의 `recoveredBy`·`geminiKeyError` 매개변수·분기 제거.
- `app/api/analysis/reports/[reportId]/run/route.ts`·`src/lib/ai/prompts.ts`: **이번에는 바꾸지 않는다.** `/run`이 `systemPrompt`를 계속 돌려줘야 구 워커(롤백 시)가 정상 동작한다. 호환 기간(2주) 뒤 별도 PR로 지운다.
- `src/lib/analysis/data-builder.ts`
  - 집계 그룹을 `campaignId`(키워드는 `campaignId`+`keyword`)로 바꾸고 표시명은 기간 중 최신 `campaignName`을 고른다(`:193-203` 등). 이름이 바뀐 캠페인이 여러 행으로 나뉘어 중복·상충 신호가 나오는 문제를 막는다(기존 버그, LLM이 가리고 있었다).
  - 목표 ROAS가 없고 ROAS가 산출되는 캠페인: ROAS<100%면 `ADJUST_BUDGET`·MEDIUM, appliedRule "목표 미설정·30일 ROAS 100% 미만(손익분기 이하)". 기존 프롬프트 기준(`prompts.ts:82`)을 그대로 옮긴 것이다. 그 외 목표 없는 캠페인은 신호 없음.
- `src/components/analysis/suggestion-list.tsx`: 삭제. `app/d/coupang-ads/analysis/page.tsx:30,420-421`, `src/components/analysis/analysis-report-card.tsx:12,132-133`의 사용부 제거.
- `src/types/analysis.ts:20-23,45`: `ImprovementSuggestion`·`improvementSuggestions` 제거. `suggestion-types.ts:69-78`도 사용처가 없으면 제거.
- `src/components/analysis/analysis-rules.tsx`: 안내 한 줄 "분석은 규칙 문장을 해석하지 않습니다(참고용 메모)".
- 리포트 카드·Slack 완료 알림: 활성 규칙이 있는 워크스페이스면 "규칙 N개는 이번 분석에 반영되지 않음"을 한 줄 표시(`metadata.rulesApplied=false`, `activeRuleCount`).
- `.env.local.example:29-32`: `AI_PRIMARY_MODEL`·`AI_FALLBACK_MODEL`·`AI_LOCAL_FALLBACK_MODEL` 제거.
- 테스트: `worker/src/__tests__/analysis-poller.test.ts:68-153`을 `buildSuggestions`·실패 알림 테스트로 교체(`:155-190` 유지). `src/lib/inv/__tests__/analysis-report-claim.e2e.test.ts`의 prompts mock은 run route가 그대로라 유지.

## 단계 (커밋 단위)

1. `test(analysis)`: `buildSuggestions` 테스트 먼저(신호 그대로 옮김, 제거된 키워드 제외, 우선순위 정렬, currentValue null). 실패 확인.
2. `feat(analysis)`: 폴러가 `buildSuggestions` 사용, LLM 함수·상수·관련 테스트 삭제. 통과.
3. `fix(analysis)`: data-builder 집계를 안정 식별자로, 목표 미설정 ROAS<100% 신호 추가. 이름 변경 캠페인 1개 판정 회귀 테스트, 목표 없음·있음·ROAS 산출 불가 테스트.
4. `refactor(slack)`: 실패 알림 정리, 완료 알림 요약 문구(제안·후보 분리)와 "규칙 미반영" 줄.
5. `refactor(ui)`: SuggestionList·타입 삭제, 규칙 화면 안내, 리포트 카드 "규칙 미반영" 줄.
6. `chore(env)`: 분석 모델 변수 제거.

## 데이터·호환·배포

- 기존 행의 `metadata.model`·`improvementSuggestions`는 그대로 남는다. 화면은 읽지 않지만 MCP `ads_get_latest_report`는 `metadata`를 그대로 돌려준다(`queries.ts:582-601`). 새 행도 같은 키(`improvementSuggestions: []`)를 둬 형태를 유지하고 `engine`·`rulesApplied`만 더한다.
- `activeRuleIds`가 없으면 `appliedCount`는 오르지 않는다(`complete/route.ts:62-68`). 서버 변경 불필요.
- REMOVE_KEYWORD 상한(LLM 때 20개)이 없어진다. 화면·Slack은 이미 빼므로 JSON 크기만 는다. MCP `ads_get_latest_report`는 전부 받는다 → 열린 질문 2.
- **배포 순서: 앱(Vercel, data-builder 집계 수정 포함)을 먼저 배포하고 워커를 나중에 교체한다.** 새 워커가 구 앱의 이름별 분리 집계와 붙으면 중복 신호가 LLM 없이 그대로 저장되기 때문이다. `/run`의 `systemPrompt`를 남겨 두므로 구 워커 × 새 앱은 동작한다. 롤백은 여전히 순서 무관하다.
- 워커 교체 절차: 운영 체크아웃 `/Users/kaleos/projects/kaleos/workdeck-runner` 갱신 → MCP `ads_get_latest_report`로 PROCESSING 리포트가 없는지 확인(있으면 끝날 때까지 대기) → 바로 `launchctl kickstart -k gui/$(id -u)/ai.workdeck.coupang-worker`. 확인과 재시작 사이에 새 claim이 생겨 PROCESSING에 남으면, 기존 정체 처리(2026-11-24 계획 §절차와 동일)대로 해당 행을 FAILED로 돌리고 다음 주기에 다시 돈다.
- **배포 전 확인(읽기, 에디 승인 후):** 운영 DB에서 ① `AnalysisSchedule`·최근 30일 `AnalysisReport`가 있는 워크스페이스 목록 ② 그 워크스페이스의 목표 미설정 캠페인 수 ③ 활성 `AnalysisRule` 문장 목록을 뽑아 에디에게 보인다. 규칙이 결정론 기준으로 옮겨야 할 내용이면 그 Space는 전환을 보류하거나 규칙을 코드로 옮기는 후속 작업을 연다. (aml 규칙 2개는 11-24·25 리포트 기준 "0전환 키워드의 캠페인 광고비 비중 1% 초과"·"목표 ROAS 미달"로, 코드 신호의 부분집합이다.)

## 검증

- `npx jest worker/src/__tests__/analysis-poller.test.ts worker/src/__tests__/slack-notifier-analysis-done.test.ts src/lib/inv/__tests__/analysis-report-claim.e2e.test.ts`(루트 jest가 worker를 포함, `jest.config.ts:16`)
- `npx tsc --noEmit`(루트), 워커 타입 검사 명령 확인 후 실행
- `grep -rn "callAnalysisAI\|callGemini\|callOllama\|AI_PRIMARY_MODEL" worker/src src app` → 0건(`getSystemPrompt`는 호환 기간 동안 run route에 남는다)
- 계약 테스트: 새 리포트의 `metadata` 키가 기존 키(`campaignCount`·`inefficientKeywordCount`·`improvementSuggestions`)를 모두 포함하는지, `suggestions` 항목이 type·priority·campaignId·target·reason·appliedRule을 갖는지
- 요약·Slack 문구: 키워드 후보만 있는 리포트, 캠페인 제안만 있는 리포트, 둘 다 있는 리포트에서 화면 개수와 요약 수치가 맞는지
- 운영 확인(워커 배포 후): aml 다음 분석이 COMPLETED, `metadata.engine='deterministic'`, 목표 ROAS 캠페인 제안·reason 표시, 워커 로그에 Gemini 호출 없음, Slack 완료 알림. MCP `ads_get_latest_report`로 대조.

## 롤백

워커 커밋 revert → 체크아웃 갱신 → PROCESSING 확인 → kickstart. `/run`이 `systemPrompt`를 계속 주므로 구 워커가 바로 LLM 경로로 돈다(앱은 되돌리지 않아도 된다). 앱 쪽(data-builder·UI) 문제면 앱만 revert. `GEMINI_API_KEY`를 지우지 않으므로 크레딧만 있으면 원래대로 돈다. 데이터 복구 불필요.

## 열린 질문 (기본값으로 진행, 에디가 다르면 바꾼다)

1. 목표 ROAS 없는 캠페인: 기존 프롬프트 기준 ROAS<100%만 코드로 옮긴다(위). 영향 Space 수는 배포 전 확인에서 본다.
2. REMOVE_KEYWORD를 suggestions에 계속 저장: **기본값 = 저장**(MCP·에이전트가 읽는다). 크기가 문제면 상위 N개로 자른다.
   - 결정: 상위 50건(광고비 순) 저장, 전체는 제외 키워드 화면. 요약의 후보 건수는 전체, `metadata.keywordCandidatesTruncated`로 잘림 표시.
3. 규칙: 참고용 안내 + 리포트·Slack에 "규칙 미반영" 표시. 운영 규칙 내용은 배포 전 확인에서 보고, 옮길 필요가 있으면 후속 작업.
4. 중복 실행·FAILED 재시도: 범위 밖.

## Codex 적대적 검토

2026-12-01 `adversarial-review` verdict needs-attention, 지적 6건(high 4·medium 2) — 전부 반영.

1. 목표 없는 캠페인 ROAS 판단 소실 → 기존 프롬프트 기준 ROAS<100%를 코드 신호로 이전, 배포 전 영향 Space 조회
2. 활성 규칙 무시 → 리포트·Slack에 "규칙 미반영" 표시, 배포 전 활성 규칙 조회·Space별 보류 판단
3. 이름 변경 시 집계 분리로 중복·상충 신호 → campaignId(+keyword) 기준 집계, 회귀 테스트
4. 롤백 시 구 워커·신 앱 비호환 → `/run`의 `systemPrompt`를 호환 기간 유지(이번 PR에서 안 지움), PROCESSING 확인 절차
5. 요약 수치와 화면 개수 불일치 → 캠페인 제안·제외 키워드 후보 분리 표기
6. MCP가 metadata를 그대로 반환 → `improvementSuggestions: []` 유지, 계약 테스트
