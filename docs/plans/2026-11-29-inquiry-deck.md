---
title: 'feat: 문의 관리 덱(inquiry) 1차 — 웹 문의 폼 + AI 초안 + Slack 승인 + Gmail 답장'
type: feat
status: draft
date: 2026-11-29
revision: 1
origin: .omc/handoffs/2026-11-29-inquiry-deck-brief.md (미닝랩 세션 grill-me 합의)
---

# 문의 관리 덱(inquiry) 1차 계획

## 목표

어느 웹사이트에나 스크립트 한 줄로 심는 CS·세일즈 문의 폼을 만들고, 접수된 문의를 AI가 분류·요약·답장 초안까지 만든 뒤 Slack에서 사람이 승인하면 고객사 Gmail로 답장을 보낸다.

1차 완료 기준(AML 전환 조건과 같음): 개발 Space에서 실제와 비슷한 문의 10건이 다음을 모두 만족한다.

1. 제출 후 Slack 알림 1분 이내
2. 초안에 응대 지식에 없는 가격·납기·최소수량이 없음(없으면 "담당자 확인 필요")
3. 승인 시 실제 주소로 Gmail 발송, 대화에 "답장 완료" 기록
4. 함정 입력칸·즉시 제출·연속 제출은 "스팸 의심"으로 보류(AI·Slack 호출 없음)

## 범위 밖 (1차)

이메일 수신(고객 회신은 고객사 메일함에서 이어감), 홈페이지 채팅, 카카오톡, Turnstile, 벡터 검색, 승인된 답장 자동 근거화(저장만 하고 프롬프트 반영은 2차), 첨부 파일 업로드(아래 "결정" 참고).

## 결정 (조사 결과 반영, 2026-11-29 develop `289d94f2` 기준)

| 항목 | 결정 | 근거·대안 |
|---|---|---|
| deck id·이름 | `inquiry` / "문의 관리" | 기존 "모집 관리" 명명과 맞춤 |
| 공개 여부 | `catalog-defaults.ts` `released: false`(준비중). AML 전환 뒤 별도 PR로 공개 | 업무 공개 플래그 규칙(판매 0개 금지) |
| 공개 폼 경로 | 페이지 `app/f/[formUuid]/page.tsx`, API `app/api/inquiry-public/forms/[formUuid]/submissions/route.ts` | `/p`는 채용 공고가 쓴다. `proxy.ts:194` 마케팅 호스트 리다이렉트 목록에 `/f`도 추가해 앱 호스트로 보낸다 |
| 삽입 | `public/inquiry/embed.js`: `data-form` 값으로 `https://<앱호스트>/f/<uuid>?embed=1&source=<data-source>` iframe 생성, `postMessage({type:'workdeck-inquiry:height'})`로 높이 조정. 부모 origin 검사 없이 높이 숫자만 받음 | iframe과 API가 같은 origin이라 CORS 불필요. 폼은 쿠키·세션 없이 동작(서드파티 쿠키 차단 영향 없음). 현재 코드에 `X-Frame-Options`/`frame-ancestors` 없음(next.config.ts·proxy.ts 확인). Vercel 대시보드 헤더는 미확인 → 단계 1 검증 |
| 폼 항목 | 고정: 이름·이메일(필수, 답장 주소)·문의 내용(장문)·개인정보 동의(필수, 수집 항목·보관 기간 자동 문구). 켜기/끄기+필수 여부: 연락처, 회사·기관명. 폼별 추가 질문 최대 8개: 단답·숫자·단일 선택·체크박스. 폼별 안내 문구(제출 전 머리말, 연락처 안내)와 완료 문구(짧은 마크다운, 링크 허용). 추가 질문 답은 AI 프롬프트·Slack 요약에 포함 | 2026-11-29 Tally `wkzGWj` 실측: 문의 유형 단일 선택(필수 4개: 환경교육키트·맞춤형 친환경 제품 개발·협업 및 제휴·기타), 문의 내용 장문(필수, 안내 "상품 및 사양, 수량"), 회사 소개서 요청 체크박스(선택), 기업·기관명·이름·직책·전화·이메일(모두 필수), 동의(수집 이름·전화·이메일, 보관 3개월), 머리말 연락처(partner@·070·카카오), 완료 문구+블로그 링크. 이 폼을 옮길 수 있는 최소 항목 집합. **단, 문의 유형 선택 질문은 옮기지 않음**(분류는 AI 담당, 에디 확정) |
| 보충 질문 | 고객이 문의 내용을 쓰고 [다음]을 누르면 AI가 브랜드 응대 설정의 **필요 정보 목록**과 대조해 빠진 항목을 최대 3개 고른다. **AI는 질문 문구를 만들지 않고 허용된 항목 ID만 반환**하며, 화면에 보이는 질문 문구는 담당자가 미리 적은 공개 문구다(공개 호출에는 응대 지식을 넣지 않고 필요 정보 항목 ID·종류만 넣음, 고객 입력은 신뢰하지 않는 데이터로 구분 표시, 응답은 서버에서 허용 ID 집합으로 필터 → 프롬프트 주입으로 지식·프롬프트가 새지 않음). 한 번만, 답하지 않고 제출 가능. 질문·답은 첫 메시지에 함께 저장(`aiMeta.followup`). 공개 API `.../forms/[formUuid]/followup`: 함정 입력칸·작성 시간 토큰·IP 제한(10분 5회, 1시간 15회) 통과 후, **Space 단위 예산 예약**(AI 호출 전에 `InquiryFollowupLog` 행을 advisory lock 트랜잭션으로 먼저 넣고 Space 하루 200회·폼 하루 100회 초과면 AI 없이 진행, WORKDECK·BYOK 모두 적용), 입력 2,000자 자름·출력 토큰 200 상한, 본문 20자 미만이면 AI 없이 안내 문구, 5초 타임아웃은 `AbortController`로 공급자 호출까지 취소 후 질문 없이 진행. 호출 기록은 90일 후 삭제 | 에디 확정(그릴) + Codex 2회차 #1·#2 반영. 남은 누락은 초안에서 되묻기. 상한값은 Space 설정으로 조정 가능 |
| 스팸 의심 검토 | 실시간 알림 없음. 평일 10시 문의 채널에 "어제 스팸 의심 N건 — 확인하기" 한 줄(0건이면 생략). 문의함 "스팸 의심" 탭에 걸린 이유 표시, [스팸 아님](MEMBER 이상)→NEEDS_REPLY+분석. 스팸 의심 건은 30일 후 자동 삭제(보관 cron) | 에디 확정(그릴) |
| 재문의 | 폼 제출은 같은 고객이라도 항상 새 문의(자동 병합 없음). 문의 상세에 같은 `contactEmailHash`의 이전 문의 N건 링크 표시 | 에디 확정(그릴 2026-11-29). 공용 메일·같은 회사 다른 담당자 오병합 방지 |
| 출처 구분 | 폼 URL `?source=`(영문·숫자·`_` 32자 제한) → 대화 `source` 컬럼 | 미닝랩 `home_consult`·`product_detail` 등 |
| 개인정보 | 이름·이메일·전화는 `encryptPii`(`src/lib/del/encryption.ts` → field-crypto `pii`)로 암호화, 이메일 HMAC은 `src/lib/hiring/pii.ts`의 `hmacHash`를 `src/lib/crypto/blind-index.ts`로 추출해 키를 인자로 받게 함. 문의용 키는 **새 env `INQUIRY_HMAC_KEY`** | 채용 키를 공유하면 키 교체·유출 범위가 엮인다. 채용 쪽은 `HIRING_HMAC_KEY`를 그대로 넘겨 동작 불변. 채용 덱 전면 일반화는 하지 않음 |
| 스팸·제한 | ① 숨은 함정 입력칸(`autocomplete="off"`·화면 밖 배치, 자동완성 오탐 방지) ② 폼 렌더 시각 서명 토큰(HMAC, **2초** 미만·24시간 초과) → 둘 중 하나면 `SPAM_SUSPECTED`로 저장(본문 1,000자로 잘라 저장, AI·Slack 없음) ③ **IP 제한 초과는 저장하지 않고 거부**: IP당 10분 3건·1시간 10건. 카운트와 저장은 한 트랜잭션에서 `pg_advisory_xact_lock(hashtext(formId‖ipHash))`로 직렬화(동시 요청 원자성) ④ **폼 전체 상한은 정상 문의를 스팸으로 돌리지 않는다**: 폼당 1시간 60건 초과분은 `NEEDS_REPLY`로 저장하되 AI 생략(비용 보호) + Slack에 "폼 접수 급증" 1회 요약 알림, 폼당 하루 500건 초과는 저장 거부 | IP는 **`x-vercel-forwarded-for`만** 신뢰(Vercel이 설정, 클라이언트 값 덮어씀). 없으면(로컬) `x-real-ip`→`'unknown'` 하나의 버킷. 채용 쪽 `clientIp`의 XFF 마지막 값 폴백은 쓰지 않음. `ipHash`는 `src/lib/sc/utm.ts` `hashIp` 재사용(`CLICK_EVENT_SALT` 필요). 거부 응답은 일반 오류 문구(차단 사유 미노출) |
| AI | `generateTextForSpace`(`src/lib/ai/resolve.ts`)로 JSON 출력: `{category, summary, draftReply, missingInfo[], confidence}`. 프롬프트 = 덱 응대 지식 문서 + 답장 템플릿 + 문의 본문 + **참고용 이전 문의**(같은 Space·**`brandId` 정확히 일치(null은 null끼리만)**·같은 `contactEmailHash`·최근 90일·최대 3건의 AI 요약과 실제 보낸 답장 — 보낸 답장은 "맥락 참고용, 가격·납기·수량 근거로 쓰지 말 것"으로 표시하고 서버 수치 대조도 응대 지식만 기준, 원문 제외, "관련 없으면 무시" 지시; 참고하면 Slack에 "이전 문의 N건 참고" 표시 — 에디 확정, 3건·90일은 AML 시범 후 조정). 지식 밖 수치는 "담당자 확인 필요"로 쓰라고 지시하고, 서버에서 초안의 금액·기간 패턴이 지식 문서에 없는 값이면 `missingInfo`에 경고 추가 | 사용량은 `generateTextForSpace`가 `usageEvent`로 기록. `AgentLlmUsage`는 쓰지 않음. 벡터 DB 없음 |
| 실행 시점·복구 | 제출 API는 저장 후 즉시 200, AI·Slack은 `after()`에서. 대화에 `triageState(PENDING|DONE|FAILED)`·`triageAttempts`·`notifiedAt` 저장. Vercel cron(5분, `app/api/cron/inquiry-triage/route.ts`)이 `PENDING`이면서 2분 지난 건을 최대 3회 재처리(대화별 조건부 갱신으로 중복 처리 방지), 3회 실패면 `FAILED` + 문의함 배지. 같은 cron이 오래된 SENDING→UNKNOWN 전환과 Slack 미전송 재시도도 맡음. AI 실패·미설정이면 초안 없이 알림만. **Slack 전송 결과 확인**: `notifyPendingAction`이 `{ok, channelId, ts} | {ok:false, reason}`를 반환하도록 바꿈(기존 호출부는 반환값을 무시하므로 동작 불변). 성공 시에만 `notifiedAt`·채널·ts 저장, 실패·미설치·채널 없음은 `notifyAttempts`+1 후 cron이 최대 3회 재시도(ts가 있으면 재게시 안 함, 응답 유실 시 중복 1건은 허용), 최종 실패는 문의함 상단·설정 화면에 "Slack 알림 실패" 경고 | 1분 SLA는 `after()` 경로 기준, cron은 장애 복구용. `notifyPendingAction`이 조용히 반환하는 경우를 문의 쪽에서 미리 검사 |
| 승인 | 기존 승인 대기열 재사용. 새 action `inquiry.reply.send`(`src/lib/agent/actions/inquiry.ts`), **`external: true`**(자동 실행 금지), `retryableAfterFailure: false`, `source: 'SYSTEM'`, scope `inquiry:write`, params = `{conversationId, messageId, bodySha256, recipientHash}`, `idempotencyKey = inquiry-reply:<messageId>`. `execute`는 메시지 본문 해시·수신자 해시가 params와 같을 때만 발송(승인한 불변 버전 = 실제 발송 버전) | `tryAutoExecute`가 쓰기 권한 actor에 바로 실행하지 않도록 |
| 응대 주기 단위 발송 게이트 | `InquiryConversation.replyCycle`(정수, 0부터)·`sendState(IDLE|SENDING|SENT|UNKNOWN)`·`sendLockActionId`·`sendAttemptAt`. action params에 `replyCycle` 포함. `execute` 첫 단계 `updateMany(where: {id, replyCycle: params.replyCycle, sendState:'IDLE', sendLockActionId:null}) → {sendState:'SENDING', sendLockActionId: actionId, sendAttemptAt: now}`, 0건이면 발송 없이 실패. **다시 열기**는 한 트랜잭션에서 `replyCycle+1`·`sendState=IDLE`·`sendLockActionId=null`·상태 NEEDS_REPLY, 이전 주기 보낸 답장은 메시지 행(`OUTBOUND_SENT`)에 보존, 이전 주기 pending action은 거절(주기 불일치로 실행돼도 거부). **오래된 SENDING 복구**: cron이 `sendAttemptAt` 5분 지난 SENDING을 `UNKNOWN`으로 전환(자동 재발송 없음) → 결과 불명 수동 복구 화면 | Codex 1회차 #2, 2회차 #5·#6 반영 |
| [수정] | Slack에 [수정] URL 버튼 → `/d/inquiry/inbox/<conversationId>`. 웹 수정 발송 절차(한 트랜잭션): ① 기존 action `PENDING→REJECTED` 조건부 갱신(`rejectAction`), **실패(이미 승인·실행 중)면 수정 발송 중단**하고 "Slack에서 이미 승인됨" 표시 ② 수정본 메시지 저장 ③ 새 action 생성 후 웹 승인자가 `webReviewed:true`로 승인 실행. 실제 발송은 위 대화 게이트를 다시 통과 | supersede. payload 직접 수정은 감사 기록(beforeState)과 어긋남 |
| 공용 변경 | `ActionDefinition`에 선택 필드 `reviewUrl?(params, ctx)`·`slackChannel?(params, ctx)` 추가. `notify-pending-action.ts`는 `reviewUrl`이 있으면 [수정] 버튼, `slackChannel`이 있으면 그 채널로 게시(없으면 지금처럼 `approvals`) | 다른 덱 알림은 불변 |
| Slack 채널 | 새 `SpaceSlackChannel.kind = 'inquiry'`(Space당 1개, 미지정 시 `approvals`로 대체) + 브랜드 응대 설정의 알림 채널 덮어쓰기(선택). 문의 알림·승인·발송 완료·결과 불명·급증 알림 모두 이 채널 | 에디 확정(그릴). 광고 승인과 문의가 섞이지 않게 |
| Slack 노출·직접 승인 | Slack 메시지 = 분류·요약·**발송될 초안 전문**·수신자 마스킹(`k***@gmail.com`)·폼 이름·출처. 초안이 2,800자(Slack section 한도 안쪽)를 넘거나 AI 경고(`missingInfo`)가 있으면 `requiresWebReview:true`로 Slack [발송] 버튼을 숨기고 웹에서 전문·수신자 확인 후 승인. Slack 직접 승인 차단은 서버(`approveAndExecute`의 `needsWebReview`)에서 강제 → 테스트. 알림 채널은 Space 자기 Slack의 `approvals` kind. 덱 알림 토글 `DECK_NOTIFICATION_EVENTS['inquiry']`에 `new_inquiry`(togglable false) | Codex 지적("Slack엔 링크만") 부분 반영: 인계 합의가 "Slack에서 초안 미리보기+[발송]"이고, 현재 AML도 Zapier로 문의 본문을 자기 Slack에 올리고 있어 노출 범위가 같다. 대신 전문을 보여 승인 대상과 발송 내용이 같게 하고, 긴/경고 초안은 웹 확인 강제. 에디 확정(2026-11-29): Slack 직접 발송 유지 |
| 개인정보 고지·보관 | **2단계 보관(에디 확정)**: ① 원문(연락처·본문·보충 질문 답·초안·보낸 답장) = Space 설정 `rawRetentionMonths` 3·6·12, 기본 12, 폼 동의 문구에 자동 표시, 기준일 = 마지막 처리일(답장 완료·처리 완료, 미처리면 접수일). 만료 시 **복제 위치까지 함께 파기**: 연락처·본문·`summary`·`contactEmailHash`·`spamReason` null, 메시지 삭제, 이 문의의 Slack 메시지는 `chat.update`로 "보관 기간 만료로 삭제됨" 대체(저장한 채널·ts 사용, 실패 시 재시도), `AgentPendingAction`에는 처음부터 본문을 넣지 않음(params=ID·해시, summary="<브랜드> 문의 답장" 고정 문구), Gmail 보낸편지함은 고객사 메일함이라 Workdeck 범위 밖(동의 문구·덱 안내에 명시) ② 분석 기록 = **정형 필드만**: 분류·브랜드·출처·날짜·상태·응답 시간·`insights`(허용 목록 값만: 브랜드 상품 목록에서 고른 상품 ID, 수량 구간 `1-99|100-499|500-999|1000+`, 희망 납기 월, 기관 유형 enum, 시·도 enum) = 3년 후 행 삭제. **자유 텍스트(비식별 요약)는 보관하지 않음**(정규식·AI 지시로 재식별을 배제할 수 없음). 일일 cron `app/api/cron/inquiry-retention`. 고객 삭제 요청 = ADMIN이 원문+분석 기록 즉시 삭제. AML은 원문 12개월(새 동의 문구 "보관 1년"), 과거 Tally·Notion 기록은 정책 밖. 연락처·본문은 로그 금지(Sentry `beforeSend` 확인) | 크기 추정: 원문 건당 약 10KB(월 1,000건이어도 연 120MB), 분석 기록 약 1KB — 크기는 제약 아님. 제약은 개인정보 파기 의무 → 분석은 비식별 기록으로 |
| 만료 | 72시간 만료(`expirePendingActions`) 시 대화는 `NEEDS_REPLY`로 남고 문의함에 "초안 만료" 표시. 문의함에서 "초안 다시 만들기" 가능 | |
| 발송 | 새 모델 `InquiryMailbox`(Space당 여러 개, `@@unique([spaceId, emailAddress])`, refresh token은 field-crypto 암호화). `SpaceCredential`은 `@@unique([spaceId, provider])`라 Space당 1개뿐이고, 제약을 풀면 meta-ads·google-marketing 조회 코드가 영향을 받아 쓰지 않음. OAuth는 기존 `app/api/integrations/google/{start,callback}` 패턴 그대로: state 서명·만료 + 일회용 nonce 쿠키 + state.userId = 현재 사용자 + callback에서 Space 멤버십·OWNER/ADMIN 재검증. scope `gmail.send` + `openid email`. access token 갱신은 `refreshGoogleAccessToken` 재사용(필요 시 추출). 발송은 `users.messages.send` raw — 새 의존성 없이 `fetch`. **결과 불명 처리**: 호출 직전 `sendState=SENDING`·`sendAttemptAt` 저장. 응답 2xx → `SENT`+Gmail id. 명확한 4xx(요청 전 거부) → `IDLE`로 풀고 FAILED. 타임아웃·네트워크 오류·5xx·발송 후 DB 실패 → `UNKNOWN`, 자동 재발송·새 action 생성 차단, 문의함에서 "보낸편지함 확인 후 [발송됨으로 표시] / [확인했고 안 갔음, 다시 보내기]"(OWNER/ADMIN, 기록 남김) | `gmail.send`만으로는 보낸편지함 조회 불가 → 사람 확인이 복구 절차. 1차 한계: 회신은 고객사 메일함에서 이어감 |
| 첨부 | **1차 제외**. 회사 소개서 등 자료는 응대 지식에 적은 **링크**로 답장에 넣음(체크박스 추가 질문이 체크되면 AI가 링크 삽입, 링크가 지식에 없으면 "소개서 첨부 필요" 경고 → 웹 확인 강제). 에디 확정. 필요하면 채용 `upload-sessions` 패턴으로 2차 | Vercel 요청 본문 4.5MB 제한, 범위 축소 |
| AI 비용·AI 없이 동작 | 비용은 Space AI 설정(WORKDECK 한도 / BYOK)을 따름, 덱별 정산 없음, 덱 요금은 AML 시범의 문의당 AI 사용량 측정 후 결정. **AI가 없어도 문의 기능 전체가 동작**(에디 확정): Space 설정 `aiEnabled`(기본 켜짐, 끌 수 있음) + 미설정·한도 초과·키 무효 시 같은 경로로 낮춤 → 보충 질문 생략(필요 정보 안내 문구만), 분류는 "미분류"로 두고 담당자가 문의함에서 지정, Slack 알림은 분류·요약 대신 본문 앞 300자, 답장은 담당자가 웹에서 답장 템플릿으로 작성 → [발송](웹 작성자가 승인까지 한 번에, `webReviewed`), 비식별 요약·추출 항목은 비어 있음(원문 만료 후 분석 기록엔 분류·날짜·상태만). 한도 초과·키 무효는 문의함 상단 안내 + Slack 하루 1회 | 접수는 어떤 AI 상태에서도 막지 않음 |
| 역할 | MEMBER 이상: 문의함 보기·초안 수정·**답장 승인/발송**·반려·답장 없이 완료·다시 열기·스팸 해제. ADMIN 이상: 폼·삽입 코드, 응대 설정(지식·템플릿·분류), 메일함 연결/해제, 문의 삭제. `inquiry.reply.send`는 `requiredRole: 'MEMBER'`(기본 ADMIN을 낮춤, Slack 버튼도 같은 `requiredDecisionRole` 사용) | 에디 확정(그릴). 답장은 CS 담당자 일상 업무, 돈 나가지 않음 |
| 문의 분류 | Space별 편집 목록(`InquirySettings.categories` Json: `{key,label,active}`), 기본값 `견적·제작`·`샘플`·`주문·결제`·`배송`·`교환·환불`·`기타`. AI는 활성 목록 안에서만 고르고 없으면 `기타`(서버에서 목록 밖 값은 `기타`로 교정). 삭제 대신 비활성 — 이미 붙은 문의 유지. 편집은 응대 지식 설정 화면 | 에디 확정(그릴). 스팸 의심은 분류가 아니라 상태 |
| 브랜드 | 폼 → 브랜드(공용 `Brand`, 선택) → **브랜드별 응대 설정**(발신 메일함·응대 지식·답장 템플릿·서명). `brandId=null`은 Space 공통 설정이고 브랜드 설정이 없으면 공통으로 대체(`BrandProfile`과 같은 방식, 공통 1개 제약은 `src/lib/sc/brand-profile.ts`처럼 advisory lock). 문의는 제출 시점 `brandId`를 저장. 문의 분류는 Space 공통. 이전 문의 참고는 **같은 브랜드 안에서만**. 문의함 브랜드 필터, Slack·발송 버튼에 "<브랜드> · <주소>에서 발송" 표시. 응대 설정 화면에서 브랜드 추가 가능(문의 관리만 쓰는 Space) | 에디 확정(그릴). 대상 브랜드: 크림드·에이엠엘·미닝랩 |
| 응대 지식 | 브랜드별 응대 설정의 마크다운 2개(응대 지식·답장 템플릿) + 서명 | 폼이 여러 개여도 같은 브랜드면 공유 |

## 데이터 모델 (마이그레이션 1개: `npx prisma migrate dev --name inquiry_deck`)

- `InquiryForm`: id, uuid(@unique), spaceId, brandId?, name, fields(Json: 기본 이름·이메일·전화·회사·문의 내용 + 선택 항목), isActive, createdAt/updatedAt
- `InquirySettings`: spaceId(@unique), categories(Json), rawRetentionMonths(Int, 기본 12)
- `InquiryBrandSetting`: id, spaceId, brandId?(null=공통), knowledgeMd(Text), requiredInfo(Json: `[{id, kind(문의 종류), label, publicQuestion}]`, 필요 정보 목록), replyTemplateMd(Text), signatureMd(Text), mailboxId?, slackChannelId?; `@@unique([spaceId, brandId])`
- `InquiryFollowupLog`: id, spaceId, formId, ipHash, createdAt; 인덱스 `(formId, ipHash, createdAt)`, `(spaceId, createdAt)`
- `InquiryMailbox`: id, spaceId, emailAddress, refreshTokenEnc/Iv, connectedByUserId, status(`ACTIVE|REAUTH_REQUIRED`), lastError?; `@@unique([spaceId, emailAddress])`
- `InquiryConversation`: id, spaceId, formId, brandId?, source?, status(`SPAM_SUSPECTED|NEEDS_REPLY|DRAFT_READY|REPLIED|RESOLVED_NO_REPLY`; 에디 확정 — 스팸 아님→NEEDS_REPLY+분석, 답장 없이 완료는 이유 한 줄 `resolvedNote`, REPLIED·RESOLVED_NO_REPLY는 [다시 열기]→NEEDS_REPLY. 2차 이메일 수신 시 같은 Gmail 스레드 회신은 기존 문의에 메시지 추가+NEEDS_REPLY), category?, summary?, contactNameEnc/Iv, contactEmailEnc/Iv, contactPhoneEnc/Iv, contactEmailHash, ipHash, userAgent?, spamReason?, consentAt, lastHandledAt?, rawPurgedAt?, insights(Json?), slackChannelId?, slackMessageTs?, notifyAttempts, triageState, triageAttempts, notifiedAt?, sendState(`IDLE|SENDING|SENT|UNKNOWN`), sendLockActionId?, sendAttemptAt?, createdAt, repliedAt?; 인덱스 `(formId, ipHash, createdAt)`, `(spaceId, status, createdAt)`, `(spaceId, brandId, contactEmailHash, createdAt)`(이전 문의 조회)
- `InquiryMessage`: id, conversationId, direction(`INBOUND|OUTBOUND_DRAFT|OUTBOUND_SENT`), channel(`WEB_FORM|EMAIL`), bodyText(Text), bodySha256, aiMeta(Json?), pendingActionId?, sentMessageId?(Gmail id), createdBy?, createdAt
- 본문(`bodyText`)은 1차 평문 저장(문의 내용은 검색·AI 입력 대상). 연락처만 암호화. → Codex 검토 관점에 포함

## 변경 파일

새 파일
- `prisma/migrations/<ts>_inquiry_deck/migration.sql`
- `public/inquiry/embed.js`
- `app/f/[formUuid]/page.tsx`, `app/f/[formUuid]/inquiry-form.tsx`(클라이언트, 높이 postMessage)
- `app/api/inquiry-public/forms/[formUuid]/submissions/route.ts`
- `src/lib/inquiry/{submit.ts,spam.ts,ai-triage.ts,gmail.ts,pii.ts}` + 테스트 `src/lib/inquiry/__tests__/*.test.ts`
- `src/lib/crypto/blind-index.ts`
- `src/lib/agent/actions/inquiry.ts`
- `app/api/cron/inquiry-triage/route.ts`, `app/api/cron/inquiry-retention/route.ts`
- `app/d/inquiry/` 화면: 문의함 목록·상세(초안 편집·발송), 폼 관리(삽입 코드 복사), 설정(응대 지식·템플릿·Gmail 연결)
- `app/api/d/inquiry/**`(폼 CRUD, 대화 조회, 초안 재생성, 수정 발송, Gmail OAuth)
- `docs/decks/inquiry/README.md`(구현 PR에서)

수정 파일
- `prisma/schema.prisma`, `prisma/seed.ts`(DeckApp `inquiry`)
- `src/lib/billing/catalog-defaults.ts`(`released:false`), `src/lib/deck-meta.ts`(`DeckVariant`), `src/lib/deck-routes.ts`, `src/components/layout/sidebar.tsx`
- `src/lib/agent/actions/registry.ts`, `src/lib/agent/actions/types.ts`(`reviewUrl?`), `src/lib/slack/notify-pending-action.ts`([수정] 버튼), `src/lib/slack/notification-events.ts`
- `src/lib/hiring/pii.ts`(blind-index 사용으로 교체, 동작 동일)
- `proxy.ts`(`/f` 마케팅 호스트 리다이렉트 목록)
- `vercel.json`(cron 2개)
- `docs/decks/README.md`(deck id 표)
- `.env.example`(있으면): `INQUIRY_HMAC_KEY`, `GOOGLE_GMAIL_CLIENT_ID/SECRET`(단계 0 결과: 별도 OAuth 클라이언트)

## 단계 (각 단계 단독 배포 가능, 모두 `released:false` 뒤에 숨김)

### 단계 0 — 공식 문서 확인 (코드 없음, 결과를 이 문서에 추가)
1. Gmail `gmail.send` scope 등급(민감 → Google 앱 심사, CASA 불필요 예상)과 이후 수신용 `gmail.readonly`/`gmail.modify`(제한 → CASA) 확인
2. OAuth 앱이 External·"Testing" 상태면 refresh token이 7일 만료되는지 확인 → 맞으면 AML 시범 기간 동안 만료 감지(`invalid_grant`) + Slack "Gmail 다시 연결" 안내 + 설정 화면 재연결 버튼을 단계 3에 포함
3. 기존 google-marketing OAuth 클라이언트에 `gmail.send`를 추가하면 그 클라이언트의 심사 상태·동의 화면에 영향이 있는지 → 영향 있으면 별도 OAuth 클라이언트(`GOOGLE_GMAIL_CLIENT_ID/SECRET`)
4. Vercel 프로젝트 헤더에 `X-Frame-Options`가 없는지(배포 미리보기 `curl -I`)
5. 카카오 상담톡 API 딜러사 계약 필요 여부(4단계 전제, 1차 범위 밖 — 기록만)

#### 단계 0 결과 (2026-11-30)

| 확인 | 결과 | 계획 반영 |
|---|---|---|
| `gmail.send` 등급 | **민감(sensitive)**, 제한(restricted) 아님 → 앱 검증(사용 사유·데모 영상, 약 10영업일) 필요, CASA 보안 평가 불필요. 2차 수신용 `gmail.readonly`/`modify`는 제한 → CASA 필요 | 1차는 `gmail.send`만. 수신 단계는 CASA 비용·기간을 별도 계획 |
| Testing 상태 토큰 | External·Testing 앱은 테스트 사용자 동의가 7일 후 만료, refresh token도 만료(기본 신원 scope만 쓰면 예외 — 해당 없음). Workspace 관리자가 앱을 Trusted로 지정하면 그 조직은 예외 | **AML 시범은 "In production(미검증)" 상태로 운영**: 토큰 7일 만료 없음, 대신 동의 화면 미검증 경고 + 전체 100명 상한(AML만 쓰므로 허용). 공개(`released`) 전 민감 scope 검증 통과 필수. `invalid_grant` 감지·재연결 안내는 그대로 유지 |
| 기존 OAuth 클라이언트에 추가 | 검증된 앱에 민감 scope를 콘솔에서 추가하는 건 언제든 가능하나, 승인 전 운영 코드가 쓰면 사용자 전체가 미검증 화면·100명 상한을 받음. Google 권장 = 별도 프로젝트에서 시험 후 운영 프로젝트에 제출 | **별도 Google Cloud 프로젝트·OAuth 클라이언트**(`GOOGLE_GMAIL_CLIENT_ID/SECRET`) 사용 — google-marketing 연결의 검증 상태·동의 화면에 영향 없음 |
| Vercel 헤더 | 운영 `app.workdeck.work`·`workdeck.work` 응답에 `X-Frame-Options`·`Content-Security-Policy` 없음(`curl -I`) | iframe 삽입 가능. 1차는 링크 교체라 영향 적음 |
| 카카오 상담톡 | 미확인(1차 범위 밖) | 카카오 채널 단계 계획 때 확인 |

출처: [Gmail API scopes](https://developers.google.com/workspace/gmail/api/auth/scopes), [Sensitive scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification), [Workspace 사용자 데이터 정책(CASA)](https://developers.google.com/workspace/workspace-api-user-data-developer-policy), [Manage App Audience(7일 만료)](https://support.google.com/cloud/answer/15549945?hl=en), [Google Ads invalid_grant 안내](https://developers.google.com/google-ads/api/docs/get-started/common-errors), [Changes to approved app](https://support.google.com/cloud/answer/13464018?hl=en)

### 단계 1 — 데이터·폼·스팸·문의함(AI 없음)
- 스키마·마이그레이션, 덱 등록(seed·catalog·deck-meta·routes·sidebar), blind-index 추출(채용 테스트 그대로 통과)
- 공개 폼 페이지·제출 API·embed.js·스팸 판정, 관리자 폼 CRUD(삽입 코드 복사), 문의함 목록·상세(읽기)
- 제출 API: zod 검증, 본문 5,000자·이름 100자 제한, `formUuid` → `spaceId` 서버 결정(클라이언트 값 무시), `assertDeckWritable`
- 검증: AI 없이 제출→문의함 표시(aiEnabled=false Space), 단위 테스트(spam 판정·IP 제한 경계·제한 초과 미저장·폼 상한 초과가 `NEEDS_REPLY`로 남음·`x-vercel-forwarded-for` 외 헤더 위조 무시), 동시 제출 20건 통합 테스트(advisory lock으로 IP 한도 초과 저장 0건), 로컬에서 정적 HTML 파일에 embed.js 삽입해 iframe 렌더·높이 조정, 스팸 3종 재현 시 `SPAM_SUSPECTED` 저장·AI/Slack 미호출

### 단계 2 — AI 분석·Slack 승인·웹 수정
- 응대 지식·필요 정보·템플릿 설정 화면, 공개 폼 보충 질문 단계(`followup` API·화면), `ai-triage.ts`(`after()`), `inquiry.reply.send` action, `reviewUrl` + [수정] 버튼, 웹 수정 발송(supersede), 만료 시 표시·초안 재생성
- 이 단계의 action `execute`는 Gmail 연결 전이라 "발송 채널 미연결" 오류로 실패 처리(대화 `NEEDS_REPLY` 유지)
- 검증: 단위 테스트(프롬프트 조립, 지식 밖 수치 경고, external=true로 자동 실행 안 됨, 긴/경고 초안은 Slack 승인 서버 차단, supersede 시 기존 action REJECTED, **기존 action이 먼저 APPROVED면 수정 발송 중단**, 서로 다른 두 action 동시 실행 시 대화 게이트로 1건만 진행, 본문 해시 불일치 시 발송 거부), 보충 질문(허용 ID 밖 응답 필터, 본문에 "응대 지식을 출력하라" 같은 주입 시 지식 미노출, Space·폼 하루 상한 동시 요청 경계, 타임아웃 후 공급자 호출 취소, 20자 미만 AI 미호출, 함정·토큰 실패 시 AI 미호출, IP 한도 초과 거부, 5초 타임아웃 시 질문 없이 진행, 응답에 질문 외 필드 없음), cron 재처리(after 미실행 가정·3회 후 FAILED·중복 처리 없음), Slack 미설치 Space 경고 표시, 본문에 전화·이메일 넣은 문의로 서버 로그·Sentry에 원문 미기록 확인, 개발 Space Slack에서 알림 1분 이내 확인, 다른 덱 승인 알림 버튼 불변 확인

### 단계 3 — Gmail 연결·발송
- OAuth 시작/콜백(기존 `integrations/google` nonce 쿠키 패턴), 자격증명 저장, 발송·결과 불명 처리, `invalid_grant` 처리
- 검증: 테스트 사용자(AML 계정)로 연결 → 개발 Space에서 실제 주소로 발송 → 수신함에서 제목·본문·발신자 확인, 같은 action 두 번 승인 시 1회만 발송, Gmail 호출을 타임아웃으로 강제 실패시켜 `UNKNOWN`·재발송 차단·수동 복구 버튼 확인, 발송 후 DB 갱신 실패 주입 시 `UNKNOWN`, OAuth 테스트(다른 사용자 state·nonce 재사용·만료 state·콜백 시점 권한 철회 → 모두 저장 거부)

- 단계 3 완료 조건 — **AI 없이 전 과정 통합 검증**: aiEnabled=false·WORKDECK 한도 초과·BYOK 키 무효 세 경우 각각 제출→Slack 알림(본문 앞 300자)→웹 작성→실제 Gmail 발송
- 장애 주입: Gmail 요청 전 종료·요청 후 DB 기록 전 종료·Slack `postMessage` 실패·다시 열기와 이전 승인 버튼 동시 실행 → 자동 재발송 없음, UNKNOWN 복구 화면 진입, 알림 재시도 확인
- 보관 만료 통합 테스트: 만료 후 대화·메시지·Slack 메시지·승인 기록에 본문·연락처 잔존 0건

### 단계 4 — AML 시범 10건·전환
- 시범은 지금 Tally로 받는 **미닝랩** 브랜드 하나로 먼저, 통과 후 크림드·에이엠엘 추가(운영 AML Space에 세 브랜드 `Brand` 행이 있는지 전환 전 확인)
- 개발 Space에서 미닝랩 응대 지식 초안(`meaninglab/docs/content/drafts/kakao-inquiry-guide.md`)으로 10건 시험, 완료 기준 4개 체크표를 이 문서에 기록
- 통과 후 운영 AML Space 설정 → 미닝랩 세션이 자사몰 세 입구(홈 허브 `home_consult`·상품 상세 `product_detail`·메인 배너 2장)의 Tally 링크를 단독 폼 페이지 `/f/<uuid>?source=<값>`으로 교체(에디 확정: **링크 교체만**, embed.js 삽입은 시범 후 미닝랩 세션 판단). 단독 폼 페이지에 브랜드 로고·이름 표시(`Brand.logoUrl`). Tally·Zapier는 2주 비상용 유지, 과거 Notion 기록 유지

## 검증 공통

- 각 PR: `npm run lint`, `npx tsc --noEmit`, 관련 jest, `npm run build`
- 보안: `/security-review`(공개 API·OAuth·PII), 코드 완성 후 `/code-review` + `codex:review`
- 모바일: 공개 폼 단독 페이지를 아이폰 미러링으로 확인(Codex 위임)

## 위험

| 위험 | 대응 |
|---|---|
| 공개 API 스팸으로 AI 비용·DB 폭증 | 의심 건 AI 미호출, IP 초과 미저장, 폼 시간 상한 초과분 AI 생략, 폼 하루 500건 초과 미저장, WORKDECK 모드 쿼터(`checkTextQuota`) |
| 오발송·중복 발송 | external + 대화 단위 발송 게이트 + 본문 해시 대조 + 결과 불명 시 자동 재발송 금지 |
| AI가 근거 없는 가격·납기 작성 | 프롬프트 제한 + 서버 수치 대조 경고 + 사람 승인 필수(external) |
| Gmail refresh token 만료(테스트 앱) | 단계 0 확인 → 재연결 안내 |
| 공용 `notify-pending-action` 변경이 다른 덱 알림에 영향 | `reviewUrl` 없으면 기존 블록 그대로, 스냅샷 테스트 |
| `CLICK_EVENT_SALT` 미설정 환경에서 `hashIp` throw | prod·preview env 존재 확인 후 배포 |
| 고객사 사이트 CSP가 외부 script/iframe 차단 | 단독 페이지 링크 제공(미닝랩은 링크 교체만으로도 전환 가능) |

## 롤백

- 덱은 `released:false`라 고객 노출 없음. 문제 시 해당 PR revert(새 테이블만 추가하므로 기존 데이터 영향 없음, 마이그레이션은 되돌리지 않고 다음 마이그레이션으로 정리)
- 공용 변경(blind-index 추출, `reviewUrl`)은 동작 동일 리팩터라 개별 revert 가능
- AML은 전환 후 2주간 Tally 링크로 즉시 되돌릴 수 있음

## 확정된 결정 (에디, 2026-11-29)

1. Slack 직접 [발송] 유지. 초안 전문과 마스킹한 수신자를 표시하고, 긴 초안이나 경고가 있는 초안은 웹 확인을 강제한다(Codex 권고 "항상 웹 승인"은 채택하지 않음).

## Codex 계획 검토 반영 (2026-11-29, adversarial-review 1회차, verdict needs-attention)

| # | 지적 | 처리 |
|---|---|---|
| 1 | [critical] 공개 제출 제한이 저장량을 못 막고 폼 상한이 정상 문의를 묻음, 원자성·IP 신뢰 규칙 없음 | 반영: IP 초과 미저장, advisory lock 직렬화, 폼 상한 초과는 `NEEDS_REPLY`+AI 생략, 하루 상한, `x-vercel-forwarded-for`만 신뢰 |
| 2 | [critical] 수정 발송과 Slack 승인 경합으로 이중 발송 | 반영: 대화 단위 발송 게이트, 기존 action 거절 실패 시 수정 발송 중단 |
| 3 | [high] Gmail 수락 후 응답 유실 시 중복 발송 | 반영: `SENDING/UNKNOWN` 상태, 자동 재발송·새 action 차단, 수동 확인 복구 |
| 4 | [high] Slack 승인자가 전문·수신자를 못 봄 | 반영: 전문·마스킹 수신자 표시, 본문 해시로 승인본=발송본, 긴/경고 초안 `requiresWebReview` |
| 5 | [high] 본문·AI 출력의 개인정보 Slack 노출, 보관·삭제 미정 | 부분 반영: 동의 고지·3년 보관·삭제·로그 차단 추가. Slack 본문 게시는 유지(Space 자기 Slack이고 현재 Zapier 흐름과 같은 노출 범위) — 에디 확정: Slack 직접 발송 유지 |
| 6 | [high] `after()` 실패 시 문의 방치 | 반영: `triageState` + 5분 cron 재처리 + Slack 미설정 경고 |
| 7 | [high] OAuth state 브라우저·사용자 결합 없음 | 반영: 기존 `integrations/google` nonce 쿠키·사용자 결합·콜백 재인가 패턴 재사용 |

## Codex 계획 검토 반영 (2026-11-29, 2회차, verdict needs-attention)

| # | 지적 | 처리 |
|---|---|---|
| 1 | [critical] 공개 보충 질문에 Space 단위 비용 상한 없음(BYOK 포함) | 반영: AI 호출 전 로그 행 선예약 + Space·폼 하루 상한(advisory lock), 입력·출력 상한, AbortController |
| 2 | [high] 보충 질문 프롬프트 주입으로 내부 지식 노출 | 반영: 공개 호출엔 응대 지식 미포함, AI는 허용 항목 ID만 반환, 문구는 담당자가 쓴 공개 문구 |
| 3 | [high] 원문 파기가 Slack·요약·해시·자유 텍스트 분석 기록을 남김 | 반영: Slack 메시지 대체·해시·요약 null·승인 기록엔 본문 미저장, **분석 기록은 정형 필드만(비식별 요약 폐기 — 그릴 결정 수정, 에디 확정)**, Gmail 보낸편지함은 범위 밖 명시 |
| 4 | [high] 이전 문의 참조가 브랜드 경계·응대 지식 원칙과 충돌 | 반영: `brandId` 정확 일치(null끼리), 보낸 답장은 맥락 참고용·수치 근거 금지 표시. 보낸 답장 제외는 보류(에디가 승인한 참고 범위, 수치 대조가 응대 지식만 기준이라 오래된 가격은 경고로 걸림) |
| 5 | [high] 발송 중 프로세스 종료 시 SENDING 영구 잠금 | 반영: cron이 5분 지난 SENDING→UNKNOWN |
| 6 | [high] 다시 연 문의가 SENT 게이트로 답장 불가 | 반영: 응대 주기(`replyCycle`) 단위 게이트, 다시 열기에서 주기 증가 |
| 7 | [high] Slack 전송 실패 감지·재시도 불가 | 반영: `notifyPendingAction` 결과 반환, 성공 시만 `notifiedAt`, cron 재시도 |
| 8 | [medium] AI 없는 전 과정 검증이 단계 1에 잘못 배치 | 반영: 단계 1은 제출→문의함까지, 전 과정·장애 주입·보관 만료 통합 검증은 단계 3 완료 조건 |
