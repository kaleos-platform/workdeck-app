# 회원 탈퇴(셀프) + 결제 기록 분리 보관 + 체험 재사용 판정 + 처리방침 문구

## 배경·에디 결정
- 2026-12-13: 탈퇴는 이용 중인 유료 플랜이 없을 때만(유료 이용 중이면 이용 기간 종료 후). 탈퇴 후 일정 기간 뒤 데이터 삭제. 체험 재사용 차단용 최소 보관.
- 2026-12-14 (Codex 2차 검토 후): 결제 기록은 별도 테이블 복사 대신 `BillingCharge` 행을 남기는 안 A, 결제자 이메일 원문도 5년 보관.
- 2026-12-14 (Codex 1차 검토 후):
  - 결제 기록은 삭제 전 별도 보관 테이블로 옮겨 5년 보관 후 파기(주문번호·금액·일시·카드요약·상품명). **어드민 계정 삭제에도 적용.**
  - 보관 항목은 이메일 해시 + 체험 이용 업무만. 사업자번호는 보관하지 않음(이메일을 바꾼 재가입은 못 막는 한계 수용).
  - 삭제 실행은 30일 유예 뒤 삭제 대기 목록 → 운영자 건별 승인 시 삭제(미구독 데이터 파기와 같은 방식).
- 현재 코드:
  - 셀프 탈퇴 없음(약관은 "설정에서 탈퇴 신청 가능"이라 불일치). 어드민 즉시 삭제 `DELETE /api/admin/users/[id]`만 있음.
  - `BillingCharge.space` 가 `onDelete: Cascade`(schema `BillingCharge`) → 계정·Space 삭제 시 결제 기록이 함께 사라짐(전자상거래법 5년 보관 위반 소지). 어드민 삭제도 같은 구멍.
  - 체험 1회 판정 `findTrialUsedElsewhere`/`ensureTrialStarted`(`src/lib/billing/entitlement.ts`)는 현존 OWNER 의 SpaceDeckAccess.trialEndsAt 기준 → 계정 삭제 뒤 같은 이메일 재가입 시 체험을 다시 받음.

## 단계 분할
- **1단계를 PR 둘로 나눈다(2026-12-14):**
  - **1a 결제 기록 보존:** schema(SetNull·스냅샷·payerEmail·cardSummary 열) + 결제 시점 저장 + 웹훅 재조회 분기 + 소비처 null 처리 + 기존 어드민 DELETE 에 스냅샷 채우기·PENDING/유료 구독 차단 + 처리방침 **결제 기록 문장만**(30일 파기·이메일 해시 3년은 2단계 고지). cascade 유실을 막는 핵심이라 먼저 출시.
  - **1b:** `delete-user.ts` 공통 모듈 + `AccountDeletionJob` 원장·lease·cron 재시도·Space 잠금 규약.
  - 5년 만료 파기 cron 은 2031년까지 대상 0건 → 1a 에서 제외, 코드 주석·백로그로 남김.
  - **1b 구현 메모(2026-12-14):** `src/lib/account/delete-user.ts`(`checkUserDeletable`·`createDeletionJob`·`executeUserDeletion`·`processDeletionJobs`), 원장 `AccountDeletionJob`(마이그레이션 `20261214130000_account_deletion_job`, RLS 잠금). 계획과 다른 점: ① 부분 유니크 인덱스는 저장소 선례가 없고 Prisma 스키마로 표현되지 않아 생략 — 동시 실행은 lease claim 으로 막고, 어드민 중복 요청은 두 번째 작업이 `NOT_FOUND`로 BLOCKED. ② 지원자 파일은 DB 경로 원장 대신 `{spaceId}/` 접두사 sweep 만 사용(두 번 조회해 비었고 `HiringFileDeletion` 원장이 비어야 AUTH_DONE). ③ 반복 실패 알림은 `console.error` 로그만(`ponytail:` 주석) — 실제 발생 시 Slack 으로 올림. 사전 판정(잠금 없음)에 막히면 작업을 만들지 않는다. **리뷰 반영:** 단계 순서를 DB_DONE → Auth 삭제(AUTH_DONE) → 파일 sweep(DONE)으로 바꿔 파일 정리가 밀려도 삭제된 사용자가 세션으로 계정을 되살리지 못하게 함. 감사 로그는 DB 삭제 트랜잭션 안. lease 시각을 소유 토큰으로 써 모든 단계 갱신을 조건부로. cron 은 1회 1건(60초 제한). 완료 판정은 원장 행 수 대신 버킷 재조회. 새 모델 추가로 `finance/classify.ts` 의 `(tx ?? prisma)` 가 TS2321(타입 비교 깊이)로 깨져 delegate 단위로 분기.
  - **1a 구현 메모(2026-12-14):** 결제자·카드 기록은 모든 승인 경로가 지나는 `safeCharge` 한 곳에서 승인 요청 직전에 청구 행에 쓴다(`payerEmail`=토스에 보낸 `customerEmail`, `cardSummary`=그 결제에 쓴 기본 결제수단 `BillingMethod.cardSummary`). 어드민 DELETE 는 solo Space 를 id 순으로 `FOR UPDATE` 잠근 뒤 PENDING 결제·유료 구독(면제 제외)·파기 실행 중이면 409, 통과하면 결제 행에 스냅샷을 채우고 Space 삭제. `HiringMigrationRecord` 선삭제·작업 원장은 1b. 마이그레이션 `20261214120000_billing_charge_keep_on_space_delete`.
- **1단계(먼저 출시):** 결제 기록 보존(FK SetNull·결제 시점 이메일/카드 저장) + 어드민 삭제 보강(공통 삭제 판정·실행 함수, Restrict FK 전부 처리, 삭제 작업 원장) + **처리방침 결제 기록 보관 문구(결제자 이메일 5년)** — 보관 방식이 바뀌는 출시와 고지를 같이 낸다(Codex 3차 지적 4). 고객 업무 화면 변화 없음.
- **2단계:** 셀프 탈퇴(신청·유예·복구·승인 삭제) + 체험 판정 보관 + 설정 화면 + 처리방침·약관·FAQ.

## 1단계 설계

### 결제 기록 보관 — 안 A(에디 확정 2026-12-14): `BillingCharge` 를 그 자리에 남긴다
- 마이그레이션: `BillingCharge.spaceId` nullable + `onDelete: SetNull`. 추가 열 `detachedAt DateTime?`, `spaceNameSnapshot String?`, `payerEmail String?`·`cardSummary String?`(결제 시점 저장, 아래), `ownerEmailAtDetach String?`(이전 결제 보완용).
- 삭제 트랜잭션에서 solo Space 의 행에 스냅샷 열을 채운 뒤 Space 삭제 → FK 가 `spaceId` 를 null 로 만든다.
- 장점(Codex 2차 지적 7·8 해소): Toss 웹훅이 `orderId` 로 계속 찾으므로 **삭제 뒤 환불·취소도 같은 행에 반영**되고, 코드를 되돌려도 FK 변경은 DB 에 남아 **롤백 시 결제 기록 유실이 재발하지 않는다**. 복사 단계·멱등 처리 불필요.
- **결제 당시 식별 정보는 결제 시점에 저장(Codex 3차 지적 2):** 신규 열 `payerEmail String?`·`cardSummary String?` 을 `subscription-service.ts` 가 청구 승인(토스 `customerEmail` 을 정하는 곳)·확정 시점에 채운다 — 삭제 시점의 현재 OWNER·카드를 과거 결제에 붙이지 않는다. 출시 이전 결제(값 없음)는 삭제 시 `ownerEmailAtDetach`(삭제 시점 OWNER 이메일, "결제자 아님" 의미로 별도 열)만 남기고 `payerEmail` 은 null 유지 — 분쟁 시 토스 상점관리자 주문번호로 대조. 백필은 하지 않는다(신뢰 가능한 원천 없음).
- **웹훅 경합(Codex 3차 지적 3):** 웹훅은 트랜잭션 안에서 Space 잠금 시도 뒤 청구 행을 **다시 읽고 그 시점의 `spaceId`** 로 분기한다(잠금 대기 중 삭제되면 null → 행 상태만 반영, 구독 갱신 건너뜀). 삭제가 잠금을 먼저 잡고 웹훅이 대기하는 경합 테스트 추가.
- **spaceId null 행 소비처 전수 처리(Codex 3차 지적 1):** `app/api/admin/billing/overview/route.ts`·`src/components/admin/billing-dashboard.tsx`(`c.space.name` → 「삭제된 공간(스냅샷 이름)」), `src/lib/admin/metrics.ts`(`paidCustomerDelta` 는 null 제외 — 삭제된 Space 는 유료 고객 집계에서 빠짐, 매출 합계엔 포함), `billing-charge` cron 등 `prisma.billingCharge` 사용처 전부 grep 후 null 처리·테스트(삭제된 Space 의 최근 청구 포함 fixture). 타입 재생성 뒤 `tsc` 통과가 1차 안전망.
- 웹훅·결제 코드에서 `charge.spaceId` 가 null 인 경우: 웹훅은 Space 잠금·구독 갱신을 건너뛰고 행 상태만 반영(코드 수정 필요, 테스트 추가). 고객 화면 조회는 `spaceId` 조건이라 영향 없음.
- 만료 파기: `spaceId IS NULL AND createdAt < now - 5년` 행을 기존 일일 cron 하나에 붙여 삭제(`vercel.json` 무변경).
- 안 B(에디 원래 결정): 별도 `BillingChargeArchive` 로 복사. 삭제 뒤 환불 반영을 위해 웹훅이 archive 도 찾게 해야 하고, 롤백 시 어드민 삭제를 막는 장치(env 스위치 기본 차단)가 별도로 필요.
- **식별 정보(에디 확정 2026-12-14: 결제자 이메일 원문 5년 보관):** 배경 — 지금 결정(주문번호·금액·일시·카드요약·상품명)만으로는 삭제 뒤 "누구의 결제였는지" 조회할 수 없다. 법정 보관 취지(분쟁·세무 대응)엔 결제자 식별이 필요할 수 있어, 결제자 이메일 원문을 5년 보관(처리방침 명시)할지 정해야 한다. Toss 상점관리자에도 결제 고객 정보가 남는다는 점은 보완 근거.

### 공통 삭제 모듈 `src/lib/account/delete-user.ts`
어드민 DELETE(`app/api/admin/users/[id]/route.ts`)의 로직을 옮기고 라우트는 호출만 한다.
- `checkUserDeletable(userId, tx?)` → `{ ok } | { ok:false, reason, blockingSpaces?, blockingReorderPlans?, blockingMigrationRecords? }`
  - 운영자(OPERATOR) 차단, 유일 OWNER + 멤버 2인 이상 Space 차단, 남는 Space 의 `ReorderPlan.createdBy`(Restrict) 차단 — 기존 검사 그대로.
  - **추가(어드민 삭제에도 적용):** solo Space 에 `PENDING` 결제가 있거나 유료 구독 아이템이 `ACTIVE`·`PAST_DUE`·기간 남은 `CANCEL_AT_PERIOD_END` 이면 차단(결제 결과 확정·구독 정리 후 삭제). solo Space 에 `DeckDataPurge` `RUNNING` 이 있으면 차단.
  - **추가:** 삭제될 solo Space 의 `HiringMigrationRecord`(space Restrict) — 이관 원장은 트랜잭션 안에서 함께 지운다(삭제될 Space 자신의 데이터, `HiringPostingPosition` 과 같은 처리). 차단 사유가 아님.
- 잠금 규약(Codex 2차 지적 1): 결제 웹훅·구독 서비스가 쓰는 `SELECT ... FROM "Space" WHERE id=... FOR UPDATE` 를 solo Space 전부에 **id 오름차순**으로 건다 + `lockSpacePurge`(미구독 파기 advisory 잠금). 멤버 초대 수락의 `SpaceMember` INSERT 는 FK 키 잠금이 Space `FOR UPDATE` 와 충돌해 대기 후 실패하므로 삭제 중 멤버 추가는 생기지 않는다(통합 테스트로 확인).
- `executeUserDeletion(jobId)` — 승인·요청된 작업만 실행:
  1. 작업 claim: `UPDATE AccountDeletionJob SET leaseUntil=now+5분, attempts+1 WHERE id=? AND stage NOT IN (DONE, BLOCKED) AND (leaseUntil IS NULL OR leaseUntil < now)` — 0행이면 다른 실행이 진행 중이라 종료.
  2. (stage=APPROVED) 트랜잭션: User·UserFeedback `FOR UPDATE` → solo Space 잠금(위 규약) → `checkUserDeletable` 재검사 — **실패면 stage=`BLOCKED`(종료 상태, 자동 재시도 없음)** 로 기록하고 끝(2단계 탈퇴면 `withdrawalStatus` 를 `WITHDRAWN` 으로 되돌려 운영자가 복구·재승인 가능) → 결제 기록 스냅샷(안 A) → 피드백 첨부 원장(기존) → 지원자 파일 경로 `recordFileDeletions` → `HiringPostingPosition`·`HiringMigrationRecord` 선삭제 → `space.deleteMany` → `user.delete` → stage=`DB_DONE`. 모두 한 트랜잭션.
  3. (DB_DONE) 피드백 첨부 삭제(기존) + solo Space 마다 `sweepSpaceFiles` → **완료 판정은 버킷 접두사 재조회가 비고, 해당 Space 의 `HiringFileDeletion`·피드백 첨부 원장 행이 남지 않았을 때만** stage=`AUTH_DONE`. 목록 조회 실패·잔여가 있으면 stage 유지(다음 claim 에서 재시도). (Codex 2차 지적 5)
  4. (AUTH_DONE) Supabase `auth.admin.deleteUser`(이미 없으면 성공으로 간주) → stage=`DONE`.
  5. 감사 로그는 DB 커밋 뒤 기록(현행 유지). 라우트 머리 주석 "선기록"은 실제와 달라 고친다.
- 어드민 DELETE 는 작업 생성(stage=APPROVED, actor=운영자)과 즉시 실행을 한 요청에서 하고, 응답은 실행 결과(완료/파일 정리 중/차단)를 그대로 보여준다.

### 삭제 작업 원장 `AccountDeletionJob` (신규, FK 없음 — User 삭제 뒤에도 남음)
- `id`, `userId`(문자열), `authUserId`, `soloSpaceIds String[]`(DB 단계에서 확정), `stage`(`APPROVED`|`DB_DONE`|`AUTH_DONE`|`DONE`|`BLOCKED`), `blockReason`, `attempts`, `leaseUntil`, `lastError`, `actor`, `reason`(`ADMIN_DELETE`|`WITHDRAWAL`), `createdAt`, `updatedAt`.
- 사용자당 진행 중 작업 1개: 부분 유니크 인덱스 `UNIQUE(userId) WHERE stage NOT IN ('DONE','BLOCKED')`(마이그레이션 SQL). (Codex 2차 지적 4)
- 재시도: 기존 `hiring-upload-cleanup` cron(5분)에 「stage 가 `DB_DONE`·`AUTH_DONE` 이거나 lease 만료된 `APPROVED`」를 claim 해 이어 처리(cron 추가 없음). `attempts` 10회 넘으면 Slack 운영 알림 후 계속 시도하되 알림은 하루 1회.

### 미구독 데이터 파기와의 관계
- `runDeckDataPurge`(`src/lib/billing/data-purge.ts`)는 업무 데이터만 지우고 Space·결제는 남기므로 결제 보관 대상 아님. 1단계 변경 없음.
- 2단계에서 수정(Codex 2차 지적 2): 후보 선정과 실행 직전(`lockSpacePurge` 잡은 뒤) 모두 「Space 의 OWNER 중 `withdrawalStatus` 가 있는 사람이 있으면 SKIPPED(사유 `OWNER_WITHDRAWING`)」. 탈퇴 신청 트랜잭션도 solo Space 마다 `lockSpacePurge` 를 잡아 파기 실행과 직렬화 → 신청 직전 승인된 파기라도 신청 뒤엔 실행되지 않음. 복구 후엔 다시 일반 후보가 됨.

## 2단계 설계

### 상태 `User.withdrawalStatus` (`null`|`WITHDRAWN`|`PURGING`) + `withdrawnAt`, `purgeApprovedBy/At`
- 신청: 조건 검사(아래) 통과 → 트랜잭션(solo Space 잠금 + `lockSpacePurge`)으로 `WITHDRAWN`·`withdrawnAt`·`authBanSynced=false` 기록 → Supabase ban(`ban_duration: '87600h'`, 헬퍼 `src/lib/account/ban.ts` 로 뽑아 어드민 ban 라우트도 사용) + `auth.admin.signOut(userId,'global')`(refresh token 폐기) → 성공 시 `authBanSynced=true`. 실패하면 사용자에게 「접수됨, 로그인 차단 처리 중」으로 응답하고 cron 이 `authBanSynced=false` 를 재시도. 앱 차단은 아래 DB 검사로 즉시 성립하므로 ban 지연이 노출로 이어지지 않는다. (Codex 2차 지적 9)
  - 차단 경계(Codex 2차 지적 6) — 구현 전 목록화 후 각 경로 테스트:
    - 서버 공통 인증(`getUser`·`resolveDeckContext` 등)에서 `withdrawalStatus != null` 이면 미인증 처리.
    - 공통 헬퍼를 안 거치는 route(OAuth 승인 등 `supabase.auth.getUser` 직접 호출) 전수 grep → 같은 검사 추가.
    - MCP/에이전트 토큰은 신청 시 전부 폐기.
    - 직접 Supabase 접근: 앱 데이터는 RLS 잠금(Prisma 경유)이라 access token 으로 읽을 수 없음을 확인. Storage 서명 업로드 URL(`reports` 등)은 기발급분 만료까지 남는 잔여 위험 → 만료 시간 확인 후 처리방침·계획에 "최대 N시간" 명시, 삭제 단계 sweep 이 정리.
  - 소유 solo Space: 업무 쓰기 차단(기존 구독 만료 쓰기 가드 재사용), 알림 메일·Slack 발송 대상에서 제외.
- 유예 30일: cs@ 요청 시 운영자가 어드민 사용자 상세에서 「복구」 — **ban 해제를 먼저**(실패 시 아무것도 바꾸지 않고 오류 표시) → `UPDATE ... SET withdrawalStatus=null WHERE withdrawalStatus='WITHDRAWN'`(0행이면 「이미 삭제 진행 중」 + 다시 ban) → `WithdrawnCustomer` 행 삭제.
- 30일 경과: 어드민 「삭제 대기」 목록(신규 탭, 권한 `USERS`) → 운영자 건별 승인 = **한 트랜잭션에서** `WHERE withdrawalStatus='WITHDRAWN' AND withdrawnAt <= now-30d` 조건부 `PURGING` 전이 + `AccountDeletionJob(stage=APPROVED)` 생성 → 커밋 뒤 `executeUserDeletion(jobId)`. 중간에 프로세스가 죽어도 작업이 있으므로 cron 이 이어 처리(Codex 2차 지적 3). 재검사 실패 시 작업 `BLOCKED` + 상태 `WITHDRAWN` 복귀(어드민에 사유 표시). 일일 cron 은 「승인 대기 N건」 Slack 알림만(자동 삭제 없음).

### 보관 `WithdrawnCustomer` (신규, RLS 잠금)
- `emailHash`(HMAC-SHA256, 신규 env `CUSTOMER_HMAC_KEY`, 정규화 trim+소문자), `trialDeckIds String[]`, `withdrawnAt`, `deleteAfter`(= withdrawnAt + 3년). 원문 이메일·이름·사업자번호 저장 안 함.
- 생성 시점: **탈퇴 신청 트랜잭션 안**(삭제 시점이 아님) — 유예 중 공동 Space 의 OWNER 변경 등으로 이력이 바뀌기 전에 고정. 체험 이력은 이 사용자가 OWNER 인 **모든** Space(solo·공동)의 `SpaceDeckAccess.trialEndsAt != null` 업무에서 수집. 복구 시 행 삭제.
- 만료 파기: 결제 행(`spaceId IS NULL`) 5년 만료 파기와 같은 일일 cron.

### 재가입 체험 판정
- `findTrialUsedElsewhere` 에 보관 해시 조회 추가: 이 Space 의 OWNER 이메일 해시가 `WithdrawnCustomer` 에 있고 해당 deckAppId 가 `trialDeckIds` 에 있으면 사용한 것으로 반환. 호출처 3곳(`enable-deck`·`spaces/decks` API·`my-deck` 화면)이 같은 함수를 쓰므로 한 곳 수정.
- 가입은 막지 않음.
- `CUSTOMER_HMAC_KEY` 미설정이면 탈퇴 신청을 500으로 막는다(해시 없이 보관 행을 만들지 않음).

### 탈퇴 가능 조건 (신청 시 + 승인 실행 직전 `checkUserDeletable` 재검사)
1. 소유 Space 어디에도 유료 구독 아이템 `ACTIVE`·`CANCEL_AT_PERIOD_END`(기간 종료 전)·`PAST_DUE` 없음 → 「구독 해지 후 이용 기간이 끝나면 탈퇴할 수 있습니다(종료일 YYYY-MM-DD)」.
2. `checkUserDeletable` 통과(유일 OWNER + 멤버 2인 이상 Space → 소유권 넘기기 안내, ReorderPlan 차단 → 해당 발주 계획 안내, 운영자 불가).
3. 공동 소유(다른 OWNER 있는) Space 는 막지 않음: 삭제 시 멤버십만 사라지고 Space 는 남는다 — 확인 대화창에 구분해 표시.
4. 확인 문구 입력(「탈퇴」) + 사유 선택(선택). `mfaRequired` 계정은 기존 `requireAal2`(`fetchWithMfa`).

### 화면 (UX 변경 → 구현 전 `ui-plan` 시안 합의)
- `/settings/account` 맨 아래 「회원 탈퇴」 구역: 조건 미충족이면 이유와 할 일(구독·멤버 화면 링크), 충족이면 버튼 → 확인 대화창(삭제되는 것: solo Space 와 업무 데이터 / 남는 것: 공동 Space 는 다른 소유자에게 유지 / 보관되는 것: 결제 기록 5년, 이메일 암호화값·체험 이용 업무 3년 / 30일 유예·복구 방법).
- 완료 → 로그아웃 → 안내 페이지 + 접수 메일(복구 방법·삭제 예정일 이후 순차 처리).
- 어드민: 사용자 상세 「탈퇴 신청됨(날짜)·복구」, 「삭제 대기」 목록·승인 버튼.

### 개인정보처리방침·약관·FAQ
- 처리방침 "보유 및 이용 기간": 「회원 탈퇴 시 계정과 업무 데이터는 탈퇴일로부터 30일이 지난 뒤 순차적으로 파기합니다. 다만 체험 중복 이용 방지를 위해 이메일 주소의 암호화값(복원 불가)과 체험 이용 여부를 탈퇴일로부터 3년간 보관한 뒤 파기합니다. 대금 결제 기록(주문번호·금액·일시·카드 요약·이용 업무명·결제자 이메일)은 전자상거래법에 따라 5년간 보관합니다.」
- 약관 탈퇴 조항: 「유료 이용 중이면 이용 기간 종료 후 처리」 추가.
- FAQ 「탈퇴하고 싶어요」 확정.

### 2단계 구현 메모 (2026-12-15)

- 탈퇴를 막는 유료 구독은 **삭제될(혼자 쓰는) 공간**만 본다. 공동 소유 공간은 남으므로 막지 않는다(계획의 "소유한 모든 공간"에서 좁힘).
- 탈퇴 즉시 차단: `User.withdrawalStatus`(getUser·MCP 주체·OAuth 동의 화면) + Supabase ban·`app_metadata.withdrawn`(Proxy). 전 기기 로그아웃은 신청 라우트가 본인 클라이언트로 `signOut({scope:'global'})`. ban 반영 실패는 `authBanSynced=false` → 5분 cron 재시도.
- 자동 고객 메일 제외는 체험 안내·파기 안내 두 곳만(공용 발송 함수는 그대로). 미구독 데이터 파기는 **소유자 전원이 탈퇴 중**인 공간만 `owner_withdrawing` 으로 멈춘다(공동 소유 공간은 그대로 판정).
- 운영 스위치: `ACCOUNT_WITHDRAWAL_ENABLED=1`(기본 꺼짐), `CUSTOMER_HMAC_KEY`(없으면 신청 실패 — 해시 없이 보관하지 않음). 매일 10:00 KST `deck-data-purge` cron 에 「삭제 승인 대기 N건」 알림·3년 지난 해시 파기를 붙였다.
- 알려진 한계(후속): 유예 30일 동안 탈퇴자 공간의 공개 채용 공고·문의 폼은 그대로 열려 있다(접수된 개인정보는 삭제 승인 때 함께 삭제). 복구 시 `ban_duration:'none'` 이라 탈퇴 전부터 걸린 운영자 정지도 함께 풀린다 — 정지 계정은 탈퇴 대상이 되기 어렵지만 복구 전에 확인.

- 코드 리뷰(opus, 2026-12-15) 반영: 체험 중 구독 예약도 탈퇴 차단(유예 중 체험 종료 → 탈퇴자 카드 청구 방지), 탈퇴 중 공동 소유자는 「남는 소유자」로 세지 않음 + 신청 시 소유 공간 전부 잠금(동시 신청), 삭제가 BLOCKED 되면 cron 경로에서도 PURGING→WITHDRAWN 되돌림, 혼자 쓰는 공간의 대기 초대 폐기, ban 반영 예외는 탈퇴를 되돌리지 않음, OAuth 승인 POST 탈퇴 검사, 복구 시 해시 계산을 ban 해제 앞으로, 로그인 화면 banned 안내, `/withdrawn?until` 범위 검사, 처리방침·약관 「운영자 확인 후 순차 삭제」.
- 리뷰 보류(후속): 공동 소유 공간의 파기 안내 메일이 탈퇴 중 소유자에게도 감(LOW), 공동 소유 공간에서 탈퇴자 명의 에이전트 turn 생성 가능성 확인, ban 반영이 실패한 5분 창 안에 재로그인하면 /login 왕복 가능(관리 API 장애 때만), BLOCKED 작업 Slack 알림. `CUSTOMER_HMAC_KEY` 는 교체 금지(교체하면 3년치 해시 무효).

- 후속 반영(2026-12-15): 소유자 전원이 탈퇴 중인 공간은 공개 채용 지원·문의 접수(폼·대화·추가 질문)를 404 로 거절(`isSpaceOwnerWithdrawing`), 파기 안내 수신·발송 완료 판정에서 탈퇴 중 소유자 제외, 매일 알림에 「막힌 삭제 작업(24시간)·재시도 10회 초과」 건수 추가. 남은 것: 공개 공고 페이지 자체는 보임(접수만 막음), 에이전트 turn 확인, 5분 ban 지연 창.
- 후속 반영(2026-12-17): 공개 공고·지원 페이지도 404. 공동 소유 공간에 구성원 행이 남은 탈퇴자가 Slack 으로 에이전트 호출·승인·운영 명령을 할 수 있던 경로를 `resolveSlackMember`(공통 진입점)와 대기 턴 실행 직전 `requesterStillAllowed` 에서 막음. 5분 ban 지연 창은 관리 API 장애 때만 생겨 보류(getUser 의 withdrawalStatus 차단이 먼저 걸림).

## 변경 파일(예상)
- 1단계: `prisma/schema.prisma`(안 A: BillingCharge FK SetNull·스냅샷 열 / AccountDeletionJob) + 마이그레이션(RLS 잠금·부분 유니크 포함), `app/api/billing/toss/webhook/route.ts`(spaceId null 가드), `src/lib/account/delete-user.ts`(신규), `app/api/admin/users/[id]/route.ts`(호출로 축소), `app/api/cron/hiring-upload-cleanup/route.ts`(작업 원장 재시도), 만료 파기를 붙일 기존 일일 cron 1곳, 테스트.
- 2단계: schema(User.withdrawalStatus·withdrawnAt·purgeApprovedBy/At, WithdrawnCustomer), `src/lib/account/withdrawal.ts`·`ban.ts`, `app/api/account/withdrawal/route.ts`, 어드민 복구·삭제 대기 API·화면, `entitlement.ts`, 인증 공통 경로, `/settings/account` UI, 처리방침·약관·FAQ, 테스트.

## 검증
- 1단계: `checkUserDeletable` 단위(운영자·유일 OWNER·ReorderPlan·HiringMigrationRecord 있는 solo Space 통과), `executeUserDeletion` 통합(solo Space 결제 행 `spaceId` null + 스냅샷 열 채움·멱등, Auth 실패 시 stage `AUTH_DONE` 유지→재시도 `DONE`, sweep 호출), 기존 어드민 삭제 테스트 유지. preview 에서 임시 계정(결제 기록·지원자 파일 있는 solo Space) 어드민 삭제 → 결제 행 `spaceId` null·스냅샷·Storage 비움·Auth 삭제 확인.
- 2단계: 조건 판정, 신청(ban·토큰 폐기·보관 행), 복구/승인 경합(조건부 전이 0행), 재가입 체험 차단, preview 에서 탈퇴→로그인 차단→복구→재탈퇴→승인 삭제.

## 롤백
- 1단계(안 A): 코드 revert 해도 `BillingCharge` FK(SetNull)는 DB 에 남아 어드민 삭제 시 결제 기록이 계속 보존됨 → 롤백이 유실을 재발시키지 않음(Codex 2차 지적 8). revert 시 웹훅의 `spaceId` null 처리도 사라지므로, 롤백은 웹훅 null 가드를 남기는 부분 revert 로 한다. FK 를 Cascade 로 되돌리는 down 마이그레이션은 만들지 않는다.
- 1단계(안 B 를 고를 경우): revert 전에 어드민 삭제를 env 스위치로 막는 절차가 필요.
- 2단계: 탈퇴 API 를 스위치(env `ACCOUNT_WITHDRAWAL_ENABLED=1`)로 켠다. 유예 중 계정은 어드민 복구로 되돌림. 승인 삭제는 되돌릴 수 없으므로 운영자 건별 승인만 존재(자동 삭제 없음).

## Codex 적대적 검토 3차 (2026-12-14, high 4) 반영
1. [high] null 청구 행이 어드민 결제 화면·지표를 깨뜨림 → 소비처 전수 null 처리·테스트를 1단계에 포함. 반영.
2. [high] 삭제 시점 스냅샷은 결제 당시 이메일·카드가 아님 → 결제 시점 저장, 이전 결제는 `ownerEmailAtDetach` 별도 열·백필 안 함. 반영.
3. [high] 웹훅 잠금 후 재조회한 spaceId 로 분기 → 반영.
4. [high] 1단계 출시에 처리방침 고지 누락 → 1단계 범위에 포함. 반영.

## Codex 적대적 검토 2차 (2026-12-14, critical 2 · high 7) 반영
1. [critical] 삭제 판정·결제·멤버십 잠금 불일치 → 결제 경로와 같은 Space `FOR UPDATE`(id 순) + `lockSpacePurge`, PENDING 결제·유료 구독·파기 실행 중 차단(어드민 삭제 포함). 반영.
2. [critical] 미구독 파기가 유예를 깨뜨림 → 2단계에서 파기 후보·실행 직전 `OWNER_WITHDRAWING` SKIP, 신청이 같은 잠금. 반영.
3. [high] PURGING 전이와 작업 생성 사이 중단 → 한 트랜잭션, 재검사 실패 시 BLOCKED+WITHDRAWN 복귀. 반영.
4. [high] 차단된 작업 재시도·중복 실행 → BLOCKED 종료 상태, 부분 유니크, lease claim. 반영.
5. [high] sweep 실패를 완료로 오인 → 재조회 비고 원장 소진 시에만 AUTH_DONE. 반영.
6. [high] getUser 외 경로·기발급 토큰/URL → 차단 경계 목록화·테스트, signOut global, 서명 URL 잔여 위험 명시. 반영(목록화는 2단계 구현 첫 작업).
7. [high] 삭제 뒤 환불 미반영·보관 기록 식별 불가 → 안 A(SetNull)로 환불 반영 해소. 식별 정보는 결제자 이메일 원문 5년 보관으로 **에디 확정**.
8. [high] 1단계 롤백이 유실 재발 → 안 A 는 FK 가 DB 에 남아 해소. 안 A **에디 확정**.
9. [high] ban/unban 실패 시 상태 분리 → `authBanSynced` 재시도, 복구는 unban 먼저. 반영.

## Codex 적대적 검토 1차 (2026-12-14, critical 2 · high 4 · medium 1) 반영
1. [critical] BillingCharge cascade → `BillingChargeArchive` 분리 보관, 어드민 삭제 포함(1단계).
2. [critical] 지원자 첨부 파일 잔존 → hiring 파일 원장 `recordFileDeletions` + `sweepSpaceFiles` 버킷 접두사 sweep 재사용.
3. [high] 복구·삭제 경합 → `withdrawalStatus` 조건부 전이(WITHDRAWN→PURGING, 복구는 WITHDRAWN 일 때만) + 실행 직전 재검사.
4. [high] DB 삭제 뒤 Auth 삭제 실패 → `AccountDeletionJob` 선기록·단계별 재시도.
5. [high] 공동 소유 Space → solo 만 삭제, 공동은 멤버십만. 체험 이력은 신청 시점에 모든 OWNER Space 에서 수집. 안내 구분.
6. [high] FK 차단 → `checkUserDeletable` 공통화, 신청·실행 직전 모두 검사. 조사 중 `HiringMigrationRecord.space` Restrict 추가 발견 → 트랜잭션 내 선삭제.
7. [medium] 사업자번호 → 보관 안 함(에디 결정).
