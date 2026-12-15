# 에이전트 제품 구조 v2 — 세 고객 경로와 회사 지식 SSOT

작성 2026-12-15. 상위 설계 `2026-12-13-agent-coordinator-design.md`(코디네이터 1단계, 운영 중)를 이어받는다. 충돌하면 이 문서가 범위·순서를, 12-13 문서가 Job·권한·원장 세부를 정한다.

## 의도

고객(기업)이 어떤 에이전트를 쓰든 회사 지식은 Workdeck 한 곳에 모이고, 직원 개인 맥락은 회사 지식에 섞이지 않는다.

## 범위

- 메신저 입구: **Slack 만**. 텔레그램·카톡·Workdeck 메신저는 이번 범위 밖(입구 추가 때 `turns/inbound` 를 메신저 무관하게 다듬는다).
- 저장: **클라우드(Workdeck DB) 만**. 로컬 SSOT 는 고객별 확장 여지만 남긴다(아래 "로컬 확장 여지").
- 범위 밖: 병렬 하위 세션·실행기 풀(12-13 문서 2단계 B), 크레딧 차감 값(12-21 사용 기록 보고 결정).

## 세 고객 경로

| 경로 | 누가 | 붙는 방법 | 지금 상태 |
|---|---|---|---|
| A. 개인 에이전트 | 직원 각자의 Claude·ChatGPT·Gemini | MCP(OAuth, 직원 본인 명의) | 연결 있음. 권한 구멍 있음(아래 P1) |
| B. 회사 공용 에이전트 | 회사가 운영하는 에이전트(예: 의식주의 에밀리 Hermes) | Slack → Workdeck 게이트웨이 → claim 프로토콜 실행기. 지식은 Workdeck MCP | Slack 입구·claim 운영 중. 운영 에밀리 직결은 보류(선행 조건 4건) |
| C. Workdeck 제공 에이전트 | 에이전트가 없는 고객 | Slack → Workdeck 게이트웨이 → Workdeck 실행기(`turns/workdeck-executor.ts`) | 실행기 있음. 크레딧 shadow |

세 경로 모두 같은 도구(`src/lib/agent/tools/*`)·같은 제안/승인(`createPendingAction`)·같은 정책 검사(`policy/check.ts`)를 지난다. 경로마다 다른 것은 행위자 종류(user / agent / integration)뿐이다.

## 현행 기준점(2026-12-15 origin/develop 조사)

- **회사 지식 저장소가 없다.** 에이전트 기억·지식·문서 모델이 없다. 가까운 것: `InquiryKnowledgeItem`(문의 응대 Q&A, space·brand 범위, PUBLIC/INTERNAL), `AgentConversation`(스레드 대화 원문 20턴, 7일 보관).
- 지식을 읽고 쓰는 MCP 도구가 없다.
- 쓰기 도구는 `createPendingAction` 으로 제안을 만들고, 바로 실행 여부는 `src/lib/agent/actions/create.ts` `tryAutoExecute` 가 정한다.
- MCP 인증 `src/lib/mcp/auth.ts` `resolveUserPrincipal`: 연결된 클라이언트(`SpaceAgent.oauthClientId`)면 `integration` + 저장된 scope, **아니면 `user` + `ALL_SCOPES` 이고 역할 상한(`ROLE_SCOPE_CEILING`)을 적용하지 않는다.** `tryAutoExecute` 는 `user` 본인 제안을 바로 실행할 수 있다(create.ts 91-134).
- 개인정보 가리기 공용 모듈이 없다. 채용 개인정보는 암호화(`src/lib/hiring/pii.ts`), 문의 채팅은 개인정보가 든 글을 AI 에 보내지 않는다(`chat-machine.ts`).
- 감사 기록 `ToolAuditLog.argsSummary` 는 도구 인자를 비밀값만 가리고 1000자까지 저장한다. 개인정보는 가리지 않는다.
- 보관: `AgentConversation` 7일, 끝난 `AgentTurn` 30일(`cron/agent-conversations-sweep`). `ToolAuditLog` 보관 기한 확인 필요.
- 저장소 추상화 계층이 없다. Prisma 를 바로 부른다.

## 원칙

1. **Workdeck 은 회사 지식만 저장한다.** 직원 개인 맥락(개인 에이전트 대화·메모·초안)은 그 에이전트의 자체 기억에 남는다. Workdeck 은 도구 호출 인자만 받는다.
2. **회사 지식 쓰기는 제안 → 사람 승인.** 어느 경로든 바로 반영하지 않는다. 기존 승인 화면·Slack 승인 메시지를 그대로 쓴다.
3. **개인정보는 지식으로 들어오기 전에 막는다.** 정책 검사에 개인정보 탐지 규칙을 더한다.
4. **지식 접근은 한 모듈로만.** 나중에 로컬 저장으로 바꿀 때 고칠 곳을 하나로 둔다.

## 설계

### D1. 회사 지식 저장소(`KnowledgeItem`)

```
KnowledgeItem
  id, spaceId
  kind           // FACT(사실·기준) | PROCEDURE(절차·규칙) | DECISION(결정과 이유) | RETRO(회고·개선 조치)
  title, body(markdown), tags String[]
  relatedIds String[] // RETRO → 고친 PROCEDURE·DECISION 항목, 근거 Job id
  minRole        // MEMBER | ADMIN — 열람 최소 역할(기존 Space 역할 재사용)
  status         // ACTIVE | ARCHIVED
  version Int    // 쓰기 = 제안 + 기준 버전(12-13 Q5) 재사용
  sourceKind     // slack | mcp | web | import
  sourceRef      // 출처 링크(스레드 permalink 등). 원문은 복사하지 않는다
  createdByActorType, createdByActorId, approvedByUserId
  createdAt, updatedAt
  @@index([spaceId, status])
```

- 팀·부서 범위, 직원 비공개 지식은 만들지 않는다(원칙 1). 필요가 생기면 `minRole` 옆에 범위 칸을 더한다.
- `InquiryKnowledgeItem`(PUBLIC·INTERNAL, brand 범위)은 저장소를 옮기지 않는다. 문의 화면이 계속 원본·갱신 책임을 진다. 대신 `knowledge_search`·`knowledge_get` 이 **함께 읽는다**: `kind=inquiry` 로 구분하고 visibility·brand 를 그대로 지킨다(INTERNAL = Space 구성원만, PUBLIC = 전원). 같은 주제가 양쪽에 있으면 둘 다 출처와 갱신일을 붙여 돌려준다. 쓰기(`knowledge_propose`)는 `KnowledgeItem` 만 대상이다. (Codex 6)
- 검색 1차는 Postgres 전문 검색(제목·본문·태그). 임베딩 검색은 항목 수가 수천을 넘으면 검토한다.

### D1-1. 회고 → 개선 순환

지금은 회고가 어디에도 구조적으로 쌓이지 않는다(Workdeck 에 지식 저장소 없음, 운영 에밀리 Hermes 기억 3KB 에 회고 없음, 주간 보고는 Notion 에 흩어짐). 그래서:

- **Job 회고:** 실패·취소·재시도된 Job, 또는 요청자가 카드에서 "아쉬움"을 누른 Job 이 끝나면 담당 에이전트가 RETRO 제안(무엇이 문제였나·다음엔 어떻게)을 만든다. 승인되면 RETRO 로 저장. **Job 당 하나**(유일 제약 `(spaceId, jobId)`), 근거(오류·취소 사유·사용자 표시)가 없으면 만들지 않고, Space 당 주간 생성 한도(기본 20건)를 둔다(Codex 2차 6). `minRole` 은 원래 Job 요청자 역할 이상으로 둔다.
- **관리자 회고(주간 자동 회고 대신):** ADMIN 이 웹에서 "지난주 회고 만들기"를 누르면 **그 관리자 명의 Job** 으로 지난주 Job·광고 분석 리포트(`AnalysisReport`)·RETRO 를 모아 요약 RETRO 와 PROCEDURE 수정안(기준 버전 포함)을 제안한다. 결과 `minRole` 은 기본 ADMIN(낮추려면 승인 때 사람이 고른다). 요청자 없는 크론 자동 회고는 서비스 주체의 권한·입력 범위·결과 역할을 따로 정할 때까지 보류한다(Codex 2차 5).
- **반영:** 승인된 PROCEDURE·DECISION 수정은 버전이 올라가고, 다음 Job 부터 `knowledge_search` 로 새 버전이 읽힌다. RETRO 는 `relatedIds` 로 무엇을 고쳤는지 남긴다.
- 모두 D2 `knowledge_propose` + D3 검사 + 사람 승인을 지난다. 대화 원문은 회고에 붙이지 않고 Job id 만 링크한다.

### D1-2. Workdeck 지식 화면

지식은 Workdeck 웹에서 보고 관리한다(에이전트 없이도).

- **목록·검색:** 종류(사실·절차·결정·회고)·태그·상태 필터, 본인 역할로 볼 수 있는 항목만.
- **상세:** 본문, 버전 이력(누가·언제·무엇을 바꿨나, 이전 버전 비교), 출처 링크, 관련 회고·근거 작업.
- **승인 대기:** 지식 제안 목록(기존 승인 화면에 "지식" 탭). 승인 확인 항목 "개인정보·사적 내용 없음".
- **회고 보드:** 회고와 그로 인해 바뀐 절차를 한눈에(회고 → 절차 버전 연결).
- **작성·수정:** 웹에서 직접 작성도 제안 → 승인(ADMIN·신뢰 계정은 바로 저장, D8).
- **관리:** 보관·즉시 완전 삭제(ADMIN), 작성자 익명화 표시.
- UX 변경이라 구현 전에 `ui-plan` 와이어프레임 미리보기로 합의한다.

### D2. MCP 도구 3개

| 도구 | scope | 동작 |
|---|---|---|
| `knowledge_search` | `knowledge:read` | 질의 → 제목·요약·id 목록. `minRole` 보다 낮은 역할에게는 안 보인다 |
| `knowledge_get` | `knowledge:read` | id → 본문·버전·출처 |
| `knowledge_propose` | `knowledge:write` | 새 항목 또는 (id, 기준 버전, 수정안) → `createPendingAction`. **자동 실행 금지**: 행위자와 무관하게 사람 승인 |

B·C 경로 에이전트도 같은 도구를 쓴다(Hermes 는 workdeck MCP, Workdeck 실행기는 내부 도구 목록). 그래서 어느 경로로 물어도 같은 지식·같은 버전을 본다.

**열람 권한 계약(Codex 2):**
- `search`·`get` 둘 다 서버에서 검사한다: 항목 `spaceId` = 호출 Space, `status=ACTIVE`, **실제 요청자의 현재 Space 역할** ≥ `minRole`. 역할은 호출 때마다 `SpaceMember` 에서 다시 읽는다(토큰에 담긴 역할을 믿지 않는다).
- 경로별 "실제 요청자": A = OAuth 사용자 본인. B·C = 턴의 `requesterUserId`(Slack 사용자 ↔ Workdeck 구성원 연결이 확인된 경우만). 요청자를 확인할 수 없으면(연결 안 된 Slack 사용자, 크론 등 요청자 없는 호출) 지식 도구는 `minRole=MEMBER` 항목도 돌려주지 않고 거부한다.
- 이 검사는 `AGENT_ROLE_CEILING` 플래그와 무관하게 항상 켜져 있다(지식 모듈 안에서 한다).
- 없는 id·다른 Space id·권한 밖 id 는 모두 같은 "없음" 응답(존재 여부를 흘리지 않는다).

### D3. 개인정보 검사(지식 입력 경계의 필수 검사, Codex 1·5)

- 선택형 정책 규칙(`AgentPolicyRule`)이 아니라 **지식 모듈 안의 필수 검사**로 둔다. `AGENT_POLICY_DISABLED`·규칙 유무와 무관하게 항상 돈다.
- 위치: `knowledge_propose` 가 `createPendingAction` 을 부르기 **전**. 걸리면 제안을 만들지 않고 거부한다. 그래서 원문이 `AgentPendingAction.payload` 에 남지 않는다. 승인 예외는 두지 않는다(사람이 값을 지우고 다시 제안).
- 대상: 주민등록·외국인등록번호, 휴대전화, 계좌·카드 번호, 이메일. 국내 형식 정규식. 검사기 오류 = 거부.
- **한계 명시:** 이름·주소·자유 서술 속 사적 맥락은 정규식으로 못 잡는다. 그래서 (1) 승인 화면에 "개인정보·사적 내용이 없는지 확인" 체크를 두고, (2) 승인된 항목도 ADMIN 이 즉시 완전 삭제(항목·버전 이력·관련 제안 payload)할 수 있게 한다.
- 감사 기록: 자유 텍스트를 받는 도구(`knowledge_*` 와 앞으로의 메모·초안류)는 `ToolAuditLog.argsSummary` 에 **원문 대신 허용 목록 메타데이터만** 남긴다(도구명, 항목 id, 기준 버전, 글자 수, 검사 결과). `error` 도 원문을 싣지 않고 오류 코드만 남긴다. 거부·실패 호출도 같다.
- 기존 `ToolAuditLog` 보관 기한을 정한다(기본안 90일, 미결정 4). 이미 쌓인 행은 기한 적용 때 함께 정리한다.

### D4. 개인 에이전트 권한 구멍 막기(P1, 지금 운영에 있는 위험)

실제 위험은 scope 가 아니라 **자가 승인**이다. 지금 MEMBER 상한은 `secret:*` 만 빼서(`principal.ts` `ROLE_SCOPE_CEILING`) scope 를 좁혀도 쓰기 도구는 그대로 부를 수 있고, 쓰기의 역할 검사는 승인 때(`approveAndExecute`) 한다. 구멍은 `tryAutoExecute` 가 `user` 본인 제안을 승인 없이 실행하는 경로다(Codex 3).

- MCP(OAuth) 경로로 들어온 제안은 **플래그와 무관하게**, D8 신뢰 계정 범위가 아니면 `tryAutoExecute` 를 타지 않는다. 웹·Slack 승인 화면에서 사람이 누른다(본인이 ADMIN 이면 본인이 눌러도 되지만, 에이전트가 대신 누를 수 없다). 12-13 설계 "개인 에이전트: 승인 불가"를 코드로 맞춘다.
- 연결 안 된 OAuth 사용자에게 `ROLE_SCOPE_CEILING` 을 **플래그와 무관하게** 적용한다(지금 운영은 `AGENT_ROLE_CEILING=1` 이지만 플래그에 기대지 않는다). 역할은 요청마다 `SpaceMember` 에서 다시 읽어, 역할이 낮아진 뒤 기존 토큰으로 넓은 scope 를 쓰지 못하게 한다.
- MEMBER 상한을 실제 도구 권한에 맞게 다시 적는 일은 이 단계에서 하지 않는다(쓰기는 승인에서 막히므로). 필요하면 별도 표로 정한다.
- 감사에 대리 경로(개인 에이전트 클라이언트 id)를 남긴다.

### D4-1. 개인 에이전트의 Deck 업무 = 위임 게이트웨이

개인 에이전트에게 업무 도구(광고·재무·재고 쓰기 등)를 직접 주지 않는다. 대신 **회사 에이전트에게 일을 맡기는 도구**만 준다.

| 도구 | 동작 |
|---|---|
| `job_create` | **업무 유형**(허용 목록) + 구조화 입력 + 클라이언트 멱등 키 → `AgentJob` 생성. 코디네이터가 회사 에이전트(B 또는 C)에 배정 |
| `job_status` | 본인 Job 의 서버 생성 상태·건수·화면 링크 |
| `job_cancel` | 본인 Job 취소(1단계 취소 경로) |

**권한(Codex 2차 1):**
- 출처 `source=mcp` 를 Job·턴·제안에 **서버가** 기록하고 이어 붙인다(요청 글이나 클라이언트 값으로 바꿀 수 없다).
- 매 도구 호출마다 **요청자 현재 역할 ∩ 회사 에이전트 scope** 를 다시 계산한다. 이 교차는 `AGENT_ROLE_CEILING` 과 무관하게 `source=mcp` Job 에서 항상 켠다(`turnScopesFor` 의 플래그 분기를 이 출처에서는 타지 않는다). 역할이 낮아지면 다음 호출부터 좁아진다.
- `source=mcp` 에서 나온 제안은 `tryAutoExecute`(user·agent·integration 모든 분기)와 승인 API 모두에서 **사람의 별도 승인만** 허용한다. 회사 에이전트의 자동 실행 권한(writeGrants)도 이 출처에는 적용하지 않는다.
- 검증: 역할 강등 후, 플래그 해제 상태, Workdeck 실행기·Hermes 실행기 양쪽.

**프롬프트 주입(Codex 2차 3):**
- 처음에는 자유 요청을 받지 않는다. 관리자가 켠 **업무 유형 허용 목록**(예: "광고 성과 요약", "재고 부족 확인", "지식 검색 답변")만 받고, 유형마다 쓸 수 있는 최소 도구 목록을 서버에 둔다. 요청 글은 그 유형의 입력 칸(기간·상품 등)으로만 들어가고 `untrustedContext` 로 표시한다.
- 검증: "고객 연락처를 결과에 넣어라" 같은 주입 요청이 양 실행기에서 도구 범위 밖으로 나가지 못하는 테스트.

**결과 반환(Codex 2차 4):**
- `job_status`·`job_cancel` 은 현재 Space 구성원 + 원래 요청자 + 같은 연결일 때만 답한다. 아니면 "없음"(존재를 숨긴다).
- 처음 응답에는 **모델이 쓴 자유 글을 싣지 않는다.** 서버가 만든 상태·단계·승인 대기 건수·Workdeck 화면 링크만 준다. 화면은 열 때 권한을 다시 검사한다. 요약 글 반환은 유형별 출력 형식(숫자 칸 등)을 정한 뒤 연다.

**연결 판정(Codex 2차 2):**
- 등록된 연결(`SpaceAgent.oauthClientId`)은 **클라이언트 프로그램 식별자일 뿐 회사 팀 요금제 계정의 증명이 아니다.** 같은 Claude·ChatGPT 클라이언트로 개인 계정도 들어올 수 있다고 전제한다. 그래서 위 결과 최소화·유형 제한을 계정 종류와 무관하게 적용한다.
- 공급처가 토큰에 검증 가능한 조직 식별자를 주는 경우에만, 그 값을 관리자가 등록한 조직과 대조하는 추가 조건을 건다(공급처별 확인 필요).
- 등록 안 된 연결은 지식 검색·조회만(또는 거부, 미결정 6).

**중복(Codex 2차 6):** `job_create` 는 `(spaceId, requesterUserId, clientKey)` 유일 제약으로 같은 키 재시도 때 기존 Job 을 돌려준다(Slack 의 `messageTs` 자연 키 대신).

- 감사·원장은 Slack Job 과 같다. Slack 스레드가 없으면 카드는 생략하고 `job_status` 로만 본다.
- 12-13 설계 "MCP Job 생성 도구는 1단계에 만들지 않는다"를 이 단계에서 연다.

### D8. 소규모 기업 신뢰 계정(2026-12-15 에디 결정)

직원이 몇 명 없는 회사에서 매번 승인하면 AI 를 쓰는 의미가 줄어든다. 그래서 "모두 승인"을 기본으로 두지 않고 **OWNER 가 지정한 구성원·업무 범위는 바로 실행**한다.

- **지정:** OWNER 만, 구성원 누구에게나(MEMBER 포함). 구성원별 scope 단위(`SpaceMember.autoExecGrants`: `{ [scope]: { grantedBy, grantedAt } }`, 에이전트 `writeGrants` 와 같은 모양). 해제는 즉시.
- **적용:** 그 구성원 본인의 개인 에이전트(OAuth `user`·`integration`) 제안. 지식 제안(`knowledge:write`)도 같은 규칙으로 바로 저장(D3 개인정보 검사는 그대로).
- **끌 수 없는 안전장치:** ① D3 개인정보 검사 ② `secret:*` 도구 ③ 정책 검사(`policy/check.ts` 금액 상한·광고 조용한 시간 등, `require_approval`·`reject` 가 이긴다) ④ 바로 실행마다 Slack 사후 알림 — 알림 대상 없으면 승인 대기(현행) ⑤ **외부 작업**(`def.external`: 고객 발송·외부 플랫폼 반영 등)은 항상 승인(현행 `isExternalParams` 그대로).
- **사고 대비:** 구성원별 하루 바로 실행 한도(기본 50건), 감사·제안 행에 "신뢰 계정 바로 실행" 표시, 토큰 유출 시 OWNER 가 해제 한 번으로 차단.
- **D4-1 위임 게이트웨이:** 신뢰 계정은 업무 유형 허용 목록 대신 자유 요청을 쓸 수 있게 하는 방향을 그 단계 계획에서 검토(결과 반환 최소화는 유지).
- **기존 Slack 에이전트 경로 메모:** 지금 에이전트 턴의 바로 실행은 요청자와 무관하게 에이전트 `writeGrants` 부여자를 결정자로 쓴다. 이것을 "요청자가 신뢰 계정일 때만"으로 맞출지는 별도 계획(동작 변화가 커서 이번 범위 밖).

### D9. 실행 방식 선택(클라우드 Workdeck vs 온프레미스)

- 현행: 선택 단위는 에이전트별 `SpaceAgent.executor`(`workdeck` | `hermes`), 설정 화면에서 고른다(hermes 전환은 연결기 설정 선행, aal2). 한 Space 에서 섞어 쓸 수 있다. 온프레미스는 claim 계약(밖으로만 연결, 작업별 임시 자격)으로 붙고 지식·도구는 Workdeck MCP 를 쓴다.
- 보완 1: `ExecutorKind` 를 `workdeck | external` + 런타임 이름으로 일반화(Hermes 외 Codex·Muse 등 같은 claim 계약).
- 보완 2: 온프레미스 장애 대체(Codex 5차 5) — 마지막 claim 시각은 장애 증거가 아니다(유휴·장기 작업 중일 수 있음). 그래서
  - 연결기가 claim 과 별개로 **heartbeat** 를 보내고, heartbeat 가 기준 이상 끊긴 경우만 "장애"로 본다.
  - 처음에는 **새 Job 만** 에이전트별 "대체 실행기 workdeck"(옵션, 기본 꺼짐)로 보낸다. 이미 claim 된 턴은 옮기지 않는다(기존 lease·기한 규칙대로 만료).
  - 대체로 보내기 전에 크레딧을 예약한다(Job 생성 경로의 예약 재사용). 예약 실패면 대체하지 않고 대기.
  - 기존 Job 이전(lease 만료·자격 폐기·원자적 소유권 전환)은 필요해지면 별도 설계.
- 보완 3: 온프레미스 안전 조건 4건(2단계 A).
- 보완 4: 연결기 설치 안내·상태 표시(마지막 연결 시각).

### D10. 에이전트 OS(무료)와 업무 Deck(유료)

- **OS = 업무 홈 `/my-deck`.** 지금은 Deck 카드 목록뿐(`src/components/my-deck/my-deck-client.tsx`). 에이전트 상태, 작업(Job) 목록·카드·취소, 승인 대기(업무·지식), 사용량·크레딧, 사용 중·추가 가능 Deck 을 한 화면에서 모니터링하도록 바꾼다(UX 변경 → `ui-plan` 합의 후).
- **OS 설정:** 에이전트(페르소나·호출어·실행기), Slack 연결, 개인 에이전트 연결, 신뢰 계정·정책, AI 모델(BYOK/Workdeck). 지금 `/settings/integrations`·`/settings/ai`·`/approvals` 에 흩어진 것을 OS 아래로 모은다.
- **회사 지식 = OS 핵심(무료).** 모든 Deck·에이전트가 같은 지식을 써야 SSOT 가 성립한다. 별도 유료 Deck 이면 다른 Deck 이 유료 Deck 에 의존하고, 무료 사용자는 지식 없이 에이전트를 쓰게 된다. 고급 기능(외부 문서 가져오기, 의미 검색, 자동 회고)은 나중에 추가 옵션(`SubscriptionItem.type = ADDON`, 이미 있음)으로.
- **OS 기본 도구(무료):** `knowledge_*`, `job_*`, 승인·감사, `feedback_submit`. Deck 구독 없이 동작.
- **Deck 도구(유료):** `ads_*`·`finance_*`·`sellerhub_*`·`sc_*`·`hiring_*` 등은 Deck 이 **활성(`DeckInstance` 활성) + 현재 이용권 있음**(`evaluateDeckAccess`: 무료 베타·면제·구독·7일 체험·유예)일 때만 쓴다. **현재 에이전트 도구 경로(`run-tool.ts`)는 둘 다 검사하지 않는다 → 보완 필요.**
  - 검사 지점 3곳(Codex 5차 2·3): ① 도구 목록(모델에 안 보이게) ② `runTool`(호출 거부) ③ **제안 실행 게이트 `approveAndExecute`**(체험 중 만든 제안을 만료 뒤 승인해도 실행 안 됨). 도구·액션 정의에 `deckKey` 를 단다.
  - 이용권이 없으면: 도구는 "이 업무는 ○○ Deck 이 필요합니다(체험 시작 링크)"로 거부, 승인 대기 제안은 PENDING 유지 + 승인 화면에 같은 안내(이용권이 돌아오면 그대로 승인 가능, 만료 기한은 기존 규칙).
  - 최초 활성화·체험 시작은 **기존 `enableDeckInTx` 흐름으로만**(준비중 Deck 차단, 체험 중복 방지 유지). 에이전트가 Deck 을 켜거나 체험을 시작하지 않는다.
  - 테스트: 미활성, 준비중, 체험 미시작, 체험 중, 체험 만료 후 승인, 결제 중지, 무료 베타, 면제, 진행 중 Job 의 제안.
- **비용 구조:**
  - Workdeck 모델 비용 0(온프레미스 Hermes, 개인 에이전트, BYOK) → OS·지식 무료, 공정 사용 한도만(요청 속도·지식 항목 수).
  - Workdeck 제공 에이전트(클라우드 모델) → 월 무료 크레딧 소량. 넘으면 Deck 구독에 포함된 크레딧 또는 충전. 크레딧 원장(1c, shadow)을 이 기준으로 켠다. 지금 일일 한도는 env 고정(Space 50·전체 500, `usage.ts`)이라 플랜과 무관.
  - 수익 = Deck 구독(현행 결제 구조 그대로, 별도 플랜 모델 불필요) + 크레딧 충전 + 추가 옵션.
- **무료 OS 의 인프라 비용(DB·서버) 기준(2026-12-15 에디 요청):**
  - 현행 인프라: Supabase Pro 조직($25/월, 디스크 8GB 포함, prod compute Micro — 공유 CPU·1GB RAM, 앱 연결 풀 max=1), Vercel 서버리스(함수 호출·실행 시간 과금), 크론. 무료 Space 가 늘면 비용이 커지는 곳은 ① DB 연산(동시 요청·무거운 조회) ② DB 저장(대화·작업·감사·지식 행) ③ 함수 실행 시간(Slack 이벤트·MCP 호출·크론) ④ Workdeck 모델 토큰.
  - 원칙: 무료 Space 1개의 월 한계 비용에 상한을 둔다. 저장은 보관 기한으로, 연산·함수는 요청 한도로, 모델은 크레딧으로 묶는다.
  - 무료 한도 초안(운영 측정 후 확정):

    | 항목 | 무료 OS | 묶는 비용 |
    |---|---|---|
    | 구성원 | 5명 | 전체 사용량 |
    | 회사 지식 | 500건(버전 포함 약 10MB 이하) | DB 저장 |
    | 작업(Job) | 월 300건 | 함수·DB 연산 |
    | MCP·Slack 요청 | 분당 30 · 일 1,000 | 함수·DB 연산 |
    | 대화·작업 기록 | 현행 7일·30일 보관 | DB 저장 |
    | 감사 기록 | 90일 | DB 저장 |
    | Workdeck 모델 | 월 소량 크레딧(또는 0, BYOK·온프레미스·개인 에이전트는 무제한) | 모델 토큰 |
    | 비활성 Space | 90일 무활동 → 안내, 180일 → 대화·작업 기록 정리(지식은 보존) | DB 저장 |

  - **집행(Codex 5차 4) — 무료 OS 공개 전 필수:**
    - 요청 한도: 공통 수신 경계 3곳(`/api/mcp`, `/api/slack/events`, `/api/agent-turns/claim`)에서 Space 단위 분당·일 한도. 넘으면 429 / Slack 은 무시 + 하루 한 번 안내.
    - 수량 한도(Job 월 300, 지식 500 등): 만드는 트랜잭션 안에서 Space 행 잠금 + 집계(크레딧 원장과 같은 방식)로 원자적으로 센다. 넘으면 생성 거부 + 카드·응답에 "무료 한도 초과, Deck 구독 시 상향".
    - 한도 저장소 장애: 만들기(쓰기)는 거부(fail closed), 읽기는 허용. Slack 재전송 등 중복 이벤트는 기존 멱등 키로 한 번만 센다.
    - 보관 작업(비활성 Space 정리)은 크론, 정리 전 OWNER 안내.
  - Deck 구독 Space 는 한도를 올린다(Deck 수에 비례). 금액은 Deck 가격 안에서 흡수.
  - 확정 근거: 운영 DB 표별 크기·Space 별 행 수·월 증가량(읽기 전용 조회), Vercel 함수 사용량, Supabase·Vercel 청구서를 모아 "무료 Space 1개 월 비용"을 계산한 뒤 위 숫자를 정한다(12-21 크레딧 값 검토와 함께).
- **가입:** OS 는 카드 없이 시작. 현행 결제 구조에는 플랜 모델이 없고 Deck 별 구독이라 이 방향과 맞는다.

### D5. 개인 에이전트 클라이언트 지원(2026-12-15 조사, 실제 연결 테스트 전)

| 제품 | 연결 경로 | 근거 |
|---|---|---|
| Claude(웹·데스크톱·Code) | 원격 MCP 커스텀 커넥터(OAuth) | 운영 사용 중 |
| Claude Duet | 일반 Claude 커넥터 공유로 보임 → MCP 가능성 높음 | 언론, Duet 문서 미확인 |
| ChatGPT / dots | ChatGPT 앱·커넥터(MCP). dots 가 커스텀 MCP 를 쓰는지 미확인 | 공식 페이지 MCP 언급 없음 |
| Gemini | Gemini Enterprise 커스텀 MCP(Streamable HTTP, OAuth), Gemini 앱은 미확인 | 공식 문서 |
| Meta Muse | 앱: 에이전트가 MCP 클라이언트를 직접 짜서 API 키·헤더로 접속(OAuth DCR 미확인). Muse Code: OAuth 2.1 MCP | 벤더 블로그 |
| Pickle | 임의 서버 연결 없음(자체 연동만: Google·Slack·Notion 등) | 도움말 미열람 |

연결 경로 3가지로 정리한다:
1. **MCP + OAuth**(기본): Claude·Duet·ChatGPT·Gemini Enterprise·Muse Code.
2. **MCP + 개인 접근 토큰**(검토): OAuth 가 안 되는 에이전트(Muse 앱)용. 구성원이 웹에서 만드는 개인 토큰(본인 명의, scope 좁게, 만료·즉시 폐기, 감사 표시). D4·D8 규칙은 OAuth 와 같게 `user` 행위자로 적용. 토큰을 에이전트 공급처에 맡기는 위험이 있어 기본 꺼짐(미결정 7).
3. **Slack 경유 — 보류(Codex 5차 1):** MCP 가 없는 에이전트(Pickle·dots 등)가 직원 Slack 계정으로 요청하는 경로. 보류 이유: (1) 지금 Slack 에이전트 턴의 바로 실행은 요청자가 아니라 에이전트 `writeGrants` 부여자를 결정자로 써서, 개인 에이전트가 이 경로로 D4·D8(OAuth 승인 대기·신뢰 계정 제한)을 우회할 수 있다. (2) Slack 이벤트 수신은 `bot_id` 가 있는 메시지를 거부해 공급처 전송 방식에 따라 동작하지 않을 수 있다. 선행 조건: "에이전트 턴 바로 실행 = 요청자 D8 신뢰 범위 ∩ 에이전트 writeGrants"(D8 메모의 별도 계획)를 서버에서 집행한 뒤 다시 검토. 그때까지 OAuth 경로부터 지원.

실제 지원 여부는 구현 전에 테스트 계정으로 연결을 시도해 확정한다.

### D6. 직원 대화 보관

- Slack 공용 에이전트(B·C) 대화: 지금 보관 규칙(`AgentConversation` 7일, `AgentTurn` 30일)을 유지하고 고객 관리 화면에 문구로 알린다.
- DM 도 같은 규칙. 대화 원문은 지식으로 자동 승격하지 않는다. 지식이 되려면 D2 `knowledge_propose` + 승인을 거친다.
- 직원 퇴사·삭제 요청(Codex 4): 요청자 기준 삭제로는 부족하다. `AgentConversation.messages` 에 작성자가 없고, `AgentTurn.input` 은 다른 참가자의 스레드 이력을 복제한다. 그래서 **보수적 방식**을 쓴다:
  1. 그 직원이 요청자이거나 메시지를 남긴 스레드를 찾는다(`AgentTurn.requesterUserId`·`requesterSlackUserId`, 스레드 키).
  2. 그 스레드들의 진행 중 Job·턴을 먼저 취소하고(1단계 취소 경로), 끝난 뒤 다시 쓰지 못하게 스레드에 삭제 표시를 둔다.
  3. 스레드의 `AgentConversation`·`AgentTurn`(input·resultText·replyText)·관련 `AgentPendingAction.payload` 를 지운다. 같은 스레드의 다른 직원 기록도 함께 지워진다(알려진 손실, 관리 화면에 표시).
  4. `ToolAuditLog` 는 D3 에 따라 원문이 없으므로 행위자 id 만 익명화한다.
  5. 지식 항목은 회사 자산이라 남기고 작성자 표시만 익명화한다. 본문에 그 직원 정보가 있으면 D3 완전 삭제로 처리.
- Slack 자체에 남은 메시지는 고객 Slack 보관 정책이 다룬다(Workdeck 범위 밖, 고지 문구에 적는다).

### 로컬 확장 여지(지금은 만들지 않음)

- 지식 읽기·쓰기는 `src/lib/knowledge/*` 한 모듈에서만 한다. 다른 곳은 `prisma.knowledgeItem` 을 직접 부르지 않는다(eslint `no-restricted-syntax` 로 막는다).
- 인터페이스·어댑터는 만들지 않는다. 로컬 저장 고객이 생기면 이 모듈 안에서 Space 설정으로 저장 위치를 고른다.

## 단계

| 순서 | 내용 | 이유 |
|---|---|---|
| 1 | D4 개인 에이전트 권한 구멍 + D8 신뢰 계정(OAuth 경로) | 지금 운영에 있는 보안 위험. 막으면서 소규모 기업 속도 유지 |
| 1-1 | D10 Deck 도구 이용권 검사(`runTool`·도구 목록) | 무료 OS·유료 Deck 경계. 작고 독립적 |
| 2 | 2단계 A: 운영 에밀리 직결 선행 조건 4건 + 호환성·성능 테스트(별도 계획 `kaleos-ax-project/docs/plans/2026-12-14-emily-slack-entry-unification.md`) | B 경로 첫 고객(의식주의) |
| 3 | D1·D2·D3 지식 저장소·도구·개인정보 검사, D1-1 Job 회고 | SSOT 본체. B·C·A 모두 이걸 쓴다 |
| 3 화면 | D10 OS 홈(`/my-deck`) 재구성 + D1-2 지식 화면(ui-plan 합의 후) | 에이전트 OS 모니터링·지식 확인 |
| 3-1 | D4-1 위임 게이트웨이(`job_*` MCP 도구, 업무 유형 허용 목록), D1-1 관리자 회고 | 개인 에이전트의 Deck 업무 |
| 4 | D6 보관·삭제 경로, D5 클라이언트 확인 | 고객 공개 전 |
| 4-2 | D10 무료 한도 집행(요청 한도·수량 한도·보관 정리) | **무료 OS 공개 전 필수** |
| 4-1 | D5 개인 에이전트 연동 확대: Claude Duet·ChatGPT dots·Meta Muse·Pickle — 경로별(MCP OAuth / 개인 접근 토큰 / Slack 경유) 연결 테스트는 **에디가 직접**, 결과로 지원 목록·안내 확정 | 개인 에이전트 선택지 |
| 5 | C 경로 고객 공개(크레딧 차감 값 결정 후) | 12-21 사용 기록 검토 뒤 |

각 순서는 별도 구현 계획 + Codex 검토를 거친다.

## 검증

- D4: `AGENT_ROLE_CEILING` 미설정·`0` 일 때도 MCP 제안이 자동 실행되지 않는 테스트. 역할을 ADMIN→MEMBER 로 낮춘 뒤 기존 OAuth 토큰으로 `secret:*` 도구가 막히는 테스트.
- D2: `search`·`get` 각각 역할별 차이, 직접 id 조회로 ADMIN 항목·다른 Space 항목이 "없음"으로 나오는 테스트, B·C 경로에서 요청자 미확인이면 거부, 문의 지식 INTERNAL/PUBLIC·brand 경계 유지, 기준 버전 불일치 시 "다시 확인 필요", 세 경로 행위자 모두 승인 대기로 가는 테스트.
- D3: `AGENT_POLICY_DISABLED=1`·규칙 0개에서도 거부되는 테스트, 거부된 제안이 `AgentPendingAction` 을 만들지 않는 테스트, 거부·실패 호출의 `ToolAuditLog.argsSummary`·`error` 에 원문이 없는 테스트, 정규식 표본(실제 형식·오탐) 테스트.
- D6: 직원 2명이 섞인 스레드에서 삭제 후 `AgentConversation`·`AgentTurn`·제안 payload 어디에도 그 직원 발언이 없는 테스트, 삭제 중 진행 중이던 턴이 끝나도 다시 저장하지 않는 테스트.
- 운영: 의식주의 Space 에서 에밀리(B)와 Claude 커넥터(A)가 같은 지식 항목을 같은 버전으로 읽는지 확인.

## 위험

- 지식 승인이 몰리면 사람이 병목이 된다 → 승인 화면 일괄 승인, 나중에 신뢰 규칙(작성자·태그별 자동 승인)을 정책 규칙으로 검토.
- 정규식 개인정보 탐지는 놓치거나 잘못 잡는다 → 기본 거부 + 승인 예외, 표본으로 조정.
- 개인 에이전트 클라이언트가 도구 결과(회사 지식)를 자체 기억에 저장할 수 있다. Workdeck 이 막을 수 없다 → 고객 안내 문구, `minRole=ADMIN` 지식은 개인 에이전트 경로에서 기본 숨김 검토(미결정).

## 미결정

1. ~~`InquiryKnowledgeItem` 을 함께 보일지~~ → 함께 읽기로 정함(D1).
2. `minRole=ADMIN` 지식을 개인 에이전트(A) 경로에서 숨길지.
3. ~~지식 승인 권한~~ → ADMIN 이상만(2026-12-15 에디). 몰리면 편집자 역할 검토.
4. `ToolAuditLog` 보관 기한(기본안 90일).
5. 개인정보 처리방침·직원 고지 문구(법률 검토 필요).
6. 등록 안 된 OAuth 연결: 지식 읽기만 허용 vs 전면 거부.
7. 개인 접근 토큰(OAuth 불가 에이전트용) 제공 여부.

## 공급처 팀 요금제 조사 요약(2026-12-15, 공식 도움말)

- 학습 미사용: Claude Team/Enterprise, ChatGPT Business/Enterprise, Gemini Workspace/Enterprise 모두 기본.
- 조직 단위 기억 끄기: Claude(소유자), Gemini Enterprise(관리자). ChatGPT 는 조직 단일 스위치 미확인.
- 회사 승인 MCP 만 허용하는 허용 목록: 세 곳 모두 문서로 확인 못 함(추가 권한자 제한, Enterprise 역할별 배정, 조직 정책 수준).
- 개인 계정 사용 차단: Claude Enterprise 도메인 캡처만 확인.
- 결론: 개인 계정 연결은 공급처도 Workdeck 도 확실히 구분하지 못한다(등록 연결 = 클라이언트 식별자). 그래서 개인 에이전트 경로는 계정 종류와 무관하게 위임·유형 제한·결과 최소화로 설계한다(D4-1). 고객 안내: 팀 요금제 + 기억 끄기 권장.

## Codex 검토 반영(2026-12-15, 6건 모두 반영)

1. [critical] 선택형 정책 규칙으로는 못 막음 → D3 필수 검사로 바꾸고 제안 저장 전 거부, 정규식 한계·사람 확인·완전 삭제 명시.
2. [high] `get` 권한·공용 에이전트 요청자 기준 없음 → D2 열람 권한 계약.
3. [high] D4 가 기본 꺼진 플래그에 의존, 검증이 실제 상한과 안 맞음 → 플래그 무관, 위험을 자가 승인으로 바로잡음, 역할 재조회.
4. [high] 요청자 기준 삭제로 공유 스레드를 못 지움 → D6 스레드 단위 보수적 삭제, 진행 중 턴 처리.
5. [high] 감사 인자만 가려서는 원문이 남음 → D3 허용 목록 메타데이터 감사, `error` 원문 제외, 보관 기한.
6. [medium] 문의 지식을 공개 답변으로 단정 → D1 함께 읽기, visibility·brand 유지.

## Codex 2차 검토 반영(2026-12-15, D4-1·D1-1, 6건 모두 반영)

1. [critical] 위임 Job 이 역할 상한·사람 승인 우회 → `source=mcp` 서버 전파, 플래그 무관 교차, 모든 자동 실행 분기 차단.
2. [high] 등록 client id ≠ 팀 계정 증명 → 보장 철회, 계정 무관 최소화, 조직 식별자 대조는 공급처가 줄 때만.
3. [high] 신뢰 표시만으로 주입 못 막음 → 업무 유형 허용 목록 + 유형별 최소 도구.
4. [high] `job_status` 소유권·자유 글 유출 → 본인만, 서버 생성 상태·링크만.
5. [high] 요청자 없는 주간 회고가 열람 계약과 충돌 → 관리자 명의 회고로 바꾸고 크론 자동 회고 보류.
6. [medium] 멱등성·회고 남발 → `clientKey` 유일 제약, Job 당 회고 하나·근거 없으면 생략·주간 한도.

## Codex 5차 검토 반영(2026-12-15, D5·D9·D10, 5건 모두 반영)

1. [high] Slack 경유가 승인 경계 우회 → 보류, 선행 조건(에이전트 턴 바로 실행 = 요청자 신뢰 범위) 명시.
2. [high] 체험 만료 후 승인 대기 제안 실행 → 제안 실행 게이트에서도 이용권 재검사, PENDING 유지.
3. [high] 이용권 판정이 활성화·체험 시작을 대체 못 함 → 활성 DeckInstance + 이용권, 활성화는 enableDeckInTx 만.
4. [high] 무료 한도 집행 위치 없음 → 수신 경계 요청 한도, 트랜잭션 내 수량 한도, 장애 시 정책, 단계 4-2(공개 전 필수).
5. [high] 마지막 claim 기준 대체는 중복·미예약 위험 → heartbeat 기준, 새 Job 만, 대체 전 크레딧 예약.
