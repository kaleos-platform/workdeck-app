# 팀원 설정 — 바로 실행(신뢰 계정) 화면 (v2 단계 1 후속)

와이어프레임 합의: `docs/design/plans/members-auto-exec/` A안(에디 승인 2026-12-17).

## 목표

OWNER 가 팀원별로 "개인 에이전트 요청을 승인 없이 바로 실행할 업무"를 화면에서 켜고 끈다. 지금은 API(`PUT /api/spaces/[spaceId]/members/[userId]/auto-exec`, OWNER + MFA)만 있고 화면이 없어 운영 DB 로만 켰다.

## 변경

1. `src/lib/agent/identity/auto-exec-scopes.ts`(신규, 클라이언트에서도 import 가능 — prisma 등 서버 의존 없음): 화면에 보일 업무 쓰기 scope 8개와 한국어 이름.
   `sellerhub:write` 브랜드 운영, `finance:write` 재무 관리, `ads:write` 쿠팡 광고, `meta:write` 메타 광고, `google:write` 구글 마케팅, `sc:write` 세일즈 콘텐츠, `hiring:write` 모집 관리, `inquiry:write` 문의 관리. 비밀값·의견 접수·읽기 scope 는 넣지 않는다(읽기는 원래 승인 없음).
2. `app/api/spaces/members/route.ts`(GET): **요청자가 OWNER 일 때만** 각 구성원에 `autoExecScopes: string[]` = 위 8개 중 `hasAutoExecGrant(grants, s)`(실행 게이트와 같은 기준, 값이 truthy 인 키만)인 것. ADMIN 응답에는 넣지 않는다. 원본 JSON(부여자·시각)은 내보내지 않는다.
   2-1. **auto-exec API 를 덮어쓰기 PUT → 변경분 PATCH 로 바꾼다(Codex 1·3·4).** body `{ changes: Record<scope, boolean> }`(키 1개 이상, 전부 GRANTABLE). 잠근 현재 JSON 에서 true 인 키는 이미 유효하면 기존 항목(부여자·시각) 유지, 아니면 새 항목, false 인 키는 삭제. **보내지 않은 키는 건드리지 않는다** → 동시 편집에서 다른 업무 변경이 지워지거나 되살아나지 않고, 화면 밖·레거시 키도 서버가 그대로 보존한다(클라이언트 왕복 없음). 같은 업무를 두 탭에서 반대로 바꾸면 나중 저장이 이긴다(업무 단위 마지막 쓰기, 감사 기록에 둘 다 남음). 감사 before/after 는 유효 scope 목록. 응답은 갱신된 유효 scope. PUT 은 화면·호출자가 없어(운영 반영은 DB 직접) 지운다.
3. `src/components/settings/members-card.tsx`: 팀원·권한 탭의 각 줄(소유자 본인 줄 포함)에 OWNER 에게만 `바로 실행 N`/`바로 실행 꺼짐` Button(outline, sm).
4. `src/components/settings/auto-exec-dialog.tsx`(신규): Dialog — 제목 "<이름> — 바로 실행할 업무", 설명 1줄, Checkbox 8개(2열, 모바일 1열), Alert(muted) 안전장치 안내(외부 발송·결제는 계속 승인, 하루 한도, 실행마다 Slack 알림, 비밀값 불가), 취소·저장. 저장은 members-card 의 기존 OWNER 변경 공통 함수(MFA 필요 시 단계 인증으로 이동, 실패 메시지, 끝나면 목록 재조회)로 PATCH — 연 시점 대비 **바꾼 체크만** `changes` 로 보낸다. 바꾼 것이 없으면 요청하지 않고 닫는다. MFA 로 다녀온 뒤에는 목록을 새로 읽고 다시 연다(같은 본문 재전송 없음).
5. 테스트: GET 의 OWNER/ADMIN 응답 차이·null/false 값은 꺼짐, PATCH 의 변경분 적용(보내지 않은 키·레거시 키 보존, 기존 유효 항목 유지, null 키에 true → 새 항목), 금지 키(secret·모르는 값)·빈 changes 400, OWNER 아님 403, MFA 요구, 다이얼로그 체크→PATCH 본문(바꾼 것만), 변경 없음이면 요청 없음, 버튼 문구(N/꺼짐), ADMIN 에게 버튼 없음, 소유자 본인 줄.

## 하지 않는 것

- 감사 기록·잠금·MFA 는 기존 PUT 라우트가 한다(변경 없음).
- 일괄 설정, 모바일 별도 배치(Dialog 가 모바일에서 그대로 동작).

## 검증

- 단위 테스트, `tsc`(tsbuildinfo 지우고), eslint, 변경 파일만 prettier.
- 라이브 작업대에서 dev Supabase QA 계정(OWNER)으로 켜기·끄기·MFA 요구 흐름 확인(캡처는 Codex 위임).

## 롤백

- 코드: revert(PATCH → 이전 PUT). 화면만 사라지고 이미 켠 권한은 DB 에 남아 계속 유효하다(Codex 2).
- 권한 회수(사고 시): 감사 기록으로 대상 확인 `SELECT "targetId", meta, "createdAt" FROM "AdminAuditLog" WHERE action='space.member.auto_exec' ORDER BY "createdAt" DESC;` → 에디 승인 후 해당 구성원 `UPDATE "SpaceMember" SET "autoExecGrants"='{}' WHERE id=…`(감사 기록 함께 남김). 전체 긴급 차단이 필요하면 `AGENT_TRUSTED_DAILY_LIMIT=0`(env) 으로 바로 실행을 모두 막는다 — 구현 시 0 이 차단으로 동작하는지 확인.

## Codex 검토 반영(2026-12-17, 4건 모두 반영)

1. [high] 오래된 목록 기반 덮어쓰기 → 변경분 PATCH, 서버가 잠근 최신 값에 적용.
2. [high] revert 로 권한 회수 안 됨 → 롤백에 회수 SQL·env 긴급 차단 명시.
3. [medium] 화면 밖 키 재전송 시 400 → 클라이언트 왕복 없이 서버 보존.
4. [medium] 키 존재 ≠ 유효 → GET·PATCH 모두 `hasAutoExecGrant` 기준.
