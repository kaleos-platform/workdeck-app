# 준비중 업무 출시 알림 신청자에게 가입 링크 안내 (2026-12-02)

## 목표

준비중 업무(released=false) 출시 알림 신청자가 **아직 가입하지 않았다면** 접수 확인 메일에 다음을 함께 담는다(에디 결정 12-02).

1. 출시 알림 신청 접수 안내
2. 가입 링크 + 「지금 가입하면 운영 중인 업무(현재 모집 관리)를 이용할 수 있다」
3. 「신청하신 업무는 이용할 수 있게 되면 안내드린다」

이미 가입한 사람에게는 가입 링크를 보내지 않는다. 가입 여부 차이는 **메일 본문에만** 두고, 공개 API 응답·완료 화면은 가입 여부와 무관하게 같다.

## 현재 동작과 계정 노출 검토

- `POST /api/public/leads` 는 공개 업무면 서명된 가입 링크 `signupUrl` 을 **응답 JSON 에** 돌려준다(신규·10분 중복·시간당 30건 초과 세 경로 모두).
- 응답은 계정 존재와 무관하다 → **계정 존재 노출은 없다.**
- 다만 폼 제출자 누구나 **임의 주소의 서명 링크**를 받는다. `/signup?lead=` 는 토큰이 맞으면 이메일·비밀번호 가입 폼을 그 주소로 고정해 열어 준다(토큰 없으면 Google만).
  - 저장소 기준 이메일 가입은 메일 인증을 전제(가입 후 `/login?verified=pending`, 인증 메일 템플릿 운영 적용 — memory `project_auth_email_link_prefetch`)라 메일함 없이 가입을 끝낼 수는 없다. 피해는 「남의 주소로 인증 메일 유발」 정도. Supabase 대시보드 설정 자체는 이번에 열어 보지 않았다.
  - 가입 게이트는 원래 이메일 기준(링크 없이도 리드 이메일이면 가입 가능)이라 토큰이 추가 권한을 주지는 않는다.
- 이번 변경에서 미가입자에게만 링크를 만들면, 같은 변수를 응답에 실을 경우 **응답이 계정 존재에 따라 달라진다.** 그래서 응답에서 `signupUrl` 을 아예 뺀다(아래 1).

## 바뀐 동작 표 (에디 추가 결정 12-02 반영)

API 응답은 네 칸 모두 `{ ok: true }`(201), 완료 화면도 업무 공개 여부로만 갈린다(가입 여부 무관).

| | 공개 업무(모집 관리) | 준비중 업무 |
|---|---|---|
| **미가입** | 리드 생성 · 가입 링크 메일(현행) · 운영 알림(Slack 버튼) · 재발송 가능 | 리드 생성 · **가입 링크 + 운영 중 업무 안내 + 출시 시 안내** · 운영 알림(운영 중 업무 있으면 Slack 버튼) · **재발송 가능(신규)** |
| **가입** | **리드 만들지 않음 · 로그인 안내 메일만**(가입 링크 없음) · 운영 알림 없음 · 재발송 대상 아님 | 리드 생성(출시 알림 대상으로 보존) · 출시 시 안내 메일(현행, 링크 없음) · 운영 알림 · 재발송 `alreadyJoined` |

- 운영 중 업무 strict 조회 실패·0개 → 가입 링크를 만들지 않는다. 가입자·공개 분기도 strict 조회 성공 때만 탄다(실패하면 기존처럼 리드 생성 — 기록이 남는 쪽으로 실패).
- 재발송(어드민·Slack): 같은 이메일 User 가 있으면 공개 리드가 있어도 `alreadyJoined`(가입자에게 가입 링크를 보내지 않는다는 정책과 일관). 어드민 목록은 가입자 행에 「이미 가입 · 가입 링크 없음」.

## 에디 추가 결정 반영 설계 (12-02)

### A. 가입자·공개 업무 신청 — 리드 없이 로그인 안내
- 순서: 검증 → 중복 조회 → strict 운영 중 업무 조회 + 가입 여부 조회(**항상**) → 분기.
- 가입자 && strict 성공 && 신청 업무가 운영 중 → 리드 `create` 하지 않음. 시간당 한도(최근 1시간 리드 수 > 30) 검사는 똑같이 하고, 넘으면 메일 생략.
- 메일 `notifyRegisteredApplicant`: 제목 「○○ 도입 신청을 확인했습니다」, 본문 「이 이메일은 이미 워크덱에 가입돼 있어요. 로그인하면 ○○을 바로 이용할 수 있습니다.」 + 버튼 「로그인하기」(`buildAppUrl('/login?redirectTo=%2Fmy-deck')`). 입력값 미포함. 멱등 키는 접수 메일과 **같은** `lead-confirm:{deck}:{email}:{KST날짜}` — 같은 날 가입 전 신청 → 가입 → 재신청이면 본문이 달라 409로 두 번째 메일이 나가지 않는다(하루 1통, Codex 2차 지적 4).
- 리드를 만들지 않아 리드 수 기반 시간당 한도에 안 잡히므로, 이 분기는 추가로 `checkRateLimit('lead-registered:global')`(인스턴스당 분당 5·시간당 20) 전역 한도를 건다. 넘으면 메일 생략(Codex 2차 지적 2).
- 운영 알림(Slack·hello@): **보내지 않는다.** 근거: 리드가 없어 어드민에서 할 일이 없고, 로그인 안내는 자동으로 나간다. 유입 집계는 GA4 `generate_lead`(클라이언트)로 그대로 남는다. 서버 로그에 개인정보 없이 `[leads] 기존 가입자 공개 업무 신청 — 로그인 안내` 한 줄만.
- 가입 링크 발급 없음.

### B. 응답 시간으로 가입 여부가 드러나지 않게
- 메일·Slack·운영 메일 발송을 모두 `after()`(next/server)로 응답 뒤에 실행한다(이미 `app/api/inquiry-public/.../submissions`·`app/api/slack/*` 에서 쓰는 패턴). 응답 뒤 작업은 **읽기(Slack 설치 조회)와 외부 발송뿐**이고 DB 쓰기가 없어, 응답 뒤 Prisma 쓰기로 락이 남던 504 사고 유형과 다르다.
- 응답 전 작업 차이는 리드 `insert` 1건(가입자·공개만 생략)과 한도 count 뿐. 중복 조회·strict 조회·가입 여부 조회는 모든 경로에서 수행. 남는 차이는 수 ms DB 쓰기 1건으로, 네트워크 편차보다 작다 — 잔여 위험으로 기록.
- 이로써 Codex 1차 지적 4(응답 시간)는 「보류」에서 「반영」으로 바뀐다.

### C. 가입자·준비중 업무 — 출시 알림 대상 보존
- 리드를 만든다(현행). `markLeadsConverted` 는 **가입 시점**(`ensureSignupUser`)에만 돌기 때문에, 가입 후 생긴 리드는 NEW 로 남는다. 가입 전 리드는 CONVERTED 가 된다.
- 출시 알림 대상 추출 기준(구현 안 함): `MarketingLead where deck = X and status != DROPPED and createdAt < 출시 시각`, 이메일 소문자 중복 제거. CONVERTED 를 빼면 가입 전 신청자가 빠지므로 반드시 포함. 출시 시각 = 어드민 공개 전환 감사 로그(`billing.product.update`, `released: true`) 시각 — 공개 후 들어온 일반 도입 신청과 구분한다(Codex 2차 지적 5).

### D. 가입 고객 공지 수신 동의 (확인만)
- `User` 모델에 공지·마케팅 수신 동의 칸이 **없다**(schema 의 `consentAt` 은 `MarketingLead`·문의 제출 모델의 개인정보 수집 동의). 별도 기능으로 남긴다.

## 설계

### 1. 공개 API 응답 고정 (`app/api/public/leads/route.ts`)
- 세 반환 경로 모두 `{ ok: true }` (201). 허니팟은 기존처럼 `{ ok: true }`(200).
- 메일용 링크는 응답과 다른 변수로만 다룬다.
- 가입 여부 조회(`prisma.user.findFirst`, 이메일 대소문자 무시)는 **모든 경로에서** 업무 공개 여부와 무관하게 수행한다(추가 결정 B).

### 2. 운영 중 업무 목록 (`src/lib/billing/deck-release.ts`)
- 새 함수 `listReleasedDeckIdsStrict()` — `billingDeckProduct.findMany({ isActive: true, released: true })` 직접 조회, **실패 시 throw**(시드 폴백 금지).
- `sendLeadInvite`·`app/admin/leads/page.tsx` 의 같은 직접 조회도 이 함수로 바꾼다.
- 표시 이름은 `DECK_META[id].name`(서버 값). `DECK_META` 에 없는 id 는 뺀다.
- 리드 API: strict 조회를 한 번 한다. 성공하면 그 결과로 `released` 와 운영 중 업무 목록을 정한다. 실패하면 **가입 링크를 만들지 않고**, 문구용 `released` 만 기존 `getReleasedDeckIds`(시드 폴백)로 정한다 — 시드 폴백이 링크 발급에 영향을 주지 않는다(Codex 지적 1).
- 가입 화면(`signup/page.tsx`)의 `getReleasedDeckIds` 폴백은 가입 후 이동(구독 모달 열기)에만 쓰이고 구독은 서버(`findClosedDecks`)가 다시 막으므로 이번엔 두지 않는다.

### 3. 접수 확인 메일 (`src/lib/marketing/lead-notify.ts` `notifyApplicant`)
- 옵션 추가: `runningDecks?: string[]`(업무 이름), `signupUrl`.
- 준비중 + `signupUrl` + `runningDecks.length > 0` → 본문:
  - 제목 그대로 「○○ 출시 알림 신청이 접수됐습니다」
  - 「신청하신 ○○은(는) 이용할 수 있게 되면 이 메일 주소로 알려드립니다.」
  - 「지금 가입하시면 운영 중인 업무(모집 관리)를 바로 이용할 수 있어요. 신청한 이메일로 가입해 주세요.」 + 버튼 「가입하기」
- 그 외 준비중 → 기존 본문.
- 공개 업무 본문은 바꾸지 않는다.
- 입력값(이름·회사명 등) 미포함, 멱등 키 `lead-confirm:{deck}:{email}:{KST날짜}` 유지.
  - 같은 날 가입 후 재신청(10분 뒤)하면 본문이 달라 Resend 409 → `allSettled` 로 로그만 남음. 하루 1통 정책상 허용.
- 링크 대상: **같은 이메일의 첫 활성 리드**(`findSignupLead(email)`, 방금 만든 리드 포함). 하루 안에 다시 신청해도 링크가 같아 멱등 키 본문 충돌이 줄어든다(Codex 지적 2). 공개 업무 경로는 기존대로 이번 리드 id. 가입 화면이 준비중 리드는 `/my-deck` 로 보내고, `/my-deck` 은 공개 업무(추가 가능)와 준비중 배지를 이미 보여 준다 → **가입 화면·이동 경로 변경 없음, ui-plan 불필요.**

### 4. 완료 화면 (`lead-form.tsx`, `deck-landing.tsx`)
- `hasSignupLink` 상태 제거. 응답 내용과 무관하게 `doneMessage` 유무로만 문구를 고른다.
- 공개(doneMessage 없음): 「신청이 접수됐어요. 입력하신 이메일로 안내 메일을 보내드려요. 메일함(스팸함 포함)을 확인해 주세요.」 — 가입 링크를 단정하지 않는다.
- 준비중 `RELEASE_NOTIFY_FORM.doneMessage`: 「출시 알림 신청이 접수됐어요. 출시되면 이메일로 알려드릴게요. 접수 안내 메일도 확인해 주세요(스팸함 포함).」 — 기한·발송 단정 없음.

### 5. 재발송 (`lead-invite-send.ts`, 어드민·Slack)
- 결정: **준비중 업무 리드 중 미가입자에게 재발송 허용**(메일 정책과 일관).
- 링크 대상 리드 = 같은 주소의 첫 활성 공개 업무 리드, 없으면 첫 활성 리드.
- 운영 중 업무가 0개(strict 조회 결과) → `notReleased`. 조회 실패 → 예외(발송 안 함).
- 같은 이메일 User 가 있으면 → 새 결과 `alreadyJoined`(발송 안 함, 공개 리드 유무 무관 — 추가 결정 반영).
- 메일 본문: 공개 업무 리드가 없을 때만 「신청하신 업무는 준비중이에요. 지금 가입하면 운영 중인 업무(모집 관리)를 바로 이용할 수 있어요.」 한 줄을 추가(`renderLeadInviteEmail(message, url, { runningDecks })`). 어드민 미리보기도 같은 함수에 같은 값을 넘긴다.
- 결과 매핑 추가: `send-invite/route.ts`(409 「이미 가입한 이메일이라 가입 링크를 보내지 않습니다」), `lead-slack-invite.ts` `MESSAGES.alreadyJoined`.
- 어드민 화면(`app/admin/leads/page.tsx`·`leads-table.tsx`): `released` 필드 → 링크 대상이 준비중 리드인지 표시용(`unreleasedOnly`), 가입자(공개 리드 없음)는 「이미 가입」 표시·버튼 숨김.
- Slack 알림 버튼(`notifySlack`): 준비중 신청이어도 `미가입 && 운영 중 업무 ≥1` 이면 버튼을 단다(힌트일 뿐, 실제 판정은 `sendLeadInvite`). Slack 본문 텍스트는 운영자 전용 채널이므로 가입 여부를 노출해도 무방하나 이번엔 바꾸지 않는다.

### 6. 출시 알림 대상 보존 (계획만, 구현 안 함)
- 업무 X 출시 알림 대상 = `MarketingLead where deck = X and status != DROPPED` 의 이메일(소문자) 중복 제거. **CONVERTED 포함**(가입하면 같은 이메일 리드가 모두 CONVERTED 로 바뀌기 때문). 발송 기능은 출시할 때 만든다.

## 변경 파일

- `app/api/public/leads/route.ts` (+ `__tests__/route.test.ts`)
- `src/lib/billing/deck-release.ts`
- `src/lib/marketing/lead-notify.ts` (+ `__tests__/lead-notify.test.ts`)
- `src/lib/marketing/lead-invite-send.ts` (+ test), `lead-invite-content.ts`, `lead-slack-invite.ts` (+ test)
- `app/api/admin/leads/[id]/send-invite/route.ts`, `app/admin/leads/page.tsx`, `src/components/admin/leads-table.tsx`
- `src/components/marketing/landing/lead-form.tsx` (+ test), `deck-landing.tsx`

## 단계

1. `listReleasedDeckIdsStrict` 추가, 기존 직접 조회 2곳 교체.
2. `notifyApplicant` 준비중 미가입 본문 + 4가지 경우 테스트(스냅샷/문자열 단언).
3. 리드 API: 응답 고정, 가입 여부·운영 중 업무 조회, 메일 링크 분리. 테스트: 가입/미가입 × 공개/준비중 응답 JSON 완전 동일 단언.
4. 완료 화면 문구.
5. 재발송: `sendLeadInvite` 분기·`alreadyJoined`·본문 변형·매핑·어드민 표시·Slack 버튼. 테스트 추가.

## 검증

- `npm run lint`, `npx tsc --noEmit`, 관련 jest(`lead-*`, `route.test`, `lead-form.test`, `leads` 관련), `npm run build`.
- 메일 본문 4가지 경우를 HTML로 렌더해 `/tmp/lead-mail-preview/*.html` 로 저장하고 확인.
- 실제 메일 발송, 운영 리드 생성·재발송은 하지 않는다.
- 배포 후 운영 `/finance`(준비중 랜딩)·`/recruiting` 화면 로드 확인(폼 제출 없음).

## 위험·롤백

- 메일만 바뀌고 스키마 변경 없음. 롤백 = 커밋 revert 후 재배포.
- 응답에서 `signupUrl` 제거: 이를 읽는 곳은 `lead-form.tsx` 뿐(grep 확인). 외부 소비자 없음.
- 운영 중 업무 조회가 실패하면 링크 없이 기존 메일 — 안전 쪽 실패.

## Codex 리뷰 반영 (1차 지적 4건 — 반영 3, 보류 1)

1. [high] 시드 폴백으로 링크 발급 → **반영**: 링크는 strict 조회 성공 때만.
2. [high] 새 리드 id 링크 → 멱등 키 충돌 → **반영**: 준비중 경로 링크 대상을 같은 이메일 첫 활성 리드로 고정. 같은 날 가입 상태가 바뀐 재신청만 409(허용).
3. [high] 시간당 30건 전역 한도 시 메일 생략 → **보류**: 에디가 유지로 결정한 기존 정책(memory `project_lead_applicant_confirm_email`). 완료 화면은 발송을 단정하지 않고 「늦어지면 hello@ 문의」를 유지, 복구는 어드민 재발송(이번에 준비중 미가입자도 허용).
4. [medium] 응답 시간으로 가입 여부 추정 → **반영(추가 결정 B)**: 발송을 모두 `after()` 로 옮기고 조회는 모든 경로에서 수행. 남는 차이는 리드 insert 1건(가입자·공개만 생략) — 잔여 위험.

## Codex 2차 리뷰 반영 (지적 5건 — 반영 3, 보류 2)

1. [high] 리드 insert·중복 경로 유무로 응답 시간·오류가 갈림 → **보류(잔여 위험)**: 차이는 DB 쓰기 1건(수 ms). 측정 반복은 IP당 분당 5·시간당 20 한도로 막히고, 발송은 모두 `after()` 로 빠져 네트워크 편차가 응답에 섞이지 않는다. 리드 insert 실패는 DB 장애 때뿐이고 그때는 가입 여부 조회도 실패해 두 경우 모두 500이다. 가입자 분기에 가짜 쓰기를 넣는 것은 복잡도 대비 이득이 작다.
2. [high] 가입자 분기가 시간당 한도에 안 잡힘 → **반영**: 전역 `checkRateLimit('lead-registered:global')`.
3. [high] 가입자 분기 메일 실패 시 복구 기록 없음 → **보류**: 받는 사람은 이미 계정이 있어 메일 없이도 로그인하면 된다. 완료 화면에 「안내 메일이 늦어지면 hello@ 문의」가 있다. 실패는 개인정보 없이 로그(업무·실패 사유)로 남긴다.
4. [medium] 멱등 키 분리로 하루 2통 → **반영**: `lead-confirm` 키 공유.
5. [medium] 출시 알림 추출이 공개 후 도입 신청과 안 갈림 → **반영**: 출시 시각(공개 전환 감사 로그) 경계 추가.

## 남은 일 (이번 범위 밖)

- 출시 안내 메일 발송 기능(C의 기준으로 추출).
- 가입 고객 공지 수신 동의(D).
