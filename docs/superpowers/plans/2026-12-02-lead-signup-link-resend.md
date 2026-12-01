# 도입 신청 「안내 메일 보내기」 → 「가입 링크 재발송」

작성 2026-12-02 · 브랜치 `feat/lead-signup-link-resend`(origin/develop `04e30cf2` 기준)

## 목표

공개 업무 도입 신청은 접수 즉시 서명된 가입 링크(`/signup?lead=…`)를 접수 확인 메일로 보낸다. 관리자 쪽 「안내 메일 보내기」는 담당자가 처음 연락하는 흐름을 전제로 남아 있다. 에디 결정(12-02)대로 이 기능을 **「가입 링크 재발송」**으로 바꾼다.

- 용도: 신청자가 링크를 못 받았거나 다시 요청했을 때 같은 링크를 다시 보낸다.
- 재발송은 신청 상태(NEW·CONTACTED 등)를 바꾸지 않는다. 발송 이력(`invitedAt`·`invitedBy`·감사 로그)만 남긴다.
- 준비중 업무 신청(접수 메일에 가입 링크 없음)은 재발송 대상이 아니다.

## 현재 동작(코드 확인)

| 위치                                                      | 지금                                                                                                                                                                                                                                                                                        |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/lib/marketing/lead-invite-send.ts` `sendLeadInvite`  | DROPPED 거부 → 같은 주소의 첫 활성 리드로 링크 생성 → 같은 KST 날짜 `invitedAt`이면 alreadySent → Resend(멱등 키 `lead-invite:<sha256(email)>:<날짜>`) → 트랜잭션: 조건부 claim + **`markLeadsContacted`(NEW→CONTACTED)** + 같은 주소 행 `invitedAt` + 감사 로그 `marketingLead.sendInvite` |
| `app/api/admin/leads/[id]/send-invite/route.ts`           | `requireAdminPermission('LEADS')`, 결과 kind → 응답. 문구 「안내 메일」                                                                                                                                                                                                                     |
| `src/components/admin/leads-table.tsx` `LeadInviteDialog` | 버튼·제목·제출 「안내 메일 보내기」, 운영자 메시지(선택 300자), iframe 미리보기, 열 머리 「안내 메일」. `DROPPED` 또는 `signupUrl` 없음이면 비활성                                                                                                                                          |
| `app/admin/leads/page.tsx`                                | 활성 리드가 있으면 업무 공개 여부와 무관하게 `signupUrl`을 만든다 → **준비중 업무 신청에도 버튼이 켜진다**                                                                                                                                                                                  |
| `src/lib/marketing/lead-notify.ts` `postWithInviteButton` | 운영 + `LEAD_SLACK_CHANNEL_ID`이면 봇 메시지에 「안내 메일 보내기」 버튼(action_id `lead_invite_send`). **업무 공개 여부와 무관하게 버튼을 단다**                                                                                                                                           |
| `src/lib/marketing/lead-slack-invite.ts`                  | 버튼 처리. 성공 시 「✅ 안내 메일 보냄」, 오류 문구 「안내 메일」                                                                                                                                                                                                                           |
| `src/lib/marketing/lead-invite-content.ts`                | 제목 「워크덱 이용을 안내드립니다」, 소개 「도입 문의를 남겨 주셔서 감사합니다…」, 헤더 라벨 「가입 안내」                                                                                                                                                                                  |

상태·집계 소비처 확인:

- `CONTACTED`를 자동으로 쓰는 곳은 `markLeadsContacted`(위 발송 경로) 하나뿐이다.
- `markLeadsConverted`(가입 시)는 NEW·CONTACTED → CONVERTED. 변화 없음.
- `platform-funnel-report`(cron)는 GA4만 조회하고 `MarketingLead`를 읽지 않는다. 어드민 대시보드(`app/admin/page.tsx`)도 리드를 읽지 않는다. 리드 상태를 읽는 곳은 `/admin/leads` 목록·필터뿐이다 → 상태 전환을 없애도 집계가 깨지지 않는다.

## 결정

1. **상태 전환 제거.** `sendLeadInvite`에서 `markLeadsContacted` 호출을 지우고, 사용처가 없어지는 `markLeadsContacted` 함수도 지운다. 「연락함(CONTACTED)」은 이제 운영자가 목록의 상태 선택(PATCH `/api/admin/leads/[id]`, 감사 로그 `marketingLead.update`)으로만 바꾼다. 기존 CONTACTED 행은 그대로 둔다(마이그레이션 없음). enum·필터·라벨 유지.
2. **준비중 업무 차단 — 이메일 단위(서버+화면).**
   - 기준: 재발송은 **이메일 단위**다. 링크는 「같은 주소의 DROPPED 아닌 리드 중 지금 공개 업무(`billingDeckProduct` `isActive && released`)인 첫 리드(createdAt·id 오름차순)」로 서명한다. 같은 주소에서 어느 행을 눌러도 같은 링크·같은 본문이 나가 Resend 멱등 키(주소+날짜) 충돌이 없다. 그런 리드가 없으면 `notReleased`.
     - 준비중 첫 리드 + 공개 후속 리드 → 공개 리드 링크(준비중 리드를 가리키지 않음). 준비중 행을 눌러도 같은 주소의 공개 리드 링크가 나간다(가입 게이트가 원래 이메일 단위라 결과가 같다).
     - 첫 리드 DROPPED + 공개 후속 리드 → 후속 리드 링크. 클릭한 행이 DROPPED이면 기존대로 `dropped`.
   - 공개 판정은 **fallback 없는 직접 조회**를 쓴다. `getReleasedDeckIds()`는 DB 실패 시 시드 기본 목록을 돌려주므로 발송 승인에 쓰지 않는다. 조회가 실패하면 예외가 그대로 올라가 발송되지 않는다(API 500, Slack 「처리 중 오류」). 테스트: 조회 reject 시 `sendEmail` 미호출.
   - API: `notReleased` → 409 「공개 업무 신청이 없어 가입 링크를 보낼 수 없습니다(준비중 업무 신청)」.
   - 어드민 목록: 페이지가 같은 직접 조회로 공개 업무 id를 읽고(실패 시 페이지 오류 — 준비중으로 단정하지 않음), 이메일별 첫 활성 공개 리드로 `signupUrl`을 만든다. 없으면 버튼 대신 「준비중 업무 · 가입 링크 없음」 회색 문구(DROPPED 행은 지금처럼 비활성 버튼).
   - Slack: `notifySlack(lead, { released })`로 받아 준비중 업무 신청 알림에는 버튼을 달지 않는다. 이 `released`는 공개 접수 라우트가 이미 쓰는 값(fallback 있음)이지만 버튼 노출만 정하고, 실제 발송은 서버 가드가 다시 판정한다. 이미 나간 메시지의 버튼도 같은 가드 → ephemeral 「준비중 업무 신청이라 가입 링크를 보낼 수 없습니다.」
   - 접수 때 준비중이었다가 나중에 공개된 업무 신청은 버튼이 켜진다. 그때는 접수 메일에 링크가 없었으므로 이 발송이 첫 링크가 된다 → 메일·대화상자 문구를 「다시」를 단정하지 않는 중립 문구로 쓴다(4번). 12-01 서명 키 오류 기간·#1623 이전 신청자도 같은 이유로 링크를 못 받았을 수 있다.
3. **이름·문구 일관화(「가입 링크 재발송」).**
   - 어드민: 버튼·대화상자 제목·제출 「가입 링크 재발송」, 설명 「{email} · 이 주소로 가입 링크를 메일로 보냅니다. 같은 주소로 하루 한 번만 보내고, 신청 상태는 바뀌지 않습니다.」, 토스트 「가입 링크를 재발송했습니다」/「오늘 이미 재발송했습니다」, 미리보기 제목 「재발송 메일 미리보기」, 열 머리 「가입 링크」, 이력 「마지막 발송」 유지(기존 `invitedAt`은 첫 안내 메일 기록이라 이름을 바꾸지 않는다).
   - API 오류 문구의 「안내 메일」 → 「가입 링크 재발송」/「재발송 메일」.
   - Slack: 버튼 「가입 링크 재발송」, confirm 제목 동일, 본문 「이 신청자에게 가입 링크를 다시 보낼까요? 신청 상태는 바뀌지 않습니다.」, 확인 「재발송」. 성공 상태 줄 「✅ 가입 링크 재발송 · @사용자 · MM/DD HH:mm」. 오류 문구도 「재발송」으로. `authorizeOpsOperator` verb 「가입 링크 재발송」.
   - **바꾸지 않는 것(호환):** API 경로 `send-invite`, Slack `action_id` `lead_invite_send`(이미 나간 메시지 버튼이 계속 동작해야 함), DB 컬럼 `invitedAt`·`invitedBy`, 감사 action `marketingLead.sendInvite`(기존 기록과 같은 이름으로 조회되도록. 메타에 `{ kind: 'resend' }`를 덧붙이지 않는다 — 소비처 없음).
4. **재발송 메일 본문(`lead-invite-content.ts`).** 지금 본문은 「처음 이용 안내」 어조다. 받는 사람이 접수 메일에서 링크를 받았는지 보장할 수 없으므로(준비중→공개 전환, 12-01 키 오류 기간, #1623 이전 신청) 「다시」를 단정하지 않는 중립 문구로 바꾼다. 링크는 접수 메일과 다른 리드 id·`redirectTo=/my-deck`일 수 있지만 둘 다 유효하다.
   - 제목 「워크덱 가입 링크를 보내드립니다」, 헤더 라벨 「가입 링크」.
   - 소개 「도입 신청에 남긴 이메일로 워크덱에 가입할 수 있는 링크입니다. 아래 버튼으로 가입하고 필요한 업무를 시작해 보세요.」
   - 안내 「도입 신청에 남긴 이 이메일로 가입해 주세요. 링크를 이미 받으셨다면 어느 쪽으로 가입해도 됩니다.」, 버튼 「가입하기」, 꼬리말 유지.
   - 운영자 메시지(선택)는 유지(이스케이프·300자 그대로). Slack 버튼은 빈 메시지.
   - 접수 확인 메일(`lead-notify.ts` `notifyApplicant`) 문구는 이번 범위가 아니므로 손대지 않는다.
   - 같은 날 문구 변경 배포 직후 이전 본문으로 이미 보낸 주소에 다시 보내면 Resend 409(conflict)가 날 수 있다 — 기존 `conflict` 처리로 충분(하루 1통 규칙과 같은 결과).
5. **유지되는 가드.** `requireAdminPermission('LEADS')`, Slack `authorizeOpsOperator`(채널·OPS team·OPERATOR+LEADS·TOTP), DROPPED 거부, 같은 KST 날짜 `invitedAt` 확인 + 조건부 claim + Resend 멱등 키, 메일 주소 로그 금지. 스키마 변경 없음.

## 변경 파일

- `src/lib/marketing/lead-invite-send.ts` — 상태 전환 제거, `notReleased` 판정, 주석
- `src/lib/marketing/lead-signup.ts` — `markLeadsContacted` 삭제
- `src/lib/marketing/lead-invite-content.ts` — 재발송 본문
- `app/api/admin/leads/[id]/send-invite/route.ts` — 문구·`notReleased`
- `app/admin/leads/page.tsx` — 공개 업무 판정, `released` 전달, 준비중 행 `signupUrl` 없음
- `src/components/admin/leads-table.tsx` — 이름·설명·준비중 표시
- `src/lib/marketing/lead-notify.ts` — 버튼 문구·confirm, 준비중이면 버튼 없음
- `app/api/public/leads/route.ts` — `notifySlack(notify, { released })`
- `src/lib/marketing/lead-slack-invite.ts` — 문구·`notReleased`
- 테스트: `src/lib/marketing/__tests__/lead-invite-send.test.ts`, `lead-signup.test.ts`, `lead-notify.test.ts`, `lead-slack-invite.test.ts`, `app/api/admin/leads/[id]/send-invite/__tests__/route.test.ts`, `src/components/admin/__tests__/leads-table.test.tsx`, `app/api/slack/interactive/__tests__/route-lead-invite.test.ts`(문구만 해당 시)

## 단계

1. 서버: `lead-invite-send.ts`·`lead-signup.ts`·route·`lead-slack-invite.ts` 수정 + 테스트(상태 미변경 단언, `notReleased`, 공개 업무 조회 실패 시 닫힘).
2. 메일 본문 수정 + 미리보기 테스트.
3. Slack 알림 버튼(`lead-notify.ts`, public route) + 테스트(준비중이면 버튼 없음).
4. 어드민 페이지·표 수정 + 테스트(준비중 행 버튼 없음, 문구).
5. lint·tsc·관련 jest·build.
6. 로컬 dev(비-3000 포트)에서 `/admin/leads` 목록·대화상자 캡처(Codex 조작, 판정은 직접). 실제 발송 없음.

## Codex 계획 리뷰 반영 (adversarial-review, needs-attention 4건)

- [high] 공개 조회 fallback → 반영: 발송·목록은 fallback 없는 직접 조회, 실패 시 발송 안 함 테스트.
- [high] 클릭한 리드 vs canonical 링크 리드 → 반영: 이메일 단위 「첫 활성 공개 리드」로 링크·가드 기준 통일, 교차 업무·DROPPED 첫 리드 테스트.
- [medium] 현재 공개 상태로 과거 발송을 추정 → 반영: 「다시」를 단정하지 않는 중립 메일·대화상자 문구, 나중에 공개된 업무 신청은 첫 링크 발송으로 허용(정책 명시). 접수 당시 링크 포함 이력 기록은 보류 — 운영자는 이력이 아니라 「지금 링크를 보낼지」만 판단하면 되고, 스키마 추가 대비 효용이 없다.
- [medium] revert 시 준비중 차단도 사라짐 → 반영: 롤백 절에 명시.

## 코드 리뷰(opus) 반영 — blocking·major 0, minor 5

- 같은 날 확인을 링크 대상 리드가 아니라 주소의 활성 리드 전체 기준으로(반영 + 테스트).
- 알림 버튼 표시 기준(신청 업무·fallback)과 서버 가드(주소 단위·직접 조회) 차이 → 「버튼은 힌트, 판정은 서버」 주석(반영).
- 공개 조회 실패 시 목록 페이지 오류 → 의도(준비중으로 단정하지 않음), 유지.
- 페이지 공개 판정 단위 테스트 → 보류(서버 가드 테스트로 같은 규칙 검증, 화면은 캡처로 확인).
- 준비중 업무 신청자도 같은 이메일로 `/signup` 직접 가입 가능 → 범위 밖(가입 게이트는 이메일 단위 기록 목적). 남은 일로 보고.

## 검증

- `npm run lint`, `npx tsc --noEmit`, `npx jest src/lib/marketing app/api/admin/leads src/components/admin/__tests__/leads-table.test.tsx app/api/slack/interactive app/api/public/leads src/lib/admin/__tests__/admin-guard-coverage.test.ts`, `npm run build`.
- 테스트 사례: 상태 미변경(NEW 그대로·CONTACTED 미호출), 준비중만 있는 주소 `notReleased`, 준비중 첫 리드+공개 후속 리드 → 공개 리드 링크, DROPPED 첫 리드+공개 후속, 공개 조회 reject → 미발송, 같은 날 alreadySent 유지, Slack 준비중 알림 버튼 없음·기존 버튼 `notReleased` ephemeral, 어드민 준비중 행 문구.
- 캡처: `/tmp/lead-resend-qa/` — 목록(공개·준비중 행), 대화상자(미리보기 포함). 로컬 dev DB 리드만 사용. 「재발송」 제출은 누르지 않는다(메일 키가 로컬에 없으면 mailDisabled라도 실제 발송 경로는 타지 않게).
- 운영: 실제 메일·Slack 발송, 운영 리드 재발송 없음. 배포 커밋과 운영 `/admin/leads` 문구로만 확인.

## 위험·롤백

- 위험: 이미 나간 Slack 메시지 버튼은 옛 문구로 남는다(누르면 새 동작). 문구 차이만 있고 동작은 맞다.
- 위험: 운영자가 「연락함」을 자동으로 기대하던 습관 — 목록 상태 선택으로 바꾸면 된다(보고에 명시).
- 롤백: 스키마·데이터 변경이 없으므로 main 커밋 revert + 재배포로 충분. revert하면 (1) 발송 시 NEW→CONTACTED 전환이 돌아오고 (2) **준비중 업무 차단 가드도 함께 사라져** 어드민 버튼·이미 나간 Slack 버튼(같은 경로·action_id)으로 준비중 신청자에게도 가입 링크가 다시 나갈 수 있다. 차단만 유지하려면 전체 revert 대신 문구·상태 부분만 되돌린다. 기존 행 데이터는 어느 쪽이든 영향 없음.
