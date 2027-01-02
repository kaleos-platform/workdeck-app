# 응대 지식 「답 못한 질문」 오른쪽 패널 처리

시안: `docs/design/plans/inquiry-gap-panel/wireframe.html` (desktop.png·mobile.png). 에디 합의 01-02.

## 목표

「답 못한 질문」을 줄 단위 펼침에서 **오른쪽 패널**로 옮긴다. 패널 안에서 기존 항목을 보고 고치거나 새로 쓰고, 저장 전에 테스트하고, 해결하거나 무시한다.

## 에디 결정 (01-02)

- 목록 줄에서 빼는 것: 불릿(missingInfo)과 「지금 지식으로 테스트」 버튼. 불릿은 패널에서도 보이지 않는다. 줄을 누르면 오른쪽 패널이 열린다. 모바일은 전체 화면 시트다.
- 패널 구성:
  - 「비슷한 기존 항목」이 있으면 가장 비슷한 항목을 골라 그 내용을 편집 칸에 불러온다. 없으면 새 항목 작성으로 연다. 「새 항목으로 추가」로 바꿀 수 있다.
  - 구분(공개 FAQ/내부 지식) 옆 ⓘ 툴팁.
  - 주제: 새 항목일 때 AI 추천 1회(「추천: … · 적용」).
  - 「테스트」는 저장 없이 작성 중인 내용으로 돌린다. 「저장」 뒤에도 패널을 닫지 않고 계속 고친다.
  - 저장 뒤 다시 테스트해서 답이 나오면 「해결됨으로 처리」.
  - 「무시」는 패널 아래 왼쪽에 둔다.
- 「항목 보강」 버튼은 없앤다(패널이 같은 일을 한다). 「항목」 탭의 추가·수정 팝업(`InquiryKnowledgeEditor`)은 그대로 둔다.
- 비슷한 항목 찾기는 무료 글자 비교로 한다. 테스트 결과가 나오면 근거로 쓰인 항목(resolveItemIds·candidateItemIds)을 맨 앞에 둔다. 주제 추천만 AI를 쓴다.

## 동작 규칙

- **테스트 버튼:**
  - 편집 칸이 DB 상태와 같으면(막 저장했거나 안 고침) `POST /api/d/inquiry/knowledge/gaps/[id]/test`를 부른다. 이 테스트는 gapAt·snapshotHash·resolveItemIds를 돌려주므로 「해결됨으로 처리」가 가능하다.
  - 고친 내용이 있으면 `POST /api/d/inquiry/knowledge/test`(draft·editingId·conversationId)를 부른다. 결과는 미리보기만이고 「저장하면 해결할 수 있어요」라고 안내한다.
  - 두 엔드포인트 모두 기존 그대로 쓴다(새 API 없음).
- **내부 지식:** 고객 대화창이 쓰지 않아 테스트를 지원하지 않는다. 테스트 버튼을 비활성화하고 이유를 한 줄 적는다. 새 내부 지식을 저장하면 지금처럼 곧바로 해결로 기록한다(`deferGapResolve` 없이 POST).
- **저장:**
  - 기존 항목: `PATCH /api/d/inquiry/knowledge/[id]`. 질문은 건드리지 않는다. 저장 뒤 gap 테스트를 자동으로 한 번 돌린다.
  - 새 공개 항목: `POST`에 `sourceConversationId`와 `deferGapResolve: true`를 보낸다. 바로 해결하지 않고, 저장 뒤 gap 테스트를 자동으로 돌린다.
  - 저장이 끝나면 패널 안 편집 대상이 새 항목(반환 id)으로 바뀐다. 다음 저장은 PATCH다.
  - 연락처 확인(422 CONTACTS_CONFIRM) 체크 흐름은 편집기와 같다.
- **해결됨으로 처리:** 기존 `PATCH gaps/[id]`에 `{ handled: true, itemId, gapAt, snapshotHash }`를 보낸다. 성공하면 패널을 닫고 목록을 새로 고친다.
- **무시:** 기존 `PATCH gaps/[id]`에 `{ handled: true }`를 보낸다.
- **닫기:** 저장하지 않은 변경이 있으면 기존 편집기처럼 「저장하지 않고 닫을까요?」를 확인한다.
- **비슷한 항목:**
  - `src/lib/inquiry/knowledge-similar.ts`에 `rankSimilarItems(text, items, limit=3)`를 둔다. 순수 함수로, 한글·영숫자 2글자 조각(bigram) 겹침 비율로 점수를 매긴다.
  - 비교 입력은 gap.summary이고, 대상은 해당 브랜드 또는 공통 항목의 question+answer다. 점수가 기준 미만이면 제외한다.
  - 클라이언트에서 계산한다(이미 받은 `data.items`).
- **주제 추천:**
  - `POST /api/d/inquiry/knowledge/gaps/[id]/topic`(ADMIN 이상, 문의 덱). 입력은 선택적 `answer`(작성 중 안내 내용 ≤2,000자)다. 서버는 gap.summary와 answer로 `generateTextForSpace`(json `{topic}`)를 부른다.
  - 주제는 20자 이하다. 테스트와 같은 한도(`reserveKnowledgeTest`)를 쓴다. 제한·오류면 추천 칸을 숨긴다.
  - 새 항목 모드로 열릴 때 한 번 자동으로 부른다. 패널 세션 안에서만 캐시한다.
- **툴팁:** 공개 FAQ — 「고객 대화창 AI가 고객에게 그대로 답할 때 쓰고, 답장 초안에도 씁니다」. 내부 지식 — 「고객에게 직접 보이지 않고, 직원이 보낼 답장 초안에만 씁니다」. 기존 `Tooltip` 컴포넌트를 쓰고, 트리거는 포커스 가능한 버튼(aria-label)으로 한다.
- **목록:** 줄은 `<button aria-haspopup="dialog">`로, 한 줄 44px(모바일 48px)이다. 선택한 줄을 표시하고, 패널을 닫으면 원래 줄로 포커스를 돌려준다.

## 변경 파일

- 새 파일: `src/components/inquiry/inquiry-knowledge-gap-panel.tsx`(Sheet 기반 패널), `src/lib/inquiry/knowledge-similar.ts`, `app/api/d/inquiry/knowledge/gaps/[conversationId]/topic/route.ts`, 각 테스트.
- `src/components/inquiry/inquiry-knowledge-gaps.tsx`: 펼침·행 안 버튼·불릿·항목 보강을 제거하고 줄 클릭으로 패널을 연다. 테스트·해결 로직은 패널로 옮긴다.
- `src/components/inquiry/inquiry-knowledge.tsx`: `onAnswer`·`onReinforce` 배선을 정리한다. 편집기는 「항목」 탭 전용으로 남긴다.
- 폼 칸(구분·브랜드·주제·안내 내용·틀 넣기·글자 수·연락처 확인)은 편집기와 중복되지 않도록 `inquiry-knowledge-editor.tsx`에서 필드 묶음을 컴포넌트로 빼서 둘이 같이 쓴다. 테스트 결과 표시는 `TestOutcomeView`를 재사용한다.
- 툴팁 문구는 편집기에도 같이 적용한다.
- `src/lib/validations/inquiry.ts`: 주제 추천 스키마.
- DESIGN.md §8 결정 한 줄.

## Codex 검토 반영 (01-02) — 이 절이 위 규칙보다 우선

1. **gap 유형별 경로.**
   - FAQ_UNANSWERED(요약 있음): 위 규칙 그대로. 불릿은 숨긴다. 에디가 본 줄이 이 유형이다.
   - MISSING_INFO(「확인 필요 N건」): missingInfo가 처리의 핵심이라 패널 위쪽에 「답장 초안에서 확인이 필요했던 내용」으로 유지한다.
     - gap 테스트(`gaps/[id]/test`)가 FAQ 건만 받으므로 저장 뒤 자동 테스트를 하지 않는다. 저장 뒤 「해결됨으로 처리」(`handled: true`, itemId 없음)를 보인다.
     - 테스트 버튼은 draft 테스트(공개 FAQ일 때)만 쓴다.
   - 요약 없는 gap: gap 테스트가 불가능하다. draft 테스트도 막고 안내 한 줄을 둔다. 저장 뒤 「해결됨으로 처리」(itemId 없음)를 보인다.
2. **gapAt 동시성.**
   - `KnowledgeGap`에 `gapAt`(knowledgeGapAt ISO)을 더한다.
   - 무시·itemId 없는 해결 PATCH와 POST의 sourceConversationId 즉시 해결 경로에 선택적 `gapAt`을 받는다. 있으면 `where knowledgeGapAt = gapAt` 조건부 갱신을 하고, 0건이면 409(「새 질문이 들어와 목록을 새로 고쳤어요」).
   - 패널은 항상 gapAt을 보낸다. 없던 호출자(구 클라이언트)는 지금 동작을 유지한다.
   - POST는 항목 생성과 gap 처리를 같은 트랜잭션에서 하고, 409면 항목 생성도 되돌린다.
3. **주제 추천은 사용자가 누를 때만** 한다. 주제 칸 옆 「주제 추천」 버튼이다.
   - 호출 전 서버에서 summary·answer에 `publicPiiIssue` 검사를 한다. 걸리면 호출하지 않고 「개인정보가 있어 추천하지 않아요」라고 응답한다.
   - `providerAllowed`와 같은 공급자 허용 검사를 한다. 입력은 summary ≤300자, answer ≤2,000자다. 원문은 로그에 남기지 않는다.
   - 권한은 ADMIN 이상이고, Space·문의 소유를 확인한다. 덱이 잠겨 있으면 거절한다.
   - 한도는 테스트와 같은 `reserveKnowledgeTest`를 쓰되 자동 호출은 없다.
   - 에디 요청(「자동 추천」)과 다른 점이라 보고에 적는다.
4. **해결 항목은 테스트 근거만.**
   - 「해결됨으로 처리」는 gap 테스트 결과의 `resolveItemIds`가 있을 때만 보인다. 편집 항목이 그 안에 있으면 그것을, 아니면 첫 후보를 고르고, 후보가 둘 이상이면 선택 칸을 둔다(지금 목록의 Select 재사용).
   - 후보가 비면 「답은 나왔지만 근거 항목을 못 찾았어요」만 보인다.
5. **저장·테스트 순서.**
   - 저장 중에는 폼·대상 전환·닫기·테스트를 잠근다.
   - 테스트 요청마다 (gapId, 대상 itemId, 입력 해시) 키를 붙여 현재 키와 다르면 결과를 버린다. 입력이 바뀌면 이전 결과는 「내용이 바뀌었어요」로 흐리게 하고 해결 버튼을 숨긴다.
   - POST가 네트워크 오류로 끝나면 재시도 버튼을 바로 주지 않는다. 항목 목록을 다시 불러와 같은 주제·내용 항목이 생겼으면 그 항목으로 전환하고, 아니면 다시 저장할 수 있게 한다.
6. **한도 고갈:** 자동 추천 제거로 해결한다. 패널을 열기만 해서는 AI 호출이 없다(비슷한 항목은 글자 비교).

## 범위 밖

- 내부 지식 테스트, missingInfo 저장 방식 변경, 「항목」 탭 편집기 구조 변경.
- 해결된 문의의 gap 자동 정리(01-02 확인: 문의를 해결해도 gap은 남는다. 별도 논의).

## 검증

- jest:
  - `rankSimilarItems`: 겹침 순위, 기준 미만 제외, 브랜드 필터.
  - 주제 라우트: 권한, 한도, 20자 자르기, 실패 시 빈 응답.
  - 패널:
    - 비슷한 항목이 있으면 고치기 모드, 없으면 새 항목.
    - 고친 상태의 테스트는 draft 엔드포인트, 깨끗한 상태는 gap 엔드포인트.
    - 저장 뒤 패널이 유지되고 자동 테스트하며, answer면 해결 버튼.
    - 내부 지식은 테스트 비활성.
    - 무시. 닫기 확인.
  - 기존 gaps·knowledge 테스트 갱신.
- tsc·lint·build.
- 로컬 dev:
  - 문의 덱 켠 Space가 없으면 임시 미커밋 미리보기 페이지(모킹 fetch)로 1280·390 캡처. 시안과 대조한다.
  - 키보드로 줄 열기→닫기 포커스 복귀를 확인한다.
- 운영: 배포 뒤 devops로 워크덱 Space의 「답 못한 질문」 패널을 열어 본다. 테스트 문의 gap은 패널에서 「무시」로 정리한다(에디 확인 후).

## 롤백

스키마 변경 없음. main revert 후 재배포한다. 새 API(주제 추천)는 읽기 전용에 가깝다(AI 호출·한도 소모만).

## Codex 검토 결과 (01-02)

지적 6건 — 6건 모두 반영.

- 에디 확인(01-02): 「확인 필요」 유형은 불릿을 유지한다. 주제 추천은 버튼을 누를 때만 한다.
