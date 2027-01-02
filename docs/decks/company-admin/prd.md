# 회사 관리 deck — PRD

- **작성:** 2027-01-02, 리서치 세션(Claude). 근거는 에디 결정(2027-01-02)이다.
- **deck id:** `company-admin`. 기존 deck id는 영어 소문자이고 두 단어면 케밥케이스를 쓴다(`coupang-ads`, `seller-hub`, `sales-content`, `naver-ads`, `finance`, `recruiting`, `inquiry`). 이 관례와 맞아서 그대로 쓴다. 화면 이름은 「회사 관리」다.
- **근거 문서:** 리서치 `docs/research/2027-01-01-company-admin-research.md`(이하 "리서치"), 구성안 `docs/plans/2027-01-01-company-admin-deck-structure.md`(이하 "구성안", A안 확정)
- **구현 계획:** `docs/plans/2027-01-02-company-admin-p1.md`
- **상태:** P1 범위 합의용 초안이다. 화면 흐름은 `ui-plan` 시안(`docs/design/plans/company-admin-p1/`)으로 합의한다.
- **범위 변경(2027-01-02, 에디 시안 검토):** 기한 캘린더·알림·홈을 P1에서 뺐다(§11 후속). P1은 온보딩 설문(안내 포함)·설정에서 수정·서류함(검색·유형 필터)·서류 상세와 업로드·해지 전 내보내기다. 첫 화면은 서류함이다. 기한 규칙 목록(§8)은 후속을 위해 남겨 둔다.

## 1. 왜 만드나

소상공인과 작은 법인은 회사 유형에 따라 챙길 신고·서류가 다르다. 그런데 기준이 흩어져 있어서 대표가 직접 따라가기 어렵다.

- 개인이냐 법인이냐, 일반·간이·면세냐, 직원이 있느냐, 프리랜서에게 돈을 주느냐, 결산월이 언제냐에 따라 의무가 갈린다(리서치 "유형과 직원 수가 의무 목록을 정한다").
- 2027년부터 근로 간이지급명세서가 매월 제출로 바뀌고 고용·산재 보수총액신고가 폐지된다. 작년 일정표를 그대로 쓰면 틀린다.
- 사업자등록증, 정관, 등기부, 통장 사본, 계약서는 제출할 때마다 찾아야 한다. 인증서와 계약은 만료일이 따로 있다.

P1이 푸는 문제는 두 가지다.

1. **"우리 회사는 어떤 유형이지?"** 용어 안내와 판단 기준을 읽으며 회사 유형을 정한다. 이 답은 서류함 분류·추천 서류에 바로 쓰고, 후속 기한 기능의 입력이 된다.
2. **"그 서류 어디 있지?"** 회사 서류를 한곳에 두고, 이름·메모로 찾고, 만료일을 본다.

"이번 달 뭘 내야 하지?"(기한 캘린더·알림)는 캘린더 연동 검토와 함께 후속으로 미뤘다(§11).

## 2. 목표 / 비목표 / 실패 조건

**목표 (P1)**

1. deck 첫 진입 때 온보딩 설문(3단계, 7~9문항)으로 회사 유형 프로필을 만든다. 질문마다 정의·판단 기준·확인하는 곳·1차 출처 링크를 붙이고(§4.1), 「모름」을 허용한다. 설정에서 고칠 수 있다.
2. 서류함을 만든다. 업로드, 분류(문서 유형 필터), 이름·메모 검색, 발급일·만료일, 민감 서류 열람 제한과 열람 기록을 갖춘다.
3. 서류함 전체를 zip으로 내보낸다. 미구독 30일 파기 전에 가져갈 수 있어야 한다.

**비목표 (하지 않는 것)**

- 세금 신고·세액 계산·신고 대행. 세무사와 홈택스가 할 일이다.
- 세금계산서 발행(에디 결정 Q6). 발행 내역 기록은 P2, 홈택스 발행 안내는 후속 기한 기능에 둔다.
- 기한 캘린더·기한 알림·서류 만료 알림·홈 화면(후속, §11).
- 비밀번호 저장(Q3). 은행·공동인증서·가입 서비스 모두 저장하지 않는다.
- 홈택스·4대보험·은행·등기소 연동이나 스크래핑, 인증서 보관.
- 2차 출처 규칙(등기 2주, 임원 임기, 4대보험 취득·상실 등)을 P1에 싣는 것. 원문을 확인한 뒤 P2에 싣는다.
- 인사·급여(별도 deck, 나중), 주민번호 입력 필드.
- 다른 고객에게 공개하는 것. `released=false`를 유지하고 "워크덱" Space에서 먼저 도그푸딩한다.

**실패 조건 (P1을 다시 설계해야 하는 신호)**

- 온보딩 안내 문구의 기준(금액·업종·기한)이 1차 출처와 달라 사용자가 잘못 답했다는 신고가 1건이라도 나온다.
- MEMBER가 민감 서류를 열 수 있다.
- 파기 후 서류함 파일이 버킷에 남거나, 파기 전 내보내기가 실패한다.

## 3. 사용자 시나리오

**S1. 1인 간이과세 개인사업자(온라인 판매, 직원 없음, 프리랜서 디자이너에게 가끔 대가 지급)**

- deck에 처음 들어가면 온보딩으로 간다. 「과세 유형」 안내에서 사업자등록증의 「간이과세자」 표기를 확인하고 간이를 고른다. 프리랜서에게 3.3%를 떼고 준 적이 있어 「원천징수 지급」에 예를 고른다.
- 마지막 단계에서 추천 서류(사업자등록증, 통장 사본)를 보고 서류함으로 간다. 법인 전용 분류는 선택지에 없다.
- 서류함 위 안내 줄에 「통장 사본」이 아직 없다고 나와서 올린다. 거래처가 요청하면 「통장」으로 찾아 내려받는다.

**S2. 직원 3명인 일반과세 개인사업자(카페)**

- 온보딩에서 개인 / 일반 / 직원 있음을 고른다. 「원천징수 지급」은 안내를 읽고도 잘 몰라 「모름」을 고른다. 설정의 회사 유형에 「확인 필요」로 남는다.
- 상가 임대차계약서에 메모("보증금 3,000 / 월 180, 갱신 2027-03")를 달아 올린다. 나중에 「갱신」으로 찾는다. 위생교육 수료증에 만료일을 넣으면 목록에 만료 D-N이 보인다.

**S3. 소규모 주식회사(대표 포함 5명, 12월 결산, 벤처기업확인 보유)**

- 온보딩에서 주식회사 / 12월 결산 / 직원 있음을 고른다. 성실신고(법인) 기준은 세무사와 확인하라는 안내를 보고 「모름」을 고른다.
- 추천 서류 중 정관·법인 인감증명이 「아직 없음」으로 보이고, 서류함 위에 안내 줄이 뜬다. 정관·법인등기부·주주명부 사본·벤처기업확인서를 올린다. 주주명부 사본은 민감 서류로 표시돼 OWNER·ADMIN만 연다.
- MEMBER는 서류함에서 민감 서류의 이름과 분류만 본다. 검색할 때 민감 서류의 메모는 찾지 않는다.

## 4. P1 범위

| 기능 | 내용 |
|---|---|
| 온보딩 설문 | deck 첫 진입 때(프로필 없음, ADMIN 이상) 3단계 설문으로 보낸다: ① 사업자 ② 사람과 지급 ③ 규모·확인. 질문마다 안내 카드(§4.1)를 붙인다. 모든 예/아니오 질문에 「모름」이 있다. 마지막 단계에서 답 요약과 추천 서류를 보여 주고 저장 후 서류함으로 간다. MEMBER는 온보딩으로 보내지 않고 서류함에 "관리자가 아직 회사 유형을 정하지 않았습니다" 배너를 보인다. |
| 설정에서 수정 | 설정 → 회사 유형. 같은 질문을 한 화면에 묶어 보이고, 질문마다 「기준 보기」를 접어 둔다. 「모름」인 질문에는 「확인 필요」 표시를 단다. 수정은 ADMIN 이상이다. |
| 프로필 답의 P1 사용처 | ① 서류 분류 선택지(법인 전용 분류는 개인에게 숨김, §6.1) ② 추천 서류 목록과 서류함 안내 줄 ③ 후속 기한 기능의 입력(지금은 저장만). 법인 메뉴(P2)가 생기면 메뉴 노출에도 쓴다. |
| 서류함 | 업로드(PDF·이미지), 분류, 발급일·만료일, 메모, 민감 표시, 새 버전 올리기(이전 버전 보관), 삭제. **검색**은 서류 이름과 메모로 찾는다. **필터**는 문서 유형(분류) 탭이다(모바일은 Select). 만료일이 30일 안이면 목록에 만료 D-N을 amber로 보인다(알림은 보내지 않는다). |
| zip 내보내기 | 서류함 전체(현재 버전, 선택하면 이전 버전 포함) + 목록 CSV. zip 하나에 **파일 500개·200MB**까지 담고, 넘으면 여러 zip(1/N)으로 나눠 받는다. 받지 못한 파일은 다시 시도할 수 있고, 파일별 개별 다운로드 목록도 함께 준다. 미구독 파기 안내 메일에 내보내기 링크를 넣는다. |

### 4.1 온보딩 안내 카드

질문마다 **정의**(한 줄), **판단 기준**(사용자가 자기 상황과 대조할 금액·업종·기한), **확인하는 곳**, **1차 출처 링크**를 단다. 카드 아래에 "참고용 안내입니다. 확인 YYYY-MM-DD"를 둔다. 문구는 코드 상수(`ONBOARDING_GUIDES`)로 두고 출처별 `checkedAt`을 적는다. **구현 첫 단계에서 링크 원문과 기준 수치를 다시 대조한다**(아래는 2027-01-02 리서치·국세청 검색 기준). 2차 출처로만 확인한 수치는 문구에 넣지 않는다.

| 질문 | 대상 | 판단 기준(요지) | 확인하는 곳 | 출처 |
|---|---|---|---|---|
| 사업자 형태(개인 / 주식회사 / 유한회사) | 전체 | 법인등록번호(13자리)가 있거나 등록증 제목이 법인사업자면 법인 | 사업자등록증 | [국세청 사업자등록](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2444&cntntsId=7777) |
| 과세 유형(일반 / 간이 / 면세) | 전체(법인은 간이 없음) | 간이: 직전 연도 공급대가 1억 400만 원 미만 개인(부동산임대·과세유흥 4,800만 원), 일부 업종 배제. 면세: 면세 재화·용역만 공급 | 사업자등록증 과세 유형 표기 | [부가가치세 개요](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?cntntsId=7693&mi=2272) |
| 결산월 | 법인 | 정관의 사업연도. 법인세는 결산월 말일부터 3개월 안 | 정관, 법인등기부 | [2027 세무일정](https://www.nts.go.kr/nts/ad/taxSchdul/selectList.do?mi=135747&taxYear=2027) |
| 직원 | 전체 | 근로계약을 맺고 급여를 주는 사람(아르바이트·일용직 포함, 대표 본인 제외) | 급여 이체, 4대보험 가입 내역 | [간이지급명세서(근로)](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=40678&cntntsId=239032) |
| 원천징수 지급 | 전체 | 프리랜서 3.3% 대가, 강사료·원고료 등 기타소득, 이자·배당, 법인 대표 급여 | 이체 내역 | [사업소득 원천징수](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?cntntsId=7902&mi=6622) |
| 원천세 반기별 납부 | 전체 | 직전 연도 상시 종업원 20명 이하 사업자가 신청해 **승인받은 경우만** 예 | 홈택스 신청 내역, 승인 통지 | [신고납부기한](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2414&cntntsId=7702) · [간이지급명세서(근로)](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=40678&cntntsId=239032) |
| 성실신고 확인 대상(개인) | 개인 | 해당 연도 수입금액 15억(농업·도소매 등) / 7.5억(제조·음식·숙박 등) / 5억(서비스 등) 이상 | 올해 매출, 담당 세무사 | [성실신고확인](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2234&cntntsId=7672) |
| 성실신고 확인 대상(법인) | 법인 | 부동산임대 주업 등 소규모 법인, 성실신고 대상 개인의 법인 전환 3년 안. **수입 비중 수치는 2차 출처만 있어(리서치 50%·70% 미해결) 문구에 넣지 않고 "세무사와 확인"으로 안내** | 담당 세무사 | [2027 세무일정](https://www.nts.go.kr/nts/ad/taxSchdul/selectList.do?mi=135747&taxYear=2027) |
| 직전기 공급가액 1.5억 이상 | 법인 | 이상이면 4·10월 예정신고, 미만이면 고지 납부 | 직전 부가세 신고서 | [법인 부가세](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2273&cntntsId=7694) |
| 전자세금계산서 의무 | 개인 일반 | 사업장별 직전 연도 공급가액(과세+면세) 8,000만 원 이상이면 다음 해 7/1부터 | 국세청 안내 우편, 홈택스 | [전자세금계산서](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2461&cntntsId=7787) |

- 추천 서류: 전체 → 사업자등록증·통장 사본. 법인 → 정관·법인등기부·주주·사원명부 사본·인감증명 추가. 직원 있음 → 사내 규정(선택). 각 항목에 그 분류의 서류가 있으면 「올림」, 없으면 「아직 없음」을 보인다.
- 기존 deck에는 첫 진입을 온보딩으로 보내는 gate가 없다. 가장 가까운 것은 sales-content 마법사(`app/d/sales-content/onboarding/page.tsx`, 손으로 만든 stepper `src/components/sc/onboarding/wizard-stepper.tsx`)다. 이 구조를 따르고, gate는 서류함 서버 페이지에서 프로필 유무로 판단한다(구현 계획 S9).

## 5. 화면 목록 (P1)

사이드바 한 그룹으로 묶는다(메모 `feedback_ui_sidebar_unified`). 도메인 탭은 쓰지 않는다. 메뉴는 「서류함」「설정」 두 개다.

| 화면 | 경로(안) | 내용 |
|---|---|---|
| 첫 진입 | `/d/company-admin` | 서류함으로 보낸다. 후속에서 홈이 생기면 이 자리를 쓴다. |
| 온보딩 | `/d/company-admin/onboarding` | 3단계 설문 + 질문별 안내 카드(데스크톱은 질문 옆, 모바일은 질문 아래 「기준 보기」 접기). 사이드바 없는 화면. |
| 서류함 | `/d/company-admin/documents` | 검색(이름·메모), 문서 유형 탭, 표(분류·이름+메모·발급일·만료일·민감·버전), 추천 서류 안내 줄, 업로드 대화상자, 상세 시트(메모·버전 목록·다운로드), 「전체 내보내기」. 프로필이 없으면 ADMIN 이상은 온보딩으로 보내고 MEMBER는 배너를 본다. |
| 설정 | `/d/company-admin/settings` | 회사 유형 수정(한 화면, 그룹 3개, 「기준 보기」). 상호·사업자번호는 회사·브랜드 설정 값을 읽기 전용으로 보인다. |
| 내보내기 | `/settings/billing?space=…&export=company-admin` | deck 밖. 구독 관리 화면에서 여는 대화상자(§9). |

시안: `docs/design/plans/company-admin-p1/`(PNG·`wireframe.html`).

## 6. 데이터 모델 초안 (P1)

모든 모델은 Space 범위다. 가정은 **Space 1개 = 사업자 1개**다. 이름 접두어는 `Company`로 한다. 기존 `CompanyProfile`(테이블 `HiringCompanyProfile`, 공개용)과는 별개이고, 상호와 사업자번호는 그 모델을 단일 출처로 읽는다.

| 모델 | 주요 필드 | 메모 |
|---|---|---|
| `CompanyLegalProfile` | spaceId(@id), entityType(SOLE·STOCK·LLC), taxType(GENERAL·SIMPLIFIED·EXEMPT), fiscalYearEndMonth(법인, 기본 12), hasEmployees, hasWithholdingPayments, withholdingSemiAnnual, sincereFilingTarget, prevPeriodSupplyOver150M(법인), eTaxInvoiceRequired(개인 일반), openedAt?, corpRegNo?, updatedById | 예/아니오/모름 답은 enum `Tri`(YES·NO·UNKNOWN)로 둔다. 매출 금액은 받지 않는다. **행이 있으면 온보딩 완료**로 본다. 온보딩 중간 답은 저장하지 않고 마지막 단계의 「저장」에서 한 번에 만든다. |
| `CompanyDocument` | id, spaceId, kind(§6.1), title, memo?(500자), storagePath, fileName, mimeType, sizeBytes, issuedAt?, expiresAt?, sensitive, supersedesId?, uploadedById, createdAt | 새 버전은 새 행으로 만들고 supersedesId로 잇는다(메모는 이어받는다). 목록은 최신 버전만 보인다. 메모 입력칸에 「주민번호·비밀번호는 적지 마세요」를 안내한다. |
| `CompanyDocumentAccessLog` | id, spaceId(문자열), userId(문자열), documentId?(문자열), exportId?, action(VIEW·DOWNLOAD·EXPORT), createdAt | **Space·User·Document와 FK를 걸지 않는다.** 그래야 파기·탈퇴(Space 삭제)에도 기록이 남는다. 민감 서류의 URL 발급과, 내보내기에 포함된 파일마다 한 건씩 기록한다. **2년 보관**한다(안전성 확보조치 기준의 접속기록: 고유식별정보가 찍힌 첨부를 다루므로 2년). 2년이 지나면 보관 cron이 지운다. |
| 파일 삭제 ledger | 기존 버킷 삭제 ledger 패턴을 따른다(구현 계획 참조) | DB 행은 지웠는데 파일이 남는 일을 막는다. |

기한 기능용 모델(`CompanyDeadlineState`, `CompanyNoticeBatch`)은 후속으로 옮겼다. 설계 초안은 §8.4에 남긴다.

### 6.1 서류 분류 (P1)

`BUSINESS_REGISTRATION`(사업자등록증), `ARTICLES`(정관), `CORP_REGISTRY`(법인등기부), `SHAREHOLDER_REGISTER`(주주·사원명부 사본), `BANK_ACCOUNT_COPY`(통장 사본), `CONTRACT`(계약서), `INTERNAL_RULE`(사내 규정), `CERTIFICATION`(인증·특허·확인서), `TAX_CERTIFICATE`(국세·지방세 증명), `SEAL_CERTIFICATE`(인감증명), `MEETING_MINUTES`(의사록), `OTHER`.

- 법인 전용 분류(정관·법인등기부·주주명부·의사록)는 개인사업자의 업로드 선택지에서 숨긴다. 이미 올린 서류는 그대로 보인다.
- `SHAREHOLDER_REGISTER`, `BANK_ACCOUNT_COPY`, `CORP_REGISTRY`, `SEAL_CERTIFICATE`는 업로드할 때 민감 표시가 기본으로 켜진다.

## 7. 권한과 민감정보

| 동작 | OWNER | ADMIN | MEMBER |
|---|---|---|---|
| 회사 유형 보기 | ○ | ○ | ○ |
| 온보딩 설문 작성, 회사 유형 수정 | ○ | ○ | × |
| 일반 서류 보기·내려받기·올리기 | ○ | ○ | ○ |
| 민감 서류 보기·내려받기·메모 보기, 민감 표시 끄기 | ○ | ○ | × (목록에 이름과 분류만 보임. 검색도 민감 서류의 메모는 찾지 않는다) |
| 서류 삭제, zip 내보내기 | ○ | ○ | × |

- 판정은 기존 역할 판정을 재사용하고, 서버 API에서 막는다. 파일은 비공개 버킷에 두고, **유효기간 60초**의 signed URL로만 내준다. 열기·내려받기를 누를 때마다 권한을 다시 확인하고 URL을 새로 발급한다. 내보내기도 파일을 받아 오는 순간에 파일별로 발급한다.
- **감사 범위는 「URL 발급 기록」이다.** 누가 언제 어떤 파일의 URL을 받았는지는 남지만, 실제로 내려받았는지나 몇 번 받았는지는 감사하지 않는다(Storage가 직접 내주므로 워크덱 서버를 거치지 않는다).
- **남는 한계:** 권한이 바뀌거나 구성원이 빠진 직후 60초 안에는, 이미 발급된 URL을 계속 쓸 수 있다.
- 업로드 대화상자에서 안내한다: "주민등록번호 뒷자리는 가린 사본을 올려 주세요."
- 에이전트 MCP는 P1에서 읽기만 연다. 비민감 서류 목록(분류·제목·날짜, 파일 내용·메모 제외)이다. 민감 서류와 쓰기는 제외한다.
- 리서치의 민감 등급으로는 P1 필드가 L1·L2이고 첨부가 L3까지 올 수 있다. L4(비밀번호·인증서)는 필드 자체가 없다.

## 8. 기한 규칙 카탈로그 — 후속(보류)

> **후속(보류): 기한·알림 — 캘린더 연동 검토와 함께.** 2027-01-02 에디 결정으로 P1에서 뺐다. 아래 형식·규칙 목록·알림 설계는 리서치 결과를 잃지 않으려고 남긴 것이다. 착수할 때 규칙 출처와 2027·2028 일정을 다시 확인한다.

### 8.1 형식

규칙은 DB가 아니라 **코드 상수**로 둔다. 법이 바뀌면 코드 리뷰를 거쳐 고친다. 고객별 수정은 `CompanyDeadlineState`(해당 없음·완료)로만 한다.

```ts
type Tri = "YES" | "NO" | "UNKNOWN"

type DeadlineRule = {
  id: string                    // 고정 키. 예: "vat-final-h1"
  title: string                 // "부가세 1기 확정신고·납부"
  category: "VAT" | "INCOME_TAX" | "CORP_TAX" | "WITHHOLDING" | "INSURANCE" | "LOCAL_TAX" | "NOTICE"
  // 적용 판정. "UNKNOWN"이면 「확인 필요」로 보여 준다.
  applies: (p: LegalProfile) => boolean | "UNKNOWN"
  schedule:
    | { kind: "yearly"; dates: { month: number; day: number | "last" }[] }  // 1년에 여러 번(예: 4/25·10/25)
    | { kind: "monthly"; day: number | "last" }                   // 매월 반복
    | { kind: "fiscal"; monthsAfterFyEnd: number; day: "last" }   // 결산월 기준
    | { kind: "once"; date: string }                              // 2027-03-15 같은 일회성
  validFrom?: string            // 이 날짜 이후 기한만 만든다(제도 시작). 예: "2027-02-01"
  validUntil?: string           // 제도 종료
  shift: "next-business-day"    // 토·일·공휴일이면 다음 영업일
  source: { url: string; grade: "1차"; checkedAt: string }
  guide?: string                // 카드 안내 문구(홈택스 발행 안내 등)
}
```

- **원칙일과 실제일을 나눠 계산한다.** 실제일은 주말과 공휴일 목록으로 순연한다. 공휴일은 연도별 상수로 둔다(임시공휴일이 생기면 갱신). 국세청이 기한을 연장하면 규칙별 연도 override로 반영한다.
- **공휴일 데이터가 없는 해**(지금은 2028년 이후)는 원칙일만 보여 주고 「확인 필요」를 붙인다.
- **프로필 판정 원칙.** "직원 있음"이면 원천징수 지급도 있는 것으로 본다. 면세 사업자(개인·법인)에게는 부가세 규칙을 적용하지 않는다. 성실신고 대상이 YES면 늦은 기한(6/30, 결산 후 4개월)만, NO면 원래 기한만 보여 준다. UNKNOWN이면 원래 기한(5/31, 결산 후 3개월)을 보여 주고 "성실신고 대상이면 ○월 ○일" 안내와 「확인 필요」를 붙인다.
- `grade`가 "1차"인 규칙만 카탈로그에 넣는다. 2차 규칙은 원문을 확인해 1차로 올린 뒤에 넣는다.
- 단위 테스트는 규칙마다 2027년 실제일이 리서치 캘린더와 같은지 확인한다.

### 8.2 규칙 목록(1차 출처 21개)

2027년 실제일은 국세청 2027 세무일정의 휴일 순연을 반영한 값이다(리서치 캘린더). 국세청 URL을 줄여 쓴다.

- **개인 부가세 안내:** `nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2272&cntntsId=7693`
- **법인 부가세 안내:** `…mi=2273&cntntsId=7694`
- **2027 세무일정:** `nts.go.kr/nts/ad/taxSchdul/selectList.do?mi=135747&taxYear=2027`

| id | 기한(원칙 → 2027 실제) | 적용 조건 | 출처 | 신뢰도 |
|---|---|---|---|---|
| `vat-final-h2` | 1/25 → 1/25 | 개인 일반·간이, 법인(면세 제외) | [개인](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2272&cntntsId=7693) · [법인](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2273&cntntsId=7694) | 1차 |
| `vat-final-h1` | 7/25 → 7/26 | 개인 일반, 법인(면세 제외) | 위와 같음 | 1차 |
| `vat-prepay-notice` | 4/25 → 4/26, 10/25 → 10/25 (고지 납부) | 개인 일반 | [개인](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2272&cntntsId=7693) | 1차 |
| `vat-corp-prelim` | 4/25 → 4/26, 10/25 → 10/25 (예정신고. 직전기 공급가액 1.5억 미만은 고지 납부) | 법인(면세 제외). prevPeriodSupplyOver150M이 UNKNOWN이면 확인 필요 | [법인](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2273&cntntsId=7694) | 1차 |
| `exempt-business-report` | 2/10 → 2/10 | 개인 면세 | [국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?cntntsId=7699&mi=2283) | 1차 |
| `income-tax-final` | 5/31 → 5/31 | 개인, 성실신고 대상이 YES가 아님(UNKNOWN이면 안내 병기) | [2027 일정](https://www.nts.go.kr/nts/ad/taxSchdul/selectList.do?mi=135747&taxYear=2027) | 1차 |
| `income-tax-sincere` | 6/30 → 6/30 | 개인 + 성실신고 대상 YES | [국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2234&cntntsId=7672) · [2027 일정](https://www.nts.go.kr/nts/ad/taxSchdul/selectList.do?mi=135747&taxYear=2027) | 1차 |
| `income-tax-interim` | 11/30 → 11/30 (고지 납부, 세액 50만원 미만 미징수) | 개인 | [국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2237&cntntsId=7674) | 1차 |
| `corp-tax` | 결산월 + 3개월 말일 (12월 결산 3/31) | 법인, 성실신고 대상이 YES가 아님(UNKNOWN이면 안내 병기) | [2027 일정](https://www.nts.go.kr/nts/ad/taxSchdul/selectList.do?mi=135747&taxYear=2027) | 1차 |
| `corp-tax-sincere` | 결산월 + 4개월 말일 (12월 결산 4/30) | 법인 + 성실신고 대상 YES | 위와 같음 | 1차 |
| `corp-local-income-tax` | 결산월 + 4개월 말일 (4/30) | 법인 | [위택스](https://smart.wetax.go.kr/tcp/loi/J030104M01.do) | 1차 |
| `corp-tax-interim` | 결산월 + 8개월 말일 (12월 결산 8/31) | 법인 | [국세청](https://nts.go.kr/nts/na/ntt/selectNttInfo.do?nttSn=1349142) | 1차 |
| `withholding-monthly` | 매월 10일 (2027: 1/11, 4/12, 7/12, 10/12는 순연) | (hasWithholdingPayments 또는 hasEmployees) + 반기납 아님. 지급 여부 UNKNOWN이면 확인 필요 | [2027 일정](https://www.nts.go.kr/nts/ad/taxSchdul/selectList.do?mi=135747&taxYear=2027) | 1차 |
| `withholding-semiannual` | 7/10 → 7/12, 1/10 → 1/11 | (hasWithholdingPayments 또는 hasEmployees) + withholdingSemiAnnual | 위와 같음 | 1차 |
| `simplified-statement-monthly` | 매월 말일 (근로·사업·인적용역 기타, 일용 지급명세서 포함. 근로분 월 제출은 2027년 1월 지급분부터라 첫 근로분 기한은 3/2) | hasWithholdingPayments 또는 hasEmployees | [국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=40678&cntntsId=239032) · [2027 일정](https://www.nts.go.kr/nts/ad/taxSchdul/selectList.do?mi=135747&taxYear=2027) | 1차 |
| `annual-statement-other` | 2월 말일 → 3/2 (이자·배당·기타 지급명세서) | hasWithholdingPayments 또는 hasEmployees | [2027 3월 일정](https://www.nts.go.kr/nts/ad/taxSchdul/selectList.do?mi=135747&taxYear=2027&taxMonth=03) | 1차 |
| `annual-statement` | 3/10 → 3/10 (근로·퇴직·사업 지급명세서) | hasWithholdingPayments 또는 hasEmployees | 위와 같음 | 1차 |
| `employment-wage-monthly` | 매월 말일 (고용·산재 월 보수 신고. 간이지급명세서를 내면 갈음). `validFrom` 2027-02-01: 첫 회차는 1월 보수분, 기한 2/28 → 3/2 | hasEmployees | [근로복지공단](https://www.comwel.or.kr/comwel/paym/reform/reform.jsp) | 1차 |
| `employment-wage-2026-total` | 2027-03-15 일회성 (2026 귀속 보수총액, 마지막) | hasEmployees | 위와 같음 | 1차 |
| `resident-tax-business` | 8/31 → 8/31 (주민세 사업소분, 면세점 있음) | 전체(지자체별 면세점 안내) | [서울 etax](https://etax.seoul.go.kr/jsp/RsitaxSaupSobunSingoAction.view?gnb_id=020403&lnb_id=020403&gl_gubun=g) | 1차(서울 기준) |
| `e-tax-invoice-notice` | 7/1 안내형 (직전연도 공급가액 8천만원 이상이면 다음 해 7/1부터 의무) + 홈택스 발행 안내 | 개인 일반, eTaxInvoiceRequired가 NO가 아닐 때 | [국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2461&cntntsId=7787) | 1차 |

### 8.3 아직 넣지 않는 규칙 (원문 확인 뒤)

건보 보수총액 통보 3/31(개정문은 1차로 확인했지만 시행일 부칙을 확인하지 못했다. 확인되면 P1에 바로 넣을 수 있다), 간이과세자 7월 예정신고(세금계산서 발급자), 법인 변경등기 2주, 이사·감사 임기, 4대보험 성립·취득·상실, 4대보험료 납부일, 주식등변동상황명세서, 정기주총(실무 기한), 연말정산(2월 급여), 원천세 반기납 신청(20인 기준), 법정의무교육, 인증 유효기간. 인증 유효기간은 P1에서도 서류 만료일을 넣으면 서류함에 만료 D-N으로 보인다(알림은 후속).

이 목록은 기한 화면 아래에 **「아직 포함하지 않은 의무」**로 날짜 없이 보여 준다. 캘린더가 회사 의무 전부인 것처럼 보이지 않게 하기 위해서다.

### 8.4 알림·상태 모델 초안(후속)

- 알림 시점 초안: 기한 D-7·D-1, 서류 만료 D-30·D-7. 메일은 OWNER·ADMIN, Slack은 연결된 채널이 있을 때만. 완료·해당 없음이면 보내지 않는다.
- 모델 초안(Codex 1~3차 검토 반영본):

| 모델 | 주요 필드 | 메모 |
|---|---|---|
| `CompanyDeadlineState` | spaceId, ruleId, occurrenceKey(예: `2027-03` 또는 전체 `*`), status(DONE·NOT_APPLICABLE), note?, actedById, actedAt | 기한 인스턴스는 규칙 + 프로필로 계산한다. 사용자 상태만 저장한다. `@@unique([spaceId, ruleId, occurrenceKey])` |
| `CompanyNoticeBatch` | spaceId, channel(EMAIL·SLACK), recipientKey(userId 또는 `slack`), kstDate, status(CLAIMED·SENT·UNCERTAIN·FAILED), itemKeys(포함된 알림 ID 목록), bodyHash, idempotencyKey, 본문(확정분, 끝나면 삭제), attempts, claimedAt, sentAt? | 알림 발송 단위. 수신자별로 하루 한 통씩 묶고, 발송 전에 이 배치 행을 claim한 실행만 보낸다. 결과를 알 수 없는 메일은 같은 본문·같은 key로 한 번 더 보낸다(Resend 중복 제거). Slack은 재전송하지 않는다. `@@unique([spaceId, channel, recipientKey, kstDate])` |

- 발송은 (Space, 수신자, 채널, KST 날짜) 배치를 claim한 실행만 한다. 결과 모름은 같은 본문·같은 idempotency key로 한 번 재전송, 정체 배치는 FAILED + Sentry. 상세는 구현 계획 부록 A.

## 9. 해지·파기·내보내기

- 에디 결정(Q2)대로, 미구독이면 다른 deck처럼 30일 보관 뒤 파기한다. **이 30일 파기 약속은 공개(`released=true`) 시점부터 적용한다.** P1 도그푸딩 동안에는 체험 종료 기준의 기존 파기만 동작한다. 기존 deck 데이터 파기 경로에 회사 관리 purger를 추가한다. 대상은 DB 행 전부와 버킷 파일 전부다. 열람 기록은 §6대로 2년 남긴다.
- **공통 파기 로직의 빈틈:** 지금 파기 판정은 체험 종료일을 기준으로 하고, 유료 결제 이력이 있으면 `paid_before`로 파기하지 않는다(`src/lib/billing/data-purge-core.ts`). 그래서 유료 구독 뒤 해지한 Space는 purger를 추가해도 파기되지 않는다. **공개 전 선행 조건으로 정한다:** 공통 판정을 바꿔 유료 해지 Space의 파기 시작 시점을 정하고, 안내부터 실제 삭제까지 통합 테스트한다. 이 판정 변경은 관리 세션의 별도 과제이고, P1 구현은 막지 않는다.
- 구독이 만료되면 deck 화면에는 들어갈 수 없다(기존 레이아웃 가드가 구독 화면으로 보낸다). 그래서 「서류함 전체 내보내기」는 deck 밖에도 둔다. 진입점은 세 곳이다: 파기 안내 메일 링크, 구독 관리 화면의 해당 업무 행, 그리고 구독 중일 때 deck 서류함. 파기가 끝나기 전까지는 만료 상태에서도 내보내기(읽기)가 된다.
- 공개 전에 개인정보처리방침을 점검한다. 확인할 것은 세 가지다. 새 처리 항목(서류 파일, 고유식별정보가 찍힌 사본 가능성, 열람 기록), 보관 기간(열람 기록 2년), 30일 파기 약속과 맞는지.

## 10. 성공 지표

**도그푸딩 4주("워크덱" Space, 건수로 본다)**

| 지표 | 목표 |
|---|---|
| 온보딩 안내 기준이 1차 출처와 다른 곳 | 0건 |
| 온보딩 완료까지 걸린 시간(에디·구성원 직접 측정) | 5분 안 |
| 「모름」으로 남은 질문 | 기록만 한다(안내 문구 개선 대상) |
| 올린 서류 | 10건 이상, 메모 있는 서류 3건 이상 |
| 검색으로 찾아 연 건 | 3건 이상 |
| 실제 제출에 서류함에서 내려받아 쓴 건 | 3건 이상 |
| 민감 서류 권한 위반(MEMBER 열람 성공) | 0건 |
| zip 내보내기 시험 | 1회 이상 성공, 빠진 파일 0. 분할(2개 이상 zip) 시험 1회 |

**공개 후(비율로 본다)**

| 지표 | 목표 |
|---|---|
| deck을 켠 Space 중 온보딩을 끝낸 비율 | 80% 이상 |
| 서류를 5개 이상 올린 Space 비율 | 50% 이상 |
| 4주 동안 주 1회 이상 방문한 Space 비율 | 50% 이상 |

## 11. 단계

| 단계 | 범위 |
|---|---|
| **P1** | 이 문서 §4. 도그푸딩은 "워크덱" Space에서 한다. |
| **후속(보류)** | **기한·알림 — 캘린더 연동 검토와 함께.** 기한 화면, 규칙 카탈로그 구현(§8), 기한·만료 알림 cron과 발송 배치(§8.4), 홈 화면(다가오는 기한·만료 임박·확인 필요). 에디가 기존 캘린더 연동과 함께 범위를 정한다. 온보딩 답은 이때 그대로 쓴다. |
| P2 | 법인 메뉴(임원·임기·변경등기 D+14, 주주·사원명부 데이터), 가입 서비스 목록(Q3: 서비스·ID·담당자·2단계 인증 보유자·갱신일), 세금계산서 발행 내역 기록. 기한 관련(2차 규칙 탑재, 직접 입력 기한)은 후속 기한 기능과 함께 |
| P3 | 거래처와 사업자 상태조회 API, 세무사용 자료 묶음 내보내기(재무 관리와 함께, Q5 기본값) |
| 이후 | 「인사·급여」 deck(Q4 기본값: 기록·임금명세서까지) |

## 12. 열린 질문 (P1 구현 전에 정할 것)

1. 온보딩에 「나중에 하기」를 둘 것인가(시안은 없음. 모든 질문에 「모름」이 있어 건너뛰기 없이도 빨리 끝난다).
2. 도그푸딩 Space를 "워크덱" 하나로 할지, AML도 함께 할지.
3. (후속 착수 때) 알림 기본 시점, MEMBER 기한 완료 처리 허용 여부.
