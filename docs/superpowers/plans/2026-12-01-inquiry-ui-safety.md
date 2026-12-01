# 문의 관리 UI 1단계 — 안전 수정·디자인 규칙 맞추기

- 작성: 2026-12-01, 브랜치 `fix/inquiry-ui-safety`(origin/develop 기준)
- 배경: 문의 관리 화면 전체 점검(코드 14개 파일 + 운영 「의식주의」 캡처 데스크톱·390px 20장). 화면 배치·흐름을 바꾸는 개선(모바일 문의함 카드, 답장 경고 정리, 설정 공통 탭 재배치, 대화창 미리보기)은 2단계로 `ui-plan` 시안 합의 뒤 진행한다. 이 계획은 배치를 바꾸지 않는 수정만 다룬다.

## 목표

운영자가 실수로 편집 내용을 잃거나 되돌릴 수 없는 작업을 가볍게 누르는 경로를 막고, 문의 관리 화면을 `DESIGN.md` 규칙에 맞춘다.

## 변경

### A. 안전 수정

1. **초안 다시 만들기 덮어쓰기 확인** — `src/components/inquiry/inquiry-draft-panel.tsx`
   - 편집창 `body`가 `initialBody(c)`와 다르면 [초안 다시 만들기] 클릭 시 AlertDialog「고친 내용이 사라집니다. 새 초안으로 바꿀까요?」. 같으면 지금처럼 바로 실행.
2. **되돌릴 수 없는 확인 버튼 destructive 스타일**
   - `inquiry-delete-button.tsx`(문의 삭제), `inquiry-mailbox-card.tsx`(연결 해제 확인 — 해당 AlertDialog만), `inquiry-draft-panel.tsx` 결과 불명 복구 다이얼로그의 RELEASE(「다시 보낼 수 있게」)일 때만 `className={buttonVariants({ variant: 'destructive' })}`. MARK_SENT는 그대로.
3. **저장 안 한 편집 이탈 경고**
   - `inquiry-settings-brand.tsx`: 브랜드 Select 변경 시 현재 편집이 저장본과 다르면 확인(「저장하지 않은 변경이 있습니다. 버리고 이동할까요?」), 취소하면 선택 유지.
   - `inquiry-form-editor.tsx`: dirty 판정(기준 직렬화 값과 비교) → [← 폼 관리] 클릭 시 같은 확인, `beforeunload` 등록(dirty일 때만, 정리 함수로 해제). 저장 중에는 [← 폼 관리]를 비활성화한다. 저장 성공 시 **요청에 보낸 스냅샷**으로 기준값을 갱신(저장 중 추가 편집은 dirty로 남음). 새 폼 생성 성공 직후 `router.replace` 전에 기준값을 갱신해 경고가 뜨지 않게 한다. 저장 실패 시 기준값 유지.
   - 브라우저 뒤로 가기(App Router 내부 이동)는 막지 않는다 — Next.js에 공식 차단 API가 없어 범위 밖.
4. **보관 기간 단축 확인** — `inquiry-settings.tsx`
   - 저장 시 새 기간 < 저장된 기간이면 AlertDialog「보관 기간을 N개월로 줄이면, 마지막 처리 후 N개월이 지난 문의의 고객 이름·연락처·원문이 매일 새벽 파기 작업에서 차례로 지워집니다. 지워진 내용은 되돌릴 수 없습니다.」 확인 후 저장. 늘리거나 같으면 바로 저장.
   - 근거: `src/lib/inquiry/retention.ts` — 기준은 `lastHandledAt`(없으면 접수 시각), 발송 중·일부 결과 불명은 제외, 배치 제한이 있어 한 번에 다 지워진다는 보장이 없으므로 시점·대상을 단정하지 않는다.
5. **웹 발송 확인창의 메일함 = 실제 발송 메일함** (Codex 지적, 기존 결함)
   - 지금 상세 API(`app/api/d/inquiry/conversations/[id]/route.ts:145-158`)의 `senderMailbox`는 승인 요청이 있으면 그 요청에 묶인 메일함인데, 웹 발송(`src/lib/inquiry/reply.ts:54`)은 현재 설정으로 다시 정한다. 설정이 바뀌면 확인창 주소와 실제 발신 주소가 다를 수 있다.
   - API에 `replyMailbox`(현재 `resolveReplyMailboxId` 결과, 같은 select) 추가. 패널의 편집창 아래 발신 줄·발송 확인창·「다시 연결」 경고는 `replyMailbox`를 쓴다. 결과 불명 복구 다이얼로그(이미 나간/나갔을지 모르는 요청)는 기존 `senderMailbox`(묶인 값) 유지.
   - 테스트: 라우트 테스트에 승인 요청 묶인 메일함 A·현재 설정 B일 때 `senderMailbox=A`, `replyMailbox=B` / 현재 설정 없음이면 `replyMailbox=null`.
6. **발송 확인 문구 고장** — `inquiry-draft-panel.tsx` 발송 확인창의 `<SenderLine/>합니다.` 가 메일함 없을 때 「…응대 설정에서 연결합니다」로 깨짐 → 메일함 없을 때는 「발신 메일함이 연결되지 않아 보내지 못할 수 있습니다.」 별도 문장.

### B. DESIGN.md 규칙 맞추기 (값만 교체)

6. 페이지 제목 `text-2xl font-bold tracking-tight`로 통일: `app/d/inquiry/page.tsx`, `forms/page.tsx`, `settings/page.tsx`, `inquiry-form-editor.tsx` h1, `inquiry-detail.tsx` h1(상세는 사람 이름이라 `text-xl` 유지 여부는 검토 — 규칙 우선으로 `text-2xl font-bold tracking-tight`).
7. 폼 편집 섹션 h2 `text-sm font-semibold` → 카드 헤더 성격이므로 `text-sm font-medium`.
8. 상태 색 `dark:` 짝·조합: `inquiry-draft-panel.tsx` 분석 실패 배지, `inquiry-mailbox-card.tsx` amber 배지(`border-amber-300`→`-200` + bg·dark), `public-inquiry-form.tsx` `text-emerald-600`에 `dark:text-emerald-400`, `inquiry-inbox.tsx` 분석 실패 배지 bg·dark 짝.
9. 「확인이 필요한 내용」(AI 초안 missingInfo·웹 확인 필요) 표시 빨강 → amber(주의). 패널 Alert와 발송 확인창 안 상자 둘 다. 진짜 실패(마지막 발송 실패·분석 실패)는 빨강 유지.
10. 접근성: `public-inquiry-form.tsx` 진행 단계 `<p aria-label>` 제거, `inquiry-form-editor.tsx` 「대화 시작」 Switch의 중복 `aria-label` 제거(Label htmlFor 유지), `public-inquiry-chat.tsx` 닫기 `<X />`에 `aria-hidden`.
11. 빈 상태 다음 행동: `inquiry-forms-list.tsx` 폼 0개일 때 [새 폼] 링크 버튼.

## 하지 않는 것 (이유)

- 메일함 없음·재인증 필요 시 [발송] 비활성: 화면의 메일함은 기존 승인 요청에 묶인 값이고, 웹 발송(`src/lib/inquiry/reply.ts:54`)은 현재 설정으로 다시 정한다. 비활성화하면 실제로 보낼 수 있는 경우까지 막는다. 메일함이 정말 없으면 서버가 요청 전 실패(`InquirySendPreRequestError` → IDLE)로 안전하게 막는다.
- 오류 화면 [다시 시도] 버튼 일괄 추가, 로딩 표시 통일, 공개 폼·대화창 말투 통일, 페이지 패딩 `p-4 sm:p-6`: 2단계 시안에서 같이 정한다.
- Slack 채널 이름 선택: 연동 API 필요, 별도 작업.

## 단계

1. 위 A·B를 파일별로 수정(구현: sonnet 서브에이전트, 검토: opus).
2. 테스트: 기존 `src/components/inquiry/__tests__/` 갱신 + 추가
   - 초안 다시 만들기: 편집 안 함 → 바로 POST, 편집함 → 확인창 뒤 POST.
   - 보관 기간: 12→3 저장 시 확인창, 3→12는 바로 저장.
   - 설정 브랜드 전환: 편집 후 전환 시 확인창, 취소하면 이전 브랜드 유지.
   - 폼 편집 [← 폼 관리]: dirty일 때 확인창, 저장 성공 뒤엔 확인창 없음, 저장 실패 뒤엔 확인창, 저장 중 비활성.
   - 상세 라우트: `replyMailbox` vs `senderMailbox` 구분(위 5).
3. `npm test -- src/components/inquiry --runInBand`, `NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck`, 바꾼 파일 `npx eslint`·`npx prettier --write`, `npm run build`.
4. 라이브 작업대(dev, QA Space)에서 데스크톱·390px 캡처 확인 — 화면 조작은 GPT 위임.
5. develop PR → 머지 → main 릴리스.

## 검증

- 위 테스트가 확인창 유무를 고정한다.
- 상태 색·제목은 diff로 클래스만 바뀐 것 확인, 캡처로 겹침·넘침 없는지 확인.

## 롤백

스키마 변경 없음. API는 응답 필드 하나 추가(하위 호환). 문제 시 PR revert.
보관 기간 확인창은 안내만 바꾼다 — 단축을 저장한 뒤 새벽 파기 전이면 기간을 되돌려 막을 수 있지만, 파기된 데이터는 revert로 복구되지 않는다.

## Codex 리뷰 반영 (2026-12-01)

- 지적 3건 — 반영 3, 보류 0: 파기 문구 단정 제거(4), 웹 발송 메일함 구분(5 신설), 폼 저장 중·후 dirty 경계(3·테스트).
