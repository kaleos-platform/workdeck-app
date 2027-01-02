# 회사 관리(company-admin) P1 구현 계획

- **작성:** 2027-01-02, 리서치 세션(Claude)
- **근거:** PRD `docs/decks/company-admin/prd.md`, 구성안 `docs/plans/2027-01-01-company-admin-deck-structure.md`(A안 확정), 리서치 `docs/research/2027-01-01-company-admin-research.md`
- **상태:** Codex 1~3차 검토 반영 완료. 시안 검토 뒤 범위를 줄였다(아래). 코드 변경은 없다.
- **범위 변경(2027-01-02, 에디 시안 검토):** 기한 캘린더·기한 규칙 엔진·알림 cron·알림 배치 claim·홈 화면을 P1에서 뺐다. 「후속(보류): 기한·알림 — 캘린더 연동 검토와 함께」로 옮기고, 설계는 **부록 A**에 그대로 남겼다. P1은 온보딩 설문(안내 포함)·설정에서 수정·서류함(검색·문서 유형 필터·민감 잠금·열람 기록)·서류 상세와 업로드·해지 전 내보내기다. Codex 지적 중 파기·열람 기록·서명 URL·롤백·내보내기 반영은 본문에 유지하고, 알림 관련 반영(1차 medium 1, 2차 high 2·3, 3차 high 2)은 부록 A로 옮겼다.
- **Codex 리뷰(2027-01-02):** 지적 6건 — 반영 6(1번 유료 해지 파기는 공개 선행 조건으로, §12). high 4: 유료 해지 파기 → §12, 열람 기록 cascade → S1, 서명 URL 감사 → S4·S6, 롤백 순서 → §8. medium 2: 알림 중복 → S5, 내보내기 용량 → S6.
- **Codex 2차(2027-01-02):** 지적 3건 — 반영 3. high 1: 파기 뒤 업로드 URL로 파일이 되살아남 → S4·S7·S8(파기 중 표시, 업로드 URL 10분, 2차 최종 sweep). high 2·3: 알림 claim이 예외로 영구 점유되고, 하루 단위 idempotencyKey가 개별 claim과 충돌함 → S5를 (Space, 수신자, 날짜) 발송 배치 claim으로 재설계.
- **Codex 3차(2027-01-02):** 지적 2건 — 반영 2. high 1: 2차 sweep이 재구독 뒤 새로 올린 정상 파일을 지울 수 있음 → S7·S8(고아이면서 기준 시각 이전 객체만 삭제). high 2: 재전송 도중 죽은 배치가 정체됨 → S5·S8(attempts=2 정체 배치 FAILED 전환).
- **패턴 기준:** naver-ads P1a(`92047729`, #2062)가 deck을 추가할 때 건드린 파일 묶음을 따른다. 아래 경로·함수 이름은 2027-01-02 HEAD `0063a8a9` 기준으로 확인했다.

## 1. 목표

PRD §4의 P1을 만든다. 범위는 네 가지다.

1. 온보딩 설문(질문별 안내 카드)과 설정에서 회사 유형 수정
2. 서류함(이름·메모 검색, 문서 유형 필터, 만료일 표시, 민감 서류 열람 제한·기록)
3. 서류 상세와 업로드(버전, 메모)
4. 파기 전 zip 내보내기

공개는 하지 않는다(`released=false`). "워크덱" Space에서 도그푸딩한다.

## 2. 기존 코드에서 확인한 제약과 이 계획의 대응

| 제약 (위치)                                                                                                                                                                                                                                                                                                       | 대응                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| deck 레이아웃 가드 `requireDeckAccess`(`src/lib/billing/deck-layout-guard.ts:17`)는 `canUseDeck`이 false면 구독 화면으로 보낸다. **구독이 만료되면 deck 화면에 들어갈 수 없다.** `resolveDeckContext`(`api-helpers.ts:155`)는 `DeckInstance.isActive`도 요구한다.                                                 | 파기 전 내보내기는 deck 레이아웃 **밖**에 둔다. API `/api/company-admin/export`는 `resolveRequestedSpaceContext(spaceId)`(`api-helpers.ts:120`)로 구성원·역할만 확인하고, ADMIN 이상인지 본다. deck 설치 상태와 `canUseDeck`은 보지 않는다. 진입점은 세 곳이다: 파기 안내 메일 링크(Space 지정, 기존 구독 링크 방식), 구독 관리 화면의 해당 업무 행, 구독 중일 때의 deck 서류함. |
| `canUseDeck`은 `FREE_BETA`면 항상 true다(`entitlement.ts:121`).                                                                                                                                                                                                                                                   | 파기는 체험 종료 판정을 따르므로 FREE_BETA 기간에는 파기 대상이 아닐 수 있다. 가격과 유료 전환 시점은 에디가 정한다(§11).                                                                                                                                                                                                                                                        |
| 쓰기 최소 역할 표 `DECK_WRITE_MIN_ROLE`(`src/lib/api-helpers.ts:143`)은 deck 단위다.                                                                                                                                                                                                                              | 등록하지 않는다. PRD §7에 따라 MEMBER도 일반 서류 업로드는 한다. 민감 서류·삭제·회사 유형 수정·내보내기는 라우트마다 `hasRole(role, 'ADMIN')`(`src/lib/auth/roles.ts`)으로 막는다. 만료된 Space의 쓰기는 `assertDeckWritable`(`entitlement.ts:129`)로 막는다.                                                                                                                    |
| 파일 열람 기록 모델이 없다(`ToolAuditLog`·`AdminAuditLog`는 용도가 다르다).                                                                                                                                                                                                                                       | `CompanyDocumentAccessLog`를 새로 만든다.                                                                                                                                                                                                                                                                                                                                        |
| 첫 진입을 온보딩으로 보내는 deck gate가 없다. 가장 가까운 것은 sales-content 마법사(`app/d/sales-content/onboarding/page.tsx`: `resolveDeckContext` 후 서버에서 데이터 읽고 client 마법사 렌더, `src/components/sc/onboarding/wizard-stepper.tsx`는 손으로 만든 stepper)다. `src/components/ui`에 Stepper가 없다. | 같은 구조로 `app/d/company-admin/onboarding/page.tsx` + `src/components/company-admin/onboarding/*`를 만든다. gate는 서류함 서버 페이지에서 프로필 행 유무로 판단한다(S9).                                                                                                                                                                                                       |
| 버킷 생성은 마이그레이션에 없다. 코드는 `assertInquiryBucket()`처럼 비공개 여부와 크기 제한을 확인하고, 맞지 않으면 실패한다(`src/lib/inquiry/attachments/storage.ts:8`).                                                                                                                                         | `company-files` 버킷을 dev·운영에 손으로 만든다(§4 S0, 운영은 승인 후). 코드는 같은 방식으로 `assertCompanyBucket()`을 둔다.                                                                                                                                                                                                                                                     |
| Vercel 함수 요청 본문은 약 4.5MB 제한이 있다. PDF는 이보다 클 수 있다.                                                                                                                                                                                                                                            | 채용 첨부처럼 **signed upload URL로 브라우저가 직접 올린다**(`src/lib/hiring/storage.ts:185` `createSignedUploadUrl`).                                                                                                                                                                                                                                                           |
| zip은 `jszip`이 이미 의존성에 있다(`package.json:74`). 서버에서 만들면 응답 크기·시간 제한에 걸린다.                                                                                                                                                                                                              | **브라우저에서 zip을 만든다.** API는 파일별 짧은 signed URL 목록과 목록 CSV만 주고, EXPORT 기록을 남긴다.                                                                                                                                                                                                                                                                        |
| 미구독 파기 등록부 `PURGERS`(`src/lib/billing/data-purge.ts:46`)에는 recruiting만 있다. purger 형태는 `{ examples, extraNote?, count(tx, spaceId), batch(tx, spaceId), sweep(spaceId) }`다.                                                                                                                       | `'company-admin'` 항목을 추가한다(§4 S7).                                                                                                                                                                                                                                                                                                                                        |
| 파기 판정 `judge()`(`src/lib/billing/data-purge-core.ts`)는 체험 종료일 기준이고, 유료 결제 이력이 있으면 `paid_before`로 막는다.                                                                                                                                                                                 | **유료 구독 뒤 해지한 Space는 이 계획으로는 파기되지 않는다.** 에디 결정 Q2를 유료 해지까지 지키려면 공통 파기 판정을 바꿔야 한다. 관리 세션 과제로 넘긴다(§11).                                                                                                                                                                                                                 |
| 계정 탈퇴 정리(`src/lib/account/delete-user.ts:244~249`)는 단독 Space의 채용 버킷 sweep과 문의 원장만 처리한다.                                                                                                                                                                                                   | `company-files` sweep과 잔존 확인을 같은 자리에 더한다. 1차 sweep 직후 2차 최종 sweep 예약(S7)도 넣는다.                                                                                                                                                                                                                                                                         |
| 새 테이블 RLS: naver-ads 마이그레이션은 새 테이블마다 `ENABLE ROW LEVEL SECURITY`를 건다(`20261231120000_naver_ads_collection/migration.sql:145~`).                                                                                                                                                               | 같은 방식으로 건다. `src/lib/__tests__/rls-lockdown.e2e.test.ts`가 새 테이블을 잡는지 확인한다.                                                                                                                                                                                                                                                                                  |
| 파일 삭제 원장은 업무마다 따로다(`HiringFileDeletion`, `InquiryFileDeletion`). 채용 정리 함수는 허용 버킷을 채용 것으로 고정한다(`cleanup-storage.ts:15`).                                                                                                                                                        | 문의 패턴(`src/lib/inquiry/attachments/ledger.ts`, `cleanup.ts`)을 본떠 `CompanyFileDeletion`과 정리 cron을 만든다. 채용 함수는 재사용하지 않는다.                                                                                                                                                                                                                               |

## 3. 변경 파일

naver-ads P1a·P1b 묶음과 같은 지점이다.

| 구분          | 파일                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| deck 등록     | `src/lib/deck-meta.ts`(`DeckVariant`에 `'company-admin'`, `DECK_META` 항목), `src/lib/deck-routes.ts`(`COMPANY_ADMIN_DECK_ID`, `COMPANY_ADMIN_BASE_PATH='/d/company-admin'`, 하위 경로), `prisma/seed.ts`, `src/lib/billing/catalog-defaults.ts`, `src/components/layout/sidebar.tsx`(섹션 한 그룹), `src/components/admin/__tests__/deck-management.test.tsx`, `src/lib/marketing/types.ts`(naver-ads가 건드린 것과 같은 이유가 있으면), `docs/decks/README.md`(deck id 표) |
| 스키마        | `prisma/schema.prisma`. 마이그레이션 두 개는 `npx prisma migrate dev --name company_admin_p1`로 만들고, 데이터 전용 SQL `…_seed_company_admin_deckapp`은 naver-ads의 `20261231120001` 패턴(DeckApp upsert + BillingDeckProduct `ON CONFLICT DO NOTHING`, `released=false`, `FREE_BETA`)을 따른다.                                                                                                                                                                            |
| 도메인        | `src/lib/company-admin/` — `profile.ts`(zod 스키마, 개인·법인별 질문 표시 규칙), `onboarding-guides.ts`(질문별 안내 상수 `ONBOARDING_GUIDES`, 출처 `checkedAt`), `recommendations.ts`(프로필 → 추천 서류·허용 분류, 순수 함수), `storage.ts`(버킷 상수, `assertCompanyBucket`, 서명 URL), `ledger.ts`·`cleanup.ts`(파일 삭제 원장), `purge.ts`(count·batch·sweep), `access-log.ts`                                                                                           |
| API           | `app/api/company-admin/` — `profile`, `documents`(목록·검색), `documents/upload-url`, `documents/[id]/confirm`, `documents/[id]`(PATCH·DELETE), `documents/[id]/url`(60초 서명 URL), `export`(manifest), `export/file`(파일별 60초 URL)                                                                                                                                                                                                                                      |
| 운영 스크립트 | `scripts/company-admin/rollback-drain.ts` — 롤백 R3(dry-run 기본, `--apply`에서만 원장 기록). 버킷 잔존 객체 수 확인 포함                                                                                                                                                                                                                                                                                                                                                    |
| 운영 문서     | `docs/decks/company-admin/guides/rollback.md`(R1~R4 체크리스트), `guides/onboarding-guides.md`(안내 문구 출처 재확인 주기·절차)                                                                                                                                                                                                                                                                                                                                              |
| cron          | `app/api/cron/company-admin-file-cleanup/route.ts`, `vercel.json`(crons·functions). 알림 cron은 후속(부록 A)                                                                                                                                                                                                                                                                                                                                                                 |
| 화면          | `app/d/company-admin/layout.tsx`(`requireDeckAccess` + `DeckShell`), `page.tsx`(서류함으로 redirect), `onboarding/`, `documents/`, `settings/`, `src/components/company-admin/*`                                                                                                                                                                                                                                                                                             |
| 파기          | `src/lib/billing/data-purge.ts`(`PURGERS`에 항목 추가), `src/lib/billing/purge-notice.ts`(내보내기 링크 문구)                                                                                                                                                                                                                                                                                                                                                                |
| 구독 화면     | `app/settings/billing` 해당 업무 행에 「서류 내보내기」 링크(회사 관리 deck이 있고 만료·파기 예정일 때만)                                                                                                                                                                                                                                                                                                                                                                    |
| MCP           | `src/lib/agent/identity/principal.ts`(`SCOPES`에 `company:read`), `src/lib/billing/entitlement.ts`(`AGENT_DECK_BY_SCOPE_PREFIX`에 `company → company-admin`), `src/lib/agent/tools/company-admin-tools.ts`(도구 1개)                                                                                                                                                                                                                                                         |

## 4. 단계

### S0. 운영 준비 (사람, 승인 필요)

- Supabase `company-files` 버킷을 만든다. 비공개로 두고, 파일 크기 제한은 20MB, MIME은 `application/pdf`, `image/png`, `image/jpeg`, `image/webp`로 한다.
- dev는 구현 세션이 만든다. **운영 버킷은 관리 세션이 에디 승인을 받아 만든다.**
- 버킷 정책(RLS)은 기존 비공개 버킷과 같게 둔다. 서버 service role만 접근하고 anon 정책은 두지 않는다.

### S1. 스키마

PRD §6 모델을 만든다. `CompanyLegalProfile`, `CompanyDocument`(memo 포함), `CompanyDocumentAccessLog`, `CompanyFileDeletion`에 enum `CompanyEntityType`, `CompanyTaxType`, `Tri`, `CompanyDocumentKind`, `CompanyDocumentStatus`(PENDING·ACTIVE)를 더한다. 기한·알림 모델(`CompanyDeadlineState`, `CompanyNoticeBatch`)은 만들지 않는다(부록 A).

- `CompanyDocument.status`: upload-url을 발급할 때 PENDING 행을 만들고, confirm에서 ACTIVE로 바꾼다. 업로드 세션 모델을 따로 두지 않는다.
- **업로드 URL 유효기간: `UPLOAD_URL_TTL_SEC = 7200`(2시간).** 구현 첫 단계 확인(2027-01-02): `@supabase/storage-js` 2.97.0의 `createSignedUploadUrl(path, { upsert })`는 만료 지정 인자가 없고, 타입 주석에 "valid for 2 hours"로 고정돼 있다(`node_modules/@supabase/storage-js/dist/index.d.mts`, 구현은 `POST /object/upload/sign/{path}`에 빈 body). 그래서 계획 초안의 10분 대신 2시간을 상수에 넣는다. 아래 대기 시간은 모두 이 상수에서 계산하므로 설계는 그대로다: PENDING 정리는 2시간 20분 뒤, 2차 sweep 기준 시각은 파기 시작 + 2시간, 2차 sweep 예약은 2시간 20분 뒤.
- PENDING 정리는 `UPLOAD_URL_TTL_SEC + 20분`(2시간 20분)이 지난 것만 한다. URL이 살아 있는 동안 늦게 올라온 파일이 고아가 되지 않게 하기 위해서다.
- 인덱스: `CompanyDocument @@index([spaceId, status, kind])`, `@@index([spaceId, expiresAt])`(검색은 Space 안 수백 건 규모라 `ILIKE`로 충분하다. 느려지면 `pg_trgm`), `CompanyDocumentAccessLog @@index([spaceId, createdAt])`, `@@index([createdAt])`(보관 만료 삭제용)
- 관계 정책은 둘로 나눈다.
  - **FK 없음, 문자열 보관:** `CompanyFileDeletion`(`InquiryFileDeletion`과 같음)과 `CompanyDocumentAccessLog`. 열람 기록은 spaceId·userId·documentId를 문자열로 두고 어떤 모델과도 관계를 걸지 않는다. Space 삭제(탈퇴)나 미구독 파기 뒤에도 남는다. 삭제는 2년 보관 cron만 한다(S8).
  - **Cascade:** 나머지 모델은 `space Space @relation(..., onDelete: Cascade)`를 둔다.
- `CompanyFileDeletion`에 `claimableAt`(기본 now), `sweepPrefix Boolean`(true면 paths 대신 `{spaceId}/` 접두사 sweep), `sweepCutoffAt DateTime?`(파기 시작 시각 + `UPLOAD_URL_TTL_SEC`)을 둔다. 2차 최종 sweep 예약에 쓴다(S7).
- Space 삭제(계정 탈퇴) 때 파일은 `delete-user.ts`의 단독 Space 정리 단계에서 지운다(§2).
- 새 테이블은 모두 `ENABLE ROW LEVEL SECURITY`를 건다.
- `npx prisma migrate dev --name company_admin_p1`로 만든다. `db push`는 쓰지 않는다.
- 데이터 전용 마이그레이션으로 DeckApp·BillingDeckProduct를 등록한다.

### S2. 온보딩 안내·추천 (순수 함수, TDD)

- `onboarding-guides.ts`: PRD §4.1 표를 질문 id별 상수로 둔다. 필드는 `definition`, `criteria[]`, `whereToCheck`, `sources[{ label, url, checkedAt }]`. 2차 출처 수치는 넣지 않는다(법인 성실신고 수입 비중은 "세무사와 확인").
- **구현 첫 단계:** 링크 10개를 열어 기준 수치(1억 400만 원·4,800만 원, 15억·7.5억·5억, 1.5억, 8,000만 원, 20명)가 원문과 같은지 대조하고 `checkedAt`을 그날로 적는다. 브라우저 조작이 필요하면 GPT 작업자에게 맡긴다. 다르면 PRD §4.1을 고치고 관리 세션에 알린다.
- **링크 대조 결과(2027-01-02, 10개 모두 HTTP 200·본문 있음. 본문 문장은 fetch 요약 기준이라 문구를 상수로 옮길 때 한 번 더 눈으로 본다):**

  | 질문               | 결과                                                                                                                                                                                                          | 반영                                                                                                                                                 |
  | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
  | 사업자 형태        | 사업자등록 신청 페이지에 개인·법인 구분 기준 문장 없음                                                                                                                                                        | 기준(법인등록번호·등록증 제목)은 서류에서 바로 확인되는 사실이라 유지. 링크 이름을 「국세청 사업자등록 안내」로 한다                                 |
  | 과세 유형          | 「1년간의 매출액 10,400만원 미만」, 「과세유흥장소 및 부동산임대업 사업자는 4천8백만원」, 배제 업종은 목록 없이 「배제되는 업종 또는 지역은 일반과세」                                                        | 문구를 「1년 매출액(공급대가) 1억 400만 원 미만」으로 바꾸고, 배제 업종 예시(광업·제조업)는 빼고 「간이과세가 배제되는 업종·지역은 일반과세」로 쓴다 |
  | 결산월·법인세      | 기본 세무일정 주소는 1월만 보임                                                                                                                                                                               | 링크를 `taxMonth=03`으로 바꾼다. 3월 페이지에 「12월말 결산법인 법인세 신고 납부」 확인                                                              |
  | 직원 / 반기별 납부 | 간이지급명세서(근로): 「직전연도 상시 종업원 수가 20명 이하로서 원천징수세액 반기별 납부자」, 「'27년 지급분부터 매월 제출」. 원천세 신고납부기한: 「1월~6월 7.10.」「7월~12월 1.10.」, 승인 요건 문장은 없음 | 반기별 납부 안내는 두 링크를 함께 단다(20명 기준은 간이지급명세서 페이지 근거)                                                                       |
  | 원천징수 지급      | 사업소득: 「사업소득금액의 3%을 원천징수」. 3.3%는 없음                                                                                                                                                       | 「사업소득 3%(지방소득세를 더해 흔히 3.3%)」로 쓴다                                                                                                  |
  | 성실신고(개인)     | 「해당년도 수입금액 15억원 / 7.5억원 / 5억원 이상」과 업종군 확인                                                                                                                                             | 그대로                                                                                                                                               |
  | 성실신고(법인)     | 4월 세무일정(`taxMonth=04`)에 「12월말 결산 성실신고확인대상 법인 법인세 신고 납부」 확인                                                                                                                     | 링크를 `taxMonth=04`로 바꾼다. 수입 비중 수치는 계속 넣지 않는다                                                                                     |
  | 직전기 1.5억       | 부가세 신고납부기한: 「소규모 법인사업자(직전 과세기간 공급가액의 합계액이 1억 5천만원 미만)」는 예정고지                                                                                                     | 그대로. 링크 이름을 「국세청 부가세 신고납부기한」으로 한다                                                                                          |
  | 전자세금계산서     | 「직전연도 과세분과 면세분 공급가액의 합계액 8천만원 이상 개인사업자」, 「다음 해 제2기 과세기간부터 계속」                                                                                                   | 그대로(제2기 = 7/1)                                                                                                                                  |

- `profile.ts`: 질문 표시 규칙. 결산월·직전기 1.5억·법인 성실신고 문구는 법인만, 전자세금계산서는 개인 일반만, 간이는 개인만 선택 가능.
- `recommendations.ts`: `recommendedKinds(profile)`(전체 → 사업자등록증·통장 사본, 법인 → 정관·법인등기부·주주명부·인감증명, 직원 있음 → 사내 규정 선택), `allowedKinds(profile | null)`(프로필 없음이면 전체).
- **테스트:** S1~S3 프로필별 표시 질문·추천 서류 스냅샷, 개인이 법인 필드를 보내면 무시, 면세 법인 허용, 프로필 없음 → 분류 전체.

### S3. 프로필 API

- `GET/PUT /api/company-admin/profile`: 보기는 MEMBER 이상, 만들기·수정은 ADMIN 이상이다. zod로 검증하고, 법인 전용 필드를 개인이 보내면 무시한다. 온보딩 마지막 단계의 저장이 첫 PUT이다(upsert).
- 쓰기 API는 모두 `resolveDeckContext(COMPANY_ADMIN_DECK_ID, { write: true })`로 시작한다. 이 함수가 deck 설치와 만료 쓰기 차단(`assertDeckWritable`, 402)을 함께 본다.
- 그 앞에서 `COMPANY_ADMIN_WRITES_DISABLED === '1'`이면 503을 낸다. 롤백 R1용이다(§8). 공통 헬퍼 `assertCompanyAdminWritable()` 하나로 모든 쓰기 라우트가 부른다.
- 상호와 사업자번호는 응답에서 `CompanyProfile`을 읽어 함께 준다. 쓰지는 않는다(단일 출처는 설정 → 회사·브랜드).

### S4. 서류함 API

- **「파기 중」 확인(upload-url·confirm 공통):** 아래 중 하나라도 있으면 409("파기 진행 중")로 거부한다. 새 필드는 만들지 않고 기존 파기 기록을 재사용한다.
  - 미구독 파기: `DeckDataPurge`(spaceId, deckAppId=`company-admin`)의 status가 `APPROVED` 또는 `RUNNING`.
  - Space 삭제: `AccountDeletionJob.soloSpaceIds`에 이 Space가 있고 stage가 `DONE`이 아닌 작업.
- `POST documents/upload-url`: kind, title, memo?, fileName, mimeType, sizeBytes를 검증한다(20MB, 허용 MIME). 서명 업로드 URL은 2시간짜리다(SDK 고정값, S1). 경로는 `{spaceId}/documents/{uuid}.{ext}`이고, PENDING 행과 서명 업로드 URL을 만든다. 민감 분류면 sensitive 기본값을 true로 한다. 민감 서류 업로드는 ADMIN 이상이다.
- `POST documents/[id]/confirm`: Storage에서 객체가 있는지와 크기를 확인한 뒤 ACTIVE로 바꾼다. `supersedesId`가 있으면 같은 Space의 ACTIVE 문서인지 확인한다. 이전 버전이 민감 문서면 새 버전 업로드는 ADMIN 이상만 하고, 민감 표시를 그대로 잇는다.
- `GET documents?q=&kind=`: 최신 버전 목록이다. `kind`는 문서 유형 필터, `q`는 제목·메모 부분 일치(대소문자 무시, 100자 제한)다. MEMBER에게는 민감 문서의 이름·분류·날짜만 주고 메모와 파일 접근은 주지 않는다. **MEMBER 검색은 민감 문서의 메모를 조건에 넣지 않는다**(메모로만 맞는 민감 문서가 결과에 나오면 메모 내용이 간접 노출된다). 분류별 건수도 함께 준다(탭 숫자).
- `GET documents/[id]/url?action=VIEW|DOWNLOAD`: 누를 때마다 부른다. 권한을 다시 확인하고 **60초 서명 URL**을 새로 발급한다. 민감 문서는 ADMIN 이상만 받고, 발급할 때 VIEW 또는 DOWNLOAD를 기록한다. 화면은 URL을 캐시하지 않는다.
- 감사 범위는 URL 발급 기록까지다. 실제 다운로드 횟수는 남지 않는다. 권한이 바뀐 뒤 60초 안에는 이미 발급된 URL을 쓸 수 있다는 한계는 PRD §7에 적었다.
- `PATCH documents/[id]`: 제목·날짜·분류·메모를 바꾼다. 민감 표시 변경과 민감 문서의 메모 변경은 ADMIN 이상이다. 메모는 500자 제한이다.
- `DELETE documents/[id]`: ADMIN 이상이다. 트랜잭션 안에서 행(과 이전 버전)을 지우고 `CompanyFileDeletion`에 경로를 기록한다.
- 다른 Space의 id로 접근하면 404를 낸다.

### S5. 알림 cron — 후속(부록 A)

P1에서 뺐다. 번호는 다른 단계의 참조를 지키려고 비워 둔다. 설계는 부록 A.

### S6. zip 내보내기

- `POST /api/company-admin/export { spaceId }`: `resolveRequestedSpaceContext(spaceId)` + ADMIN 이상이다. **deck 설치 상태와 `canUseDeck`을 보지 않는다**(만료·파기 예정 Space도 허용). 파기가 끝난 Space는 410을 낸다.
- 응답은 **URL 없는 목록(manifest)**이다. exportId, 문서 id·분류·제목·크기·발급일·만료일·민감·버전, 그리고 나눌 zip 묶음 계획을 준다. 묶음은 **zip 하나당 파일 500개·200MB 이하**로 나눈다. 20MB 파일 상한이 있어 한 파일이 묶음을 넘지 않는다.
- 파일 URL은 받아 오는 순간에 파일별로 발급한다. `POST /api/company-admin/export/file { spaceId, exportId, documentId }`는 권한을 다시 확인하고 **60초 서명 URL**을 준다. 발급할 때마다 `EXPORT` 기록을 남긴다(documentId·exportId 포함). 그래서 내보내기에 어떤 민감 파일이 포함됐는지 파일 단위로 남는다.
- 화면:
  - 묶음(1/N)마다 브라우저에서 `jszip`으로 파일을 받아 zip을 만들고 저장한다. 폴더는 분류별이다. 각 zip에 `목록.csv`를 넣는다.
  - 받지 못한 파일은 목록에 「다시 받기」 버튼으로 남는다. 그 파일만 다시 시도하거나 따로 묶어 받을 수 있다.
  - 같은 화면에 **파일별 개별 다운로드 목록**을 둔다. zip이 안 되는 환경(메모리·브라우저)에서도 파일을 하나씩 받을 수 있다.
  - 동시에 받아 오는 파일은 4개로 제한한다. 60초 URL이 기다리다 만료되지 않게, URL은 받기 직전에 발급한다.
- 진입점: deck 서류함의 「전체 내보내기」, 파기 안내 메일 링크(`/settings/billing?space=<spaceId>&export=company-admin` → 내보내기 대화상자. Space 지정 방식은 기존 구독 링크를 따른다), 구독 관리 화면의 해당 업무 행.

### S7. 미구독 파기 연동

- `src/lib/company-admin/purge.ts`
  - `count`: 모델별 건수.
  - `batch`: 트랜잭션 안에서 Company\* 행을 지우고 파일 경로를 `CompanyFileDeletion`에 기록.
  - `sweep`: 버킷 `{spaceId}/` 접두사를 전수 확인해 지운다. 끝나면 **2차 최종 sweep 예약**을 남긴다. `CompanyFileDeletion { spaceId, sweepPrefix: true, sweepCutoffAt: 파기 시작 시각 + UPLOAD_URL_TTL_SEC, claimableAt: now + UPLOAD_URL_TTL_SEC + 20분 }`이다. 파기 시작 시각은 미구독 파기면 `DeckDataPurge.startedAt`, Space 삭제면 그 정리 단계를 시작한 시각이다.
- 기존 purge의 DONE 전환 시점은 바꾸지 않는다. 2차 sweep은 DONE 뒤에 원장으로 따로 돈다.
- **「파기 중」 표시:** 미구독 파기는 기존 `DeckDataPurge.status`(APPROVED·RUNNING)를, Space 삭제는 `AccountDeletionJob`(stage ≠ DONE)을 그대로 표시로 쓴다. S4 upload-url·confirm이 이를 보고 거부한다. 이미 발급된 업로드 URL(2시간)로 1차 sweep 뒤에 올라온 파일은 2차 sweep이 지운다.
- **Space 삭제 경로:** `delete-user.ts`의 단독 Space 정리에서 `company-files` 1차 sweep 뒤 같은 2차 예약을 남긴다. 예약 행은 FK가 없어 Space가 지워져도 남는다. 작업 완료 판정(`DONE`) 전에 2차 sweep 결과 0개를 확인하도록 잔존 확인 목록에 `company-files`를 넣는다.
- `data-purge.ts`의 `PURGERS['company-admin']`을 등록한다. `examples`는 '회사 유형·서류함 파일', `extraNote`는 '파기 전 구독 관리 화면에서 서류함 전체를 내려받을 수 있습니다.'
- `purge-notice.ts`: deck이 회사 관리일 때 내보내기 링크 블록을 넣는다.
- 스위치(`DATA_PURGE_NOTICE_ENABLED`, `DATA_PURGE_ENABLED`)와 승인 절차(`purge-approve`)는 기존 그대로다.

### S8. 파일 정리 cron

- `GET /api/cron/company-admin-file-cleanup`(`*/30 * * * *`): `UPLOAD_URL_TTL_SEC + 20분` 넘은 PENDING을 원장으로 옮기고, `claimableAt`이 된 원장을 비운다(재시도 3회, 실패하면 Sentry).
- **2차 최종 sweep:** `sweepPrefix` 원장 행은 `{spaceId}/` 접두사 객체를 나열한다. **두 조건을 모두 만족하는 객체만 지운다.**
  1. 그 경로를 가진 `CompanyDocument` 행이 없는 고아 객체다.
  2. 객체 `created_at`이 `sweepCutoffAt`(파기 시작 시각 + 업로드 URL 유효기간) 이전이다.
- 그래서 재구독 뒤 새로 올린 파일은 보존된다(행이 있거나 생성 시각이 더 늦다). Space 삭제 경로에서는 Space가 없어 새 업로드가 불가능하므로 두 조건이 그대로 성립한다.
- 조건에 맞는 잔존이 0개면 행을 지우고, 남았으면 지운 뒤 행을 남겨 30분 뒤 다시 확인한다. 3회 넘게 남으면 Sentry로 보고한다. 파기 cron 다음 실행을 기다리지 않아도 30분 단위로 끝난다.
- 같은 cron이 하루 한 번(KST 03시 회차) `CompanyDocumentAccessLog` 중 `createdAt`이 2년 지난 행을 1,000건씩 지운다.
- 로그와 Sentry에는 경로를 남기지 않는다(문의 정리와 같은 원칙).

### S9. 화면

PRD §5 화면이다. `ui-plan` 시안(`docs/design/plans/company-admin-p1/`) 기준이고, `DESIGN.md`와 `workdeck-ui` 스킬을 따른다.

- 레이아웃: `app/d/company-admin/layout.tsx`에서 `requireDeckAccess(COMPANY_ADMIN_DECK_ID)`를 부르고 `DeckShell variant="company-admin"`으로 감싼다. 온보딩은 사이드바 없는 화면이라 `onboarding/`에 별도 레이아웃을 둔다(가드는 같게).
- `page.tsx`(`/d/company-admin`)는 `documents`로 redirect한다. 후속 홈이 이 자리를 쓴다.
- **온보딩 gate:** `documents/page.tsx`(서버)에서 `CompanyLegalProfile`이 없고 역할이 ADMIN 이상이면 `onboarding`으로 redirect한다. MEMBER는 redirect하지 않고 배너를 보인다. 설정·내보내기 화면에는 gate를 걸지 않는다. 프로필이 있는데 `onboarding`에 들어오면 설정으로 보낸다.
- **온보딩:** 손으로 만든 3단계 stepper(sales-content `wizard-stepper.tsx` 방식). 질문 행마다 안내 카드(Card)를 둔다. 데스크톱은 질문 옆 2열, 모바일은 질문 아래 `details` 「기준 보기」. 중간 답은 client state이고 마지막 「저장하고 서류함으로」에서 PUT 한 번.
- **설정:** 회사 유형 폼 한 화면(그룹 Card 3개, 「기준 보기」 접기). 「모름」 질문에 amber 「확인 필요」. MEMBER는 읽기 전용. 상호·사업자번호는 `CompanyProfile`에서 읽어 보이기만 한다.
- **서류함:** 검색 Input(디바운스 300ms, URL `q`), 문서 유형 Tabs(URL `kind`, 건수 표시, 모바일은 Select), 표. 추천 서류 중 없는 것이 있으면 표 위에 안내 줄. 만료 30일 안은 amber 「만료 D-N」.
- 사이드바는 한 그룹이다(서류함, 설정).
- 모바일: 서류 표는 카드형으로 접는다(기존 모바일 규칙).

### S10. MCP (읽기만)

- scope는 `company:read`이고, 역할 상한은 기존 규칙을 따른다.
- 도구는 하나다. `company_list_documents(q?, kind?)`: 비민감 ACTIVE 문서의 분류·제목·날짜만 준다. 메모와 파일 URL은 주지 않는다. 기한 도구는 후속.
- 쓰기 도구와 민감 문서 노출은 없다.

## 5. 테스트

| 층                                                                       | 내용                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 순수 함수 (`src/lib/company-admin/__tests__/`)                           | S2 테스트(질문 표시 규칙, 추천 서류·허용 분류 스냅샷), 안내 상수의 모든 질문에 출처 URL·`checkedAt`이 있는지, 내보내기 묶음 나누기(500개·200MB 경계)                                                                                                                                                                                                                                                                                                                                                                                               |
| 업로드 URL 부활 (dev, 실제 Storage)                                      | 미구독 파기와 Space 삭제 두 경로 각각: 파기 직전 업로드 URL 발급 → 1차 sweep 완료 → 그 URL로 업로드 → 2차 sweep에서 삭제·잔존 0. 「파기 중」 동안 upload-url·confirm → 409. **2차 sweep 전에 재구독하고 새로 업로드·확정한 파일은 보존**된다(행 있음). 행이 없어도 기준 시각 뒤에 생긴 객체는 보존된다                                                                                                                                                                                                                                             |
| 열람 기록 보존 (dev DB 통합)                                             | Space 삭제(탈퇴 경로) 뒤에도 기록이 남는다. 미구독 파기(batch) 뒤에도 남는다. 2년 지난 기록만 보관 cron이 지운다                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| API 라우트 (`app/api/company-admin/**/__tests__/`, mock 기반)            | 프로필 PUT은 ADMIN 이상(MEMBER 403), 검색 `q`가 제목·메모를 찾고 MEMBER 검색은 민감 문서 메모로 맞지 않음(메모로만 맞는 민감 문서 결과 0), MEMBER 응답에 민감 문서 메모 없음, 서명 URL 60초·매 요청 권한 재확인, 권한을 잃은 사용자의 URL 재요청 → 403, 내보내기 파일별 EXPORT 기록, MEMBER의 민감 문서 파일 요청 → 403, 다른 Space id → 404, 만료 Space 쓰기 → 402·내보내기 → 허용, 해지로 DeckInstance 비활성 → 내보내기 허용, 파기 완료 Space 내보내기 → 410, MEMBER의 민감 문서 새 버전 → 403, 20MB 초과·MIME 거부, confirm 전 객체 없음 → 400 |
| cron (`app/api/cron/company-admin-file-cleanup/__tests__/route.test.ts`) | CRON_SECRET 없으면 401, PENDING 정리 대기 시간, 2차 sweep 두 조건, 2년 지난 열람 기록만 삭제                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 파기 (`src/lib/company-admin/__tests__/purge.test.ts`)                   | count·batch가 모든 Company\* 모델을 덮는지(모델 목록 대조 테스트, 열람 기록은 보존 대상으로 명시), 원장 기록                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 대용량 내보내기 (dev, 실제 브라우저)                                     | 파일 600개·약 450MB(20MB 파일 포함) 서류함으로 Chrome·Safari(맥)에서 분할 zip을 받는다. 묶음 수, 빠진 파일 0, 중간 실패 파일 「다시 받기」, 개별 다운로드 목록 동작을 확인한다. 브라우저 조작은 GPT 작업자에게 맡긴다                                                                                                                                                                                                                                                                                                                              |
| 롤백 리허설 (dev)                                                        | 파일 20개 이상이 있는 상태에서 §8 R1~R4를 실제로 수행한다. 버킷 객체 0, 원장 0, 열람 기록 잔존을 확인한다. 중간(R3)에 일부러 실패시킨 뒤 같은 단계에서 재개되는지도 본다                                                                                                                                                                                                                                                                                                                                                                           |
| 수동 QA                                                                  | dev에서 새 Space로 deck 첫 진입 → 온보딩 redirect(ADMIN), MEMBER는 배너. PRD S1~S3 답으로 온보딩을 끝내고 추천 서류·분류 선택지를 확인한다. 안내 링크가 열리는지. 설정에서 수정. 업로드·메모·검색·버전·민감·내보내기 zip 열기, MEMBER 계정으로 민감 문서 차단과 검색 메모 제외를 확인한다. 모바일은 iPhone 미러링으로 본다(Codex 위임).                                                                                                                                                                                                            |
| 게이트                                                                   | `npm run lint`, `npm run build`, `npm test`(관련 파일)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

## 6. 검증 (완료 기준)

- 온보딩 안내 10개 질문의 기준 수치가 링크 원문과 같고 `checkedAt`이 적혀 있다(S2 구현 첫 단계 기록).
- 도그푸딩 Space("워크덱")에서 첫 진입 → 온보딩 → 서류함 흐름이 동작하고, 설정에서 고친 답이 분류 선택지에 반영된다.
- MEMBER 계정으로 민감 문서 파일을 열 수 없다(API 403, 화면에 버튼 없음).
- 파기 dryRun에서 `company-admin`이 `no_purger`가 아니라 건수와 함께 보고된다.
- 업로드 URL 부활·열람 기록 보존 통합 테스트가 통과한다.
- dev 대용량 내보내기와 롤백 리허설이 기록과 함께 끝났다.

## 7. 배포 순서

1. 워크트리 → develop PR(머지 즉시 main 릴리스 정책, 메모 `feedback_worktree_release_flow`)
2. 운영 `company-files` 버킷 생성(S0, 승인 후)
3. main 배포. `prisma migrate deploy`가 스키마와 DeckApp 등록을 자동 적용한다.
4. 어드민에서 "워크덱" Space에 deck을 켠다. `released`는 false 그대로다.
5. 에디가 온보딩을 직접 끝내 보고 안내 문구를 확인한다.

## 8. 롤백

**코드 버그만 고치는 경우**(데이터는 유지): 해당 커밋을 revert하거나 고쳐서 다시 배포한다.

**기능 전체를 걷어 내는 경우**는 순서를 고정한다. 각 단계는 다시 실행해도 안전하게(멱등) 만든다. 실패하면 **같은 단계부터 다시 시작**한다. 진행 상황은 `docs/decks/company-admin/guides/rollback.md` 체크리스트에 단계별 시각·결과로 적는다.

| 단계                  | 할 일                                                                                                                                                                                                                                                                                                 | 완료 확인                                | 실패하면                                                                                      |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------- |
| R1 쓰기 중지          | env `COMPANY_ADMIN_WRITES_DISABLED=1`. 모든 쓰기 API(업로드 URL 발급, 프로필 저장 포함)가 503을 낸다. 읽기·내보내기는 그대로 둔다.                                                                                                                                                                    | 쓰기 API 503, 새 PENDING 0               | env 재확인 후 R1 반복                                                                         |
| R2 내보내기 안내      | 서류가 있는 Space의 OWNER·ADMIN에게 내보내기 링크 메일을 보내고 7일 기다린다. 도그푸딩 Space는 직접 받는다.                                                                                                                                                                                           | 대상 Space 목록과 발송 기록              | 실패 수신자만 재발송                                                                          |
| R3 파일 비우기        | 관리 스크립트(dry-run 기본)로 모든 CompanyDocument(ACTIVE·PENDING·이전 버전) 경로를 `CompanyFileDeletion`에 옮긴다. 정리 cron이 원장을 비운다. 그 다음 버킷 `{spaceId}/` 접두사 전수 sweep을 한다.                                                                                                    | 원장 0건, 버킷 객체 0개(목록 API로 확인) | 원장이 남으면 cron을 한 번 더 돌리고, 같은 스크립트로 R3을 다시 실행한다                      |
| R4 cron·스키마 내리기 | R3 확인이 끝난 뒤에만 한다. `vercel.json`에서 정리 cron을 뺀다. 코드를 revert한다. 새 마이그레이션(`migrate dev`로 생성, `migrate deploy`로 적용)으로 Company\* 테이블을 지운다. **`CompanyDocumentAccessLog`와 그 2년 보관 삭제 작업은 남긴다**(보관 의무). 빈 버킷을 지운다. `PURGERS` 항목을 뺀다. | 마이그레이션 적용, 열람 기록 잔존        | 마이그레이션 실패 시 코드 revert를 되돌려 R3 이전 상태로 돌아간다. 데이터가 없으므로 안전하다 |

- `migrate reset`과 운영 DB 직접 SQL은 쓰지 않는다.
- dev에서 파일이 있는 상태로 R1~R4 리허설을 한다(§5).

## 9. 위험

| 위험                                                    | 완화                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 온보딩 안내 기준이 틀리거나 낡아 사용자가 잘못 답한다   | 1차 출처 수치만 싣고 2차 수치는 빼고 "세무사와 확인"으로 안내한다. 카드마다 출처 링크와 "참고용·확인일"을 단다. 「모름」을 허용한다. 해마다 1월과 세법 개정 시 출처를 다시 확인한다(`guides/onboarding-guides.md`). 답은 P1에서 분류·추천에만 쓰므로 틀려도 피해가 작다. |
| 민감 서류 유출                                          | 비공개 버킷, 60초 서명 URL과 매 요청 권한 재확인, 서버 역할 판정, URL 발급 기록, 메일·로그에 경로 없음. 한계: 권한 변경 후 60초 안의 기발급 URL.                                                                                                                         |
| 브라우저 zip이 큰 서류함에서 느리거나 실패한다          | 파일 20MB, zip 하나당 500개·200MB로 나눈다. 실패 파일 「다시 받기」와 개별 다운로드 목록을 둔다. dev 대용량 시험을 한다. 그래도 부족하면 서버 비동기 zip(버킷에 저장)으로 바꾼다.                                                                                        |
| 만료 Space 내보내기 경로가 엔타이틀먼트 가드를 우회한다 | 읽기 전용(목록과 파일별 60초 URL)만 준다. ADMIN 이상만 쓴다. 파기 완료 후에는 410을 낸다. 쓰기 API는 모두 `assertDeckWritable`를 유지한다.                                                                                                                               |

## 10. 하지 않는 것

PRD §2 비목표와 같다. 세금 신고·계산, 세금계산서 발행, 비밀번호·인증서 저장, 외부 연동·스크래핑, 인사·급여, 공개. 기한 캘린더·알림·홈은 후속(부록 A). 법인 메뉴와 가입 서비스 목록은 P2다.

## 11. 구현 전에 정할 것

1. **과금:** `BillingDeckProduct.monthlyPrice` 예정가(FREE_BETA로 시작해도 값이 필요)와 유료 전환 시점. 에디가 결정한다.
2. **PRD §12 열린 질문:** 온보딩 「나중에 하기」 허용 여부, 도그푸딩 Space 범위.
3. **운영 버킷 생성 승인(S0).**
4. **유료 해지 파기(관리 세션):** 공통 파기 판정이 `paid_before`를 막고 있어, 유료 구독 뒤 해지한 Space의 30일 파기(Q2)는 이 계획 범위 밖이다. 공통 판정을 고칠지와 그 시점을 정해야 한다.
5. **후속 기한·알림 범위:** 캘린더 연동 검토와 함께 에디가 정한다(부록 A). 건보 보수총액 통보 시행일 확인도 그때 한다.

## 12. 공개(released=true) 선행 조건

P1 구현과 도그푸딩은 막지 않는다. 다만 아래가 끝나기 전에는 공개하지 않는다.

1. **유료 해지 Space 파기(관리 세션 별도 과제):** 공통 파기 판정(`judge()`의 `paid_before`)을 바꿔, 유료 해지 Space의 파기 시작 시점(기준 시각, 재구독·미결제 경계)을 정한다. 회사 관리 Space로 안내 → 승인 → 실제 삭제까지 통합 테스트한다. PRD §9의 30일 파기 약속은 공개 시점부터 적용한다.
2. **개인정보처리방침 점검:** 새 처리 항목, 열람 기록 2년, 30일 파기(PRD §9).
3. **도그푸딩 성공 지표 충족:** PRD §10.
4. **온보딩 안내 출처 재확인 기록:** S2 구현 첫 단계의 대조 결과.
5. **에이전트 권한 화면에 「회사 관리」(읽기) 줄 추가:** `agent-tokens-card.tsx`의 `DECK_ROWS`는 deck 설치와 무관하게 모든 사용자에게 보여 비공개 동안 뺐다(PR ③). 그동안 `company:read`는 발급 화면에서 고를 수 없다.

### PR ③ 구현 메모 (2027-01-02)

- 파기 중 확인은 `DeckDataPurge` APPROVED·RUNNING, `AccountDeletionJob` DONE·BLOCKED 외 단계다(BLOCKED는 종료 상태라 409가 풀리지 않아 뺐다). 탈퇴 쪽 `soloSpaceIds`는 DB 삭제 단계에서야 채워져 사실상 효과가 없다 → PR ④ 2차 sweep이 덮는다.
- 민감 표시를 켜면(PATCH·민감한 새 버전 확정) 이전 버전까지 같이 잠근다. 같은 분류 새 버전은 이전 버전의 표시를 잇는다. MEMBER는 민감 기본 분류로 첫 업로드·분류 이동 모두 403.
- 확정(confirm)은 이전 버전 행을 `FOR UPDATE`로 잠그고, 다른 새 버전이 먼저 확정됐으면 409.
- 삭제 시 확정 전 새 버전 파일은 업로드 URL 만료 뒤 지우도록 원장에 따로 남긴다. 지운 서류의 업로드 URL이 아직 살아 있으면 같은 경로에 다시 올라올 수 있어, 만든 지 2시간 20분이 안 된 ACTIVE 서류도 만료 뒤 한 번 더 지우도록 원장에 남긴다(PR ④에서 보완 — 처음엔 2차 sweep이 덮는다고 적었으나 2차 sweep은 Space 파기·탈퇴 때만 예약된다).
- MCP `q`는 제목만 찾는다(메모 비노출). 「전체 내보내기」 버튼은 PR ④까지 비활성.
- **dev 실환경 확인:** 서명 업로드 성공, `.info()` 크기 = 원본, `text/html` 거부(버킷 MIME 제한), 한글 파일명 내려받기(`filename*=UTF-8''…`), 60초 링크 65초 뒤 400, 삭제 뒤 객체 없음. dev DB에서 `FOR UPDATE` 동작, 이전 버전 단독 삭제는 NO ACTION으로 막히고 체인 한 문장 삭제는 됨(트랜잭션 되돌림, 잔존 0).

### PR ④ 구현 메모 (2027-01-02)

- 내보내기 manifest는 이전 버전까지 ACTIVE 전체를 준다(파기가 이전 버전까지 지우므로). 410은 파기 DONE 기록이 있고 ACTIVE 서류가 0건일 때만 — 재구독 뒤 새 서류는 내보낼 수 있다.
- 구독 관리 행의 「서류 내보내기」는 `LOCKED`·OWNER일 때만 보인다(FREE_BETA 도그푸딩 중에는 안 보임). 만료 Space의 ADMIN은 `?export=company-admin` 직접 링크로 들어온다. 작업 공간 전환 실패 시 `export` 파라미터도 지운다.
- **계획과 다름(S7):** 계정 탈퇴는 1차 sweep 뒤 버킷이 비면 DONE으로 넘어가고, 2차 sweep 결과를 기다리지 않는다. 2차 예약 행은 Space 삭제 트랜잭션 안에서 남기고 FK가 없어 남으므로, 탈퇴 작업을 30분 단위 cron에 묶지 않으려고 이렇게 했다.
- 삭제 API는 만든 지 2시간 20분이 안 된 ACTIVE 서류 경로도 만료 뒤 한 번 더 지우도록 원장에 남긴다(PR ③ 메모의 틈 보완). 내보내기 화면은 받은 크기가 `sizeBytes`와 다르면 실패로 센다.
- 롤백 R4: 열람 기록 2년 삭제가 같은 정리 cron 안에 있어 cron은 남기고 파일 처리 부분만 걷어 낸다(가이드에 기록).
- **dev 실환경 확인:**
  - 버킷이 없어도 `list`·`remove`가 빈 결과로 오류 없이 끝난다. 운영 버킷 생성 전에 main에 배포돼도 계정 삭제가 막히지 않는다.
  - 서명 URL에 CORS `*`가 붙는다. `list`는 `created_at`을 주고, 폴더 항목은 `id=null`이다.
  - 2차 sweep 실제 파일:
    - 기준 시각 뒤에 생긴 고아 파일은 보존된다.
    - 기준 시각 전에 생긴 고아 파일은 지운다.
    - 행이 있는 파일은 보존된다.
    - 남은 파일이 없는 회차에 예약 행을 지운다.
  - 롤백 R3 리허설(파일 21개+고아 1개):
    - dry-run 21/22, `--apply` 뒤 원장 1건, cron drain, 재실행 뒤 원장 0·객체 0.
    - 열람 기록은 남았다.
    - R1(env 스위치)은 jest로만 확인했다.
- **통합 테스트(dev 실 DB·Storage):** `src/lib/company-admin/__tests__/purge.e2e.test.ts`(`jest -c jest.config.e2e.ts`)
  - 미구독 파기와 계정 삭제 두 경로 모두, 파기 직전 발급한 업로드 URL로 1차 sweep 뒤 올린 파일을 2차 sweep이 지우고, 열람 기록은 남는다.
  - 롤백 R3은 두 번째 Space에서 실패를 주입한 뒤 다시 실행하면 이어서 끝난다.
  - 기존 `delete-user.e2e`·`data-purge.e2e` 17건도 통과한다.
- **R4 리허설 안 함:** 공용 dev DB에서 Company\* 테이블을 지우면 다른 브랜치가 깨진다. R4는 운영 롤백 때 가이드대로 한다.
- 미확인: 브라우저 실제 분할 zip(600개·450MB, Chrome·Safari), 파기 안내 메일 실발송 모양.

## 부록 A. 후속(보류): 기한·알림 — 캘린더 연동 검토와 함께

2027-01-02 에디 결정으로 P1에서 뺐다. 착수할 때 이 설계를 출발점으로 쓰고, 규칙 출처와 일정(2027·2028)을 다시 확인한다. 캘린더 연동 방식에 따라 알림 경로는 바뀔 수 있다. 추가할 모델은 PRD §8.4(`CompanyDeadlineState`, `CompanyNoticeBatch`), 추가할 파일은 `rules.ts`·`schedule.ts`·`holidays.ts`·`applicability.ts`·`notices.ts`, API `deadlines`·`deadlines/state`, cron `company-admin-notices`다. 그때 S7 정리 cron에 알림 재전송·정체 배치 정리를 더하고, 롤백 R1·R4에 알림 스위치와 cron을 다시 넣는다.

### A.1 기한 규칙 엔진 (순수 함수, TDD)

- `rules.ts`: PRD §8.2의 21개 규칙을 PRD §8.1 형식으로 둔다(연 여러 번 기한은 `dates` 목록, 제도 시작은 `validFrom`). 모든 규칙에 `source.url`, `grade: "1차"`, `checkedAt: "2027-01-01"`이 있다.
- `schedule.ts`: `occurrences(rule, profile, from, to) → { ruleId, occurrenceKey, nominalDate, dueDate }[]`. KST 날짜 문자열로만 계산한다(`src/lib/date-range.ts`의 KST 헬퍼 재사용). 결산월 기준 규칙은 `fiscalYearEndMonth`로 계산하고, 순연은 주말과 `holidays.ts`로 한다.
- `applicability.ts`: `applies(rule, profile) → "YES" | "NO" | "UNKNOWN"`. 사용자의 "해당 없음"(occurrenceKey `*`)과 그 회차의 완료·해당 없음 상태를 합친다. 판정 원칙은 PRD §8.1이다: 직원 있음 → 원천징수 지급 있음, 면세 → 부가세 제외, 성실신고 YES/NO/UNKNOWN 분기.
- 공휴일 데이터가 없는 해의 회차는 원칙일 + 「확인 필요」로 낸다.
- PRD §8.3 목록은 `NOT_YET_COVERED` 상수로 두고, 기한 화면 아래 「아직 포함하지 않은 의무」에 날짜 없이 보여 준다.
- **테스트:** 규칙마다 2027 실제일이 PRD §8.2(= 리서치 캘린더)와 같은지 본다. 예: 원천세 1/11·4/12·7/12·10/12, 간이지급명세서 2/1·3/2·8/2·11/1, 부가세 4/26·7/26. 프로필 조합 세 가지(PRD S1~S3)의 기한 목록 스냅샷도 본다. 결산월 6월 법인의 법인세가 9/30인지도 확인한다.
- **추가 테스트:** 원천징수 질문에 답하지 않고 "직원 있음"만 답한 S2에서 원천세 카드가 나오는지. 면세 법인에 부가세 카드가 없는지. 고용·산재 월 보수의 첫 회차가 3/2이고 2/1 카드가 없는지. 성실신고 UNKNOWN에서 3/31·5/31이 안내와 함께 나오는지. 2028년 회차가 「확인 필요」인지.

### A.2 알림 cron

- `GET /api/cron/company-admin-notices`: `withCronRun(path, handler, 'cron-secret')`로 감싼다(`src/lib/cron/with-cron-run.ts`). 스케줄은 `10 23 * * *`(매일 08:10 KST)로, 기존 cron 시각과 겹치지 않는다.
- 스위치 env는 `COMPANY_ADMIN_NOTICE_ENABLED === '1'`이고 기본은 꺼짐이다. 꺼져 있으면 dryRun 결과만 CronRun detail에 남긴다. `?dryRun=1`을 지원한다.
- 대상: deck이 설치돼 있고 `canUseDeck`이 true인 Space. 알림 시점은 고정값이다. 기한은 D-7·D-1, 서류 만료는 D-30·D-7이다. 완료·해당 없음 회차는 뺀다. 「확인 필요」 회차는 D-7 한 번만, "확인 필요" 문구로 보낸다.
- **선정은 창(window) 방식이다.** 시점(offset)에 이미 도달했고, 기한이 아직 지나지 않았고, 그 시점 알림을 아직 못 받은 경우에 보낸다. 예를 들어 D-7에 cron이 빠지면 D-6에 보낸다. D-7과 D-1이 같은 날 겹치면 가까운 것 하나만 보낸다.
- **발송 단위는 (Space, 수신자, 채널, KST 날짜) 배치다.** 개별 알림을 claim하지 않는다. 한 사람에게 그날 보낼 알림을 한 통으로 묶고, 그 배치 행을 claim한다.
- **알림 ID(itemKey):** `ruleId@기한일@offset` 또는 `doc:{documentId}@만료일@offset`이다. 같은 수신자·채널의 기존 배치(상태 무관) `itemKeys`에 이미 있는 ID는 후보에서 뺀다(`hasSome`).
- **claim:**
  1. 후보가 있으면 본문(subject·html·text)을 **claim 시점에 확정**한다. `bodyHash`(sha256)와 `idempotencyKey = company-notice:{spaceId}:{recipientKey}:{kstDate}`를 만든다.
  2. `CompanyNoticeBatch`를 `CLAIMED`로 insert한다. unique 충돌(P2002)이면 다른 실행이 잡은 것이므로 건너뛴다.
  3. `withCronRun`에는 동시 실행 잠금이 없으므로, 이 unique insert가 유일한 중복 방지선이다.
  4. 같은 날 배치가 이미 있으면 그날 늦게 생긴 알림은 다음 날 배치로 간다. 창 선정이 기한일까지 살아 있으므로 D-1 알림은 D-0에라도 나간다.
- **메일 발송과 결과 처리:** `sendEmailWithId`(`src/lib/email/send.ts`, 던지지 않고 `{ ok, status, code }`를 돌려준다)에 배치의 본문과 `idempotencyKey`를 넘긴다. 메일 레이아웃은 `renderEmail`(`src/lib/email/layout.ts:103`)이고, 받는 사람은 Space의 OWNER·ADMIN이다.

  | 결과                                                                             | 분류      | 처리                                                 |
  | -------------------------------------------------------------------------------- | --------- | ---------------------------------------------------- |
  | `ok: true`                                                                       | 성공      | `SENT`, sentAt·resendId 기록, 본문 삭제(해시는 남김) |
  | `status` 4xx(409 제외), `code: 'no_api_key'`                                     | 확정 실패 | 배치 행 삭제. 다음 실행에서 새 배치로 다시 만든다    |
  | `status: null`(타임아웃·네트워크), 5xx, 409(`concurrent_idempotent_requests` 등) | 결과 모름 | `UNCERTAIN`, attempts=1                              |

- **UNCERTAIN 재전송:** 30분마다 도는 정리 cron(S8)에서 한다.
  - 대상: UNCERTAIN이고 attempts=1이며 claim 후 23시간이 안 된 배치. `updateMany where attempts=1 → attempts=2`로 한 실행만 잡는다.
  - 저장된 **같은 본문·같은 key로 한 번** 재전송한다. Resend가 같은 key를 중복 제거한다(key 유효 24시간).
  - 성공이면 `SENT`, 실패면 `FAILED`로 두고 CronRun detail과 Sentry 보고에 넣는다. 23시간이 지난 UNCERTAIN은 재전송하지 않고 `FAILED`로 둔다(key가 만료돼 중복 제거를 믿을 수 없다).
- **멈춘 CLAIMED:** claim 뒤 결과 기록 전에 프로세스가 죽으면 행이 CLAIMED로 남는다. attempts=1이고 claim 후 10분 넘은 CLAIMED는 UNCERTAIN과 같이 다룬다(재전송을 잡을 때 attempts=2와 갱신 시각을 기록한다. attempts=2에서 다시 멈추면 S8이 FAILED로 정리한다. 같은 본문·key로 한 번). 그래서 메일은 "발송 직후 죽으면 누락"이 아니라 한 번 더 시도한다.
- **Slack:** `sendSpaceNotification({ spaceId, text, blocks })`(`src/lib/slack/send-notification.ts:131`)를 쓰고, Space 채널이 없으면 건너뛴다. 같은 배치 구조(recipientKey `slack`)를 쓴다. Slack에는 idempotency key가 없어서 결과 모름과 멈춘 CLAIMED는 재전송하지 않고 `FAILED`로 보고한다(중복 게시보다 누락을 택한다). 확정 실패는 메일과 같이 행을 지운다.
- 일부 실패: 배치가 수신자별이라 OWNER·ADMIN 중 한 사람의 실패는 그 사람 배치만 영향받는다.
- 메일·Slack 본문에는 서류 파일명만 넣고 내용이나 경로는 넣지 않는다.

### A.3 정리 cron에 더할 것

- 같은 cron이 알림 UNCERTAIN·멈춘 CLAIMED 재전송(A.2)을 한다.
- **정체 배치 정리:** attempts=2(재전송을 이미 잡은 배치)이면서 CLAIMED 또는 UNCERTAIN 상태로 10분 넘게 머문 배치는 `FAILED`로 바꾸고 Sentry에 보고한다. 재전송 도중 프로세스가 죽은 경우다. 다시 보내지 않는다.

### A.4 테스트

| 층                      | 내용                                                                                                                                                                                                                                                                                                                   |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 순수 함수               | 규칙별 2027 실제일, 프로필 조합 3종 스냅샷, 결산월 변형, 순연(주말·공휴일), 적용 판정 UNKNOWN, A.1 추가 테스트 5종, 알림 창 선정(D-7·D-1·D-30·D-7, 완료 제외, 중복, cron 누락 다음 날 발송, D-1 메일 실패 후 D-0 재발송, 일부 수신자만 재발송)                                                                         |
| 알림 배치 (dev DB 통합) | 두 실행이 동시에 같은 수신자의 알림 여러 개를 처리 → 배치 1건·발송 1회. 4xx → 배치 삭제 후 새 배치. 타임아웃·5xx → UNCERTAIN → 같은 본문 해시·같은 key로 재전송 → SENT / FAILED. 멈춘 CLAIMED(10분) 재전송 1회. 23시간 넘은 UNCERTAIN → FAILED. attempts=2 정체 → FAILED·Sentry. Slack 결과 모름 → FAILED, 재게시 없음 |
| 배포                    | 알림 cron dryRun 확인 → 에디 확인 → `COMPANY_ADMIN_NOTICE_ENABLED=1`                                                                                                                                                                                                                                                   |
