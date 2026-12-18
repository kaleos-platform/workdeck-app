# 문의 사진 첨부·보류·내부 메모 — 설계

- 날짜: 2026-12-18
- 화면 계획(승인됨): `docs/design/plans/inquiry-attach-hold/` (①~⑧)
- 배경: 의견 → 문의 이전 2단계. 1단계(문의 덱 이전 스위치)는 main #1884. 3단계(예전 의견 기능 철거)는 별도.
- 참고: `docs/superpowers/specs/2026-12-13-inquiry-in-app-identity-design.md`(서비스 안 문의하기 서명 고객 확인)

## 1. 왜

워크덱 자체 고객 응대를 「의견 남기기」에서 문의 덱으로 옮기는 중이다. 의견 기능에 있던 두 가지가 문의 덱에는 없다.

- **화면 사진:** 결제·오류 문의는 글보다 사진 한 장이 빠르다.
- **처리 상태 「보류」와 내부 메모:** 답장을 바로 할 수 없는 건(결제 내역 확인 대기 등)이 「답장 필요」에 섞여 미답변 재알림을 계속 울린다.

이 두 가지를 문의 덱에 넣어야 의견 기능을 철거할 수 있다.

## 2. 목표 / 비목표 / 실패 조건

**목표**

1. 워크덱 Space 문의 덱의 서비스 안 「문의하기」(로그인 고객 서명 확인)에서 이미지 최대 3장을 첨부한다.
2. 직원은 문의 상세에서 사진을 미리 보고, 원본은 새 탭에서 연다.
3. 「보류」 상태를 추가한다. 보류할 때 이유를 받고, 목록에 탭을 두고, 미답변 재알림에서 뺀다.
4. 대화마다 내부 메모 칸 하나를 둔다(직원만 보고 수정할 수 있음).
5. 나중에 고객사(다른 Space 문의 덱)로 넓힐 때 스키마를 바꾸지 않아도 되게 한다. 켜기 판정은 함수 하나, 저장 경로·용량 상한·삭제 원장은 Space 단위로 둔다.

**비목표(이번에 안 함)**

- 익명 공개 폼(`public-inquiry-form.tsx`)이나 다른 고객사 문의 덱에서 첨부를 받는 것
- 고객이 자기 첨부를 다시 보는 화면
- 메일 회신으로 온 첨부 수집
- 이미지 변환·썸네일 생성(Supabase 이미지 변환은 비용이 들어 금지)
- 의견 기능 철거(3단계)

**실패 조건(동작은 해도 실패로 본다)**

- Supabase 비용이 늘어난다(용량 상한·자동 삭제가 빠지거나 이미지 변환을 쓰는 경우).
- 서명 확인이 안 된 요청이나 허용되지 않은 Space에서 파일이 저장된다.
- 대화·Space가 삭제됐는데 스토리지 파일이 남는다(고아 파일).
- 공개 접수 경로가 바뀌어 다른 고객사 폼의 접수가 깨진다.

## 3. 제약

- 대화창은 질문을 모두 받은 뒤, 요약 단계에서 `POST /api/inquiry-public/forms/[formUuid]/submissions`(JSON)로 **한 번** 접수한다. 서명 고객 확인은 `submit.ts`의 폼별 비밀값 검증이 한다.
- 의견 첨부 코드(`src/lib/feedback/*`)는 `UserFeedback`에 묶여 있고 3단계에서 철거된다. 그래서 문의 첨부는 따로 만들고, 범용인 부분만 가져다 쓴다. 매직 바이트 판정 `sniffImage`·`extFromMime`(`src/lib/hiring/storage.ts`)과 레이트 리밋 `checkRateLimit`이 그 범용 부분이다.
- DB 변경은 `prisma migrate dev`만 쓴다. 운영 DB에 SQL을 직접 실행하지 않는다.
- CI에 jest가 없으므로, 관련 jest는 직접 돌린다.

## 4. 고려한 방식 (첨부를 받는 길)

| 안                             | 내용                                                                                                               | 판단                                                                                          |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| **A. 접수 후 사진 올리기**     | 사진은 화면에서만 들고 있다. 접수가 성공하면 응답으로 일회용 첨부 허가(10분)를 받고, 그 허가로 사진을 따로 올린다. | **채택(에디 12-18).** 공개 접수 경로를 거의 건드리지 않는다. 사진이 실패해도 문의는 접수된다. |
| B. 접수 요청에 함께(multipart) | 문의와 사진이 함께 성공하거나 함께 실패한다.                                                                       | 기각. 모든 폼의 접수 경로를 multipart로 바꿔야 해서 실패 조건 4번 위험이 있다.                |
| C. 미리 올리고 번호만          | 사진을 고르는 즉시 업로드한다.                                                                                     | 기각. 고아 파일 청소가 필요하고, 익명 업로드 창구가 더 오래 열린다.                           |

## 5. 결정된 설계

### 5.1 켜기 판정 (한 곳)

`src/lib/inquiry/attachments/policy.ts`

- `inquiryAttachmentsEnabledForSpace(spaceId): boolean`: Space 단위 허용 여부. 첫 버전은 `spaceId === process.env.WORKDECK_INQUIRY_SPACE_ID`일 때만 true다. env가 비어 있으면 false다(fail closed).
- 실제로 받을지는 `Space 허용 && 이번 접수가 서명 확인됨(identityVerifiedAt 설정)`으로 판정한다. 둘 중 하나라도 아니면 허가를 발급하지 않는다.
- 고객사로 넓힐 때는 이 함수의 본문만 바꾼다(예: InquirySettings 컬럼). 호출부와 스키마는 그대로 둔다.
- 대화창에 버튼을 보일지는 공개 폼 설정 응답에 `attachments: { maxFiles, maxBytes } | null`을 실어 알린다. Space가 허용되면 값을 채운다. 대화창은 이 값이 있고 **identity 토큰이 있을 때만** ① 행을 보인다. 그래도 최종 판정은 서버가 접수 때 다시 한다.

### 5.2 흐름 (A안)

1. 요약 단계에서 고객이 사진을 고른다(최대 3장). 사진은 클라이언트 메모리에만 있다. 이때 크기(1MiB)와 형식 1차 확인을 한다.
2. 접수 `submissions`는 기존 JSON 그대로 보낸다. 서버는 접수에 성공하고 5.1 판정을 통과하면 응답에 `attachUpload: { token, expiresAt }`를 추가한다. 토큰은 32바이트 난수다. DB에는 sha256 해시와 만료 시각만 대화에 저장한다.
3. 사진이 있으면 대화창이 `POST /api/inquiry-public/forms/[formUuid]/submissions/[conversationId]/attachments`(multipart, `files` 1~3개, 토큰 헤더)로 올린다.
4. 서버 처리 순서:
   - 요청 크기 상한 4MB
   - 레이트 리밋
   - **허가를 원자적으로 소비한다**: `updateMany where id, hash, expiresAt>now` → 해시·만료를 null로 바꾼다. count=0이면 403. 그래서 한 번만 쓸 수 있다.
   - 각 파일: 크기 1MiB 이하, `sniffImage`로 PNG/JPEG/GIF/WEBP만 받는다(클라이언트 MIME 무시).
   - Space 용량 상한 확인
   - 삭제 원장에 경로를 예약한 뒤 업로드한다.
   - 한 트랜잭션에서 첨부 행을 만들고 원장 행을 지운다. 실패하면 올린 파일을 지우고 원장은 남긴다(의견 `submit.ts` 흐름과 같다).
5. 사진만 실패해도 접수는 유지된다. 대화창은 ② 안내를 보인다.

### 5.3 저장

- 버킷: `inquiry-files`. 비공개, 파일 크기 제한 1MiB. 사용 전에 버킷 설정을 확인하고 어긋나면 거부한다(의견 `assertFeedbackBucket`과 같은 방식).
- 경로: `{spaceId}/{conversationId}/{uuid}.{ext}`
- **Space 용량 상한:** `inquiryStorageCapBytes(spaceId)`. 기본 200MiB, env `INQUIRY_STORAGE_CAP_MB`로 바꿀 수 있고 잘못된 값이면 0(첨부 끔)이다. 사용량은 그 Space의 살아 있는 첨부 바이트와 원장 바이트를 더한 값이다. 상한을 넘으면 업로드를 거부하고 ② 안내를 보인다(문의는 이미 접수돼 있다).
- 직원 열람: `GET /api/d/inquiry/conversations/[id]/attachments`. 기존 문의 덱 권한으로 검사하고, 600초 서명 URL을 준다. 상세의 썸네일도 원본 서명 URL을 `<img>`로 축소해 보인다(변환 금지).

### 5.4 스키마 (마이그레이션 1개)

- `enum InquiryConversationStatus`에 `ON_HOLD` 추가
- `InquiryConversation`에 다음 필드 추가
  - `holdReason String?`, `heldAt DateTime?`
  - `internalMemo String?`(2000자)
  - `closedAt DateTime?`: REPLIED·RESOLVED_NO_REPLY로 들어갈 때 설정하고, 그 밖의 상태로 가면 null. 첨부 30일 기준이 된다.
  - `attachGrantHash String?`, `attachGrantExpiresAt DateTime?`
- `InquiryAttachment`: `id`, `spaceId`, `conversationId`(FK), `path`(unique), `mimeType`, `sizeBytes`, `deletedAt`(파일만 삭제, 행은 유지), `createdAt`. 인덱스 `(spaceId)`, `(conversationId)`.
- `InquiryFileDeletion`(삭제 원장): `id`, `spaceId`, `paths Json`, `bytes`, `attempts`, `lastError`, `createdAt`. FK 없음, 개인정보 없음.

### 5.5 삭제

- **종결 30일 뒤:** 새 cron `inquiry-attachment-cleanup`(하루 1회)이 처리한다. 대상은 `status in (REPLIED, RESOLVED_NO_REPLY) && closedAt <= now-30d`인 대화의 살아 있는 첨부다. 보류·답장 필요 건은 보관한다. 처리 순서는 의견 `cleanup.ts`와 같다. 원장 기록 → 스토리지 삭제 → 성공하면 원장 삭제, 실패하면 원장을 남겨 재시도한다.
- **대화·Space가 지워질 때:** 대화 행을 지우는 **모든 경로**에서, 지우기 전에 그 대화의 살아 있는 첨부 경로를 원장에 기록한다. 경로는 `deleteConversationNow`, 스팸 정리, 보존 기한 정리, 미구독 데이터 파기, 회원 탈퇴·Space 삭제 연쇄 삭제가 있다. 원장 재시도는 같은 cron이 한다. 실패 조건 3번을 막는 핵심이다.
- 다시 열기(reopen)로 `closedAt`이 null이 되면 30일 시계가 멈춘다. 이미 지운 파일은 복구하지 않는다.

### 5.6 보류 상태

- **보류:** `POST .../[id]/hold` `{ reason: 1~200자 }`. NEEDS_REPLY·DRAFT_READY → ON_HOLD이고 `sendState IDLE`이 필요하다. holdReason·heldAt을 설정한다.
- **해제:** `POST .../[id]/unhold`. ON_HOLD → NEEDS_REPLY이고 holdReason·heldAt을 비운다.
- **보류 중 답장:** 허용한다(⑥, 에디 승인). 웹 답장 발송이 ON_HOLD에서도 시작될 수 있게 하고, 성공하면 REPLIED가 되며 보류 필드를 비운다. AI 초안 자동 생성이나 다시 만들기가 상태를 DRAFT_READY로 바꾸지 않게 한다. 보류 중에는 직원이 편집기에 직접 쓴 초안만 쓴다.
- **에이전트(MCP) 답장 동작:** ON_HOLD를 차단 목록에 넣는다(`src/lib/agent/actions/inquiry.ts`).
- **재알림 cron:** NEEDS_REPLY·DRAFT_READY만 고르므로 변경이 없다. 회귀 테스트로 고정한다.
- **목록:** ⑦ 탭 순서는 답장 필요 · 초안 준비 · **보류** · 답장 완료 · 처리 완료 · 스팸 의심이다. 건수 배지는 기존 `groupBy`를 쓴다. ⑧ 보류 탭 행에는 holdReason을 흐린 글씨로 한 줄 보인다.
- 상태 값을 나열하는 다른 곳(조회 API zod enum, 배지 스타일, 지식 공백 집계 등)에도 ON_HOLD를 반영한다.

### 5.7 내부 메모

- 기존 `PATCH /api/d/inquiry/conversations/[id]`에 `internalMemo`(0~2000자, 빈 문자열은 null)를 추가한다.
- ④ 상세 오른쪽 「관련 정보」 칸에 Textarea와 저장 버튼을 둔다. 고객 화면·메일·AI 초안 입력에는 넣지 않는다.

## 6. 빌더에게 맡기는 것

- 컴포넌트 분리 방식, 썸네일 크기, 문구 세부(화면 계획의 실제 라벨을 기준으로)
- 버킷 생성 방법(Supabase 대시보드 수동 생성 + 코드의 fail-closed 확인 / 마이그레이션 중 저장소 관례를 따른다). 운영 생성은 에디 확인 뒤에 한다.
- 레이트 리밋 키·한도 값(의견 기능 수준)
- 테스트 배치(관련 jest + 라우트 단위)

## 7. 빌더 점검 후 정한 것 (Claude 판단, 12-18)

1. **보류 중 답장 게이트:** 웹 답장과 에이전트 답장은 같은 실행기(`agent/actions/inquiry.ts` `executeReply`)를 쓴다. ON_HOLD는 `source === 'WEB'`인 답장 action만 통과시키고, 그 밖의 source는 차단한다. 보류할 때 `resolve`와 같은 방식으로 `rejectPendingReplies`를 실행해 대기 중인 승인 요청을 닫는다. 그래서 보류 전에 올라온 Slack 승인을 나중에 눌러도 발송되지 않는다.
2. **접수 응답과 스팸 비공개:** 응답에 `conversationId`를 노출하지 않는다. 업로드 주소는 `POST .../submissions/attachments`이고, 대화는 토큰 해시로 찾는다. 허가는 5.1 판정만 보고 발급하므로 SPAM_SUSPECTED 건에도 발급된다. 그래서 응답 모양으로 스팸 판정이 새지 않는다. 스팸 건의 파일은 스팸 정리 때 원장으로 지운다.
3. **미구독 데이터 파기:** 문의 덱에는 이 경로가 없다(`billing/data-purge.ts` `PURGERS`에는 recruiting만 있다). 이번 삭제 목록에서 뺀다. 나중에 inquiry 파기 처리를 추가할 때 원장 기록을 함께 넣는다. 대신 Space·회원 삭제로 대화가 연쇄 삭제되는 경로는 반드시 다룬다.
4. **원문 파기(retention `expire`):** 사진에도 개인정보가 들어 있다고 본다. 그래서 `expire` 트랜잭션에서도 그 대화의 살아 있는 첨부를 원장에 기록하고 `deletedAt`을 설정한다.
5. **레이트 리밋:** 채용 모듈의 `checkRateLimit`을 그대로 쓰지 않고, 키 접두사 `inquiry-attach:`로 분리한다. 한도가 고정돼 있으면 작은 문의 전용 함수를 쓴다.
6. **closedAt 설정 지점:** `conversation-ops.ts`의 resolve·recovery 경로와 `reply-sent.ts`에서 설정하고, reopen·unhold에서 null로 되돌린다.
