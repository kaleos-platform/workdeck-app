# 체험 종료 안내 메일 (D-3 · 종료 후)

작성 2026-11-30 · 브랜치 `feat/trial-ending-email` (develop 대상 → main 릴리스)

## 목표

- 업무(deck)별 체험이 끝나기 전·후에 공간 소유자에게 메일을 보낸다. 지금은 아무 안내 없이 잠긴다.
- 계기: 오프닝 이전 고객 AAK가 결제 예약을 취소함 → 12/04 체험 종료 때 안내 없이 잠길 예정. 12/04 전 운영 배포.

## 확인한 사실 (코드·운영 설정)

- 체험 종료 시각 `SpaceDeckAccess.trialEndsAt`(exclusive). 시작 경로 `startTrial`은 `now + 7일`이라 하루 중 아무 시각이고, 어드민 연장·`billing-admin set-trial`은 `trialEndOfKstDay` → 다음 날 00:00 KST.
- 화면의 마지막 이용일·D-Day 계산은 `src/components/billing/billing-shared.ts`의 `formatTrialEndDate`·`trialDday`(`kstDay(end-1) - kstDay(now)`).
- 잠금 판정 단일 출처 `evaluateDeckAccess`(FREE_BETA → 면제 → 구독 아이템 → 체험 → 유료 전환 유예 → 결제 중지 → 잠금). 예약 아이템(`awaitingTrialEnd`)은 구독 status ACTIVE + 아이템 ACTIVE라 SUBSCRIBED로 판정된다.
- 운영 Vercel env에 `BILLING_CHECKOUT_PAUSED` 없음(이름만 조회) → 체험이 끝나면 실제로 잠긴다. `RESEND_API_KEY`·`CRON_SECRET` 있음.
- `/settings/billing`은 `RoleRequired min="OWNER"` → ADMIN은 메일 링크를 눌러도 구독할 수 없다.
- `/settings/billing?subscribe=<deckId>`는 구독 확인 모달을 바로 연다. `comingSoon`(=`findClosedDecks`)은 설치된 업무를 닫지 않으므로 released=false라도 설치돼 있으면 열린다. 로그인 리다이렉트(`proxy.ts`)는 쿼리를 보존한다.
- 잠긴 업무 데이터를 지우는 cron 없음(그래서 「데이터는 보관」 문구가 사실이다).
- 기존 메일 cron 패턴: `runDailyDigest`(`src/lib/hiring/mail.ts`) — 원장 행 선점(unique) → 발송 → `sentAt` 기록, 실패 시 행 삭제, 30분 지난 미완료 선점은 재선점, Resend `idempotencyKey`.
- 운영 DB 읽기 조회(AAK의 실제 `trialEndsAt`, 앞으로 2주 종료 예정 건수)는 이번 세션에서 권한 거부로 못 했다 → 배포 전 dry-run으로 대신 확인(아래 검증 4).

## 결정

| 항목                | 결정                                                                                                                                                                                                      | 이유                                                                                                                                                                       |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 받는 사람           | Space **OWNER만**                                                                                                                                                                                         | 구독 화면이 OWNER 전용. ADMIN에게 보내면 누를 수 없는 버튼을 준다                                                                                                          |
| 대상                | 모든 Space, 업무별 체험                                                                                                                                                                                   | 에디 결정                                                                                                                                                                  |
| released=false 업무 | **포함**                                                                                                                                                                                                  | 잠금(entitlement)은 released를 안 보고, 설치된 업무는 구독도 열린다                                                                                                        |
| 제외                | 잠기지 않을 업무 전부 — `evaluateDeckAccess`가 LOCKED가 아니면 제외(FREE_BETA·면제·구독/예약·유예·결제 중지) + 끝나지 않은 구독 아이템 있음 + 활성 `DeckInstance` 없음(업무 제거) + 상품 `isActive=false` | 손으로 조건을 다시 쓰지 않고 판정 단일 출처를 쓴다                                                                                                                         |
| 안내 메일(SOON)     | 남은 날(KST, `trialDday`와 같은 계산) **1~3일**이고 아직 안 보냈으면 발송                                                                                                                                 | 정확히 D-3만 보면 cron 실패·늦은 배포(AAK) 때 통째로 놓친다. 문구는 고정 「3일」이 아니라 날짜·N일                                                                         |
| 종료 메일(ENDED)    | `trialEndsAt <= now`, 끝난 지 **7일 이내**, 지금 LOCKED                                                                                                                                                   | 예약 결제 실패는 종료 시각 +1·+3·+5일 재시도 후 아이템 ENDED → 그때 잠긴다(`subscription-service.ts`). 7일이면 이 경로도 잡힌다. 무제한이면 첫 배포 때 과거 만료 전부 발송 |
| D-Day(남은 0일)     | 보내지 않음                                                                                                                                                                                               | 2통 결정. 마지막 날 아침 안내가 필요하면 추후                                                                                                                              |
| 시각                | cron `30 0 * * *` (09:30 KST)                                                                                                                                                                             | 정기결제 `billing-charge`(00:00 UTC) 뒤에 돌아 예약 결제 결과가 반영된 상태로 판정                                                                                         |
| 중복 방지           | 새 원장 `TrialNoticeLog` unique `(spaceId, deckAppId, kind, trialEndsAt, userId)` + Resend `idempotencyKey` 같은 조합                                                                                     | `trialEndsAt`이 키에 있어 체험 연장 시 새 종료일 기준으로 다시 안내(별도 처리 불필요). 수신자 단위라 일부 실패 재시도 때 성공한 사람에게 다시 안 간다                      |
| 메일 묶음           | 업무 1개 = 메일 1통                                                                                                                                                                                       | 같은 날 여러 업무가 끝나는 경우는 드묾. 많아지면 공간 단위 묶음으로                                                                                                        |
| 발송 스위치         | **기본 꺼짐.** env `TRIAL_NOTICE_MAIL_ENABLED=1`일 때만 발송, 아니면 dry-run과 같이 건수만 기록                                                                                                           | 운영 dry-run 숫자를 보기 전에 09:30 실행이 실제 발송하지 않게(Codex #1)                                                                                                    |
| 실행당 상한         | 발송 예정이 **20통 초과면 한 통도 안 보내고** `failed`로 기록                                                                                                                                             | 판정 버그로 인한 대량 발송 차단                                                                                                                                            |
| 사전 확인           | cron 라우트 `?dryRun=1` → 종류별 후보·발송 예정 **건수만** 반환(메일·식별자 없음)                                                                                                                         | 첫 실행 전 대량 발송 여부 확인. CRON_SECRET 인증 그대로                                                                                                                    |

## 변경 파일

1. `prisma/schema.prisma` + migration `trial_notice_log` (`npx prisma migrate dev --name trial_notice_log`)
   ```prisma
   enum TrialNoticeKind { ENDING_SOON ENDED }
   // 체험 종료 안내 메일 발송 원장 — (공간, 업무, 종류, 종료 시각, 수신자)당 1통. 이메일 주소는 저장하지 않는다.
   model TrialNoticeLog {
     id          String          @id @default(cuid())
     spaceId     String
     deckAppId   String
     kind        TrialNoticeKind
     trialEndsAt DateTime
     userId      String          // 수신 OWNER (FK 아님 — 계정 삭제 뒤에도 기록 유지)
     sentAt      DateTime?       // null = 발송 중(선점) — 실패 시 행 삭제
     createdAt   DateTime        @default(now())
     space Space @relation(fields: [spaceId], references: [id], onDelete: Cascade)
     @@unique([spaceId, deckAppId, kind, trialEndsAt, userId])
   }
   ```
   같은 migration.sql 끝에 `ALTER TABLE "TrialNoticeLog" ENABLE ROW LEVEL SECURITY;`(정책 없음 = 클라이언트 접근 차단, Prisma 서버 접근만).
2. `src/lib/billing/trial-days.ts` (신규, 순수) — `kstDay`, `trialDaysLeft(end, now)`, `lastTrialDay(end)`, `firstChargeAfterTrial`을 `billing-shared.ts`에서 옮기고 `billing-shared.ts`는 이것을 import(화면 동작 동일).
3. `src/lib/billing/trial-notice.ts` (신규)
   - 순수 `pickTrialNotice({ trialEndsAt, now, accessAtDecision, hasLiveItem, hasActiveInstance })` → `'ENDING_SOON' | 'ENDED' | null`
     - SOON 판정은 `evaluateDeckAccess(now = trialEndsAt)`, ENDED 판정은 `evaluateDeckAccess(now)` 결과를 넣는다.
   - 순수 `buildTrialNoticeEmail({ kind, deckName, spaceName, trialEndsAt, url })` (now 받지 않음 — 본문 고정) → `{ subject, html, text }` (`renderEmail`·`emailBlocks` 재사용)
   - `runTrialNoticeSweep({ now, dryRun })`
     - 후보 조회: `SpaceDeckAccess` `trialEndsAt ∈ (now-7d, now+4d]`, `exemptFlag=false`, 상품 `isActive && SUBSCRIPTION`
     - 후보 판정은 공간별로 구독·아이템·DeckInstance·OWNER를 읽어 `evaluateDeckAccess`(`checkoutPaused: isCheckoutPausedFor(spaceId)`)
     - **발송 직전 재판정**: 수신자마다 원장 선점 직후 그 (공간, 업무)의 `trialEndsAt`·구독/예약·면제·DeckInstance·OWNER 여부를 다시 읽어 같은 판정을 돌리고, 종료일이 바뀌었거나 대상이 아니면 선점 행을 지우고 건너뜀(Codex #5)
     - 발송 결과 처리(Codex #2, 중복보다 누락을 택함):
       - Resend가 확정 거절(`resend 4xx/5xx` 응답)·키 없음 → 선점 행 삭제, 다음 실행에서 재시도
       - 타임아웃·네트워크 오류(접수 여부 불확실) 또는 발송 성공 후 `sentAt` 기록 실패 → 행을 **남긴다**(sentAt null). 재선점(stale reclaim) **하지 않는다** → 자동 재발송 없음, `failed`로 기록해 운영자가 Resend 대시보드와 대조
       - 본문은 실행일에 따라 바뀌지 않게 만든다(「N일 후」 대신 종료 일시) → 같은 idempotencyKey 재사용 시 본문 동일
     - 로그에는 spaceId·deckAppId·kind·오류 메시지만. 이메일 주소 금지
     - 반환: `{ soon, ended, sent, skipped, failed }`(dryRun이면 sent 대신 wouldSend)
4. `app/api/cron/trial-notices/route.ts` (신규) — `withCronRun('/api/cron/trial-notices', …, 'cron-secret', d => d.failed === 0)`, `?dryRun=1` 처리, 발송 스위치 env.
5. `vercel.json` — `crons`에 `{ "path": "/api/cron/trial-notices", "schedule": "30 0 * * *" }`.
6. `src/lib/billing/__tests__/trial-notice.test.ts` — 순수 함수 단위 테스트.

## 메일 문구 초안

발신 `formatFrom('Workdeck')`, 헤더 `{ kind: 'workdeck', label: '구독 안내' }`. 링크 `buildAppUrl('/settings/billing?subscribe=<deckAppId>')`.

시각 표기(Codex #3): 시작 경로 체험은 하루 중간에 끝나므로 날짜만 쓰면 틀린다. `{종료}` = 잠기는 일시 KST `M월 D일(요일) HH:mm`. 어드민 연장(다음 날 00:00 KST)은 `M월 D일(요일)까지`(마지막 이용일)로 표시. 첫 결제는 기존 `firstChargeAfterTrial`(종료 뒤 첫 09:00 KST 결제 실행)을 쓰고, 이 함수를 `src/lib/billing/trial-days.ts`로 옮겨 화면과 공유.

**① 종료 예정 (SOON)**

- 제목: `[워크덱] {업무명} 무료 체험이 {M월 D일}에 끝납니다` (제목은 날짜만)
- 미리보기: `구독하면 {업무명}을 끊김 없이 계속 쓸 수 있습니다.`
- 제목줄: `{업무명} 체험이 곧 끝납니다`
- 본문: `{공간명}의 {업무명} 무료 체험은 {종료}에 끝납니다. 계속 쓰려면 그 전에 구독을 시작해 주세요.`
- 본문(흐림): `지금 구독해도 남은 체험 기간은 그대로 쓰고, 첫 결제는 {첫 결제일}에 진행됩니다.`
- 정보 상자: 업무 / 작업 공간 / 체험 종료
- 버튼: `구독하고 계속 쓰기` + 대체 주소
- 하단: `구독하지 않으면 {종료}부터 이 업무는 잠깁니다. 입력한 데이터는 지우지 않고 보관합니다.` / `작업 공간 소유자에게 보내는 안내입니다.` / `Workdeck · workdeck.work`

**② 종료 (ENDED)**

- 제목: `[워크덱] {업무명} 이용이 잠겼습니다`
- 미리보기: `데이터는 그대로 있습니다. 구독하면 바로 다시 쓸 수 있습니다.`
- 제목줄: `{업무명} 이용이 잠겼습니다`
- 본문: `{공간명}의 {업무명}은 무료 체험이 끝나 지금은 잠겨 있습니다.` (예약 결제 실패로 며칠 뒤 잠긴 경우에도 맞게 날짜를 넣지 않는다)
- 본문: `입력한 데이터는 지우지 않고 그대로 보관합니다. 구독을 시작하면 바로 다시 쓸 수 있습니다.`
- 정보 상자: 업무 / 작업 공간 / 체험 종료
- 버튼: `구독하고 다시 쓰기` + 대체 주소
- 하단: `작업 공간 소유자에게 보내는 안내입니다.` / `Workdeck · workdeck.work`

## 단계

1. migration 생성(dev DB) + RLS 줄 확인.
2. `trial-days.ts` 분리, `billing-shared.ts` 연결 → 기존 billing 테스트 통과 확인.
3. `trial-notice.ts` 순수 함수 + 테스트(TDD).
4. sweep·라우트·vercel.json.
5. `npm run lint`, `npx tsc --noEmit`, 관련 jest, `npm run build`.
6. develop PR → 머지 → main 릴리스(승인 후). 배포 직후 운영 dry-run(검증 4) → 숫자 보고 → 다음 09:30 KST 실제 실행.

## 검증

1. 단위 테스트(`pickTrialNotice`): 남은 4일 → null / 3·2·1일 → SOON / 0일(마지막 날) → null / 끝난 지 1h·6일 → ENDED / 8일 → null / 예약·구독 아이템 있음 → null / GRACE·EXEMPT·PAUSED·FREE_BETA → null / DeckInstance 없음 → null / 시작 경로(임의 시각)와 어드민 경로(00:00 KST) 종료 시각 모두에서 마지막 날·N일 계산이 `trialDday` 화면과 같음.
2. 메일 빌더 테스트: 공간명·업무명 escape, 링크에 `subscribe=<deckAppId>`, 종료 표기(00:00 KST 종료 → `까지`, 15:00 종료 → 시각), 첫 결제일 08:00 종료 → 같은 날·10:00 종료 → 다음 날.
   2-1. 발송 처리 테스트(sendEmail·prisma 모킹): 확정 거절 → 행 삭제 / 타임아웃 → 행 유지·재선점 안 함 / sentAt 기록 실패 → 행 유지 / 재판정 때 종료일 변경·예약 생김 → 미발송 / 20통 초과 → 0통 / 스위치 꺼짐 → 0통·원장 없음.
   2-2. 예약 결제 실패 경로: 예약 아이템 ENDED + 종료 6일 전 → ENDED 1통.
3. 로컬 dev DB: 테스트 공간에 체험 종료일을 D-2·종료 1h 전후로 맞춘 SpaceDeckAccess로 `?dryRun=1` 호출 → 후보 수 확인, 다시 dryRun 없이 2회 호출 → 원장 1행·두 번째는 skipped (로컬은 RESEND 키 없음 → `sendEmail` 모킹한 e2e로 대체, `--runInBand`). 렌더된 HTML 두 장을 `/tmp`에 저장해 육안 확인.
4. 운영(스위치 꺼진 채 배포): `curl -H "Authorization: Bearer $CRON_SECRET" https://app.workdeck.work/api/cron/trial-notices?dryRun=1` → SOON·ENDED 발송 예정 건수만 확인(AAK 포함 여부는 숫자와 운영자 화면으로). 다음 날 09:30 자동 실행도 꺼진 상태라 `CronRun` detail로 건수 재확인. 숫자를 에디에게 보고 → 승인 후 `TRIAL_NOTICE_MAIL_ENABLED=1` + Redeploy.
5. 첫 실제 실행 후 `CronRun` 기록(ok·sent·failed)과 Resend 대시보드 발송 건수 대조. 실제 고객 수신 확인은 에디.

## 일정 위험

- AAK 마지막 이용일이 12/04면 SOON 창은 12/01~12/03 09:30 KST. 기본 꺼짐 배포 → dry-run 승인 → 켜기까지 끝나야 하므로 **12/02 중 켜기**가 목표. 늦으면 종료 메일만 간다. 급하면 켠 뒤 cron 라우트를 수동 호출(CRON_SECRET)해 09:30을 기다리지 않는다.

## 롤백

- 빠른 정지: Vercel env `TRIAL_NOTICE_MAIL_ENABLED` 삭제 + Redeploy(Vercel env 변경은 새 배포에만 반영). 이미 돌고 있는 실행은 못 멈추지만 실행당 20통 상한이 있다.
- 코드: PR revert. `TrialNoticeLog` 테이블은 남겨도 무해(다음 migration에서 정리 가능).

## 범위 밖

- 업무 여러 개 묶음 메일, D-Day 당일 메일, 수신 거부 설정, 예약 결제 실패 자체의 안내(현재 저장소에 없음 — 잠긴 뒤 ENDED 메일로만 알림).

## Codex 적대적 검토 반영 (2026-11-30)

지적 5건(모두 high) — 반영 5, 보류 0.

1. dry-run 전 발송 위험 → 기본 꺼짐 + 실행당 20통 상한.
2. 발송 후 기록 실패 시 중복 → 불확실 결과는 행 유지·재선점 안 함, 본문 고정.
3. 날짜만 쓴 문구가 실제 잠금·첫 결제 시각과 다름 → 종료 일시 표기, `firstChargeAfterTrial` 공유.
4. 예약 결제 재시도 소진 잠금 누락 → ENDED 창 7일, 문구에서 날짜 제거.
5. 조회~발송 사이 상태 변경 → 선점 직후 재판정.

## 승인 후 문구 수정 (2026-11-30 에디) — 위 초안보다 우선

- 표기 함수(모두 KST, `src/lib/billing/trial-days.ts`):
  - `formatTrialUntil(end)`: 종료가 00:00 KST면 마지막 이용일(`end - 1ms`의 날짜) `M월 D일까지`(12/04 00:00 → 「12월 3일까지」). 하루 중간이면 `M월 D일 H시까지`(분이 있으면 `H시 m분까지`).
  - `formatLockFrom(end)`: 00:00이면 `M월 D일부터`(→ 「12월 4일부터」), 중간이면 `M월 D일 H시부터`.
  - `retentionUntil(end)`: 파기 예정일 = `end`의 KST 날짜 + 30일(`M월 D일`). 12/04 00:00 → 1월 3일. 개인정보처리방침 「체험이 끝난 날로부터 30일간 보관한 뒤 파기, 그 안에 구독하면 그대로 이어서 이용」과 맞춘다. 보관을 짧게 약속하지 않도록 잠김 시작 날짜 기준.
- 종료 예정 하단: 「구독하지 않으면 {잠김 시작}부터 이 업무는 잠기고, 입력한 데이터는 {파기 예정일}까지 30일간 보관한 뒤 삭제합니다. 그 안에 구독하면 그대로 이어서 쓸 수 있습니다.」 본문 종료 표기는 `{formatTrialUntil}`(「…까지 이용할 수 있습니다」).
- 잠김 메일: 「입력한 데이터는 {파기 예정일}까지 보관한 뒤 삭제합니다. 그 전에 구독하면 바로 다시 쓸 수 있습니다.」
- 두 메일 하단에 「문의: cs@workdeck.work」. 가격은 넣지 않는다.
- 운영 dryRun 응답에는 보고용으로 후보 목록(공간명·업무·종류)만 넣는다. 이메일·userId 제외.
- 실제 30일 파기 도구는 범위 밖(별도 검토).
