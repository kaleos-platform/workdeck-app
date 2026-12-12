# 서비스 안 문의하기 이전 1단계 검증

기준: `origin/develop`의 `35b12187`. 구현 브랜치: `feat/inquiry-in-app-identity-continuation`. 검증한 코드: `1b941339`.

## 구현 범위

- 폼별 고객 확인 키 발급·재발급·삭제와 HMAC 서명 검증, 확인된 고객 문맥 암호화 및 보관 기간 만료 시 파기.
- `embed.js`의 열기 API와 메모리 기반 신원 전달, 만료 갱신·연락처 재수집·재동의. 기존 홈페이지 launcher와 삽입형 폼 유지.
- 응대 화면의 고객 확인 배지·이전 문의 수. AI에는 고객 문맥 중 계정명과 화면 경로만 전달.
- 미답변 문의의 매일 09:20 KST Slack 재알림. 본문·연락처를 조회하지 않고 Space별 실패를 격리.
- 앱의 조건부 문의하기 전환과 에이전트 제보의 신뢰 접수 경로. 설정이 없으면 기존 의견 접수 유지.
- 어드민 이전 안내와 신규·기존 개인정보 수집 항목 병기. 기존 의견 API, 첨부 및 처리 기능은 유지.

일반 폼의 신원 연동은 이번 범위가 아니다. 로그인 확인 필수는 저장된 대화형 폼에서만 켤 수 있으며, 필수 설정을 끄기 전에는 일반 폼으로 전환할 수 없다. 두 API의 조건부 저장으로 동시 변경도 검사한다.

## 검증 결과

코드를 고정한 최종 관련 Jest 실행은 **143 suites / 2,107 tests PASS**, 전체 ESLint는 **0 errors / 79 warnings**다. 독립 설치본 적용 후 typecheck와 production build, build 후 최종 typecheck가 모두 exit 0으로 종료했다.

- Production build: PASS (`npm run build`, Next.js 16.3.8 Turbopack). 페이지 생성 단계(445/445)를 완료했다. 무효 DB 주소로 인한 공개 업무·가격 설정의 기본값 fallback 로그는 있었으며, 이는 실 DB 검증을 뜻하지 않는다.
- Build 후 typecheck: PASS (`npm run typecheck`, exit 0).
- 첫 sandbox build는 컴파일 단계에서 6분간 CPU 0%로 정체되어 해당 실행만 중단했다(exit 130). 같은 명령을 sandbox 밖에서 실행한 build는 컴파일 14.1초 후 정상 종료했다.
- 독립 spec·품질 검토에서 확인된 중요 지적은 수정 후 재검토했다.
- 실 DB가 아닌 직렬화 mock에서 에이전트 동시 12건 중 10건 성공과 동일 transaction 사용을 확인했다. 실 DB 경합 검증은 수행하지 않았다.
- 합성 화면은 실제 chat 컴포넌트 복사본과 fake API만 사용하는 별도 fixture에서 확인했다. Desktop 패널 380px, mobile 390px에서 가로 넘침이 없고 계정 안내·요약·동의가 표시됐다. 합성 최종 POST의 브라우저 클릭은 포인터 제약으로 완료하지 못했으며, 제출·갱신·오류 복구는 컴포넌트 테스트로 검증했다.
- 최종 동의 수집 항목과 계정 전환 보완은 위 스크린샷 이후 변경이므로 해당 부분의 최종 증거는 자동 테스트다. 실메일·실 Slack 전송·운영 로그인 QA는 수행하지 않았다.

재현 명령:

```sh
npx jest src/lib/inquiry src/components/inquiry app/api/d/inquiry app/api/inquiry-public src/lib/agent src/lib/feedback app/api/feedback app/api/inquiry-identity src/components/layout src/components/admin/__tests__/feedback-page.test.tsx src/components/admin/__tests__/feedback-table.test.tsx src/lib/crypto --runInBand --silent
npm run lint
npm run typecheck
npm run build
```

검증은 활성 `.env` 파일이 없는 전용 worktree에서 수행했다. 누락된 공유 dependency로 첫 검사에서 8개 suite가 시작하지 못했고 타입 오류가 발생했으나, lockfile 그대로 별도 `npm ci --ignore-scripts` 설치와 저장소의 Excalidraw 패치 두 개를 적용해 해결했다. 공유 `node_modules`, `package.json`, lockfile은 변경하지 않았다. Build에는 실제 자격증명 대신 접속 불가능한 DB 주소와 Supabase placeholder만 제공한다.

## 주요 회귀 확인

- 잘못된 폼 키·만료 서명은 저장 전에 거부하고, 공개 `source=agent`로 신뢰 접수를 위조하지 못한다.
- 키 삭제와 필수 활성화, 대화창 비활성화와 필수 활성화의 교차 순서를 조건부 저장으로 검사한다.
- 신원이 늦게 도착해도 필수 연락처·전화·보충 질문을 건너뛰지 않는다. 완료한 답과 명시적 건너뛰기는 유지한다.
- 미완료 자동 소속은 계정 전환에 따라 바꾸고, 입력창에서 사용자가 수정하거나 직접 비운 값은 보존한다.
- POST 중 계정 변경은 현재 제출과 격리한다. 실패하면 새 계정으로 재동의하고, 성공하면 다음 문의에 적용한다.
- 신원 메시지 순번으로 늦은 만료 알림이 최신 신원을 폐기하지 못하게 한다. Token은 URL·저장소·로그에 넣거나 부모에게 반송하지 않는다.
- 갱신으로 시작 화면 수집 여부가 바뀌면 재동의한다. 화면 주소 값만 바뀌면 수집 항목이 같으므로 동의를 유지한다.
- 고객 문맥 원문·해시는 파기 대상이며, 목록과 상세 응답에 비밀키·암호문·해시를 그대로 노출하지 않는다.
- 에이전트 한도 확인과 생성은 동일 transaction에서 수행하고, 대상 Space 불일치·저장 실패 시 후처리하지 않는다.

## 운영 전환 전 조건

1. 전임 구현은 migration SQL을 `migrate diff`로 생성했으며 이번 작업에서도 `migrate dev`와 DB 적용을 수행하지 않았다. `docs/rules/02-architecture.md`의 개발 migration 절차를 별도 승인된 환경에서 확인해야 한다. `db push`와 운영 직접 SQL은 사용하지 않는다.
2. 문의 대상 Workdeck Space의 덱 활성·쓰기 가능 상태, 폼 활성 및 저장된 대화창 설정, 응대 지식과 발신 경로를 확인한다. 현재 운영 상태는 이 검증으로 확인하지 않았다.
3. 스위치를 끈 상태로 Preview에서 기존 의견 남기기 회귀를 확인한 뒤, 설정 담당자가 폼 키를 발급하고 서버 전용 환경에 등록한다. 키 원문을 저장소나 채팅에 전달하지 않는다.
4. 앱 전환은 `NEXT_PUBLIC_APP_INQUIRY_ENABLED=1`과 `NEXT_PUBLIC_INQUIRY_FORM_ID`가 모두 필요하다. 서명 키는 `WORKDECK_INQUIRY_IDENTITY_SECRET`이다. 홈페이지와 폼을 공유하는 초기 구성에서는 로그인 확인 필수를 끈다.
5. 에이전트 전환은 `WORKDECK_INQUIRY_SPACE_ID`와 `NEXT_PUBLIC_INQUIRY_FORM_ID`가 모두 필요하다. 실제 폼 소속이 해당 Space와 일치해야 한다.
6. 배포 뒤 승인된 테스트 데이터로 앱 문의·홈페이지 일반 문의·에이전트 제보·Slack 승인 흐름을 확인하고 다음 재알림 시각의 CronRun을 확인한다. 외부 메일 발송은 별도 명시 승인 대상이다.

앱·에이전트 접수 경로의 즉시 롤백은 앱 전환 스위치와 에이전트 대상 Space 설정을 제거하고 재배포하는 방식이다. 기존 의견 API를 유지했으므로 이전 화면의 제출도 계속 가능하다. 새 schema는 nullable 필드 또는 기본값 추가이며, 코드 롤백을 위해 원문 데이터를 이동하거나 삭제하지 않는다.

이번 작업에서는 credentials 조회·변경, DB 적용, 원격 push·PR 생성, 배포를 실행하지 않았다.
