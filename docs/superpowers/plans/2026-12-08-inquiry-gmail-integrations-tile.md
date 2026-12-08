# 문의 관리 Gmail 연결을 「외부 서비스 연결」 화면으로 옮기기

## 목표

Gmail 연결 정보(Client ID·Secret, 메일함 연결·재연결·해제, 발신 주소)를 `/settings/integrations`의 **Gmail 타일 + 팝업**으로 옮긴다.
문의 관리 응대 설정에는 연결 상태 요약과 「연동 화면에서 관리」 링크만 남긴다.

**이유**

- 설정 화면 원칙: 연동 = 공식 로고 타일 + 팝업.
- 같은 Space에 Google 클라이언트 입력 장소가 두 군데(Google 마케팅 타일, 문의 응대 설정)라 헷갈린다.
- 에디 결정(2026-12-08): 「연동 화면에 Gmail 타일」.

## 하지 않는 것

- **API 경로·DB·OAuth 리디렉션 URI는 그대로 둔다.**
  - `/api/d/inquiry/gmail/*`, `/api/d/inquiry/mailboxes/*`는 바꾸지 않는다.
  - 고객이 Google 콘솔에 등록한 `.../api/d/inquiry/gmail/callback`도 그대로 유효하다.
  - 마이그레이션 없음.
- Google 마케팅과 클라이언트를 합치지 않는다. Gmail은 내부 동의 화면을 쓰는 별도 프로젝트가 필요할 수 있다.

## 변경 파일

1. `src/lib/integrations/catalog.ts`
   - `IntegrationId`에 `'gmail'`을 추가한다.
   - `INTEGRATIONS`에 항목을 추가한다:
     - group `협업 도구`, name `Gmail`
     - description `문의 답장을 내 Gmail 주소로 보냅니다.`
     - logo `/brand/gmail.svg`, 없으면 lucide `Mail`
     - `kind: 'dialog'`, `requiredDeck: 'inquiry'`, `adminOnly: true`, **`hiddenForMember: true`**
     - `adminOnly`는 본문 접근만 막고 타일 노출은 막지 않는다(Codex 지적).
2. `src/lib/integrations/load-status.ts`
   - ADMIN일 때 `InquiryMailbox`를 Space 기준으로 센다(`safe()`로 감싼다).
   - 상태:
     - 판정 순서(Codex 지적: 정상과 재연결 필요가 섞이면 장애가 가려진다)
       1. `REAUTH_REQUIRED`가 하나라도 있음 → `attention` (최우선)
       2. `ACTIVE` 있음 → `connected`, 요약 `메일함 N개`
       3. 없음 → `not_connected`
       4. 조회 실패 → `unknown`
   - 메일 주소는 요약에 넣지 않는다(기존 원칙: 요약에 식별값 금지).
3. `src/components/integrations/integrations-grid.tsx`
   - 팝업 본문 맵에 `gmail: <InquiryMailboxCard />`를 추가한다. 기존 카드를 그대로 재사용한다.
   - `?gmail=<결과>`는 Google 마케팅처럼 첫 렌더에서 한 번 읽어 카드에 넘긴다.
   - 팝업을 열 수 없을 때(승인 도중 권한 회수·덱 꺼짐 → `forbidden`)는 그리드 위에 같은 결과 문구를 띄운다. 그래야 결과가 사라지지 않는다(Codex 지적). 문구 맵은 카드에서 export해 같이 쓴다.
4. `src/components/inquiry/inquiry-mailbox-card.tsx`
   - 문구 중 「응대 설정」을 가리키는 안내를 위치 중립 문구로 바꾼다.
   - 결과 알림은 카드가 URL을 직접 읽지 않고 prop(`gmailResult`)으로 받는다. 응대 설정에서는 더 이상 쓰지 않는다.
5. `app/api/d/inquiry/gmail/callback/route.ts`
   - 결과 리디렉션을 `/settings/integrations?open=gmail&gmail=<outcome>`으로 바꾼다.
   - 주석도 고친다.
   - install 쪽에 돌아갈 곳을 저장하는 로직이 있으면 함께 맞춘다.
6. `src/components/inquiry/inquiry-settings.tsx`
   - `<InquiryMailboxCard />` 자리를 작은 요약 카드(`InquiryMailboxSummary`)로 바꾼다.
   - 요약 카드 내용:
     - 연결된 메일함 수와 각 메일함의 발신 주소. 기존 `mailboxLabel()` 표시를 쓰고, GET `/api/d/inquiry/mailboxes`를 재사용한다.
     - 버튼 「Gmail 연결 관리」 → `/settings/integrations?open=gmail`.
     - 연결이 없으면 「Gmail을 연결하면 답장을 내 주소로 보낼 수 있습니다」와 같은 버튼을 보인다.
   - MEMBER 분기는 두지 않는다(Codex 지적). 응대 설정 페이지는 이미 ADMIN 전용이고, 메일함 GET도 ADMIN 미만에는 403이다.
7. 테스트
   - catalog·grid 테스트
     - 타일 노출: inquiry 덱 켜짐 + ADMIN만
     - MEMBER가 `?open=gmail`로 직접 와도 안 열림
     - 팝업을 열 수 없을 때 `?gmail=forbidden`이면 상단에 문구가 보임
   - load-status 혼합 상태(ACTIVE + REAUTH) → attention
   - callback 리디렉션 테스트
   - 요약 카드 테스트

## 단계

1. 위 1~3번 → 연동 화면에서 Gmail 팝업이 열리는지 확인한다.
2. 5번(콜백) → 연결 후 연동 화면 팝업으로 돌아오는지 확인한다.
3. 6번(요약 카드) + 4번 문구.
4. `npx tsc --noEmit`, 관련 jest, `npm run lint`.
5. 미리보기 배포에서 확인한다(Aside u1, 미리보기 테스트 계정): 연동 화면 Gmail 타일·팝업, 문의 응대 설정 요약.
6. develop → main 릴리스. 운영 「워크덱」 Space에서 타일 상태·팝업을 캡처해 확인한다.

## 검증

- 타일은 inquiry 덱이 켜진 Space의 ADMIN에게만 보인다. inquiry 덱이 없는 Space에는 안 보인다.
  - MEMBER가 ?open=gmail로 직접 들어와도 열리지 않는다.
- 혼합 상태(ACTIVE + REAUTH_REQUIRED)이면 attention으로 판정한다(테스트).
- 팝업을 열 수 없는 상태에서 ?gmail=forbidden 등이 오면 그리드 위에 결과 문구가 보인다(테스트).
- 팝업 안에서 Client 저장, Gmail 연결 시작, 발신 주소 저장이 기존과 같이 동작한다. API는 그대로라 회귀 위험은 UI 배치뿐이다.
- 콜백 결과 알림(connected·denied·scope_missing 등)이 연동 화면 팝업 안에서 보인다.
- 문의 응대 설정에서 클라이언트 입력 칸이 사라지고, 요약과 링크만 보인다.

## 위험·롤백

- 연결 진행 중이던 사용자는 콜백 뒤 새 화면으로 돌아간다. 결과 알림만 위치가 바뀌고 저장은 이미 끝난 상태다.
- 롤백: PR revert. DB·API 변경이 없어 데이터 영향은 없다.

## Codex 리뷰 반영 (2026-12-08)

지적 4건 모두 반영.

- high, OAuth 결과 유실 → 그리드 상단 대체 표시
- high, 상태 우선순위 → REAUTH 우선
- medium, MEMBER 타일 노출 → hiddenForMember
- medium, MEMBER 요약 분기 → 삭제
