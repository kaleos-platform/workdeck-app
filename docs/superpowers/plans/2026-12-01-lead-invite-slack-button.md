# 도입 신청 Slack 알림에서 안내 메일 보내기 버튼

작성 2026-12-01 · 브랜치 `feat/lead-invite-slack-button`(origin/develop 기준)

## 목표

도입 신청 Slack 알림에 [안내 메일 보내기] 버튼을 달아, 어드민 `/admin/leads`에 들어가지 않고 신청자에게 가입 링크 안내 메일을 보낸다. 발송 규칙(하루 1통 멱등, DROPPED 차단, CONTACTED 전환, invitedAt/By, 감사 로그)은 어드민 경로와 같은 함수를 쓴다.

## 전제와 핵심 제약

- 지금 알림은 `LEAD_SLACK_WEBHOOK_URL`(수신 웹훅)으로 나간다. Workdeck 앱 매니페스트(`docs/agent/slack-app-manifest.yml`)에는 `incoming-webhook` 스코프가 없어, 이 웹훅이 Workdeck 앱 소속이라는 보장이 없다. 다른 앱 소속이면 버튼 클릭이 `/api/slack/interactive`로 오지 않는다. 그리고 웹훅 메시지는 나중에 `chat.update`로 고칠 수 없다(`response_url`은 30분 동안만 유효).
- 그래서 **버튼 달린 알림은 Workdeck 봇(운영 Space `OPS_SPACE_ID` 설치)으로 `chat.postMessage`해서 보낸다.** 대상 채널은 새 env `LEAD_SLACK_CHANNEL_ID`(지금 웹훅이 가리키는 도입 신청 채널 ID). 봇을 그 채널에 초대해야 한다.
- `LEAD_SLACK_CHANNEL_ID`가 없거나 봇 발송이 실패하면 지금처럼 웹훅으로 텍스트만 보낸다(버튼 없음). 배포 직후 env를 넣기 전에도 알림은 끊기지 않는다.
- db-health·피드백 알림의 웹훅 대체 사용은 그대로 둔다.
- **전제(운영 확인 필요):** 도입 신청 채널이 OPS 설치(`SlackInstallation where spaceId=OPS_SPACE_ID`)와 같은 Slack team 안에 있어야 한다. 다른 team이면 봇이 그 채널에 글을 쓸 수 없고 버튼 가드(team 일치)도 통과하지 못해 설계를 바꿔야 한다 → 관리 세션에 확인 요청.
- 버튼은 `VERCEL_ENV === 'production'`일 때만 단다. 매니페스트 interactivity URL이 운영 고정이라 preview 메시지의 버튼은 운영 DB를 치게 된다.

## 변경 파일

1. `src/lib/marketing/lead-invite-send.ts`(신규) — `sendLeadInvite({ leadId, actorUserId, message, via })`.
   어드민 route의 본문을 그대로 옮긴다: lead 조회 → DROPPED 차단 → canonical(`findSignupLead`) → 가입 링크 → 오늘 이미 보냈는지 → `sendEmail`(멱등 키 `lead-invite:<sha256(email)>:<KST날짜>`) → transaction(조건부 claim, `markLeadsContacted`, 같은 주소 invitedAt/By, `writeAuditLog('marketingLead.sendInvite', 'marketingLead', leadId, meta)`).
   결과는 판별 유니언: `sent` · `alreadySent` · `notFound` · `dropped` · `linkError` · `mailDisabled` · `conflict`(Resend 409) · `mailFailed` · `recordFailed`. 메일 주소·이름은 반환·로그에 넣지 않는다.
   감사 로그 action은 같은 `marketingLead.sendInvite`, Slack 경로만 meta `{ via: 'slack' }`(어드민 경로는 지금처럼 meta 없음).
2. `app/api/admin/leads/[id]/send-invite/route.ts` — 권한·입력 검증 뒤 `sendLeadInvite` 호출, 결과를 지금과 같은 HTTP 상태·문구로 매핑. 기존 테스트가 그대로 통과해야 한다.
3. `src/lib/slack/ops-operator-guard.ts`(신규) — `src/lib/sentry/slack-approve.ts`의 `authorize()`에서 공통 부분을 꺼낸다: OPS team 설치 → 채널 허용 여부 → Slack 연결 구성원 → `platformRole=OPERATOR` + 지정 메뉴 권한 → verified TOTP. 인자로 `permission`('ERRORS'|'LEADS'), `verb`, `channelAllowed(channelId)`를 받는다. Sentry 쪽 `authorize()`는 이 함수 + Sentry 설정·서명 키 확인으로 바뀐다(동작 동일, 기존 테스트 통과).
4. `src/lib/marketing/lead-slack-invite.ts`(신규) — 버튼 처리 `handleLeadInviteButton({ value, teamId, channelId, slackUserId, responseUrl, messageBlocks })`.
   - value는 lead id 형식(`MarketingLead.id @default(cuid())` → `^c[a-z0-9]{20,32}$`)만 허용, 아니면 조용히 무시.
   - **3초 데드라인:** 구성원 확인(`users.info` 가능)·TOTP 조회·Resend·transaction을 이어 하면 3초를 넘길 수 있다. 그래서 interactive route는 서명·payload 파싱 뒤 바로 200을 돌려주고, 처리는 `after()`(`next/server`, `src/lib/feedback/submit.ts`와 같은 패턴)에서 한다. 결과는 interaction `response_url`로 보낸다(30분·5회 유효 — 클릭 직후라 충분). `chat.update`·봇 토큰·message ts는 쓰지 않는다.
   - `after()` 안 처리 전체를 try/catch로 감싼다. 예상 밖 예외 → `console.error('[lead-invite-slack]', { leadId, stage })`(메일 주소 없음, Sentry가 서버 오류로 수집) + 누른 사람에게 ephemeral 「처리 중 오류가 났습니다. 어드민 도입 신청 목록에서 발송 여부(안내 메일 보낸 시각)를 확인하세요」.
   - `postResponseUrl`은 지금 HTTP 상태를 보지 않는다 → `!res.ok`이면 throw하도록 고친다(기존 호출부 `postEphemeral`은 이미 try/catch로 로그만 남기므로 동작 변화는 로그 추가뿐). Slack 응답 실패는 `[lead-invite-slack] response_url 실패 {leadId, result}`로 남긴다. 발송·기록 사실은 DB(invitedAt/By)와 감사 로그가 원본이라 Slack 표시는 보조다.
   - 메일은 나갔는데 기록이 실패하면 `recordFailed` 안내 + 위 로그 — 같은 날 다시 눌러도 멱등 키로 중복 발송되지 않는다(어드민 경로와 같은 성질).
   - 채널 허용: `channelId === process.env.LEAD_SLACK_CHANNEL_ID`(비어 있으면 전부 거부).
   - 가드 통과 → `sendLeadInvite({ via: 'slack', message: '' })`.
   - 원 메시지 갱신(`response_url`, `replace_original: true`)은 **claim 승자(`sent`)와 `dropped`만** 한다. 경합 패자의 늦은 응답이 성공 표시를 덮지 않게.
     - `sent` → 상태 context 블록(`block_id: lead_status`)을 「✅ 안내 메일 보냄 · <@누른사람> · 12/01 14:03」으로 넣거나 바꾼다. **버튼은 남긴다** — 다음 날 다시 보낼 때도 Slack에서 누르면 되고, 하루 1통은 서버가 막는다.
     - `alreadySent` → ephemeral 「오늘 이미 안내 메일을 보냈습니다」(원 메시지 그대로).
     - `dropped` → 상태 context 「종료된 신청이라 보내지 않았습니다」, 버튼 제거.
     - `notFound` → 「신청을 찾을 수 없습니다」(ephemeral, 버튼 유지 — preview 메시지 등 오인 방지)
   - 일시 오류(`linkError`·`mailDisabled`·`conflict`·`mailFailed`·`recordFailed`)와 권한 거부는 누른 사람에게만 ephemeral로 알리고 버튼은 남긴다.
   - 원 메시지 블록은 Slack이 서명한 payload의 `message.blocks`를 쓰되, 우리가 붙인 `block_id`(`lead_info`, `lead_actions`)만 골라 다시 조립한다(임의 블록 유입 방지).
5. `src/lib/marketing/lead-notify.ts` — `notifySlack`: production이고 `LEAD_SLACK_CHANNEL_ID`가 있고 OPS 설치(`prisma.slackInstallation.findUnique({ where: { spaceId: OPS_SPACE_ID } })` → `decryptBotToken`)가 있으면 봇으로 Block Kit 메시지(기존 본문 section `lead_info` + 버튼 actions `lead_actions`, action_id `lead_invite_send`, value=lead id, confirm 대화상자 「<회사명>에 안내 메일을 보낼까요?」는 신청자 입력이라 넣지 않고 고정 문구) 발송, 실패·미설정이면 웹훅 폴백. `LeadNotifyInput`에 `leadId` 추가.
6. `app/api/public/leads/route.ts` — `notifySlack`에 `leadId: lead.id` 전달.
7. `app/api/slack/interactive/route.ts` — `lead_invite_send` 분기 추가(Sentry 분기 앞). 서명 검증 뒤 `after(() => handleLeadInviteButton(...))`로 넘기고 즉시 200.
8. `.env.local.example` — `LEAD_SLACK_CHANNEL_ID=` 추가.

## 보안 판단

- 위조 요청: `verifySlackSignature`(서명·5분 timestamp)로 막힌다. 그 위에 team(OPS 설치) · 채널(`LEAD_SLACK_CHANNEL_ID`) · 구성원 연결 · OPERATOR+LEADS · TOTP 등록을 모두 통과해야 한다. 어드민 웹 경로(aal2)보다 약한 점은 Sentry 버튼과 같은 수준(TOTP 등록 여부만 봄)이며, 할 수 있는 일은 어드민 [안내 메일 보내기]와 같다(운영자 메시지 없음 → 본문은 고정 문구 + 서명 가입 링크).
- 재전송·연타: Resend 멱등 키 + `invitedAt >= 오늘` 확인 + transaction 조건부 claim으로 하루 1통. Slack 재시도·연타가 와도 두 번째부터 `alreadySent`.
- 수신자 위조: 버튼 value는 lead id뿐, 수신 주소는 DB에서 읽는다. 신청자 입력 글은 메일 본문에 들어가지 않는다(기존 `renderLeadInviteEmail`와 같음). Slack 메시지의 신청자 입력은 기존처럼 `escapeSlack`.
- 다른 채널로 메시지를 복사·공유한 뒤 누르는 경우: 채널 가드로 거부.

## 운영 메시지 입력(모달) — 제안만

범위 밖. 필요하면 다음 단계로 `views.open` 모달(300자) → `view_submission` 처리. 이번에는 메시지 없이 바로 발송.

## 단계

1. 공용 함수 추출 + 어드민 route 교체 → 기존 route 테스트 통과.
2. 가드 일반화 → Sentry `slack-approve` 테스트 통과.
3. 버튼 처리 + interactive 분기 + 알림 봇 발송.
4. 테스트 추가: 공용 함수(sent/alreadySent/dropped/claim 경합/Resend 409/감사 로그 meta), 가드(team·채널·미연결·권한 없음·TOTP 없음), 버튼 핸들러(value 형식, 채널 env 비어 있음, 결과별 response_url replace·ephemeral, 동시 클릭 시 sent만 replace, 예외·response_url 실패 로그), interactive route(서명 실패 401, 분기 연결), notifySlack(봇 발송·웹훅 폴백).
5. `npm run lint`, `npx tsc --noEmit`, 관련 jest.
6. `/security-review` → develop PR → 머지.

## 검증

- 단위 테스트(위 4).
- preview/로컬에서 실제 Slack 클릭은 운영 Slack 앱 interactivity URL이 운영 호스트 고정이라 어렵다 → 운영 반영 후 관리 세션과 테스트 신청 1건(내부 주소)으로 확인: 버튼 → 메일 수신 → 메시지 갱신 → 연타 시 「오늘 이미」 → 어드민 목록 invitedAt/By·감사 로그.

## 운영 반영 순서

1. 에디가 Sentry 버튼과 같은 Slack 워크스페이스에 `#workdeck-leads` 채널을 만들고 Workdeck 봇 초대(2026-12-01 관리 세션 확인, 전제 충족). 채널 ID 확인.
   - **`SpaceSlackChannel` 등록 불필요.** 도입 신청 버튼 가드는 `channelAllowed = (id) => id === LEAD_SLACK_CHANNEL_ID`(env)만 본다. OPS `NOTIFICATION` 채널 DB 조회는 Sentry 가드에만 있다. 설정 화면에서 이 채널을 알림 채널로 등록하면 오히려 운영 시스템 알림(`sendSystemNotification`)까지 그 채널로 가므로 등록하지 않는다.
2. Vercel production env `LEAD_SLACK_CHANNEL_ID` 추가(관리 세션·에디 확인 후).
3. main 릴리스는 관리 세션 확인 후.

## 롤백

- env `LEAD_SLACK_CHANNEL_ID` 삭제 후 재배포 → 그 배포부터 웹훅 텍스트 알림으로 돌아가고, 이미 나간 버튼도 채널 가드에서 모두 거부(env 변경은 재배포해야 반영).
- 코드 롤백은 PR revert(스키마 변경 없음).

## Codex 리뷰 반영 (2026-12-01, needs-attention, 지적 4건 — 반영 3, 보류 1)

- [high] 발송 후 기록 실패 + 자정 경계 재시도 시 중복 발송 → **보류.** 어드민 경로에 이미 있는 성질(멱등 키가 KST 날짜 단위)이고, 발송 성공·DB 실패·자정 넘김·재클릭이 모두 겹쳐야 한다. 결과도 같은 안내 메일 2통(다른 날)이라 피해가 작다. 발송 전 영속 claim 상태 기계는 스키마 변경이라 이번 범위 밖. `recordFailed` 안내 문구에 「어드민에서 발송 시각을 확인한 뒤 다시 보내세요」를 넣어 운영자 재클릭을 줄인다.
- [high] after() 예외·response_url 실패가 결과를 숨김 → **반영.** 전체 try/catch + 단계 로그 + 오류 ephemeral, `postResponseUrl` HTTP 상태 확인.
- [medium] 성공 시 버튼 제거로 다음 날 재발송 경로 상실 → **반영.** 버튼 유지, 상태 context만 갱신.
- [medium] 동시 클릭 패자가 성공 표시를 덮어씀 → **반영.** `sent`만 원 메시지 갱신, `alreadySent`는 ephemeral.
