# 문의 폼 대화창 동등화 — 정보는 하나로, 방문자 화면만 대화창/폼

- 작성: 2026-12-07 · 브랜치 `feat/inquiry-form-parity` (origin/develop `b945a97e`)
- 선행: #1808/#1809 폼 설정 공통 구역+탭

## 목표 (에디 2026-12-07)

1. 브랜드 공통 정보(머리글: 로고·이름)를 대화창과 폼이 같이 쓴다.
2. 방향 A: 폼을 대화창 수준으로. 원칙 — **모든 정보 관리는 동일, 방문자 UX만 대화창/폼으로 다르다.**

## 현재 차이 (코드 확인)

| 항목                              | 대화창 (`public-inquiry-chat.tsx`)                                           | 폼 (`public-inquiry-form.tsx`)                                                                |
| --------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| 브랜드 머리글                     | 항상(삽입 포함): 로고 + `brand?.name ?? form.name`                           | 단독 페이지만(`!embed && header`): 로고 + 브랜드명 + 폼 이름. 설정 미리보기에는 header 미전달 |
| 첫 안내                           | `chat.greeting` (평문 말풍선)                                                | `fields.intro` (마크다운)                                                                     |
| 공개 FAQ 답변                     | `/api/inquiry-public/forms/<uuid>/answer`                                    | 없음                                                                                          |
| 문의 유형                         | 칩 `chat.chips[{label, categoryKey}]` → 제출 `categoryKey` (`submit.ts:228`) | 없음                                                                                          |
| 대체 연락처                       | `chat.fallbackContact` 표시                                                  | 없음                                                                                          |
| 보충 질문(AI)·접수 항목·완료 문구 | 공통                                                                         | 공통                                                                                          |

공개 페이지(`app/f/[formUuid]/page.tsx`)는 `chat.enabled` 면 대화창만, 아니면 폼만 렌더 — 방문자는 하나만 본다.

## 결정

- **저장 스키마·DB 변경 없음.** `InquiryFormFields` JSON 의 기존 키를 그대로 쓰고 의미만 공통화한다.
  - 문의 유형 = `chat.chips` (대화창은 칩, 폼은 「문의 유형」 선택)
  - 대체 연락처 = `chat.fallbackContact` (양쪽 표시)
  - 첫 안내 문구: 설정 화면 입력 1개. 저장 시 `chat.greeting` 과 `intro` 에 같은 값을 쓴다. 불러올 때는 `chatEnabled ? greeting||intro : intro||greeting`. (내 판단: 키 정리는 후속 — 옛 키 정리 목록에 추가)
  - `chat.enabled` = 「방문자 화면」 선택(대화창 / 폼). 스위치 대신 두 선택지 라디오.
- 브랜드 머리글은 컴포넌트 하나(`InquiryBrandHeader`)를 대화창·폼이 같이 쓴다. 규칙: 로고(있으면) + 제목 `brand?.name ?? form.name`. 삽입(embed)·미리보기 포함 항상 표시. (폼의 기존 "브랜드명 작게 + 폼 이름 크게"는 대화창 규칙으로 통일)

## 설정 화면 (inquiry-form-editor.tsx)

```
기본 정보: 폼 이름 · 브랜드 · 사용 중
방문자 화면: (●) 대화창  ( ) 폼        ← chat.enabled
첫 안내 문구                             ← greeting = intro
문의 유형 (칩 목록: 이름 + 분류)          ← chat.chips
접수 항목 · 추가 질문
대체 연락처
완료 문구
                    미리보기 [대화창 | 폼] (기본=방문자 화면 값, 다른 쪽 미리 보기 가능)
```

- #1808 의 왼쪽 [대화창|폼] 탭은 없앤다(탭 전용 입력이 남지 않음). 미리보기 머리 토글만 유지하고 sticky 유지.
- 미리보기 머리에 현재 방문자 화면이 아닌 쪽을 보고 있으면 "방문자에게는 대화창이 보입니다" 한 줄.

## 공개 폼 흐름 (public-inquiry-form.tsx)

```
[브랜드 머리글]
첫 안내 문구
문의 유형 (칩이 있을 때만, 선택 사항)   이름 · 이메일 · (연락처·회사) · 추가 질문 · 문의 내용 · 동의
[다음]
 → (A) FAQ 확인: answer API 에 "유형 라벨 + 문의 내용" 질의
     kind=answer → 답 카드 + [해결됐어요] [그래도 문의 남기기]
        해결됐어요 → 종료 화면("도움이 되었다니 다행입니다") — 접수 안 함, chat-event 로 집계(있으면)
        그래도 남기기 → 기존 흐름
     kind=intake → 바로 기존 흐름
 → (기존) 보충 질문 → 제출 (categoryKey 포함)
대체 연락처: 폼 하단 작은 안내 + FAQ 답 카드 아래
```

- FAQ 확인은 연락처를 입력받기 전에 하는 게 이상적이나, 폼 구조상 한 화면 → 「다음」 시점에 한다. answer API 입력에 이름·이메일 등 PII 를 넣지 않는다(문의 내용 + 유형 라벨만). 내용 자체 PII 는 기존 `answerChatQuestion` 차단 로직이 처리.
- answer API 는 `chatId` 를 요구 → 폼 마운트 시 1회 생성(대화창과 같은 형식). 토큰은 기존 form token.
- 실패·타임아웃·429 → intake 로 보고 그대로 진행(대화창과 동일 원칙).
- 제출 payload 에 `categoryKey` 추가(제출 스키마에 이미 있는지 확인, 없으면 공개 제출 스키마에 optional 추가 — 서버는 이미 `submit.ts:228` 에서 처리).

## 변경 파일

- `src/components/inquiry/inquiry-brand-header.tsx` (신규)
- `src/components/inquiry/public-inquiry-chat.tsx` — 머리글 교체(2곳: ChatPreview·본문)
- `src/components/inquiry/public-inquiry-form.tsx` — 머리글·문의 유형·FAQ 단계·대체 연락처, props 를 `PublicInquiryFormData` 기반으로 (chips·fallbackContact·brand 필요)
- `app/f/[formUuid]/page.tsx` — 폼에 form 데이터 전달
- `src/components/inquiry/inquiry-form-editor.tsx` — 설정 재배치, 미리보기에 브랜드 로고
- `app/api/d/inquiry/brands/route.ts` — `logoUrl` select 추가
- (필요 시) `src/lib/validations/inquiry.ts` 공개 제출 스키마 `categoryKey`
- 테스트: public-inquiry-form(유형 선택→categoryKey 제출, FAQ answer→해결 시 미제출, intake→기존 흐름, 실패→기존 흐름), public-inquiry-chat(머리글), editor(방문자 화면 라디오=chat.enabled, 첫 안내 문구 양쪽 저장)

## 단계

1. 브랜드 머리글 통일(작음) — 같은 PR 의 첫 커밋.
2. 설정 화면 재배치.
3. 공개 폼 유형·FAQ·대체 연락처.
4. jest·tsc·lint → 코드 리뷰 → develop → 미리보기 QA(Aside u1: 폼 방식 폼으로 FAQ 답/미답/해결/계속, 대화창 회귀, 삽입 모드 머리글) → main.
   - 미리보기 QA 의 answer 호출은 dev DB 폼, 운영 사용량 무관.

## 검증 기준

- 같은 브랜드 폼에서 대화창/폼 전환 시 머리글 동일(삽입·단독·미리보기).
- 폼: FAQ 로 답 가능한 질문 → 답 카드, 해결됐어요 → 접수 0건. 계속 → 접수 1건 + categoryKey 반영.
- 기존 운영 폼(미닝랩 대화형) 저장 없이 열고 닫으면 dirty 아님. 저장해도 greeting 유지, intro 가 greeting 과 같아짐(의도된 변화).
- 대화창 동작 회귀 없음.

## 위험·롤백

- 첫 안내 문구 통합은 기존 폼의 greeting≠intro 중 하나를 덮는다 → 운영 폼 수 적음(미닝랩 1·QA). 구현 전 운영 폼 두 값 확인, 다르면 에디에게 알림.
- 폼 FAQ 호출로 AI 예산(form 300/일, space 500/일) 사용량 증가 — 「다음」 1회당 최대 1회.
- 롤백: UI·클라이언트 흐름 위주, 스키마 무변경 → revert.

## Codex 계획 검토 (2026-12-07) — 지적 6건, 반영 6 (아래가 위 본문보다 우선)

1. [high] greeting/intro 통합 데이터 손실 → **자동 덮어쓰기 금지.** 편집기 「첫 안내 문구」 입력 1개는 두 값이 같거나 한쪽이 비어 있고 길이 ≤300 일 때만 쓴다. 이때 사용자가 그 입력을 실제로 고칠 때만 greeting·intro 둘 다에 쓴다(안 고치면 저장 payload 불변 → 열고 닫으면 dirty 아님). 두 값이 다르거나 intro >300 이면 「대화창 인사말」「폼 머리말」 두 입력을 그대로 보이고 "두 화면 문구가 다릅니다" 안내만. 공개 폼은 intro 가 비어 있으면 greeting 을 머리말로 표시(표시 대체, 저장 안 함).
2. [high] FAQ 답 뒤 접수 시 대화 기록 누락 → 대화창과 같은 계약으로 제출: chatId·faqTurns(question·answer·sig) 를 제출 payload 의 기존 chat 메타 필드로 보낸다(`submit.ts` 서명 검증 경로 재사용, 스키마 확인 후 그대로). intakeReason·chat-event 집계도 대화창과 같은 이벤트 이름 사용(가능한 것만, 새 이벤트 만들지 않음).
3. [high] PII 필터 과신 → 폼 FAQ 는 대화창과 **같은 보장 범위**(이메일·전화·주민번호 패턴 차단)임을 명시. 질의에는 문의 내용+유형 라벨만, 이름·이메일·연락처·회사·추가 질문 답은 절대 넣지 않는다. 문의 내용 칸 아래에 대화창과 같은 수준의 "개인정보는 적지 마세요" 안내.
4. [high] 공유 예산·IP 한도 소진 → (a) `loadPublicInquiryForm` 이 `hasPublicFaq`(공개 FAQ 1개 이상)를 내려주고, 없으면 폼은 FAQ 단계를 아예 건너뜀(호출 0). (b) 같은 질의 문자열은 한 번만 호출(결과 메모), 호출 중 버튼 비활성. (c) intake/429/실패는 바로 기존 흐름. 예산 구조 변경은 하지 않음(대화창과 공유가 의도 — 같은 브랜드 응대 지식 사용량).
5. [medium] 1,000자 제한 → 「유형 라벨 + 문의 내용」이 answer 스키마 상한을 넘으면 FAQ 단계 건너뜀(자르지 않음). 경계값 테스트.
6. [medium] 단독 폼 이름 손실 → 공통 머리글 규칙: 로고 + 제목 `brand?.name ?? form.name`, 브랜드가 있으면 그 아래 폼 이름을 작게. 대화창·폼·삽입·미리보기 모두 같은 컴포넌트.

## 재개 검증 (Codex, 2026-12-07)

- 기존 구현 초안을 보존해 계획의 보완 6건과 대조했다. DB 스키마·마이그레이션 변경 없음.
- 유형 미선택 상태의 빈 문자열을 `Number`로 바꿔 첫 유형을 선택하던 오류를 테스트로 재현한 뒤 수정했다.
- 공개 FAQ가 없는데도 공유 호출 예산을 예약하던 경로를 재현했다. PUBLIC·Space·브랜드 범위의 개수만 먼저 확인하고, 한도 통과 뒤에만 FAQ 본문을 읽도록 보완했다.
- 회귀: 8 suites / 162 tests 통과. FAQ 해결 시 미접수, 서명 전달, 유형 선택/미선택, HTTP 오류·네트워크 오류·자동 timeout, 재시도 캐시, 1,000/1,001자 경계와 유형 라벨 합산, FAQ 부재, 기존 안내 문구 보존·공통 입력 수정, 미리보기 전환을 포함한다.
- `npm run typecheck`, `NODE_OPTIONS=--max-old-space-size=8192 npm run build` 통과. 전체 lint 오류 0·경고 73(수정한 파일의 경고 없음). `git diff --check` 통과.
- 독립 코드 검토: 수정 필요 결함 없음. 권장된 오류·timeout·답변 캐시 테스트를 추가했다.
- 시각 확인: 임시 로컬 경로에서 실제 공개 컴포넌트에 합성 데이터만 전달하여 1280px 폼·390px 폼/대화창 미리보기를 확인했다. 모바일 document scrollWidth=innerWidth=390, 가로 넘침 없음. 임시 route·서버·Ego TaskSpace 13은 확인 후 제거/종료했다.
- 스크린샷(로컬 임시 artifact): `/tmp/inquiry-parity-desktop.png`, `/tmp/inquiry-parity-mobile.png`, `/tmp/inquiry-parity-chat-mobile.png`.
- 위 화면 검증은 초기 화면 렌더링 범위다. 운영/미리보기의 실제 AI 응답·실제 문의 저장·운영 Gmail/Space 설정은 검증하거나 변경하지 않았다. 사용량을 소비하는 answer API 호출도 하지 않았다.
- 홈페이지 노출 위치는 별도 결정이 필요하며, 기존 도입 문의·출시 알림 흐름은 유지한다.

### 최신 develop 통합

- `fd839d26`(#1813, 공개 채팅 회신 정보 안내 개선) 위로 rebase했다. 공통 머리글을 적용하면서 upstream의 `shrink-0`, `py-5 sm:py-6`, preview 본문 `min-h-0`를 보존했다.
- 통합 후 동일 8 suites / 166 tests 통과. 독립 검토에서 회신 정보 안내·스크롤·launcher 닫기 기능 보존을 재확인했다.
- 위 로컬 스크린샷은 rebase 전 머리글 간격 기준이며, 최종 간격의 배포 미리보기 QA는 별도로 남긴다.
