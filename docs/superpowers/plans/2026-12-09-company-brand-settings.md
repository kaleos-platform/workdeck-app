# 1단계 — 설정 → 회사·브랜드 (회사 정보·브랜드 관리 이전)

- 결정 기록: `docs/superpowers/specs/2026-12-09-inquiry-reply-mail-design.md` (결정 3·7)
- 와이어프레임 합의: 2026-12-09 에디 「네」
  - ① 회사 정보 탭
  - ② 브랜드 탭 + 편집 팝업
  - ③ 모집 관리·브랜드 운영에 링크만 남김

## 목표

회사 정보와 브랜드(로고·강조색·연락처)를 업무와 무관한 작업 공간 설정 한 곳에서 관리한다. 2단계(답장 메일 틀)와 3단계(워크덱 기본 발송)가 이 값을 읽는다.

## 하지 않는 것

- 메일 틀·발송 변경(2·3단계)
- 테이블 이름 변경
  - `HiringCompanyProfile` 테이블은 그대로 둔다.
  - Prisma 모델 이름만 `CompanyProfile` + `@@map("HiringCompanyProfile")`로 바꾼다. DB rename은 없다.
- 기존 `/api/sh/brands`, `/api/hiring-posts/company-profile` API 삭제
  - 상품 폼·공고 공개 페이지가 쓰므로 유지한다.
  - UI 진입점만 설정으로 옮긴다.
- 새 저장소 버킷
  - 기존 public 버킷 `sales-content-assets`를 쓰고, 경로를 `{spaceId}/brand-assets/{uuid}.{ext}`로 둔다.
  - 세일즈 콘텐츠 로고도 이미 이 버킷을 쓴다.

## 스키마 (마이그레이션 1개, `migrate dev`)

- `CompanyProfile`(= HiringCompanyProfile)에 nullable 열을 추가한다:
  - `logoUrl`, `accentColor`(#RRGGBB)
  - `contactEmail`, `contactPhone`, `address`, `businessNumber`
- `Brand`에 nullable 열을 추가한다: `accentColor`, `homepageUrl`, `contactEmail`, `contactPhone`
- 모두 nullable이라 기존 행 영향이 없다. 롤백은 열 삭제다.

## API (작업 공간 단위, 업무 구독과 무관)

- `GET /api/spaces/[spaceId]/company-profile`
  - 멤버면 읽을 수 있다.
  - 행이 없으면 `companyName = space.name` 기본값을 준다.
- `PUT` 같은 경로
  - 권한: ADMIN 이상(`requireSpaceAdmin`), Origin 확인.
  - zod로 검증한다: URL은 https만, 이메일, 색은 hex, 길이 제한.
- `GET/POST /api/spaces/[spaceId]/brands`, `PATCH/DELETE /api/spaces/[spaceId]/brands/[brandId]`
  - 쓰기는 ADMIN 이상이다.
  - 이름 중복(P2002)이면 409.
  - **삭제 전 영향 건수**를 돌려주고 확인을 받는다.
    - 브랜드 삭제는 문의 브랜드별 응대·응대 지식·세일즈 콘텐츠 프로필을 **Cascade 삭제**한다.
    - 상품·문의·폼은 브랜드 연결만 풀린다(SetNull).
    - 확인 문구에 「응대 지식 N개가 함께 지워집니다」를 표시한다.
  - 확인한 건수를 그대로 다시 확인한다(Codex high 반영).
    - DELETE 본문에 확인 때 받은 건수 `{ expected: { knowledge, brandSettings, scProfiles } }`를 넣는다.
    - 서버는 트랜잭션 안에서 다시 센다. 다르면 409와 새 건수를 돌려주고, 화면은 다시 확인을 받는다.
- `POST /api/spaces/[spaceId]/brand-assets` (로고 업로드)
  - ADMIN 이상
  - PNG·JPG만, 1MB 이하, 매직 바이트로 확인한다.
  - SVG는 받지 않는다. 메일 호환이 떨어지고 스크립트 위험이 있다.
  - 공개 URL을 돌려주면 폼이 그 값을 `logoUrl`로 저장한다.
  - 저장할 때 로고가 바뀌면 이전 객체를 지운다. 우리 버킷의 `{spaceId}/brand-assets/` 경로일 때만 지운다.
  - 업로드만 하고 저장하지 않은 객체는 남는다(Codex medium 부분 반영).
    - `ponytail:` 1MB×취소 횟수 정도라 감수한다.
    - 많이 쌓이면 참조 없는 객체를 정리하는 cron을 추가한다.
- 모든 변경 요청(PUT·POST·PATCH·DELETE·업로드)에 Origin 확인을 둔다.
- 업로드는 본문을 파싱하기 전에 Content-Length로 1MB를 넘는 요청을 거른다.

### 기존 쓰기 경로 정리 (Codex critical 2 반영)

- `/api/sh/brands` POST(이름만 생성)는 남긴다.
  - 새 상품 화면(`app/d/seller-ops/products/new`)의 「브랜드 바로 만들기」가 쓴다.
  - 이름만 만드는 일이라 위험이 낮다. 기존처럼 seller-hub 쓰기 권한으로 둔다.
- `/api/sh/brands/[brandId]` PATCH·DELETE는 **제거**한다.
  - 수정·삭제 UI(brand-manager)가 설정으로 옮겨 가고, 삭제 확인을 건너뛰는 우회로가 되기 때문이다.
- `/api/hiring-posts/company-profile` PUT은 **`showIntro`만** 받는다.
  - 회사명·소개·URL 같은 공용 칸은 무시하지 않고 400으로 거절한다.
  - GET은 공고 화면용으로 유지한다.
- 이렇게 해서 회사·브랜드의 공용 칸 수정은 새 API(ADMIN 이상) 한 경로로만 가능하다.
- 테스트
  - 두 API 계열에서 MEMBER 거부, 다른 Space 접근 거부
  - 기존 PATCH·DELETE가 사라졌는지(405)

### 권한 변화

- 브랜드 수정·삭제와 회사 정보 수정은 업무 쓰기 권한(멤버 포함)에서 **ADMIN 이상**으로 좁힌다.
  - 이유: 메일 발신자 표시·공개 화면에 나가는 값이다.
- 브랜드 생성은 두 곳에서 가능하다.
  - 상품 화면의 이름만 만들기: 멤버도 가능(기존과 같음)
  - 설정: ADMIN 이상

## 화면

1. 사이드바 설정에 「회사·브랜드」를 「외부 서비스 연결」 바로 아래에 추가한다. 모든 역할에게 보인다.
   - `app/settings/company/page.tsx`, `?tab=company|brands`(설정 탭 원칙)
   - MEMBER는 읽기 전용이다. 입력 칸 대신 값을 표시하고 「관리자만 수정할 수 있습니다」를 보인다.
2. 회사 정보 탭
   - 와이어프레임 ①. 기존 `company-profile-form` 필드를 옮기고 새 칸을 더한다.
   - 「공고에 기업 소개 표시(showIntro)」는 빼서 모집 관리에 남긴다.
3. 브랜드 탭
   - 와이어프레임 ②. 카드 목록과 편집 팝업으로 구성한다.
   - 로고 업로드, 색 선택(`<input type="color">` + hex), 비운 칸은 「회사 정보 사용」으로 표시한다.
4. 모집 관리 → 설정 → 기업 정보
   - 와이어프레임 ③ 왼쪽.
   - 안내 배너 + 요약 카드 + showIntro 스위치만 둔다.
5. 브랜드 운영 → 상품 → 브랜드, 설정 → 브랜드
   - 와이어프레임 ③ 오른쪽.
   - 읽기 전용 목록 + 「브랜드 관리 열기」 링크만 둔다.
   - `brand-manager.tsx`의 추가·수정·삭제 UI를 제거한다.

## 공용 조회 함수 (2·3단계가 씀)

- `src/lib/company/profile.ts`
  - `getSenderIdentity(spaceId, brandId|null)`
    - 반환값: `{ name, logoUrl, accentColor, contactEmail, contactPhone, homepageUrl, address, businessNumber }`
    - 브랜드 값을 먼저 쓰고, 비어 있으면 회사 값을 쓴다.
    - **`name`만** 마지막에 `space.name`으로 채운다. 이메일·전화·URL·색은 둘 다 없으면 `null`이다(Codex high 반영).
      - 3단계에서 「회신 주소 없으면 기본 발송 막기」 판정에 그대로 쓴다.
    - 다른 Space의 brandId가 오면 브랜드를 무시한다(`spaceId` 조건으로 조회).
  - 1단계에서는 함수와 테스트만 만든다. 호출은 2단계에서 붙인다.

## 테스트

- API: 권한(MEMBER 403·ADMIN 200), 검증 실패 400, 중복 409, 삭제 영향 건수, 업로드 형식·크기 거부
- `getSenderIdentity` 우선순위
- 화면: 탭 전환, MEMBER 읽기 전용, 모집 관리·브랜드 운영 링크 노출
- 기존 공고 공개 페이지(`app/p/[uuid]`)·sitemap이 모델 이름 변경 뒤에도 동작하는지 확인한다(`prisma.companyProfile`로 호출부 교체).

## 단계

1. 스키마와 모델 이름 변경 → `prisma generate` → 호출부 교체(route·p 페이지·sitemap) → tsc
   - **모집 데이터 정리(`src/lib/hiring/purge.ts:207`)에서 회사 정보 삭제를 뺀다**(Codex critical 1 반영).
     - 이 삭제는 `src/lib/billing/data-purge.ts`의 미구독 파기에 연결돼 있다.
     - 회사 정보는 공용이라 모집 데이터를 정리해도 남아야 한다.
     - 대신 모집 전용 `showIntro`만 기본값(true)으로 되돌린다.
     - 회귀 테스트: 모집 정리 뒤에도 회사 정보 행이 남는지 확인한다.
2. API + 테스트
3. 설정 화면 + 사이드바
4. 모집 관리·브랜드 운영 화면 축소
5. lint·tsc·jest → 미리보기 배포에서 Aside로 캡처 확인(미리보기 테스트 계정)
6. develop → main. 운영에서 「워크덱」 Space에 회사 정보를 입력하는 것은 에디 확인 뒤에 한다.

## 위험·롤백

- 모델 이름 변경(`@@map`)은 DB에 영향이 없다. 놓친 호출부는 tsc가 잡는다.
- 브랜드 삭제 Cascade는 기존 동작과 같지만, 진입점이 넓어지므로 확인창으로 막는다.
- 롤백: PR revert. 열 추가 마이그레이션은 남아도 무해하다(nullable).

## Codex 계획 검토 반영 (2026-12-09)

지적 5건 — 반영 4, 부분 반영 1.

| 등급 | 지적 | 처리 |
|---|---|---|
| critical | 모집 정리가 공용 회사 정보를 지움 | 반영: purge에서 삭제를 빼고 showIntro만 초기화, 회귀 테스트 추가 |
| critical | 기존 쓰기 API가 ADMIN 제한과 삭제 확인을 우회 | 반영: sh PATCH·DELETE 제거, hiring PUT은 showIntro만, sh POST(이름만 만들기)는 새 상품 화면 때문에 유지 |
| high | 삭제 확인과 실제 삭제 사이 경쟁 상태 | 반영: expected 건수를 트랜잭션에서 다시 확인하고, 다르면 409 |
| high | 모든 칸을 space.name으로 채워 발송 차단 판정이 깨짐 | 반영: name만 space.name으로 채우고, 다른 Space의 brandId는 무시 |
| medium | 업로드 Origin·크기 사전 제한, 고아 객체 | 부분 반영: Origin·Content-Length 제한, 교체 시 이전 객체 삭제. 취소로 생긴 고아 객체는 감수(ponytail 메모) |
