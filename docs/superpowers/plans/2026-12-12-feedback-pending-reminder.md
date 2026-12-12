# 미처리 의견 매일 재알림 — 계획

## 목표

「의견 남기기」로 들어온 의견이 하루 넘게 답 없이 남으면 매일 아침 Slack으로 다시 알린다. 2026-12-12에 제이엠산업 요금 문의(12-10 접수)가 이틀 동안 「접수」로 남아 있던 일이 계기다. 원인은 접수 알림이 한 번뿐이고, 그것도 도입 신청 알림과 같은 채널로 간 데 있었다.

## 범위

- 대상(= 답변 대기): `UserFeedback.status ∈ {NEW, IN_PROGRESS}` 이고 `createdAt ≤ now − 24h` 이며 **SENT 답변이 없는** 의견(`replies: { none: { status: 'SENT' } }`). 보류(ON_HOLD)·완료(DONE)는 빠진다.
- 보내는 때: 매일 09:15 KST(`15 0 * * *` UTC). 대상이 0건이면 보내지 않는다.
- 채널: 접수 알림과 같은 웹훅(`FEEDBACK_SLACK_WEBHOOK_URL || LEAD_SLACK_WEBHOOK_URL`). 의견 전용 웹훅 등록은 에디가 직접 한다(값을 문서·코드에 쓰지 않는다).
- 메시지(Codex 반영 — 본문·이름·이메일을 싣지 않는다): `:hourglass: 답변 대기 의견 N건 — 가장 오래된 건 접수 후 D일` + 어드민 목록 링크(`/admin/feedback`, 로그인 필요). 내용은 어드민에서 본다.
- 비목표: 에스컬레이션 단계, 담당자 지정, 메일 알림, 상태 자동 변경.

## 변경 파일

1. `src/lib/feedback/notify.ts`: 웹훅 주소 결정과 POST를 `postFeedbackSlack(text): Promise<boolean>`으로 꺼낸다. 기존 `notifyFeedbackSlack`은 이 함수를 쓰고 동작은 같게 둔다(문구·throw 안 함 유지).
2. `src/lib/feedback/pending-reminder.ts`(신규): `runFeedbackPendingReminder(now: Date): Promise<{ pending: number; posted: boolean }>`. 대상 수는 `count`, 가장 오래된 1건은 `findFirst({ orderBy: createdAt asc, select: createdAt })`. 웹훅이 없으면 `posted: false`(CronRun ok=false). 웹훅이 있는데 POST가 실패하면 throw → `withCronRun`이 500·error로 기록.
3. `app/api/cron/feedback-pending-reminder/route.ts`(신규): `withCronRun('/api/cron/feedback-pending-reminder', () => runFeedbackPendingReminder(new Date()), 'cron-secret', (d) => d.pending === 0 || d.posted)`.
4. `vercel.json`: `crons`에 `{ "path": "/api/cron/feedback-pending-reminder", "schedule": "15 0 * * *" }` 추가.
5. 테스트 `src/lib/feedback/__tests__/pending-reminder.test.ts`: 0건이면 POST 없음 / where 에 `createdAt lte now−24h`·상태 2종·`replies none SENT` / 메시지에 건수·경과 일수·목록 링크만(본문·작업 공간 없음) / 웹훅 없으면 posted false·throw 없음 / POST 실패면 throw. 기존 `notify.test.ts` 회귀 통과.

## 단계

1. 워크트리 `feat/feedback-pending-reminder`(origin/develop 기준) — 완료
2. 테스트 먼저 → 구현 → `npx jest src/lib/feedback` · tsc · eslint
3. develop PR → CI → 머지 → release PR(main) → 운영 배포
4. 운영 확인: 배포 다음 날 09:15 KST cron 실행 기록(`withCronRun` 기록)과 Slack 수신. 미처리 의견이 0건이면 보내지 않는 게 정상이다.

## 검증

- 단위 테스트(위 6종), tsc 0, CI.
- 화면 변경이 없어 develop 화면 검증은 없다. 운영 cron 첫 실행 결과(CronRun 기록·Slack)로 확인한다.

## Codex 계획 검토 반영 (2026-12-12) — 지적 5건: 반영 4, 수용 1

- [high] 본문 일부가 Slack에 반복 노출 → 반영: 건수·경과 일수·링크만.
- [high] 답변을 보냈는데 상태가 그대로인 의견도 대상 → 반영: SENT 답변이 있으면 제외.
- [high] 동시·중복 실행 방어 없음 → **수용**: 메시지가 「현재 대기 N건」 집계라 중복돼도 해가 없고, 매일 현재 상태를 다시 보내므로 날짜별 claim 테이블은 만들지 않는다(YAGNI).
- [high] 발송 실패가 HTTP 200 → 반영: 웹훅이 있는데 POST 실패면 throw(500·CronRun error). 웹훅 없음은 ok=false. 하루 놓쳐도 다음 날 같은 내용이 다시 간다.
- [medium] 정확히 24시간 경계 → 반영: `lte`.

## 위험·롤백

- 같은 의견을 매일 알리는 것은 의도다(처리될 때까지). 소음이 되면 「보류(ON_HOLD)」로 돌리면 대상에서 빠진다.
- 롤백: vercel.json cron 줄을 제거하고 재배포하면 멈춘다. 데이터 변경은 없다.
