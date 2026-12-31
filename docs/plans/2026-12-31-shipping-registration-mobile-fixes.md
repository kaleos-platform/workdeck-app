# 배송 등록 모바일 레이아웃 수정 계획

기준은 2026-12-31 `origin/develop`의 `530fd1ff`다. PR1의 범위는 레이아웃 오류 수정이다. [승인된 와이어프레임](../design/plans/shipping-registration-tables/plan.md)의 구조 변경은 별도 PR에서 진행한다.

## 목표와 경계

360×800, 390×844, 414×896에서 주문·파일을 검토할 때 제목과 조작부가 화면 안에 있고, 필드명이 읽히며, 터치 영역이 44×44 CSS px 이상이어야 한다. 1280×844에서도 다운로드 버튼 전체가 보여야 한다. 1280의 화면 구성과 표 밀도는 유지한다.

기존 조사에서 550컷 모두 document와 main의 가로 넘침이 0이었다. 그런데도 배송 파일 버튼이 잘리고 판매채널이 한 글자씩 쌓였다. 이번 완료 기준은 **창 안쪽 폭, 실제로 잘리는 조상 요소, 글자와 열의 너비, 버튼 전체의 가시성**이다. 수치는 WebKit 기준이고 세 값은 360 / 390 / 414 순서다. 원본은 `/tmp/mobile-qa/ship-reg-1231/captures/{webkit,chromium}-{폭}/`에 있다.

- 유지할 흐름은 카드 → 편집 Sheet, 붙여넣기 → 파싱 → 추가, 업로드 → 매핑·샘플 → 가져오기, 배송 파일 미리보기 → 다운로드 → 처리 완료 확인이다. 직접 처리 완료와 선택 배송파일은 각각 기존 확인창과 즉시 다운로드를 유지한다.
- 이번에는 표의 열 순서와 개수, 필드, API, 권한, DB, 저장 시점, 오류 처리, 기존 탭을 변경하지 않는다. 주문 카드로의 전환·열 묶음·업로드 단계 분리·배송방식별 접기는 후속 PR로 분리한다. 수동 매칭의 두 줄 정렬은 이 계획에 포함한다.
- 아래에서 `page.tsx`는 `app/d/seller-ops/shipping/registration/page.tsx`, 별도 경로 없는 배송 컴포넌트는 `src/components/sh/shipping/` 기준이다.

## 계획 검토 반영

- [high] 배송 전용 mock은 아래 메서드·경로 조합만 허용하고 PATCH/POST 본문과 DELETE의 빈 본문, 성공·실패 후 목록·선택·창 상태를 각각 검사한다.
- [high] 긴 원본 상품명과 채널명을 스크롤 본문에 넣고 높이를 320px 줄인 상태와 높이 320px에서도 검색·저장·취소에 접근할 수 있는지 검사한다.
- [medium] 박스 크기와 실제 hit 영역을 따로 검사한다. 공용 닫기처럼 16px 박스에 가상 영역이 붙은 대상은 44px 경계 hit-test만 적용한다.

## 영향 범위

기준 커밋에서 아래 방식으로 `app`과 `src`의 직접 import 파일 수를 셌다. TSX 테스트를 포함하므로 실제 화면 수와 다르다. 상대 경로·재수출 누락을 보완하려고 JSX 호출부도 확인했다.

```bash
for part in ui/dialog ui/table ui/button ui/select ui/floating-action-bar sh/products/listings/option-picker-dialog sh/shipping/{delivery-file-dialog,product-match-dialog,bulk-paste-dialog,upload-dialog}; do
  printf '%s ' "$part"
  rg -l "components/${part}['\"]" app src -g '*.tsx' | wc -l
done
rg -n '<(OptionPickerDialog|ProductMatchDialog|DeliveryFileDialog|BulkPasteDialog|UploadDialog)\b' app src -g '*.tsx' -g '!**/__tests__/**'
```

| 대상 | 직접 import | 적용 경계 |
|---|---:|---|
| `src/components/ui/dialog.tsx:56` · `table.tsx:9` | 134 · 88 | 공용 grid와 Table은 그대로 두고 호출부의 className과 래퍼만 조정한다. |
| `src/components/ui/button.tsx:22` · `select.tsx:34` · `floating-action-bar.tsx:37` | 376 · 108 · 17 | 공용 크기·하단 위치를 바꾸지 않는다. 등록 화면과 각 Portal 내부에만 적용한다. |
| `bulk-paste-dialog.tsx` · `upload-dialog.tsx` | 각각 1 | 등록 전용이다. |
| `delivery-file-dialog.tsx` · `product-match-dialog.tsx` | 각각 2 | 등록 외 `order-detail-table.tsx:416,692`가 사용한다. 공통으로 필요한 폭·높이 제한은 해당 기능 창에서만 적용하고 주문 상세도 회귀 검증한다. 등록 전용 행 배치·터치 스타일은 호출부에서 명시적으로 구분한다. |
| `src/components/sh/products/listings/option-picker-dialog.tsx:303` | 8 | 등록 외 재고 위치 매핑·대조·발주, 키워드·판매상품·생산에서 사용한다. `registration-table.tsx:689`에서만 회수 선택용 크기를 전달한다. 기존 기본값과 다중 선택 모드는 유지한다. |

공용 primitive, `app/layout.tsx:34`의 Toaster, 전역 CSS는 변경하지 않는다. 공용 수정이 불가피해지면 해당 파일의 직접·상대 import와 실제 호출부를 다시 조사하고 별도 검증 범위를 정한다.

## 단계 1. 회귀를 먼저 재현

- [ ] `e2e/mobile-shipping.spec.ts:4,75,124`의 현행 목록·편집·일괄 선택 검사를 보존한다. 네 기준 크기를 명시적으로 추가한다. 기존 공통 screens의 412는 414를 대체하지 않는다. 기존 639·640 경계 검사도 유지한다.
- [ ] `e2e/fixtures/mobile/screen.ts:10`의 openScreen은 GET만 허용한다. 배송 테스트에서 GET은 기존 fixture 데이터와 상품·채널·프리셋 목록만 사용한다. 쓰기 허용 목록은 `/api/sh/shipping` 아래 `POST /import/preview`, `POST /import`, `POST /generate-file/bundle`, `POST /postal-lookup`, `PATCH /orders/{orderId}/items/{itemId}/match`, `POST /column-mapping-presets`, `DELETE /column-mapping-presets/{presetId}`, `DELETE /orders/{orderId}`다. 조회 결과를 저장하는 경우에만 `PATCH /orders/{orderId}`의 postalCode를 허용한다. ID는 fixture 값으로 한정한다. 기존 route보다 먼저 처리되도록 등록 순서를 확인하고 나머지는 기존 차단 규칙에 맡긴다. 실제 서버로 전달하지 않는다.
- [ ] 10행·11개 데이터 열, 긴 주소, 이름 끝에서 옵션이 달라지는 상품, 배송방식 1개와 3개(4/3/3건), 매칭 전후, 교환 자사 회수, 채널 미지정, 매핑 0개와 11개, 원본 파일 없는 복원, 수동 옵션 0·1·3개를 준비한다. 파일 생성 가능 주문은 필수값과 매칭을 모두 채운다.
- [ ] 아래 검사를 먼저 실행한다. 수정 전 360 ZIP의 버튼 이탈, 1280 XLSX의 오른쪽 잘림, 수동 3종의 높이 초과, 업로드 360 레이블 압축으로 각각 실패하는지 확인한다. 이후 단계마다 같은 케이스를 다시 실행한다.

## 단계 2. 배송 파일 창과 표 폭

- [ ] `delivery-file-dialog.tsx:146,162,177,185,204,217`의 `max-w-[90vw]` 안에서 grid의 자동 최소 폭이 12열 표를 따라간다. 표 1,257~1,258px에 자체 스크롤 여유는 0이고 ZIP 창은 966/939/917px 넘친다. 1280의 1,152px 창에서도 XLSX·ZIP 다운로드 오른쪽이 각각 71·73px 잘린다.
- [ ] 이 DialogContent에 `grid-cols-[minmax(0,1fr)] min-w-0`를 주고 요약·목록·방식별 카드·표 래퍼·footer에 `min-w-0 max-w-full`을 전파한다. 창은 `max-h-[90dvh]`, 행은 제목/본문/버튼의 `auto minmax(0,1fr) auto`로 제한한다. 로딩 중에도 본문 행을 유지한다.
- [ ] 방식별 목록의 `max-h-[65vh] overflow-auto`를 본문 한 곳의 `min-h-0 overflow-y-auto`로 정리한다. 외부 `overflow-x-auto`를 제거하고 `Table`이 제공하는 `[data-slot=table-container]`만 가로 스크롤한다. 표나 창에 overflow-hidden만 걸어 잘림을 숨기지 않는다.
- [ ] `bulk-paste-dialog.tsx:107,116,140,156`과 `upload-dialog.tsx:1396,1440`도 중복 가로 스크롤 래퍼를 정리한다. 붙여넣기 창은 dvh 한도 안에서 본문만 스크롤하고 입력 포커스·커서가 보이게 한다. 배송 파일은 번호, 나머지는 첫 식별 열을 불투명 배경으로 고정한다. 긴 값은 셀 내부에만 말줄임을 적용하고 전체값을 남긴다.
- [ ] 1280 본체 `registration-table.tsx:733–764`는 16열 1,952/1,214px(+738)과 체크·받는분 고정을 유지한다. 붙여넣기 1,155/972(+183), 업로드 1,235/1,230(+5)도 열을 압축하지 않고 표 안에서 끝 열까지 접근하게 한다. 첨부 양식의 열 수·순서, 파일명, 5행 샘플, XLSX/ZIP 분기, 성공 뒤에만 실행하는 `onGenerated`를 유지한다.

## 단계 3. 상품 매칭과 회수 선택

- [ ] `product-match-dialog.tsx:488,499,543,596,692,722,792,827`에서 검색 목록만 vh로 제한해 담은 옵션이 늘면 창이 커진다. 3종에서 높이 898/909/902px, 1280에서도 854px다. 360의 채널상품 상세는 가로로 7px 넘친다.
- [ ] 해당 창에 `max-h-[90dvh] min-w-0 flex flex-col`을 적용한다. 짧은 창 제목과 하단 조작부만 `shrink-0`, 원본 상품명·채널명을 포함하는 가운데는 `min-h-0 min-w-0 overflow-y-auto`로 둔다. 탭·목록·복귀 행의 긴 텍스트만 줄어들게 한다. 긴 검색 결과는 본문 안에서 기존 25/45vh 한도를 dvh 단위로 유지한다. 수동 저장과 취소를 화면 안에 두고, 키보드 축소 시에도 검색·마지막 옵션에 스크롤로 접근하게 한다.
- [ ] 360에서 상품명 93px가 47px로 눌리는 원인은 같은 flex 행의 수량·합계·삭제가 모두 shrink-0이기 때문이다. 등록 모바일의 첫 줄은 상품명과 옵션에 전폭을 배정한다. 둘째 줄은 감소·수량·증가, 주문 수량과 합계, 삭제 순이다. 긴 이름은 식별 가능한 전체값 확인 수단을 두고 1280은 기존 한 줄을 유지한다.
- [ ] 채널 상품 → 옵션 구성 → 복귀, 검색 결과 없음, 수동 수량 하한 1·합계·제거·별칭 저장, 회수 선택 뒤 원래 Sheet 복귀를 확인한다. 주문 상세의 `forceAlias`와 바코드 탭, 다중 옵션 경로에는 등록 전용 레이아웃을 적용하지 않는다.

## 단계 4. 파일 업로드의 헤더·레이블·경고

- [ ] `upload-dialog.tsx:782–832`의 한 줄 헤더에서 복귀와 임시저장 삭제가 36/6/0px 겹치고 제목과 파일명이 사라진다. 모바일에서 복귀·제목과 파일 작업 묶음의 줄바꿈을 허용한다. 버튼은 축소하지 않고 긴 파일명에만 말줄임과 전체값을 제공한다. 전체 높이는 `100dvh` 안에서 본문만 스크롤한다.
- [ ] `upload-dialog.tsx:1136,1217–1241`의 판매채널 레이블 폭은 23/46/54px로 4/2/1줄이다. 레이블과 필수 표시는 한 줄로 유지하고 Select의 최소 폭을 가용 폭에 맞춘다. 자동 입력 Badge가 차지할 자리가 없으면 다음 줄로 보낸다.
- [ ] `upload-dialog.tsx:865–890,1101–1133`의 매핑 수·경고·버튼이 폭을 다툰다. 누락 시 5/4/3줄, 복원 시 7/6/4줄이다. 경고를 전폭으로 줄바꿈하고 버튼 묶음을 따로 정렬한다. 360에서 각 경고는 두 줄 이하, 하단 취소·가져오기와 본문 마지막 필드가 모두 접근 가능해야 한다.
- [ ] 비밀번호 재시도, 프리셋 적용·불일치·삭제 확인, 임시저장 복원, 고정 날짜, 주문 총 결제금액, 필수값에 따른 가져오기 비활성화, 전체·부분 실패와 성공 건수를 그대로 유지한다.

## 단계 5. 모바일 터치 영역과 선택 알림

아래는 수정 전 CSS px다. 모바일에서 label과 가상 요소를 포함한 실제 유효 영역을 44×44 이상으로 맞춘다. 겹치는 투명 영역은 허용하지 않는다. 기존 44px 주문 카드·Sheet·작업 바 본체와 1280의 조밀한 버튼은 유지한다.

| 위치 | 확인한 조작 크기 |
|---|---|
| `page.tsx:1087,1096,1159,1171,1420,1437` | 설정 링크·일괄 선택지 32, 완료·삭제·가져오기 확인 36 |
| `bulk-paste-dialog.tsx:133,170`, `delivery-file-dialog.tsx:185` | 미리보기 32, 취소·추가·다운로드 36 |
| `upload-dialog.tsx:789,810,819,879,882,940,959,1007,1109,1129` | 복귀·임시저장 삭제·다른 파일·취소 등 32, 파일 선택·가져오기·비밀번호 입력과 확인 36, 보기 아이콘 박스 36×36 |
| `upload-dialog.tsx:1145,1165,1183,1205,1225,1247,1292` | 프리셋 관리 36×32, 삭제 22×22, 현재 매핑 저장 32, 입력·Select 36, 펼친 항목 32 |
| `upload-dialog.tsx:1512,1532,1552,1564,1657,1675,1758,1792` | 날짜 모드 61×19, 날짜 입력 28, 매핑 제거 16×16, 열 선택 36, 오류 복사 28, 재업로드·수정 36 |
| `product-match-dialog.tsx:504,518,544,734–792,804,827` | 검색 36, 탭 29, 복귀 28, ± 28×32, 수량 40×32, 삭제 32×32, 별칭 label 40 이하, 저장·취소 36 |
| `src/components/sh/products/listings/option-picker-dialog.tsx:384,622` | 회수 검색·닫기 36 |

- [ ] 실제 버튼과 입력을 우선 늘린다. 작은 아이콘의 기존 가상 영역은 먼저 hit-test한다. 공용 닫기 16px는 사방 14px가 있어 이미 44다. 비밀번호 보기도 `src/components/ui/password-input.tsx:32`의 확장 영역을 확인한다. Portal로 열리는 선택지와 중첩 창은 각각의 Content에서 범위를 지정한다.
- [ ] `page.tsx:981–1004,1152`의 선택 다운로드 성공 알림은 하단 삭제 버튼과 세로 9px, 1280은 15px 겹친다. 선택 파일 결과에만 작업 바 실제 상단보다 8px 이상 위에 표시할 여백을 준다. 이 알림만 `top-center`로 지정하고 실제 경계 간 간격을 검사한다. 전체 Toaster나 일반 알림의 위치는 유지한다.
- [ ] 선택 유지·해제, 미저장 제외 안내, 선택 삭제 확인, 메모 Enter 적용을 확인한다. 높이 축소 시 바 내부 세로 스크롤 56/38/0px는 허용하되 적용·삭제·해제까지 접근할 수 있어야 한다.

## 단계 6. 통과 기준과 실행

`e2e/mobile-shipping.spec.ts`에서 기존 `expectScreenFits`에 아래 검사를 더한다. 폰트와 열림 애니메이션이 안정된 뒤, 자동 스크롤을 유발하는 클릭이나 `expectTouchTargets`보다 먼저 초기 위치를 잰다.

- [ ] 각 활성 dialog와 제목·footer의 `scrollWidth - clientWidth`는 0이다. 창 네 변은 viewport 안에 있다. 제목과 버튼의 네 변도 창 안쪽과 각 스크롤 조상의 보이는 영역에 들어와야 한다. 다운로드·취소·가져오기·저장에 `toBeInViewport({ ratio: 0.999 })`를 적용한다. WebKit의 소수점 반올림만 허용하고 버튼 네 변과 텍스트 넘침, 내부 여러 지점의 hit-test를 함께 확인한다. 하단을 덮는 toast도 검사한다.
- [ ] 다음 계산을 **각 방식의 표마다** 적용한다. 스크롤 전과 끝에서 footer 좌표가 고정되고 마지막 셀이 보이는지 확인한다. 부모 폭까지 표와 같이 커진 경우는 실패다.

```ts
const dialog = page.getByRole('dialog').last()
const containers = dialog.locator('[data-slot="table-container"]')
await expect(containers.first()).toBeVisible()
for (const container of await containers.all()) {
  const geometry = await container.evaluate((el) => {
    const dialog = el.closest('[role="dialog"]')!
    const table = el.querySelector('table')!
    const box = el.getBoundingClientRect()
    const bounds = dialog.getBoundingClientRect()
    const start = el.scrollLeft
    el.scrollLeft = el.scrollWidth
    const end = el.scrollLeft
    const last = table.querySelector('thead th:last-child')!.getBoundingClientRect()
    el.scrollLeft = start
    return {
      inside: box.left >= bounds.left && box.right <= bounds.right,
      excess: el.scrollWidth - el.clientWidth,
      end,
      lastVisible: last.left >= box.left - 1 && last.right <= box.right + 1,
      widths: Array.from(table.querySelectorAll('thead th'), (th) => th.getBoundingClientRect().width),
    }
  })
  expect(geometry.inside).toBe(true)
  expect(Math.abs(geometry.excess - geometry.end)).toBeLessThanOrEqual(1)
  expect(geometry.lastVisible).toBe(true)
}
```

- [ ] 고정 fixture에서 붙여넣기·업로드 11열, 배송 파일 12열(번호 포함), 데스크톱 본체 16열을 검증한다. 모바일 긴 샘플에서는 `excess > 0`이고 해당 컨테이너 하나만 이동한다. 첫 열 고정, 받는분·전화의 초기 전체 노출, 우측 끝 상품·수량·메모 접근을 검사한다. 열별 최소 폭은 동일 폰트의 헤더와 대표값 한 줄 측정 폭에 좌우 padding을 더해 정한다. 긴 주소·상품명은 기존 내부 한도 200/240px를 적용하고 번호·수량은 짧은 값 기준으로 별도 검사한다. 11열을 화면 폭으로 나눠 압축하지 않는다.
- [ ] `Range.getClientRects()`의 서로 다른 y값으로 판매채널 1줄·경고 최대 2줄을 확인한다. 복귀/삭제 경계 교차 면적은 0이다. 수동 상품명은 93px 예시가 잘리지 않고 수량 행보다 위에 있다. 3종에서도 창 이탈 0, 마지막 옵션까지 접근 가능해야 한다.
- [ ] `e2e/fixtures/mobile/screen.ts:33`의 터치 검사를 일반 버튼에 재사용한다. label은 연결된 조작 영역으로 재며 가상 영역은 크기 단언을 생략하고 중심과 상하좌우 ±21px hit-test만 수행한다. 입력에 초점을 둔 채 높이를 320px 줄여 480/524/576에서 붙여넣기 커서, 매칭 검색, 메모, 비밀번호, 회수 검색과 버튼 접근성을 다시 잰다. 실제 iOS 키보드 확대와 safe area는 별도 실기기 확인 대상으로 기록한다.
- [ ] 격리한 로컬 테스트 사본에서만 CI와 같이 fixture를 복사한다. 비어 있는 포트 34731에 dev를 띄운 뒤 다른 터미널에서 실행한다. 결과는 양 엔진 전 케이스 통과, 기존 모바일 테스트 회귀 0건이다. 종료 후 서버를 내린다.

```bash
mkdir -p app/mobile-fixture
cp -R e2e/fixtures/mobile/pages app/mobile-fixture/
npx next dev -H 127.0.0.1 -p 34731
```

```bash
PLAYWRIGHT_BASE_URL=http://127.0.0.1:34731 npx playwright test --config playwright.mobile.config.ts e2e/mobile-shipping.spec.ts --project=webkit --project=chromium
npm run typecheck
npm run lint
npm run build
```

## 위험과 롤백

- 고정 열이 다른 셀을 가리거나 중첩 스크롤이 생기면 해당 표의 래퍼·고정 열 변경만 되돌리고 열별 실패 캡처를 보존한다.
- 높이 제한과 44px 확대로 짧은 화면의 본문이 사라질 수 있다. 복원 오류와 수동 3종을 함께 검사한다. 주문 상세 바코드·다른 회수 선택 화면에 영향이 있으면 공통 동작을 원복하고 등록 호출부로 한정한다.
- 배송 파일 폭, 매칭, 업로드, 터치·알림을 독립적으로 검증한다. 회귀 발생 시 해당 묶음의 스타일과 호출부만 역적용하고 다른 변경은 남긴다. 데이터·스키마 롤백은 필요 없다. 재검증 전에는 배포하지 않는다.

## PR2 · 가져오기 공통 오류 검토 반영

- [high] `app/api/sh/shipping/import/route.ts:102–125,154–162,186–240`은 그룹별 커밋 뒤 성공 수와 오류 첫 행 최대 50개만 반환한다. (a)를 적용해 실패한 그룹의 모든 원본 행 번호와 파싱 실패 행을 별도로 반환하고 같은 파일의 재시도에서 해당 행만 다시 묶는다. `upload-dialog.tsx:705–764`에서 누적 등록 건수와 재시도 범위를 표시·복원하고 혼합 파일의 매핑 수정 후 중복 생성 0건을 검증한다. 스키마 변경은 없다.
- [high] `upload-dialog.tsx:275–321,498–514,579–614,705–747,935–996`에서 복원된 암호 파일은 기존 매핑을 유지한 채 import 전에 비밀번호를 다시 묻는다. 오입력 재시도·취소 후 재선택 및 새로고침 → 복원 → 가져오기 성공을 검증하고 비밀번호는 임시저장하지 않는다.

## 구조 변경

2026-12-31 에디가 승인한 [세 화면의 A안](../design/plans/shipping-registration-tables/plan.md)을 PR3 → PR4 → PR5로 나눈다. 이 절은 구현 전 검토용이다. 각 PR은 해당 화면과 테스트만 변경한다. 아래 행 번호는 PR1 기준이며 별도 경로가 없는 파일은 `src/components/sh/shipping/` 아래에 있다.

### 공통 경계

- 360px를 기준으로 설계하고 `sm` 미만에서만 새 배치를 쓴다. 640px 이상은 PR1의 표, 열 순서, 스크롤, 버튼과 가져오기 흐름을 유지한다. 1280px에서는 창 밖으로 나가는 버튼이 없어야 한다. 공용 Dialog, Table, Sheet, API, DB는 변경하지 않는다.
- 표시 방식만 분기한다. 입력·파싱 결과·저장 대상·네트워크 호출은 각 기존 Dialog 한 곳에서 소유한다. 모바일 표시용으로 별도 주문 배열, 파일, 매핑 복사본이나 두 번째 폼을 만들지 않는다. 접힘·단계·샘플 인덱스만 화면 상태로 둔다. 저장·호출 로직은 화면 분기 위에 두고 화면을 바꿔도 Dialog를 다시 마운트하지 않는다. 숨은 화면은 포커스나 접근성 트리에서 제외하고 같은 id를 중복 렌더링하지 않는다.
- `app/d/seller-ops/shipping/registration/page.tsx:530,1062,1118,1399`의 등록 목록 추가·업로드 결과·완료 확인 연결은 유지한다. 직접 처리 완료, 선택 배송파일 즉시 다운로드, 매칭·교환 Sheet는 변경하지 않는다. 다른 화면도 사용하는 배송 파일 창만 등록 호출을 명시적으로 구분한다.

### PR3 · 붙여넣기 A — 주문 카드

**변경 파일**  `bulk-paste-dialog.tsx:32–96,108–185`, `e2e/mobile-shipping.spec.ts` 및 신규 `__tests__/bulk-paste-dialog.rtl.test.tsx`.

1. `handleParse`로 미리보기가 만들어지면 원문 입력을 접고 수정할 수 있게 한다. 기존 `preview`의 최대 10행만 순서대로 그린다. 카드에 원본 행 번호, 받는분·전화·주소·상품명·수량을 함께 표시하고 펼치면 우편번호·배송메시지·주문일자·주문번호·결제금액·메모까지 확인할 수 있다. 표시 기준은 기존 `EXPECTED_COLUMNS`의 11칸이다. 빈 칸이나 같은 수취인도 행을 합치지 않는다.
2. 원문 `text`와 기존 미리보기 한 벌을 사용한다. 원문을 수정하면 오래된 미리보기로 추가하지 않도록 다시 미리보기를 요청한다. 모바일 전용 파서를 만들지 않는다. 기존 `handleApply`가 탭·개행, 앞 공백, 날짜·수량 기본값을 처리하고 **전체 행**을 `onParsed → handleBulkPaste`에 한 번 전달한다. 카드 열기나 접기는 임시 주문 생성·저장을 유발하지 않는다.
3. **검증**  빈 입력, 1·10·11행, 빈 중간 칸, 동명이인, 긴 주소, 상품 없는 행, 수정 후 재검토·취소를 확인한다. 11행에서 10개 카드만 미리 보이고 추가 후 목록에는 11건이 한 번씩 들어가야 한다. 모바일과 표에서 같은 원문의 결과를 비교한다. 임시 ID를 제외한 필드가 같고 추가 시 서버 쓰기 요청은 없어야 한다.

### PR4 · 업로드 A — 칸 연결 → 샘플 검토

**변경 파일**  `upload-dialog.tsx:229–335,471–705,785–935,1071–1515`, `e2e/mobile-shipping.spec.ts`, `e2e/fixtures/mobile/shipping-actions.ts` 및 신규 `__tests__/upload-dialog.rtl.test.tsx`.

1. 기존 파일 선택과 비밀번호 재시도 뒤 1단계에서 판매채널·프리셋·필수 3개(받는분·전화·주소)를 우선 노출하고 선택 8개를 접는다. 날짜 누락 시 샘플 검토로 이동하기 전에 주문일자 영역을 펼쳐 해당 입력으로 안내한다. 서버 제출 직전의 기존 검증도 유지한다. 기존 파일·매핑·채널·날짜 검사를 공유하고 경고는 원인 필드 가까이에 둔다. 원본 파일이 없는 복원은 다시 선택 경로를 제공한다. 필수값을 채우면 하단에서 샘플 검토로 이동한다.
2. 2단계의 이전·다음은 `preview.sampleRows` 범위에서만 움직인다. `src/lib/del/channel-import-parser.ts:303–340`의 실제 샘플은 최대 5행이다. 예를 들어 10행 파일의 탐색은 ‘샘플 1 / 5’, 실행은 ‘10건 가져오기’로 구분한다. 빈 샘플은 0건 안내와 복귀를 제공한다. 카드에 현재 `mapping`의 열 인덱스 순으로 원본 값을 표시하고 고정일과 주문 총액 모드를 반영한다. 다중 결제 열은 각 원본 값을 구분해 보여 준다. 여러 열의 합산·정규화·주문 병합 결과를 클라이언트에서 새로 계산하지 않는다. 원본 열과 값, 미사용·빈 열도 확인 가능하게 한다.
3. `UploadDialog`의 `file`, `fileMissing`, `preview`, `mapping`, `selectedChannelId`, `orderDateFixed`, `paymentIsOrderTotal`과 기존 `MappingView`의 연결·해제 및 프리셋 핸들러를 양쪽에서 그대로 쓴다. 단계 이동·복귀·리사이즈 시 재업로드, 자동 매핑 재실행, 임시저장 삭제가 없어야 한다. 재개·새 파일은 1단계부터 시작하고 샘플 인덱스를 초기화한다. `del:upload:${batchId}`의 저장 필드, 300ms 지연, 복원 및 삭제 조건을 유지한다. 단계·채널·비밀번호를 저장 필드에 추가하지 않는다.
4. 마지막 버튼만 `handleImport`를 호출한다. 기존 FormData와 `POST /api/sh/shipping/import` → 서버 `parseWithMapping` → `onImported`를 유지한다. 완전 성공 때만 기존 성공 경로에서 임시저장을 지우고 목록을 갱신한다. 부분·전체 실패의 ‘매핑 수정’은 입력을 유지한 1단계로, ‘새 파일 업로드’는 기존 `clearAll`로 돌아간다.
5. **검증**  `POST /api/sh/shipping/import/preview`는 파일 선택 시에만 요청한다. 미리보기·이전·다음·돌아가기에서 import 요청 0건, 확정 1회당 1건을 단언한다. 파일명·batchId·channelId·columnMapping(다중 열 순서, 고정일, 총액 플래그)과 기존 표의 요청이 같아야 한다. 필수 누락, 0·1·5행 샘플, 프리셋 일치·불일치·저장·삭제, 복원, 파일 교체, 비밀번호 재시도, 오류 수정 뒤 재시도와 성공 후 건수·임시저장 상태를 검사한다.

### PR5 · 배송 파일 A — 배송방식별 요약과 카드

**변경 파일**  `delivery-file-dialog.tsx:28–97,145–260`, `app/d/seller-ops/shipping/registration/page.tsx:1062`의 등록 전용 표시 옵션, `e2e/mobile-shipping.spec.ts` 및 신규 `__tests__/delivery-file-dialog.rtl.test.tsx`. `order-detail-table.tsx`에서 여는 창은 기존 표를 유지한다.

1. 기존 `preview.methods` 순서대로 방식명·주문 수·생성 행 수·분리 기준을 표시한다. 첫 방식을 펼치고 나머지는 접는다. 열린 방식은 `shippingMethodId`로 구분한다. 방식마다 `SAMPLE_LIMIT` 이내의 출력 행을 카드로 보여 준다. 주문당 1행과 옵션당 1행에서 같은 수취인이 반복돼도 임의로 묶거나 행 수를 주문 수로 바꾸지 않는다.
2. `app/api/sh/shipping/generate-file/bundle/route.ts:272–298`이 반환한 `columnFields[i].field`로 받는분·전화·주소(`fullAddress`)·상품·수량을 식별하고, 값은 `sampleRows[r][columnFields[i].column]`에서 읽는다. 양식에 없는 값은 주문 원장으로 보충하지 않는다. ‘출력 열 전체 보기’는 `headers[i]`와 같은 순서로 빈 헤더·중복 이름·고정값·0도 보존한다. 빈 방식에는 샘플 없음 안내를 둔다. 별도 생성기·재조회·카드용 저장소는 만들지 않는다.
3. **검증**  `POST /api/sh/shipping/generate-file/bundle`에서 열 때만 `{batchId, preview:true}`, 명시적 다운로드 때만 `{batchId}`를 보낸다. 접기·상세·취소에서 추가 요청은 없어야 한다. 한 방식 XLSX, 세 방식 ZIP, 행 수와 주문 수가 다른 옵션 분리, 방식별 0·5·6행, 사용자 정의 열 순서, 로딩·실패·재시도를 검사한다. 기존 `handleGenerate` 성공 시에만 파일명·다운로드 1회와 `onGenerated → handleComplete` 확인창 1회를 검증하며 완료 제출은 하지 않는다.

### 공통 검증과 되돌리기

- PR마다 해당 Jest, `npm run typecheck`, Chromium·WebKit의 `mobile-shipping`을 실행한다. 360·390·414·639px에서는 카드나 단계만 보이고 640·1280px에서는 기존 표가 보여야 한다. 단계 중 639↔640 전환 후 값·스크롤 접근성·요청 횟수를 다시 검사한다. PR1의 `expectFrame`·`expectTouchTargets` 검사는 유지한다. 각 PR에서 해당 화면의 모바일 표 단언만 카드·단계 단언으로 옮기고 데스크톱 열 수·너비·고정 열·끝 열 접근 검사는 보존한다.
- 가짜 데이터와 명시적 메서드·경로 mock만 사용한다. 긴 한글과 공백 없는 값, 미매핑, 키보드 높이 축소에서도 카드·본문·footer별 가로 넘침 0, 전체값 접근, 44px 조작 영역과 하단 버튼 hit-test를 확인한다. 스크린샷을 PR1과 비교한다.
- 상태 소실·중복 제출·표 회귀가 있으면 해당 PR의 표시 분기 및 테스트 변경만 되돌려 PR1 배치로 복귀한다. 저장 형식과 API가 같으므로 데이터 변환은 없다.

## 후속 PR · 파일 가져오기 중복 방지 (2026-12-31)

에디 결정에 따라 기존 미리보기에서 중복이 있을 때만 「이미 등록된 주문번호 N건」과 선택지를 표시한다. 기본은 「건너뛰기」이고 분할 등록을 원하면 「그래도 등록」을 선택한다. 별도 확인 창이나 스키마 변경은 없다.

- **판정 기준** — 현재 Space 안에서 같은 `batchId`·판매채널(`channelId`)·비어 있지 않은 `orderNumber`의 `NORMAL` 주문만 비교한다. 한 파일에서 처음 함께 등록하는 동일 번호의 서로 다른 배송 그룹은 기존대로 유지한다. 교환 주문은 원 주문번호를 재사용할 수 있고 재등록은 번호를 비운다. 번호 없는 주문은 중복 방지 대상 밖이다. 미리보기는 현재 매핑과 재시도 범위로 전체 파일에서 중복 **번호 수**를 세고, 가져오기는 건너뛴 **그룹 수**와 그룹별 원본 행 번호·주문번호·사유를 반환한다.
- **[HIGH] 새 파일 업로드** — 부분 성공 후 파일을 교체해도 서버가 이미 등록한 주문을 다시 확인한다. 기존 미리보기에서 분할 등록을 명시한 경우에만 `duplicatePolicy=allow`로 보낸다.
- **[MEDIUM] 응답 유실** — 정책을 생략해도 서버 기본값은 `skip`이다. 실패한 요청의 허용 선택을 재사용하지 않고 다시 확인한다.
- **[MEDIUM] 다른 탭** — 세션 저장 여부와 무관하게 주문 생성 트랜잭션에서 같은 묶음·채널·번호의 동시 가져오기를 직렬화한 뒤 기존 주문을 검사한다. 화면에서 허용한 번호만 함께 보내 미리보기 이후 다른 탭에서 생긴 중복은 건너뛴다.
- **[LOW] N배송** — 자동 수집 건은 허용 선택과 무관하게 건너뛰며 오류·재시도 목록에서 제외한다. 실제 실패가 없으면 임시저장을 지운다.
- **검증** — import·preview API에서 skip·allow·다른 채널·교환·빈 번호·N배송과 분할 등록을 확인한다. RTL에서 파일 교체·응답 유실·명시적 허용·암호 복원 후 오입력과 재입력을 검사한다. tsc, 관련 Jest, Chromium·WebKit mobile-shipping 및 원격 CI를 통과한 뒤 develop에 squash 머지한다.
