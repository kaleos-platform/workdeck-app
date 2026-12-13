# 토스 정기결제 승인에 customerEmail 전달 (결제 결과 메일)

## 목표
카드 정기결제(빌링) 승인 시 토스가 고객에게 결제 결과(영수증) 메일을 보내도록 `customerEmail` 을 넘긴다.
현재 `providers/toss.ts` `charge()` 는 `customerEmail` 을 받으면 전달하지만, `subscription-service.ts` 의
승인 호출 4곳(최초 구독·업무 추가 일할·정기 갱신 runDueCharges·체험 종료 후 일할) 모두 넘기지 않는다.
FAQ "영수증은 어디서 받나요" 답을 "결제 후 토스가 이메일로 보냄"으로 확정하기 위함.

## 변경
- `src/lib/billing/subscription-service.ts`
  - `export async function billingCustomerEmail(customerKey: string): Promise<string | undefined>` 추가:
    `spaceSubscription.findUnique({ where: { customerKey } })` → 해당 spaceId 의 OWNER SpaceMember(가장 오래된) → `user.email`.
    조회 예외·없음 → `undefined` (예외를 던지지 않는다).
  - `safeCharge()` 에서 `params.customerEmail` 이 없으면 위 함수로 채운 뒤 `provider.charge` 호출.
    조회는 try 바깥에서 실패해도 결제를 막지 않게 자체 catch. 4개 호출부는 수정하지 않는다(모두 safeCharge/settleCharge 경유).
- 테스트: `src/lib/billing/__tests__/billing-customer-email.test.ts` — OWNER 이메일 반환 / 구독 없음 → undefined / prisma 예외 → undefined.

## 고려
- 이메일 대상: Space OWNER 계정 이메일(=결제수단 등록자와 대개 동일). 별도 청구 이메일 필드 없음 — 추가하지 않음(YAGNI).
- 이메일은 토스에 전달되는 개인정보: 결제 대행사 위탁 범위(개인정보처리방침 결제 위탁 항목)에 포함. 이미 customerKey·카드 정보가 토스에 있음.
- 재시도(runDueCharges 재시도·lookupOrder)는 orderId 조회만 하므로 영향 없음. 결제 성공 여부 판단 로직 불변.
- 토스 테스트 키 환경에서는 메일이 발송되지 않을 수 있음(운영 키에서만 확인 가능).
- 추가 DB 조회 2회/결제 — 결제 빈도(월 1회/Space) 대비 무시 가능.

## 검증
- 신규 단위 테스트 + 기존 billing 테스트(`npx jest src/lib/billing app/api/billing`) 통과, tsc·eslint.
- 운영 배포 후 다음 실제 결제(정기 갱신 또는 신규 구독)에서 토스 상점관리자 결제 상세의 고객 이메일 필드 확인(Aside, 에디).

## 롤백
커밋 revert 한 번. 데이터·스키마 변경 없음.

## Codex 적대적 검토 반영 (2026-12-14, needs-attention 4건)
1. [high] 토스 customerEmail 최대 100자 → 반영: 형식(`z.string().email()`)·길이 ≤100 아니면 넣지 않음. 테스트 추가.
2. [high] 승인 직전 DB 조회 지연 → 반영: 조회를 2초 타임아웃(Promise.race)으로 감싸고, 초과·예외 시 이메일 없이 즉시 승인 진행.
   PENDING 생성 전으로 옮기는 안은 호출부 4곳을 고쳐야 해 보류 — 인덱스 단건 조회 2회 + 2초 상한이면 75초 승인·90초 라우트 제한에 영향 없음.
3. [medium] 누락 관찰·대체 경로 → 반영: 이메일 미첨부 시 `console.warn('[billing] customerEmail 생략', { reason })`(개인정보 없음).
   대체 영수증 경로 = 앱 설정 → 결제 내역(이미 있음) + 토스 영수증. FAQ 는 운영에서 실제 수신 확인 후 확정.
4. [medium] 수신자 선택 → 반영: 결제수단 등록·삭제 API 가 OWNER 전용(`app/api/billing/setup`·`methods` assertRole OWNER)이라 OWNER 가 결제 담당.
   OWNER 가 정확히 1명일 때만 첨부, 여러 명이면 임의 선택하지 않고 생략(warn).
