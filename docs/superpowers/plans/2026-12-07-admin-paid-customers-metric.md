# 어드민 대시보드 유료 고객 지표 — 현재 기준 + 월 증감

## 목표

`/admin` 「누적 유료 사용자」 카드를 **현재 유료 고객(작업 공간) 수 + 지난달 말(KST) 대비 증감(신규·해지)** 으로 바꾼다.
유료 사용자 수는 보조 줄로 남긴다. 「전체 사용자」 카드에 집계 기준 설명을 넣는다. 권한은 기존 `show.revenue` / `show.users` 그대로.

표시 예: 제목 「유료 고객」, 값 `12곳`, 보조 줄 `지난달 말 대비 +3 (신규 4 · 해지 1)` / `소속 사용자 31명 · 결제 기간 기준`.
MRR 은 해지 예약 deck 을 빼므로 같은 화면에서 고객 수 > 0 인데 MRR 이 더 작을 수 있다 — 「결제 기간 기준」 문구로 기준 차이를 드러낸다.

## 정의

### 시점 T 의 유료 고객(Space)

Space S 가 T 에 유료 ⇔ 아래 중 하나

1. **결제 기간 덮음**: `BillingCharge` 중 `status = PAID` ∧ `amount > 0` ∧ `periodStart <= T < periodEnd` 인 행이 있다.
2. **갱신 결과 대기 유예**(정기결제 cron 대기·dunning 중, 결과 미정): 구독이 지금 `status ∈ {ACTIVE, PAST_DUE}` ∧ `exemptFlag = false` ∧ `status = ACTIVE` 인 item 이 1개 이상(마지막 deck 해지 예약이면 갱신 대상이 없으므로 유예 없음) ∧ `currentPeriodEnd <= T < currentPeriodEnd + 7일` 이고, `periodEnd = currentPeriodEnd` 인 PAID(amount>0) 청구가 있다(= 직전 주기를 결제했고 다음 주기 결제 결과가 아직 안 났다).
   - 결과가 나면 유예는 사라진다: 성공 → 새 청구가 `periodStart = 이전 currentPeriodEnd` 로 소급해 덮음, 실패(EXPIRED) → 두 시점 모두 유예 없음. 그래서 **해지 시점 = 마지막 결제 기간 끝**으로 일관된다(지난달 안에 기간이 끝나고 이번 달에 결제 최종 실패한 Space 는 지난달 해지로 귀속 — 이번 달 증감에 안 나옴, 의도된 정의).

그리고 **"지금"(T = now) 에는 현재 `exemptFlag = true` 인 구독의 Space 를 뺀다**(기존 MRR 과 맞춤). 지난달 말에는 면제 이력이 없으므로 청구 기록만 본다(면제 Space 는 청구가 생기지 않아 자연히 빠진다).

- 상태: `PAID` 만. `PENDING`(결과 대기)·`FAILED`·`CANCELED`·`REFUNDED`(전액 환불, 웹훅이 PAID→REFUNDED) 제외. 부분 취소는 PAID 유지 → 포함(남은 결제액 있음).
- `amount > 0`: 0원 청구가 생겨도 유료로 세지 않는 안전장치.
- 기간 경계: `periodEnd` 는 배타(=T 이면 그 청구는 T 를 덮지 않는다). 정기결제 갱신 청구는 `periodStart = 이전 currentPeriodEnd` 라서 결제가 성공하면 끊김 없이 이어진다.
- 일할 청구(`prorate_*`, `periodStart=now, periodEnd=currentPeriodEnd`)·체험 미납 일할은 같은 Space 의 집합 판정이라 중복 영향 없음.
- 체험 예약(`awaitingTrialEnd`): 체험 끝나 결제되기 전엔 청구가 없어 빠짐 → MRR 의 `awaitingTrialEnd: false` 와 같은 결과.
- deck 단위 면제로 청구할 deck 이 없으면 청구가 안 생겨 빠짐.

### 지난달 말 / 신규 / 해지

- 지난달 말 `P` = 이번 달 1일 00:00 KST 의 1ms 전 (`monthStartKst(now) - 1ms`). 12월이면 2026-11-30 23:59:59.999 KST = 2026-11-30T14:59:59.999Z.
- `current = paidAt(now)`, `previous = paidAt(P)` (Space id 집합)
- 신규 = `current \ previous`, 해지 = `previous \ current`, 증감 = 신규 − 해지 (= |current| − |previous|).

### 구독 상태 기반 정의(기존 `paidUsersCurrent`)와 다른 경우 — 청구 기반을 쓴다

| 경우                                                 | 구독 상태 기반(MRR식)                        | 이 정의                                                                         |
| ---------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------- |
| 해지 예약(item `CANCEL_AT_PERIOD_END`, 마지막 deck)  | 구독 ACTIVE 라 유료(아이템 조건 `not ENDED`) | 결제 기간 끝까지 유료, 끝나면 해지                                              |
| 결제 실패 유예(PAST_DUE)                             | 유료 아님                                    | 직전 주기를 결제했으면 갱신일+7일까지 유료(dunning +1·+3·+5일 동안 깜빡임 방지) |
| 결제일 도래·cron 대기(ACTIVE, currentPeriodEnd 지남) | 유료                                         | 유예 규칙 2로 유료                                                              |
| 결제 직후 면제 전환                                  | 즉시 제외                                    | 지금 기준 즉시 제외(규칙), 지난달 말 기준은 청구대로                            |
| 전액 환불                                            | 구독 상태에 따라 다름                        | 그 기간 소급 제외                                                               |
| 체험 예약만 있음                                     | 제외                                         | 제외                                                                            |

**근거**: 구독 상태는 현재 값만 있어 "지난달 말" 상태를 복원할 수 없다. 청구 행은 기간이 남아 있어 두 시점을 같은 규칙으로 계산할 수 있고, "돈을 낸 기간"이라 고객 수 의미에도 맞다.

### 알려진 한계

- 과거 값은 소급 변경될 수 있다(나중의 환불, dunning 뒤 재시도 성공으로 기간이 이어짐, Space 삭제 시 청구 cascade 삭제). 지표는 저장하지 않고 매번 계산하므로 "지금 보는 기록 기준"이다.
- 해지 시점 = 결제 기간 끝이라, 지난달에 기간이 끝나고 이번 달 dunning 에서 최종 실패한 Space 는 이번 달 해지 수에 안 잡힌다(지난달 귀속). 월말 실제 상태 그대로를 원하면 월말 스냅샷 저장이 필요 — 지금은 안 함.
- 운영자·내부 Space 를 따로 빼지 않는다(청구가 실제로 있으면 고객).

## 「전체 사용자」 설명

쿼리 = `prisma.user.count()`(User 행 전체). 어드민 삭제(`user.delete`)만 행이 사라지고, 정지(ban)는 Supabase 쪽이라 행이 남는다.
문구: `가입한 모든 계정(운영자·테스트·정지 계정 포함, 삭제 계정 제외)`.
제안만(구현 안 함): 운영자(`platformRole != null`) 제외 수치를 보조 줄로 두는 안 — 에디 확인 뒤.

## 쿼리(비용)

`getAdminMetrics` 안에서 병렬 2개 추가, 기존 누적 쿼리 2개(PAID Space groupBy 전체 + 멤버 groupBy)와 기존 `currentPaidSubs`·멤버 쿼리는 제거.

1. `billingCharge.findMany({ where: { status: 'PAID', amount: { gt: 0 }, periodStart: { lte: now }, periodEnd: { gt: P - 7일 } }, select: { spaceId, periodStart, periodEnd } })` — 두 시점(P, now)을 덮거나 유예 후보인 청구만(상·하한). 정기 1건 + 일할 몇 건/Space·월 수준.
2. `spaceSubscription.findMany({ where: { OR: [{ status: { in: ['ACTIVE','PAST_DUE'] } }, { exemptFlag: true }] }, select: { spaceId, status, exemptFlag, currentPeriodEnd, items: { where: { status: 'ACTIVE' }, select: { id: true }, take: 1 } } })` — 면제는 구독 상태와 무관하게 조회(EXPIRED 상태 면제 Space 도 지금 기준에서 빠지게). Space 당 1행.

- 인덱스: `BillingCharge` 는 `[status]` 인덱스만 있다. 현재 PAID 행 수가 작아 마이그레이션은 하지 않는다(대시보드 요청 1회 쿼리). 행이 수만 단위가 되면 `[status, periodEnd]` 인덱스 추가.

3. 현재 유료 Space 멤버 `spaceMember.groupBy({ by: ['userId'], where: { spaceId: { in } } })` (기존과 같은 방식).

판정은 순수 함수 `src/lib/admin/paid-customers.ts`:

- `kstMonthStart(now): Date`
- `paidSpaceIdsAt(T, charges, subs, { excludeExempt }): Set<string>`
- `paidCustomerDelta(now, charges, subs): { current: string[]; previousCount; newCount; churnedCount; delta }`

## 변경 파일

- `src/lib/admin/paid-customers.ts`(신규, 순수 함수)
- `src/lib/admin/__tests__/paid-customers.test.ts`(신규)
- `src/lib/admin/metrics.ts`: `paidUsersCumulative` 제거, `paidCustomers: { current, previous, newCount, churnedCount, delta, users }` 추가, `paidUsersCurrent` 제거(→ `paidCustomers.users`)
- `src/components/admin/metric-cards.tsx`: 카드 교체 + 「전체 사용자」 설명 줄

## 테스트(경계)

- 월 경계: KST 1일 00:00 직전/직후, UTC 와 KST 날짜가 다른 시각(예: 11-30T15:00Z = 12-01 00:00 KST)
- `periodEnd = T` 는 안 덮음, `periodStart = T` 는 덮음
- REFUNDED·FAILED·PENDING·amount 0 제외
- 신규·해지 동시 발생 → delta = 신규 − 해지
- 유예: PAST_DUE + 직전 PAID periodEnd = currentPeriodEnd, now < +7일 → 유료 / +7일 이상 → 아님 / 직전 PAID 없음 → 아님
- 지금 기준 exemptFlag=true 제외(구독 EXPIRED 여도), 지난달 말은 청구대로
- 마지막 item 해지 예약(ACTIVE item 0개): 기간 끝 직전 유료 / 직후 cron 전이라도 아님
- 유예 결과 확정: 월말 유예 중 → 이후 EXPIRED 면 지난달 말·지금 둘 다 아님(증감 0) / 재시도 성공(소급 청구) 이면 둘 다 유료

## 검증

- jest(새 테스트 + `app/admin` 관련), `npm run lint`, `NODE_OPTIONS=--max-old-space-size=8192 npx tsc --noEmit`
- 로컬 dev 서버 + dev DB 로 `/admin` 390·1280 캡처(이메일 비노출, `/tmp/admin-metric-qa`). 운영 DB 읽지 않음. dev 데이터는 바꾸지 않는다(바꾸면 원복 확인).

## 롤백

UI·계산만 변경(스키마·API 없음). PR revert 로 원복.

## Codex 검토 반영 (adversarial-review, 지적 5건 — 반영 4, 부분 1)

1. [high] 비활성 구독의 면제 누락 → 반영: 구독 조회에 `exemptFlag: true` OR 조건.
2. [high] 마지막 deck 해지 예약에도 유예 → 반영: 유예에 ACTIVE item 1개 이상 조건.
3. [high] 월말 유예를 현재 상태로 재구성해 해지가 사라짐 → 반영(정의 명확화): 유예는 "결과 미정"일 때만, 해지 시점 = 결제 기간 끝으로 정의해 두 시점이 같은 규칙. 월말 스냅샷 저장은 보류(스키마 추가가 필요하고 현재 유료 고객 규모가 작음).
4. [medium] 쿼리 상한·인덱스 → 반영: `periodStart <= now` 상한 추가. 인덱스 마이그레이션은 보류(PAID 행 수 작음, 조건 명시).
5. [medium] MRR 과 기준 차이 미표시 → 반영: 카드에 「결제 기간 기준」. 실제 metrics 조회 통합 테스트는 보류(순수 함수 테스트 + dev 화면 확인으로 대체 — Prisma 7 jest 통합 테스트는 별도 설정 필요).
