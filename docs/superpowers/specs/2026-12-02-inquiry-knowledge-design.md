# 문의 관리 — 응대 지식(KMS) 1차 설계

- 작성: 2026-12-02. 인계 `.omc/handoffs/2026-12-02-inquiry-kms.md`의 에디 결정(12-02)을 이어 받는다.
- 시안: `docs/design/plans/inquiry-kms/` (UX 검토 반영본)

## 의도

운영 AML 「의식주의」의 공개 FAQ·응대 지식이 전부 빈칸이다. 지금은 브랜드마다 마크다운 두 덩어리(`publicFaqMd`·`knowledgeMd`)라 무엇이 쓰이는지, 무엇이 빠졌는지 보이지 않고, 브랜드 행이 공통 행을 통째로 대체해 공통 칸에 넣은 FAQ가 쓰이지 않는 함정도 있다. 1차는 **항목 단위 관리 화면 + AI가 답하지 못한 질문 모으기**다.

## 목표 / 비목표 / 실패 조건

- 목표: 항목별 FAQ·내부 지식 관리(공개 여부·브랜드·사용 횟수), 답 못한 질문 목록에서 [답변 추가]로 항목 생성.
- 비목표(2차): 답장 → 지식 환류, AI 답변 근거 표시, 같은 질문 묶기, FAQ 즉시 시험.
- 실패 조건: 고객 원문·연락처가 새로 저장되거나 공개 FAQ로 새어 나감 / 공개 FAQ가 커져 대화창 응답이 5초 제한을 넘김 / 옛 입력칸에 입력했는데 아무도 안 읽음.

## 결정 (에디 12-02)

1. 답 못한 질문은 **접수된 문의에서만** 모은다. 접수하지 않고 떠난 질문은 저장하지 않는다(새 PII 저장 없음).
2. **항목 테이블**(`InquiryKnowledgeItem`)을 새로 두고, 지식 항목은 **공통 + 브랜드를 합쳐** 쓴다.
3. 미닝랩 공개 FAQ 8문항은 이 기능 배포 뒤 항목으로 넣는다.
4. 시안 UX 검토본 승인(「진행」).

## 제 판단으로 정한 것 (에디가 고칠 수 있음)

- 합치는 것은 지식 항목뿐이다. 필요 정보·템플릿·서명·메일함·Slack 채널은 지금처럼 브랜드 행이 공통 행을 대체한다.
- AI 초안(`ai-triage`)은 내부 지식 + 공개 FAQ를 근거로 쓴다(지금은 내부 지식만). 금액·링크 경고의 근거 텍스트도 같다.
- 「브랜드별 응대」 탭의 FAQ·지식 입력칸은 같은 배포에서 없애고 링크로 바꾼다. API도 두 필드를 더는 받지 않는다. 옛 컬럼은 남기되 읽지 않는다(삭제는 다음 정리 때).
- 기존 내용은 마이그레이션 SQL이 내용 있는 칸만 항목 1개씩(「기존 공개 FAQ」·「기존 응대 지식」)으로 자르지 않고 옮긴다. 상한 검사는 늘리는 변경만 막아 이전 항목을 줄이는 편집은 허용한다.
- [답변 추가]는 AI 요약·확인 필요를 입력칸에 복사하지 않는다(고객 유래 텍스트가 공개 FAQ로 새는 것 방지). 출처 블록에 읽기 전용으로만 보인다.
- 쓰기 API는 구독 만료 쓰기 차단(`{ write: true }`)을 따른다.
- 권한: 화면·API 모두 응대 설정과 같은 관리자 권한.
- 공개 항목 저장 시 서버 검사(`ai-triage.ts`의 `EMAIL_RE`·`PHONE_RE`·주민번호 형태): 주민번호 형태는 막는다. 이메일·전화번호는 회사 대표 연락처일 수 있어(FAQ 근거 링크 검사에도 필요) 막지 않고, 요청에 `confirmContacts: true`가 없으면 422로 「고객 연락처가 아니라 회사 대표 연락처인지 확인」을 요구한다. 내부 항목은 검사하지 않는다.
- 상한: 항목 질문 200자, 답변 2,000자. 공개 항목 합계는 브랜드별(공통+그 브랜드) 10,000자(옛 `publicFaqMd` 상한과 같음). 내부 합계는 브랜드별 20,000자(옛 `knowledgeMd` 상한). 넘으면 저장을 막는다. 항목 수는 Space당 300개.
- 사용 횟수: 대화창 FAQ가 실제로 답을 낼 때, 인용문 전체를 포함하는 공개 항목들의 `useCount`를 1 올리고 `lastUsedAt`을 갱신한다. 항목 경계를 넘는 인용이 생기지 않게 항목 사이에 빈 줄 + `### ` 머리줄로 이어 붙인다. 내부 항목은 「—」.
- 답 못한 질문의 정의:
  - (가) 대화형으로 접수됐고, 접수 직전 FAQ 결과가 `unknown`·`low_confidence`·`unavailable`인 문의. 위젯이 사유를 보내고 서버는 이 세 값만 받아 `aiMeta.intakeReason`에 저장한다(클라이언트 값이라 표시용으로만 씀). `pii`·`promise`·`policy`는 빼고 저장하지 않는다.
  - (나) 최신 AI 초안의 `missingInfo`가 비어 있지 않은 문의.
  - 제외: 스팸, 원문 파기됨(`rawPurgedAt`), 이미 처리(`knowledgeGapHandledAt`)된 문의.
  - 목록에는 AI 요약·분류·브랜드·접수일·확인 필요만 보인다. 고객 원문·연락처는 보이지 않는다.
- 표시 컬럼: `InquiryConversation.knowledgeGapAt`(답 못한 질문이 된 시각 — 접수 시 intakeReason, 초안 저장 시 missingInfo로 설정·해제)으로 DB에서 거르고 50개씩 넘긴다. 처리 표시: `knowledgeGapHandledAt`(nullable). 항목을 출처 문의와 함께 저장하거나 [무시]하면 채운다. [되돌리기]는 null로 되돌린다. 보관 파기 때 따로 할 일은 없다(원문 파기 문의는 목록에서 빠진다).
- 출처: `InquiryKnowledgeItem.sourceConversationId`(onDelete SetNull). 항목 본문은 운영자가 쓴 글이라 보관 파기 대상이 아니다.
- 사이드바 이름 「응대 지식」, 탭 「항목」·「답 못한 질문」, 경로 `/d/inquiry/knowledge?tab=items|gaps`.

## 데이터 모델

```prisma
enum InquiryKnowledgeVisibility { PUBLIC INTERNAL }

model InquiryKnowledgeItem {
  id                   String   @id @default(cuid())
  spaceId              String
  brandId              String?  // null = 공통
  visibility           InquiryKnowledgeVisibility
  question             String   // ≤200
  answer               String   @db.Text // ≤2000
  useCount             Int      @default(0)
  lastUsedAt           DateTime?
  sourceConversationId String?
  createdById          String?
  createdAt            DateTime @default(now())
  updatedAt            DateTime @updatedAt
  // relations: space Cascade, brand Cascade, sourceConversation SetNull
  @@index([spaceId, visibility, brandId])
}
// InquiryConversation += knowledgeGapAt DateTime?, knowledgeGapHandledAt DateTime?  (@@index([spaceId, knowledgeGapAt]))
```

RLS는 생성 마이그레이션 안에 둔다(기존 inquiry 테이블과 같은 방식).

## 화면

시안 `docs/design/plans/inquiry-kms/plan.md` ①~⑭가 정본이다.

## 빌더에게 남긴 것

컴포넌트 분할, 목록 정렬(항목: 사용 많은 순 → 최근 수정 순, 답 못한 질문: 최근 접수 순), 문구 세부.
