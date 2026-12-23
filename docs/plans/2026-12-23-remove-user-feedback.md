# 의견 기능 철거 (의견→문의 3단계)

## 목표

예전 「의견 남기기」 기능(사이드바 의견 창·어드민 「의견」·첨부 저장·답장 메일·cron 2개)과 데이터(테이블 4개·Storage 버킷 `feedback-files`), 처리방침의 의견 문구를 없앤다. 새 의견은 이미 「워크덱」 Space 문의 덱으로 접수된다(1단계, 12-13 운영 켜짐).

에디 결정(12-23): 데이터 **모두 삭제**(의견 4건 모두 완료), **3단계를 2단계(사진 첨부)보다 먼저**. 문의 코드는 `src/lib/feedback/**`를 import 하지 않는다. 2단계에서 첨부 검사·상한·삭제 원장 설계가 필요하면 git 기록에서 참고한다.

## 순서 원칙 (Codex 검토 반영)

접수 차단 → 최종 상태 확인 → 파일 파기 확인 → 코드 철거 → 테이블 삭제. 각 단계의 코드는 **다음 단계가 실패해도 혼자 동작**해야 한다.

- 탈퇴자 첨부 파기 경로(`delete-user.ts` 원장 + cleanup cron)는 버킷이 빌 때까지 유지한다.
- 테이블 DROP은 **테이블을 전혀 쓰지 않는 코드가 운영에 올라간 뒤** 별도 배포로 한다. DROP 후 빌드가 실패하거나 이전 배포로 되돌려도, 되돌아갈 배포(PR B)가 테이블을 안 쓰므로 깨지지 않는다.

## PR A — 새 접수 차단 (작음)

- `app/api/feedback/route.ts` 삭제(+테스트).
- `src/components/layout/sidebar.tsx`: `FeedbackDialog` import·상태·`{!inquiryEnabled && <FeedbackDialog/>}` 분기 제거. 문의 스위치가 꺼진 환경엔 「문의하기」만 없다(운영·preview 모두 켜짐). `src/components/feedback/**` 삭제(+테스트). `sidebar-inquiry.test.tsx` 등 legacy 단언 수정.
- `src/lib/agent/tools/feedback-tools.ts`: 문의 env가 없을 때의 `UserFeedback` 저장 분기 삭제 → `ToolUserError('의견 접수가 설정되지 않았습니다')`. 이 파일이 쓰는 `DAY_MS`·`FEEDBACK_TYPES`·`feedbackInputSchema.shape.pagePath`(길이 제한·query/fragment 제거 포함)를 policy.ts에서 **그대로 옮겨** 계약을 유지. 도구 이름 `feedback_submit`·토큰 범위 `feedback:write` 유지. 테스트: env 있음→문의 접수, env 없음→오류, pagePath query 제거.
- 유지: 어드민 의견 화면·답장, `delete-user.ts` 첨부 파기, cron 2개, 처리방침 문구.

## A 배포 뒤 확인 (에디 + Claude)

1. 운영 어드민 「의견」에서 최종 건수·상태 확인(전부 완료, 새 건 없음). 미처리가 있으면 처리 후 진행.
2. 에디: Supabase 운영·dev Storage → `feedback-files` 버킷 **비우기**(삭제는 C 뒤). 이 시점 이후 업로드 경로가 없다.
3. 버킷이 비었는지, `FeedbackFileDeletion` 원장 0건인지 확인(어드민 화면 또는 읽기 조회). 원장이 남아 있으면 버킷을 비운 것으로 대상 파일이 사라졌으므로 B에서 테이블과 함께 지워진다.

## PR B — 코드 철거 (테이블은 그대로)

- 삭제: `app/admin/feedback/**`, `app/api/admin/feedback/**`, `app/api/cron/feedback-*`, `vercel.json` cron 2줄·functions 1블록, `src/components/admin/feedback-*`, `src/lib/feedback/**`, 해당 테스트.
- `src/lib/account/delete-user.ts`: `removeFeedbackFiles`·`UserFeedback FOR UPDATE` 잠금·원장 생성·`cleanupFeedbackFiles` 제거(`feedbackLedger` 반환 제거). `UserFeedback` 행은 FK cascade로 사용자와 함께 지워진다(스키마 유지 기간). `delete-user.test.ts` 수정.
- `src/lib/admin/permissions.ts`: `FEEDBACK` 메뉴 제거. `AdminPermission` enum 값은 유지(enum 값 삭제는 타입 재생성 필요·운영자 배열에 남아 있을 수 있음) + schema 주석.
- 관련 테스트 수정: `admin-guard-coverage`, `visible-metrics`, `operators-table` 등.
- 처리방침은 아직 바꾸지 않는다(DB 행이 남아 있음).

## PR C — 테이블 삭제 + 처리방침

1. schema에서 모델 4개·enum 3개·`User`/`Space`/`SpaceAgent` 역참조 제거 → `npx prisma migrate dev --name drop_user_feedback`. 생성 SQL은 DROP TABLE 4·DROP TYPE 3·관련 FK만이어야 함. `src/generated/prisma` 재생성.
2. 처리방침: 1장 「기존 의견 남기기 이용 시 …」 줄, 3장 「이전에 접수된 의견 남기기 정보는 … 파기합니다.」 문장 삭제, 시행일 갱신. 수집 항목을 **줄이는** 변경이라 개별 고지는 필요 없다고 보지만, 시행일·공지 여부는 에디(개인정보 책임자)가 머지 전 확인한다. 이전 버전은 git 기록으로 보존.
3. 배포는 cron 시각(00:15·18:00 UTC, B에서 이미 제거)과 무관. 머지 전 운영 B 배포가 Ready이고 이전 배포로의 롤백 계획이 없음을 확인.

## C 배포 뒤 (에디)

- `feedback-files` 버킷 삭제(운영·dev). Vercel env `FEEDBACK_REPLY_TO`·`FEEDBACK_SLACK_WEBHOOK_URL`·`FEEDBACK_STORAGE_CAP_MB` 있으면 삭제.

## 검증

- 매 PR: lint, tsc, 관련 jest + feedback 언급 테스트, CI 전체.
- A: `/api/feedback` 404, 사이드바 문의하기 열림, 에이전트 도구 테스트 3종.
- B: `git grep -nE "lib/feedback|admin/feedback|userFeedback|feedbackFileDeletion" -- app src scripts ':!src/generated'` → 0건. 탈퇴 테스트 통과.
- C: 생성 SQL 검토, `migration-lint` 통과, 배포 후 운영 `_prisma_migrations` 적용 기록(읽기 조회).

## 위험·롤백

- A·B 롤백: revert(데이터 그대로).
- C: 데이터 복구 불가(에디 승인 삭제). `migrate deploy` 성공 후 `next build` 실패 시 DB는 DROP 상태 + 운영은 B 배포 유지 → B는 테이블을 안 쓰므로 정상. 빌드 원인 수정 후 재배포.
- 반영 안 한 지적: 없음.
