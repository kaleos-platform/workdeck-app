# 유형·직원 수가 가르는 회사 관리 업무

- **작성일:** 2027-01-01
- **목적:** 워크덱(소상공인·스타트업용 업무 deck SaaS)의 「회사 정보 관리」 deck 구성안에 쓰는 근거 자료다. 구성안 자체는 이 문서에 담지 않는다.
- **신뢰도 표기**
  - **1차:** 정부·공공기관·법령 사이트 본문(SaaS는 해당 업체의 공개 페이지)을 직접 읽어 확인했다.
  - **2차:** 블로그·법률 위키·조문 재수록본(casenote)·뉴스·검색 요약에만 근거한다. 법령 사이트 주소라도 검색 요약만 봤으면 2차다. 상법 조문은 casenote의 요지를 읽었으므로 2차다.
  - **추론:** 출처의 사실에서 이 조사가 끌어낸 판단이다. **미조사:** 확인하지 않았다.

**결론부터 말하면, 회사가 챙길 법정 의무는 법인 여부, 부가세 과세유형, 직원 수, 결산월, 직전·해당 연도 수입금액이 결정한다.** 개인사업자는 부가세·종합소득세·장부가 중심이다. 법인은 종합소득세 대신 법인세를 신고하고, 부가세·장부에 더해 2주 기한의 변경등기, 주주명부(유한회사는 사원명부), 정관·의사록 비치를 챙겨야 한다. 직원을 1명이라도 두면 근로계약서·임금명세서·4대보험·원천세가 생기고, 5인·10인·30인·50인에서 의무가 늘어난다. 2027년 1월부터 근로소득 간이지급명세서가 매월 제출로 바뀌고 고용·산재 보수총액신고가 없어지므로, 예전 일정표를 옮겨 쓰면 틀린다. 시장의 SaaS는 경리, 세무, 인사급여, 법무·주주로 나뉘어 있다. 외부 연동 가운데 인증서 없이 공식 API로 붙는 것은 사업자 상태 조회, 나라장터, 국민연금 사업장 내역 같은 공공데이터뿐이다.

## 유형과 직원 수가 의무 목록을 정한다

### 개인·법인·직원 규모의 기본 구분

"1인"은 개인과 법인을 나눠 봐야 한다. 직원 없는 개인사업자에게는 근로기준법상 고용 의무가 생기지 않지만, 대표 1명뿐인 법인은 대표에게 보수를 주면 원천세 업무가 생기고(추론), 4대보험 가입 대상이 될 수 있다는 설명이 있다(2차, 보수 유무와 보험별로 다름) ([moneypin](https://moneypin.biz/blog/after-incorporation-checklist)). "소규모"를 가르는 단일한 법정 기준은 확인하지 못했다. 상법의 소규모회사(자본금 10억 원 미만), 근로법의 상시근로자 수, 세법의 매출 기준이 각각 따로 움직인다(추론).

| 구분 | 추가되는 법정 의무 | 신뢰도 |
|---|---|---|
| 개인 간이 | 부가세 연 1회, 종합소득세, 장부·증빙 보관 ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2272&cntntsId=7693)) | 1차 |
| 개인 일반 | 부가세 연 2회 확정과 4·10월 예정고지 납부 ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2272&cntntsId=7693)) | 1차 |
| 개인 면세 | 부가세 신고 없음 ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2272&cntntsId=7693)), 2/10 사업장현황신고 ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?cntntsId=7699&mi=2283)) | 1차 |
| 주식회사 | 부가세 ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2273&cntntsId=7694)), 전자세금계산서 ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2461&cntntsId=7787)), 법인세 ([국세청](https://www.nts.go.kr/nts/ad/taxSchdul/selectList.do?mi=135747&taxYear=2027)) (이상 1차), 등기, 주주명부·정관·의사록, 정기주총 ([상법 396조](https://casenote.kr/%EB%B2%95%EB%A0%B9/%EC%83%81%EB%B2%95/%EC%A0%9C396%EC%A1%B0)) | 2차 |
| 유한회사 | 부가세 ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2273&cntntsId=7694)), 전자세금계산서 ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2461&cntntsId=7787)), 법인세 ([국세청](https://www.nts.go.kr/nts/ad/taxSchdul/selectList.do?mi=135747&taxYear=2027)) (이상 1차), 등기, 사원명부, 사원총회. 이사 임기 법정 상한 없음 ([korea.legal](https://korea.legal/wiki/%EC%9C%A0%ED%95%9C%ED%9A%8C%EC%82%AC/), [상법 567조](https://casenote.kr/%EB%B2%95%EB%A0%B9/%EC%83%81%EB%B2%95/%EC%A0%9C567%EC%A1%B0)) | 2차 |

| 상시근로자 | 새로 붙는 의무 | 신뢰도 |
|---|---|---|
| 0명(개인) | 근로기준법상 고용 의무 없음(추론). 프리랜서에게 대가를 주면 원천세·사업소득 간이지급명세서 ([국세청 일정](https://www.nts.go.kr/nts/ad/taxSchdul/selectList.do?mi=135747&taxYear=2027)) | 추론 |
| 1~4명 | 근로조건 서면명시, 임금명세서, 사용증명서, 근로자명부, 서류 보존, 휴게, 주휴, 해고예고, 출산휴가 ([근로기준법 시행령 별표1](https://www.law.go.kr/LSW/flDownload.do?gubun=&flSeq=172292951&bylClsCd=110201)) | 1차 |
| 5인 이상 | 연차, 연장·야간·휴일 가산, 근로시간 한도, 휴업수당, 부당해고 제한, 직장 내 괴롭힘 ([별표1](https://www.law.go.kr/LSW/flDownload.do?gubun=&flSeq=172292951&bylClsCd=110201)) | 1차 |
| 10인 이상 | 취업규칙 작성·신고 ([생활법령](https://easylaw.go.kr/CSP/CnpClsMain.laf?popMenu=ov&csmSeq=1694&ccfNo=2&cciNo=3&cnpClsNo=1)) | 2차 |
| 30인 이상 | 노사협의회, 3개월마다 정기회의 ([고용부 지청](https://www.moel.go.kr/local/anyang/news/notice/noticeView.do?bbs_seq=20230601297)) | 2차 |
| 50인 이상 | 장애인 의무고용(민간 3.1%), 1/31까지 보고. 100인 이상은 부담금 ([장애인고용공단](https://www.kead.or.kr/pymntinchr/cntntsPage.do?menuId=MENU0657)) | 2차 |

상시근로자 수는 법령마다 산정 방식이 달라 사용자의 자기신고만으로는 오판할 수 있다(추론).

### 법정 의무: 기한과 제재

아래 표는 법정 의무와 그 적용 기준을 모았다. 제재를 확인하지 못한 항목은 미조사로 적었다. 서식 번호는 대부분 **미조사**이며, 확인한 것은 사업용계좌 가산세가 적힌 [소득세법 시행규칙 별지 40호](https://www.law.go.kr/LSW/flDownload.do?gubun=&flSeq=157666253&bylClsCd=110202)와 지급명세서 [별지 24호](https://www.law.go.kr/LSW/flDownload.do?gubun=&flSeq=153752745&bylClsCd=110202) 정도다. **원천세·4대보험 가산세·과태료, 부가세 무신고 가산세, 법인세율 수치, 개인의 신규 사업자등록 기한은 미조사**다.

| 의무 | 대상·기준 | 제재 | 신뢰도 |
|---|---|---|---|
| 부가세 과세유형 | 직전연도 공급대가 1억400만원 미만이면 간이(부동산임대·과세유흥은 4,800만원) ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2272&cntntsId=7693)) | 미조사 | 1차 |
| 세금계산서 발급 불가 | 신규 또는 직전연도 4,800만원 미만 간이 ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2272&cntntsId=7693)) | 해당 없음 | 1차 |
| 복식부기 | 직전연도 수입 3억/1.5억/7,500만원(업종군별), 전문직은 무조건 ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2230&cntntsId=7669)) | 추계신고는 무신고 간주(20% 등 가운데 큰 금액) | 1차 |
| 성실신고확인(개인) | 해당연도 수입 15억/7.5억/5억원 이상 ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2234&cntntsId=7672)) | 산출세액 비례 5%와 총수입 0.02% 중 큰 금액 | 1차 |
| 사업용계좌 신고 | 복식부기의무자, 의무 발생 과세기간 개시일부터 6개월 내 ([taxly](https://www.taxly.kr/post/677-%EA%B0%9C%EC%9D%B8-%EC%82%AC%EC%97%85%EC%9E%90-%ED%86%B5%EC%9E%A5%EA%B3%BC-%ED%86%B5%EC%9E%A5%EB%82%B4%EC%9A%A9%EC%9D%98-%EB%B3%80%EA%B2%BD-%EA%B0%9C%EC%9D%B8-%EC%82%AC%EC%97%85%EC%9E%90-%ED%86%B5%EC%9E%A5%EA%B3%BC-%ED%86%B5%EC%9E%A5%EB%82%B4%EC%9A%A9%EC%9D%98-%EB%B3%80%EA%B2%BD)) | 미신고·미사용 0.2% ([별지 40호](https://www.law.go.kr/LSW/flDownload.do?gubun=&flSeq=157666253&bylClsCd=110202)) | 기한 2차, 가산세 1차 |
| 전자세금계산서 | 법인 전부. 개인은 사업장별 직전연도 공급가액 8,000만원 이상이면 다음 해 7/1부터 계속 ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2461&cntntsId=7787)) | 미발급 2%, 지연발급 1%, 종이발급 1%, 지연전송 0.3%, 미전송 0.5% ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2464&cntntsId=7790)) | 1차 |
| 세금계산서 발급·전송 | 월합계 특례는 다음 달 10일까지 발급, 전송은 발급 다음 날까지 ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2462&cntntsId=7788)) | 위와 같음 | 1차 |
| 현금영수증 | 의무발행업종은 건당 10만원 이상이면 요청 없이 발급 ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?cntntsId=7796)) | 미발급 20% | 1차 |
| 사업자등록 정정·휴폐업 | 지체 없이 ([법령](https://www.law.go.kr/LSW//lsLawLinkInfo.do?lsJoLnkSeq=1001061495&lsId=001565&chrClsCd=010202&print=print), [국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?cntntsId=7780&mi=2447)) | 미조사 | 1차 |
| 법인 변경등기 | 등기사항 변경 후 본점 2주 내 ([help-me](https://www.help-me.kr/blog/article/%EB%B2%95%EC%9D%B8%EB%93%B1%EA%B8%B0-%EA%B3%BC%ED%83%9C%EB%A3%8C-%EC%96%BC%EB%A7%88%EB%82%98-%EB%82%98%EC%98%A4%EB%82%98%EC%9A%94/)) | 500만원 이하 **과태료**, 책임 이사 등 개인에게 부과 ([상법 635조](https://casenote.kr/%EB%B2%95%EB%A0%B9/%EC%83%81%EB%B2%95/%EC%A0%9C635%EC%A1%B0)) | 2차 |
| 5년간 무등기 | 휴면회사로 공고 후 해산간주 ([korea.legal](https://korea.legal/wiki/%ED%9C%B4%EB%A9%B4%ED%9A%8C%EC%82%AC/)) | 해산간주 | 2차 |
| 주주명부·정관·의사록 | 명부는 본점, 정관·주총의사록은 본점·지점 비치 ([상법 396조](https://casenote.kr/%EB%B2%95%EB%A0%B9/%EC%83%81%EB%B2%95/%EC%A0%9C396%EC%A1%B0)) | 부실기재·미비치 과태료 ([635조](https://casenote.kr/%EB%B2%95%EB%A0%B9/%EC%83%81%EB%B2%95/%EC%A0%9C635%EC%A1%B0)) | 2차 |
| 임원 보수·퇴직금 | 정관에 없으면 주총 결의 ([상법 388조](https://casenote.kr/%EB%B2%95%EB%A0%B9/%EC%83%81%EB%B2%95/%EC%A0%9C388%EC%A1%B0)) | 근거 없으면 청구권 없음 | 2차 |
| 주식등변동상황명세서 | 지분 변동 법인, 법인세 신고기한까지 ([watax](https://www.watax.kr/3f46b0d2-2682-814b-a886-f0a526471273)) | 액면의 1%, 한도 1억원(중소 5천만원) ([bznav](https://ai.bznav.com/contents/3150718)) | 2차 |
| 원천세 신고·납부 | 지급월 다음 달 10일, 반기납 승인 시 7/10·1/10 ([국세청 일정](https://www.nts.go.kr/nts/ad/taxSchdul/selectList.do?mi=135747&taxYear=2027)) | 미조사 | 1차 |
| 4대보험 신고·납부 | 사업장 성립·자격 취득·상실 신고 ([생활법령](https://easylaw.go.kr/CSP/CnpClsMain.laf?popMenu=ov&csmSeq=632&ccfNo=3&cciNo=4&cnpClsNo=1)), 보험료는 다음 달 10일 | 미조사 | 2차 |
| 간이지급명세서 | 근로(2027년 지급분부터 매월)·사업·인적용역 기타, 다음 달 말일 ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=40678&cntntsId=239032)) | 근로분 미제출 0.25%(지연 0.125%) | 1차 |
| 근로계약서 교부 | 1인 이상 전부 ([고용부 민원마당](https://minwon.moel.go.kr/minwon2008/lc_minwon/lc_quick_internet_view.do?idx=202211161512108511000)) | 500만원 이하 **벌금**. 기간제·단시간은 **과태료** | 2차 |
| 임금명세서 | 1인 이상 전부, 전자문서 가능 ([생활법령](https://easylaw.go.kr/CSP/CnpClsMain.laf?popMenu=ov&csmSeq=1694&ccfNo=2&cciNo=3&cnpClsNo=1)) | 500만원 이하 **과태료**(1차 30만·2차 50만·3차 100만원) | 2차 |
| 퇴직급여 | 1년 이상·주 15시간 이상, 규모 무관, 14일 내 지급 ([생활법령](https://www.easylaw.go.kr/CSP/CnpClsMain.laf?csmSeq=999&ccfNo=1&cciNo=1&cnpClsNo=1)) | 3년 이하 징역/3천만원 이하 벌금 | 2차 |
| 장애인 인식개선교육 | 전 사업주, 연 1회. 50인 미만은 자료 배포 가능 ([공단](https://www.kead.or.kr/wdaedemthd/cntntsPage.do?menuId=MENU2204)) | 300만원 이하 과태료 | 2차 |
| 성희롱 예방교육 | 연 1회. 10명 미만·단일 성별은 자료 게시 가능 ([생활법령](https://easylaw.go.kr/CSP/CnpClsMain.laf?popMenu=ov&csmSeq=279&ccfNo=2&cciNo=3&cnpClsNo=2)) | 금액 미조사 | 2차 |
| 외부감사 | 주식회사: 자산 또는 매출 500억 이상, 또는 자산 120억·부채 70억·매출 100억·종업원 100명 중 2개. 유한회사: 500억 이상 또는 사원 50명을 더한 5개 중 3개 ([시행령 5조 재수록](https://lawplayer.com/kr/article/004940/000500)) | 미조사 | 2차 |

고용부는 산업안전보건, 성희롱 예방, 장애인 인식개선, 개인정보보호, 퇴직연금을 5대 교육으로 든다 ([1350 FAQ](https://1350.moel.go.kr/home/hp/data/faqView.do?faq_idx=1000000821)). 산업안전·개인정보·퇴직연금 교육의 주기와 적용 제외, 안전·보건관리자 선임 기준은 미조사다.

자본금 10억 원 미만 주식회사는 부담이 준다. 이사를 1~2명만 둘 수 있고 ([상법 383조](https://casenote.kr/%EB%B2%95%EB%A0%B9/%EC%83%81%EB%B2%95/%EC%A0%9C383%EC%A1%B0)), 감사 선임이 면제되며, 소집통지 10일·서면결의·발기설립 공증 면제가 적용된다. 다만 **의사록 작성·비치 의무는 남는다**(2차) ([help-me](https://www.help-me.kr/blog/article/%EC%86%8C%EA%B7%9C%EB%AA%A8-%EB%B2%95%EC%9D%B8-%ED%8A%B9%EB%A1%80/)). 유한회사는 지분이 바뀌어도 변경등기 없이 사원명부로 관리하지만, 설립 정관은 공증이 필요하다(2차) ([korea.legal](https://korea.legal/wiki/%EC%9C%A0%ED%95%9C%ED%9A%8C%EC%82%AC/)).

### 관리 업무: 법정 신고는 아니지만 놓치면 손해

| 업무 | 관리 포인트 | 신뢰도 |
|---|---|---|
| 증빙 수집, 사업용 카드·계좌 분리, 월 마감, 세무대리인 자료 전달 | 법정 기한 없음 | 추론 |
| 매출 누적 모니터링 | 4,800만원·1억400만원 경계 ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2272&cntntsId=7693)) | 추론 |
| 위임전결·인장·법인카드·경비 규정 | 작성 의무를 확인하지 못한 자율 내규. 개정 이력 관리(근거 유무 미조사) | 추론 |
| 국세증명 13종 발급 | 홈택스·무인발급기, 일부 정부24 ([정부24](https://www.gov.kr/portal/ntcItm/39267)) | 1차 |
| 재직·경력증명서 | 법정 발급은 퇴직자 청구 시 사용증명서(요구 항목만 기재)와 원천징수영수증. 재직 중 발급 의무는 미조사 ([근로기준법](https://www.law.go.kr/%EB%B2%95%EB%A0%B9/%EA%B7%BC%EB%A1%9C%EA%B8%B0%EC%A4%80%EB%B2%95)) | 2차 |
| 법인 인감증명서 | 인감카드로 등기소·무인발급기 ([taxmedicenter](https://guide.taxmedicenter.com/corporate-seal-certificate/)) | 2차 |
| 벤처기업확인 | 3년. 만료 2개월 전~후 1개월 재신청 ([coworkcity](https://coworkcity.com/blog/venture-business-certification-guide)) | 2차 |
| 이노비즈 | 3년. 만료 90일 전~후 30일 ([coworkcity](https://www.coworkcity.co.kr/blog/innobiz-certification-guide)) | 2차 |
| 중소기업확인서 | 2026년 발급분은 2027-03-31까지 ([coworkcity](https://coworkcity.com/blog/sme-confirmation-certificate-issuance)) | 2차 |
| 특허·디자인·실용신안 | 존속 20년(실용신안 10년). 연차료는 6개월 추납 후 소멸 ([특허청](https://www.kipo.go.kr/ko/kpoContentView.do?menuCd=SCD0200200)) | 1차 |
| 개인→법인 전환 | 이월과세 가능, 5년 내 사업 폐지·주식 50% 이상 처분 시 납부 ([생활법령](https://easylaw.go.kr/CSP/CnpClsMain.laf?popMenu=ov&csmSeq=632&ccfNo=3&cciNo=1&cnpClsNo=2), [법령](https://www.law.go.kr/LSW/lsLawLinkInfo.do?lsJoLnkSeq=1001023739&chrClsCd=010202)) | 1차 |

법인 설립 직후에는 설립등기(2주), 사업자등록(20일, 2차), 법인계좌, 4대보험 성립신고 순으로 진행한다 ([moneypin](https://moneypin.biz/blog/after-incorporation-checklist)).

### 보관 기간

| 서류 | 기간과 기산점 | 신뢰도 |
|---|---|---|
| 세무 장부·증빙 | 법정신고기한 후 **5년**, 역외거래 7년 ([국세기본법](https://www.law.go.kr/%EB%B2%95%EB%A0%B9/%EA%B5%AD%EC%84%B8%EA%B8%B0%EB%B3%B8%EB%B2%95)) | 1차 |
| 간편장부 | 확정신고기한 후 5년 ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2227&cntntsId=7670)) | 1차 |
| 상업장부·중요서류 | **10년**(장부는 폐쇄일부터), 전표류 5년 ([상법 33조](https://casenote.kr/%EB%B2%95%EB%A0%B9/%EC%83%81%EB%B2%95/%EC%A0%9C33%EC%A1%B0)) | 2차 |
| 근로자명부·근로계약 서류 | **3년**(명부는 퇴직·해고·사망일부터) ([근로기준법](https://www.law.go.kr/%EB%B2%95%EB%A0%B9/%EA%B7%BC%EB%A1%9C%EA%B8%B0%EC%A4%80%EB%B2%95)) | 2차 |
| 장애인 교육 증빙 | 3년 ([공단](https://www.kead.or.kr/wdaedemthd/cntntsPage.do?menuId=MENU2204)) | 2차 |

임금대장이 3년 보존 대상이라는 것은 통례에 따른 추론이다.

### 헷갈리는 기한

| 흔한 이해 | 실제 | 신뢰도 |
|---|---|---|
| 정기주총은 법에서 결산 후 3개월 내 | 상법은 "매년 1회 일정한 시기"만 정한다. 3개월은 정관 조항과 기준일 제한에서 나온 **실무 기한**이다 ([상법 365조](https://casenote.kr/%EB%B2%95%EB%A0%B9/%EC%83%81%EB%B2%95/%EC%A0%9C365%EC%A1%B0)) | 2차 |
| 감사 임기는 취임일+3년 | 취임 후 3년 내 최종 결산기의 정기주총 종결까지다 ([korea.legal](https://korea.legal/qa/%EC%A3%BC%EC%8B%9D%ED%9A%8C%EC%82%AC-%EA%B0%90%EC%82%AC%EC%9D%98-%EC%9E%84%EA%B8%B0%EB%8A%94-%EC%B7%A8%EC%9E%84%EC%9D%BC%EB%B6%80%ED%84%B0-%EC%A0%95%ED%99%95%ED%9E%88-3%EB%85%84/)) | 2차 |
| 같은 사람 재선임은 등기 불필요 | 중임도 등기 대상이다 ([로톡](https://www.lawtalk.co.kr/posts/169542)). 이사 임기는 3년을 넘지 못한다 ([상법 383조](https://casenote.kr/%EB%B2%95%EB%A0%B9/%EC%83%81%EB%B2%95/%EC%A0%9C383%EC%A1%B0)) | 2차 |
| 장부 의무와 성실신고는 같은 매출로 판정 | 복식부기는 **직전**연도, 성실신고는 **해당**연도 ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2234&cntntsId=7672)) | 1차 |
| 세금계산서는 늘 다음 달 10일까지 | 원칙은 공급시기 발급, 10일은 월합계 특례다 ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2462&cntntsId=7788)) | 1차 |
| 반기납이면 명세서도 반기 | 간이지급명세서(근로는 2027년 지급분부터·사업·기타)와 일용 명세서는 매월이다 ([국세청 일정](https://www.nts.go.kr/nts/ad/taxSchdul/selectList.do?mi=135747&taxYear=2027&taxMonth=03)) | 1차 |

## 2027년 캘린더는 매월 10일·15일·말일이 뼈대다

아래는 12월 결산 법인 기준이다. 결산월이 다르면 법인세·지방소득세·중간예납을 결산월에서 다시 계산해야 한다. 국세 날짜는 국세청 2027 일정의 휴일 순연을 반영했고, 15일 항목과 지방세는 원칙일 기준이다.

### 매월 반복 (직원 또는 원천징수 대상 지급이 있을 때)

| 원칙일 | 항목 | 2027 실제일 | 신뢰도 |
|---|---|---|---|
| 10일 | 원천세·지방소득세 특별징수, 주민세 종업원분(부과 대상) ([국세청](https://www.nts.go.kr/nts/ad/taxSchdul/selectList.do?mi=135747&taxYear=2027), [위택스](https://smart.wetax.go.kr/tcp/loi/J030104M01.do)) | 1/11, 2/10, 3/10, 4/12, 5/10, 6/10, 7/12, 8/10, 9/10, 10/12, 11/10, 12/10 (원천세) | 1차 |
| 10일 | 4대보험료 납부 ([건보법](https://www.law.go.kr/LSW/lsRvsDocListP.do?lsId=002813&chrClsCd=010202&lsRvsGubun=all)) | 원칙일 | 2차(건보 외 미확인) |
| 15일 | 4대보험 취득·상실(**건보 취득은 14일 이내**) ([생활법령](https://easylaw.go.kr/CSP/CnpClsMain.laf?popMenu=ov&csmSeq=632&ccfNo=3&cciNo=4&cnpClsNo=1)), 일용 근로내용 확인신고 ([근로복지공단](https://www.comwel.or.kr/comwel/paym/reform/reform.jsp)) | 원칙일 | 취득·상실 2차, 일용 1차 |
| 말일 | 간이지급명세서(근로·사업·기타), 일용 지급명세서 ([국세청](https://www.nts.go.kr/nts/ad/taxSchdul/selectList.do?mi=135747&taxYear=2027)), 고용·산재 월 보수 신고 ([근로복지공단](https://www.comwel.or.kr/comwel/paym/reform/reform.jsp)) | 2/1, 3/2, 3/31, 4/30, 5/31, 6/30, 8/2, 8/31, 9/30, 11/1, 11/30, 12/31 | 1차 |

### 연간 일정

| 2027 기한 | 항목 | 개인 | 법인 | 신뢰도 |
|---|---|---|---|---|
| 1/11 | 전년 하반기 원천세 ([국세청](https://www.nts.go.kr/nts/ad/taxSchdul/selectList.do?mi=135747&taxYear=2027)) | 반기납 | 반기납 | 1차 |
| 1/25 | 부가세 2기 확정 / 간이 연간 ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2273&cntntsId=7694)) | 일반·간이 | ○ | 1차 |
| 2/1 (추정) | 등록면허세(면허) 정기분 ([위택스](https://smart.wetax.go.kr/tcp/loi/J030104M01.do)) | 면허 보유 | 면허 보유 | 추정 |
| 2/1 | 2026년 하반기분 근로 간이지급명세서(마지막 반기분)·12월분 명세서 ([국세청](https://www.nts.go.kr/nts/ad/taxSchdul/selectList.do?mi=135747&taxYear=2027)) | 지급자 | 지급자 | 1차 |
| 2/1 (추정) | 장애인 고용 보고·부담금 ([공단](https://www.kead.or.kr/pymntinchr/cntntsPage.do?menuId=MENU0657)) | 50인+ | 50인+ | 2차 |
| 2/10 | 사업장현황신고 ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?cntntsId=7699&mi=2283)) | 면세 | 해당 없음 | 1차 |
| 2월 급여 | 연말정산 ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=6591&cntntsId=7870)) | 직원 | 직원 | 2차 |
| 3/2 | 지급명세서(이자·배당·기타 등), **첫 월별 근로 간이지급명세서**(1월 지급분) ([국세청](https://www.nts.go.kr/nts/ad/taxSchdul/selectList.do?mi=135747&taxYear=2027&taxMonth=03)) | 지급자 | 지급자 | 1차 |
| 3/10 | 근로·퇴직·사업 지급명세서, 연말정산 환급신청 ([국세청](https://www.nts.go.kr/nts/ad/taxSchdul/selectList.do?mi=135747&taxYear=2027&taxMonth=03)) | 지급자 | 지급자 | 1차 |
| 3/15 | 고용·산재 보수총액신고(2026 귀속, **마지막**) ([근로복지공단](https://www.comwel.or.kr/comwel/paym/reform/reform.jsp)) | 직원 | 직원 | 1차 |
| 3/31 | 건보 보수총액 통보 ([개정문](https://www.law.go.kr/LSW/lsRvsDocInfoR.do?lsiSeq=289701)) | 직원 | 직원 | 1차 |
| 3/31 | 법인세(+주식등변동상황명세서, [watax](https://www.watax.kr/3f46b0d2-2682-814b-a886-f0a526471273)). 성실신고확인·연결은 4/30 ([국세청](https://www.nts.go.kr/nts/ad/taxSchdul/selectList.do?mi=135747&taxYear=2027)) | 해당 없음 | ○ | 법인세 1차, 명세서 2차 |
| 4/26 | 부가세 1기 예정신고 / 예정고지 납부 ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2273&cntntsId=7694)) | 일반(고지) | 신고. 직전기 공급가액 1.5억 미만은 고지 | 1차 |
| 4/30 | 법인지방소득세 ([위택스](https://smart.wetax.go.kr/tcp/loi/J030104M01.do)) | 해당 없음 | ○ | 1차 |
| 5/31 | 종합소득세·개인지방소득세 ([국세청](https://www.nts.go.kr/nts/ad/taxSchdul/selectList.do?mi=135747&taxYear=2027)) | ○ | 해당 없음 | 1차 |
| 6/30 | 성실신고확인 대상 종소세, 사업용계좌 신고 ([국세청](https://www.nts.go.kr/nts/ad/taxSchdul/selectList.do?mi=135747&taxYear=2027)) | 해당자 | 해당 없음 | 1차 |
| 6/1~6/30 | 원천세 반기납 신청 ([국세청](https://www.nts.go.kr/nts/ad/taxSchdul/selectList.do?mi=135747&taxYear=2027&taxMonth=12)) | 20인 이하 | 20인 이하 | 일정 1차, 20인 기준 2차 ([save-tax](https://save-tax.kr/guides/withholding-tax-semiannual-payment)) |
| 7/12 | 상반기 원천세 ([국세청](https://www.nts.go.kr/nts/ad/taxSchdul/selectList.do?mi=135747&taxYear=2027)) | 반기납 | 반기납 | 1차 |
| 7/26 | 부가세 1기 확정 / 간이 예정(세금계산서 발급자는 신고, 아니면 고지 납부) ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2273&cntntsId=7694); 간이 예정신고 부분은 [bznav](https://ai.bznav.com/contents/2909621)) | 일반·해당 간이 | ○ | 확정 1차, 간이 예정신고 2차 |
| 8/2 | 종소세 분납 ([국세청](https://www.nts.go.kr/nts/ad/taxSchdul/selectList.do?mi=135747&taxYear=2027)) | 분납자 | 해당 없음 | 1차 |
| 8/31 | 법인세 중간예납 ([국세청](https://nts.go.kr/nts/na/ntt/selectNttInfo.do?nttSn=1349142)) | 해당 없음 | ○ | 1차 |
| 8/31 | 주민세 사업소분(과세기준일 7/1, 면세점 있음) ([서울 etax](https://etax.seoul.go.kr/jsp/RsitaxSaupSobunSingoAction.view?gnb_id=020403&lnb_id=020403&gl_gubun=g)) | 사업주 | 사업주 | 1차 |
| 10/25 | 부가세 2기 예정신고 / 예정고지 ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2273&cntntsId=7694)) | 일반(고지) | 신고. 직전기 공급가액 1.5억 미만은 고지 | 1차 |
| 11/30 | 종소세 중간예납(세액 50만원 미만 미징수) ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2237&cntntsId=7674)) | ○ | 해당 없음 | 1차 |
| 12/31 | 반기납 신청(다음 상반기) ([국세청](https://www.nts.go.kr/nts/ad/taxSchdul/selectList.do?mi=135747&taxYear=2027&taxMonth=12)) | 20인 이하 | 20인 이하 | 1차 |
| 12/31까지 | 법정의무교육 이수 ([공단](https://www.kead.or.kr/wdaedemthd/cntntsPage.do?menuId=MENU2204)) | 직원 | 직원 | 2차 |

법인세 분납은 중소기업 5/31, 그 외 4/30이라는 2차 자료가 있다 ([taxmedicenter](https://guide.taxmedicenter.com/corporate-tax-filing-deadline/)). 법인 부가세 예정고지는 직전 납부세액의 절반이며 50만원 미만이면 고지하지 않는다 ([국세청](https://nts.go.kr/nts/na/ntt/selectNttInfo.do?nttSn=1350085)).

### 사유가 생기면 시작되는 기한

| 사유 | 기한 | 신뢰도 |
|---|---|---|
| 법인 설립 | 설립등기 2주 ([상법 317조](https://casenote.kr/%EB%B2%95%EB%A0%B9/%EC%83%81%EB%B2%95/%EC%A0%9C317%EC%A1%B0)), 등기 후 사업자등록 20일 ([moneypin](https://moneypin.biz/blog/after-incorporation-checklist)) | 2차 |
| 임원·본점·상호·목적·자본금 변경 | 변경등기 2주 ([help-me](https://www.help-me.kr/blog/article/%EB%B2%95%EC%9D%B8%EB%93%B1%EA%B8%B0-%EA%B3%BC%ED%83%9C%EB%A3%8C-%EC%96%BC%EB%A7%88%EB%82%98-%EB%82%98%EC%98%A4%EB%82%98%EC%9A%94/)) | 2차 |
| 첫 직원 고용(사업장 신고) | 건보·고용·산재 14일, 국민연금 다음 달 15일 ([생활법령](https://easylaw.go.kr/CSP/CnpClsMain.laf?popMenu=ov&csmSeq=632&ccfNo=3&cciNo=4&cnpClsNo=1)) | 2차 |
| 입사·퇴사(자격 취득·상실) | 건보 취득 14일, 고용보험 다음 달 15일 ([생활법령](https://easylaw.go.kr/CSP/CnpClsMain.laf?popMenu=ov&csmSeq=632&ccfNo=3&cciNo=4&cnpClsNo=1)). **국민연금 실무안내는 "다음 달 15일, 한 기관 신고로 일괄 처리"로 달라 미해결** ([NPS](https://m.nps.or.kr/fileDown.do?atchFileId=FL26000090&atchFileSn=1)) | 2차 |
| 퇴직 | 퇴직급여 14일 ([생활법령](https://www.easylaw.go.kr/CSP/CnpClsMain.laf?csmSeq=999&ccfNo=1&cciNo=1&cnpClsNo=1)), 퇴직월 급여 때 연말정산 ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=6591&cntntsId=7870)), 영수증은 지급월 다음 달 말일 ([소득세법](https://www.law.go.kr/LSW/lsLawLinkInfo.do?lsJoLnkSeq=1000821267&chrClsCd=010202)) | 2차 |
| 폐업 | 부가세는 폐업일 다음 달 25일 ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2273&cntntsId=7694)). 종소세 등 후속 기한은 미조사 | 1차 |

## 2027년에는 월 단위 신고가 늘었다

가장 큰 변화는 급여 쪽이다. **근로소득 간이지급명세서가 2027년 지급분부터 반기에서 매월로 바뀐다.** 미제출 가산세는 0.25%(지연 0.125%)이고 지연 인정기간은 3개월에서 1개월로 줄었다. 종전 반기 기한까지 내면 가산세를 면제하는 특례가 2027년 말(소규모 사업자는 2028-12-31)까지 있다(1차) ([국세청](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=40678&cntntsId=239032)). 그러나 이 특례에 기대면 고용·산재 월 보수 신고를 갈음하지 못할 수 있으므로(추론) 알림의 기본값은 매월 말일이 맞다.

| 2027년 변경 | 내용 | 신뢰도 |
|---|---|---|
| 고용·산재 | 월 보수를 다음 달 말일까지 신고(간이지급명세서 제출 시 인정). 보수총액신고 **폐지**, 2026 귀속분만 3/15. 1~3월 보험료는 2026년 12월 월평균보수, 4월부터 월 보수 기준 ([근로복지공단](https://www.comwel.or.kr/comwel/paym/reform/reform.jsp)) | 1차 |
| 고용보험 적용 | 월 60시간에서 **월 보수 80만원 이상**으로 ([근로복지공단](https://www.comwel.or.kr/comwel/paym/reform/reform.jsp)) | 1차 |
| 건보 보수총액 통보 | 3/10 → **3/31**. 고용·산재와 달리 폐지되지 않음 ([개정문](https://www.law.go.kr/LSW/lsRvsDocInfoR.do?lsiSeq=289701)) | 1차 |
| 두루누리(국민연금) | 지원율 80% → 60%, 월 최대 138,000원 ([국민연금공단](https://www.nps.or.kr/pnsgdnc/newgdnc/getOHAE0001M1.do?pstId=ZZ202600000000001403)) | 1차 |
| 현금영수증 의무업종 | 2개 추가로 144개 ([국세청 보도자료](https://www.nts.go.kr/nts/na/ntt/selectNttInfo.do?nttSn=1356737), 검색 요약으로 확인) | 2차 |
| 안전성 확보조치 고시 | 제15조5호·제18조가 2027-01-01 시행 ([법령정보](https://www.law.go.kr/%ED%96%89%EC%A0%95%EA%B7%9C%EC%B9%99/%EA%B0%9C%EC%9D%B8%EC%A0%95%EB%B3%B4%EC%9D%98%EC%95%88%EC%A0%84%EC%84%B1%ED%99%95%EB%B3%B4%EC%A1%B0%EC%B9%98%EA%B8%B0%EC%A4%80)) | 1차 |
| 세액공제(연장·확대) | 신용카드 매출세액공제 1.3%·연 1,000만원 **연장**(2027-12-31까지), 성실사업자 월세 한도 1,400만원 ([suhotax](https://suhotax.com/guide/tax-law-changes-2027/)) | 2차 |
| 2026년 변경의 첫 반영 | 2026 사업연도 법인세율 인상분이 2027년 신고에 적용(수치 미조사) ([taxnet](https://www.taxnet.co.kr/contents/taxnetpost/post-detail?id=4653)) | 2차 |
| 데이터 수집 | 민간 마이데이터 2027년 2월 확대, 공공 사이트 스크래핑의 API 단계 전환 ([데일리시큐](https://www.dailysecu.com/news/articleView.html?idxno=209779)) | 2차 |

2027년 3월은 고용·산재의 마지막 연간 신고(3/15)와 건보 통보(3/31)가 겹치는 일회성 구간이다.

## SaaS는 네 덩어리로 나눠 판다

확인한 제품은 **경리(돈·증빙), 세무(신고), 인사급여, 법무·문서·주주**로 갈린다. 넷을 모두 묶은 제품은 이번 조사에서 찾지 못했고, 겹치는 곳은 급여(경리·HR·세무)와 전자계약(HR·전문 서비스)이다. 법정 기한 캘린더와 회사 기본정보 보관을 중심에 둔 제품도 찾지 못했으나, 전수 조사가 아니어서 없다고 단정할 수는 없다(추론).

가격 표의 **[P]**는 공개 페이지를 직접 읽은 것, **[S]**는 검색 요약만 본 것이다.

| 제품 | 대상 | 기능 분할 | 공개 가격 | 외부 연동·세무사 |
|---|---|---|---|---|
| 자비스 | 사업자 | AI 경리 / 세무대행 | 월 33,000원 / 월 80,000원~, VAT 별도 [S] ([이용료](https://help.jobis.co/hc/ko/articles/115000749994), [요금](https://jobisbiz.co/price.php)) | 공동인증서 연동, 4대보험 EDI 스크래핑, 담당 세무사 [S] ([도움말](https://help.jobis.co/hc/ko/articles/360011454814)) |
| 비즈플레이 | 중소~대기업·공공 | 경비·출장·복지·식대·구매증빙 | 비공개 [P] ([홈](https://www.bizplay.co.kr)) | 카드 증빙 수집, ERP 연동 [P] |
| 경리나라 | 중소기업 경리 | 증빙·거래처·자금·지출·보고, 부가상품 인사급여 | 표준 69,000원(4인), 경비 49,000원, 다중사업자 299,000원, VAT 별도 [P] ([홈](https://kyungrinara.com/home/home_1000.html)) | 은행·국세청 수집, 세무사무소 협업 [P] |
| 캐시노트 | 소상공인 | 매출·비용·카드입금·부가세 예상 | 무료 + 월 9,900/16,500/33,000원 [S] ([도움말](https://cashnote.zendesk.com/hc/ko/articles/360003495872)) | 홈택스 계정 연동 [S] ([도움말](https://cashnote.zendesk.com/hc/ko/articles/360034866572)) |
| 더존 WEHAGO·Smart A 10 | 기업 ↔ 세무사무소 | 회계·급여·인사 | 공식 금액 없음 [S] ([소개](https://www.wehago.com/landing/ko/business/)) | 세무사 초대·인증코드 연결 [S] ([방법](https://wehagohelp.zendesk.com/hc/ko/articles/900000009646)) |
| 비즈넵 케어 | **개인 전용**(법인·일부 업종 불가) | 신고·장부·급여·근로계약 | **상충:** 직접 읽은 요약에는 없음 [P], 검색 요약은 월 55,000원(VAT 포함) [S] ([홈](https://care.bznav.com/)) | 세무사 1:1 배정 [P] |
| 삼쩜삼 | 개인 | 종소세. 부가세는 2026-01 중단 | 19,000원부터(세무사가 결정) [S] ([도움말](https://help.3o3.co.kr/hc/ko/articles/17874594957593), [전자신문](https://www.etnews.com/20260107000251)) | 사용자가 세무사 선택 [S] |
| flex | 조직 HR, 소상공인은 flex mini | 구성원·근태·급여·계약·채용 | 10명까지 월 7만원, 초과 인당 7,000원 [S, **현재가 미확인**] ([요금](https://landing.flex.team/pricing/)) | 공개 정보 확인 못함 |
| 시프티 | 직원 있는 사업장 | 근태 중심, 급여·전자계약은 부가 | 인당 월 2,000원/4,000원, VAT 별도 [P] ([요금](https://shiftee.io/ko/pricing)) | 캘린더·메신저·보안업체, Open API [P] |
| 쿼타북 | 상장사·스타트업 | 증권·의결·주식보상·투자·상장 | 견적 [P] ([홈](https://quotabook.com)) | 공개 정보 없음 |
| ZUZU | 비상장 법인 | 주주명부·스톡옵션·주총·등기·교육 | **상충:** 월 50,000원~ [S] ([요금](https://zuzu.network/pricing/)), 월 125,000원 [S] ([제휴](https://zuzu.network/for-investor/partner-vc-list/pennant/), 어느 제휴 페이지의 값인지 개별 확인 안 함) | 등기는 파트너 법무법인 [S] |
| 모두싸인 | 1인~대량 발송 | 전자계약 | 월 14,900/55,000/88,000원, VAT 포함 [P] ([요금](https://modusign.co.kr/pricing)). 9,900원 표기를 지적한 제3자 글 있음 ([quasa](https://quasa.io/ko/media/modussaingwa-ipomsain-gyeyagi-molrineun-dalen-gwageum-bangsigi-dabeul-baggunda)) | API는 별도 문의 [P] |
| 헬프미 | 법인 등기·상표 | 전문가 위임 | 요금표 없음 [P] ([홈](https://www.help-me.kr/)) | 해당 없음 |

이폼사인·스마트빌·찾아줘세무사도 조사했으나 표에서는 뺐다.

개인과 법인의 차이는 한 화면의 토글보다 **상품 자체의 분리**로 나타났다. 비즈넵 케어는 법인을 받지 않고, 주주·의결·등기는 쿼타북·ZUZU 같은 별도 제품이다. HR 제품은 법인 여부보다 직원 수와 근무 형태로 상품을 나눈다. 과금 단위도 다르다. 경리는 회사 단위(+사용자), HR은 인당, 전자계약은 건수, 등기는 안건당이다. 세무사 협업은 자료 전달(경리나라), 프로그램 계정 연결(WEHAGO), 담당자 배정 대행(비즈넵·자비스), 세무사 선택 중개(삼쩜삼)의 네 방식이었다. 세무사 전용 읽기 계정은 WEHAGO 외에는 확인하지 못했다.

## 인증서 없이 붙는 공식 API는 공공데이터 정도다

| 시스템 | 공식 API | 스크래핑·인증서 | 중개·비용 | 신뢰도 |
|---|---|---|---|---|
| 사업자 상태·진위 | 있음. 무료, 1회 100건·1일 100만 건 ([data.go.kr](https://www.data.go.kr/data/15081808/openapi.do)) | 불필요(서비스키) | 팝빌 건당 10원 ([요금](https://www.popbill.com/Pricing)) | 1차 |
| 전자세금계산서 발행 | 국세청 직접 API 미확인, 표준인증 ASP API | 발행에 필요한 인증서 요건 미확인 | 팝빌·바로빌·스마트빌·볼타 ([볼타](https://bolta.io/insight/tax-invoice-api-guide)). 팝빌 건당 200원, 파트너 계약 필수 ([요금](https://www.popbill.com/Pricing)) | 1차(요금) |
| 홈택스 수집·증명 발급 | 공개 API 미확인 | 필요. 공동인증서 등 | CODEF(승인제) ([증명 API](https://developer.codef.io/products/public/each/c/proofissue-corporate-registration)), 팝빌 수집 월 30,000원 ([요금](https://www.popbill.com/Pricing)) | 1차 |
| 4대보험 신고 | 외부용 공식 API 미확인. EDI·정보연계센터·토탈서비스 | 신고 자동화는 RPA 병행. 중개 API는 주로 조회용 ([anyeong-soft](https://www.anyeong-soft.com/guide/insurance-api)) | CODEF·쿠콘·하이픈, 요금 미확인 | 2차 |
| 국민연금 사업장 내역 | 있음. 무료. **법인 3인 이상·개인 10인 이상만** ([data.go.kr](https://www.data.go.kr/data/3046071/openapi.do)) | 불필요 | 없음 | 1차 |
| 나라장터 | 있음. 무료, 활용신청([입찰공고](https://www.data.go.kr/data/15129394/openapi.do), [계약](https://www.data.go.kr/data/15129427/openapi.do), [업체·기관](https://www.data.go.kr/data/15129466/openapi.do), [낙찰](https://www.data.go.kr/data/15129397/openapi.do)) | 불필요 | 개발계정 일 1,000건(입찰공고), 조회기간 제한 | 2차(검색 요약) |
| 은행 계좌 | 오픈뱅킹(금융결제원 심사, 1~2개월 [Morning Insight](https://morninginsight.ceo/news/guide/operator-openbanking)) | 대안은 스크래핑 | 팝빌 계좌조회 월 5,000원 ([요금](https://www.popbill.com/Pricing)) | 심사 2차 |
| 법인등기부 | 공개 API 미확인. 인터넷등기소 | 중개 스크래핑 ([CODEF 등기](https://developer.codef.io/products/public/each/ck/real-estate-register-application-handling-list)). 차단 예고 후 유예 ([헤럴드](https://biz.heraldcorp.com/article/10839221), [네이트](https://news.nate.com/view/20260812n30781)) | 열람 700원·발급 1,000원 ([로톡](https://www.lawtalk.co.kr/posts/155968)). 2026-11-23 1,100원·1,400원 인상 예정 보도, 시행 미확인 ([비즈워치](https://news.bizwatch.co.kr/article/real_estate/2026/10/13/0038)) | 2차 |
| 전자계약 | 있음(모두싸인, 맞춤 요금제) ([안내](https://docs.channel.io/modusign_faq/ko/articles/8a0f022c-요금제-안내)) | 불필요 | 견적 | 1차 |

**가장 큰 변수는 스크래핑 규제다.** 2026-08-20부터 대리인이 자동화 도구로 본인전송요구를 하려면 정보보유기관과 사전협의해야 한다. 협의를 신청하면 완료까지 유예된다는 보도가 있고 ([아주경제](https://www.ajunews.com/view/20260811133429434)), "전면 금지"라는 보도도 있어 **상충한다** ([privacynews](https://privacynews.kr/%EA%B0%9C%EC%9D%B8%EC%A0%95%EB%B3%B4%EB%B3%B4%ED%98%B8%EB%B2%95-api-%EC%A0%84%ED%99%98-d-37-%EC%9D%80%ED%96%89%EA%B6%8C-mrl778gy)). 확인한 기사는 개인정보에 관한 것이라 법인 세금계산서·계좌 수집에도 적용되는지는 알 수 없다(2차). 팝빌은 **일반회원** 계좌조회·홈택스수집 정액제 종료(2027년 2월분까지 결제)를 공지했고, 연동회원 적용 여부는 미확인이다 ([공지](https://www.popbill.com/Notice/4449)).

은행은 범위 확인이 더 필요하다. 2025-01-02부터 법인 계좌도 오픈뱅킹으로 조회할 수 있지만 은행 채널에서 고객이 쓰는 서비스이며 ([금융위](https://www.fsc.go.kr/no010101/83750)), 핀테크 이용기관이 법인계좌 API를 쓸 수 있는지는 확인하지 못했다. 인증서를 받지 않는 상태 조회 API와 파일 업로드만으로도 회사정보 보관과 기한 관리는 성립한다(추론).

## 주민번호는 받지 않는 것이 기본값이고, 인증서는 보관하지 않는다

**주민등록번호는 동의만으로 처리할 수 없다.** 법령이 구체적으로 요구·허용하는 경우 등에만 처리하며 암호화해 보관해야 한다(2차) ([개인정보보호법 24조의2](https://casenote.kr/%EB%B2%95%EB%A0%B9/%EA%B0%9C%EC%9D%B8%EC%A0%95%EB%B3%B4_%EB%B3%B4%ED%98%B8%EB%B2%95/%EC%A0%9C24%EC%A1%B0%EC%9D%982)). 지급명세서 법정 서식에는 주민번호 기재란이 있지만 ([별지 24호](https://www.law.go.kr/LSW/flDownload.do?gubun=&flSeq=153752745&bylClsCd=110202)), 원천징수의무자·사업주에게 처리를 허용하는 **구체 조문은 확인하지 못했다.** 여권·면허·외국인등록번호는 별도 동의 또는 법령 근거가 필요하고 ([24조](https://casenote.kr/%EB%B2%95%EB%A0%B9/%EA%B0%9C%EC%9D%B8%EC%A0%95%EB%B3%B4_%EB%B3%B4%ED%98%B8%EB%B2%95/%EC%A0%9C24%EC%A1%B0)), 건강·노조 가입 같은 민감정보도 마찬가지다 ([23조](https://casenote.kr/%EB%B2%95%EB%A0%B9/%EA%B0%9C%EC%9D%B8%EC%A0%95%EB%B3%B4_%EB%B3%B4%ED%98%B8%EB%B2%95/%EC%A0%9C23%EC%A1%B0)). 급여·4대보험 항목은 법령 의무와 계약 이행을 근거로 수집하고 비상연락처·가족·사진은 동의로 분리하는 구성이 맞다(추론) ([15조](https://casenote.kr/%EB%B2%95%EB%A0%B9/%EA%B0%9C%EC%9D%B8%EC%A0%95%EB%B3%B4_%EB%B3%B4%ED%98%B8%EB%B2%95/%EC%A0%9C15%EC%A1%B0)).

아래 **L1~L4 등급은 법정 분류가 아니라 이 조사의 제안**이다.

| 등급 | 데이터 | 권장 처리 |
|---|---|---|
| L4 수집 안 함 | 공동인증서 파일·비밀번호, 은행 비밀번호·OTP·보안카드 | 필드를 만들지 않음 |
| L3 고위험 | 주민번호(신고 기능이 있을 때만), 기타 고유식별번호, 계좌, 급여, 건강·장애, 주민번호가 찍힌 첨부, 업무 사이트 공용 비밀번호 | 필드 암호화, 마스킹, 권한, 열람·다운로드 로그 |
| L2 개인정보 | 직원·주주·대표의 성명·연락처·주소·생년월일, 계약 내용, 지분 | 역할별 권한, 파기 일정 |
| L1 기업정보 | 사업자번호, 상호, 법인등록번호, 업종, 등기사항 | 일반 접근통제. 개인사업자·대표 정보는 개인정보일 수 있음 |

[안전성 확보조치 기준](https://www.law.go.kr/%ED%96%89%EC%A0%95%EA%B7%9C%EC%B9%99/%EA%B0%9C%EC%9D%B8%EC%A0%95%EB%B3%B4%EC%9D%98%EC%95%88%EC%A0%84%EC%84%B1%ED%99%95%EB%B3%B4%EC%A1%B0%EC%B9%98%EA%B8%B0%EC%A4%80)(1차)은 최소권한 부여와 **권한 변경 기록 3년**, 취급자별 계정(공유 금지), 로그인 비밀번호의 일방향 저장, 전송 구간 암호화를 요구한다. 접속기록은 1년 이상이고, 5만 명 이상이거나 **고유식별·민감정보를 처리하는 시스템은 2년 이상**이다. 저장 암호화 대상은 "이용자"와 그 밖의 정보주체가 다르게 적혀 있어 직원 계좌번호는 법정 의무가 아닐 수 있으나, 유출 피해를 고려하면 암호화가 옳다(추론). 제3자 사이트 비밀번호 보관함은 복호화가 필요하므로 가역 암호화, 재인증, 열람 로그로 설계해야 하고, 은행 계정은 제외하는 것이 안전하다(추론). 보유 목적이 끝나면 파기하고, 법령상 보존분은 분리 저장해야 한다 ([21조](https://casenote.kr/%EB%B2%95%EB%A0%B9/%EA%B0%9C%EC%9D%B8%EC%A0%95%EB%B3%B4_%EB%B3%B4%ED%98%B8%EB%B2%95/%EC%A0%9C21%EC%A1%B0)).

워크덱이 고객사의 직원 정보를 대신 저장하면 통상 **수탁자**가 된다(추론). 위탁은 문서 계약과 수탁자 공개가 필요하고 재위탁에는 위탁자 동의가 필요하므로 Supabase·Vercel·중개 API의 목록과 동의 절차를 갖춰야 한다 ([26조](https://casenote.kr/%EB%B2%95%EB%A0%B9/%EA%B0%9C%EC%9D%B8%EC%A0%95%EB%B3%B4_%EB%B3%B4%ED%98%B8%EB%B2%95/%EC%A0%9C26%EC%A1%B0)).

전자금융 쪽에서 인증서와 그 비밀번호는 **접근매체**다(2차) ([전자금융거래법](https://www.law.go.kr/%EB%B2%95%EB%A0%B9/%EC%A0%84%EC%9E%90%EA%B8%88%EC%9C%B5%EA%B1%B0%EB%9E%98%EB%B2%95)). 대가를 받거나 범죄 목적·인식이 있는 보관 등이 금지되는데 ([korea.legal](https://korea.legal/wiki/%EC%A0%91%EA%B7%BC%EB%A7%A4%EC%B2%B4-%EA%B8%88%EC%A7%80%ED%96%89%EC%9C%84/)), 유료 SaaS의 인증서 보관을 직접 판단한 해석은 찾지 못했다. 법률 자문 전에는 보관하지 않고, 이체 실행 기능도 별도 검토 없이 넣지 않는 것이 맞다(추론). 신용정보법의 스크래핑 금지 조항은 마이데이터 사업자(금융위 허가업)를 대상으로 한다 ([22조의9](https://casenote.kr/%EB%B2%95%EB%A0%B9/%EC%8B%A0%EC%9A%A9%EC%A0%95%EB%B3%B4%EC%9D%98_%EC%9D%B4%EC%9A%A9_%EB%B0%8F_%EB%B3%B4%ED%98%B8%EC%97%90_%EA%B4%80%ED%95%9C_%EB%B2%95%EB%A5%A0/%EC%A0%9C22%EC%A1%B0%EC%9D%989)).

## 구현 전 원문 재확인 필요

본문에서 2차로 표시한 항목은 모두 대상이다. 신고 서식 번호는 대부분 조사하지 않았다(지급명세서 별지 24호, 사업용계좌 가산세 별지 40호만 확인). 아래는 기능 동작이나 법적 위험에 직접 영향을 주는 것부터 묶었다.

| 우선 | 항목 | 이유·확인처 |
|---|---|---|
| 1 | 원천세·4대보험에서 주민번호 처리를 허용하는 조문 | 미확인. 소득세법 시행령·사회보험법 시행령 |
| 1 | 인증서·계정 보관의 전자금융거래법 해석, 제6조 원문 | 2차. 법률 자문 |
| 1 | 스크래핑 사전협의의 범위(법인 데이터 포함 여부), "전면 금지" 보도 | 상충. 개정 시행령 원문, 중개사의 협의 여부 |
| 1 | 4대보험 신고·취득 기한, 건보 외 보험료 납부일 | 국민연금·건보 안내 상충 |
| 1 | 상법 조문 전반(등기 2주, 과태료, 비치, 주총, 임기, 소규모 특례), 상법 10년 보존 | casenote·위키 기준. law.go.kr 대조 |
| 2 | 근로계약서·임금명세서 제재, 근로서류 3년, 퇴직급여 | 검색 요약 |
| 2 | 10·30·50인 의무, 법정교육, 산업안전·개인정보 교육 | 검색 요약·미조사 |
| 2 | 사업용계좌 신고 조문(소득세법 160조의5)과 사용 대상 거래 | 원문 열람 실패 |
| 2 | 법인 성실신고 대상의 수입 비중 **50% vs 70%(미해결)**, 분납 기한, 미제출 가산세 ([taxmedicenter](https://guide.taxmedicenter.com/sincere-filing-corporation/)) | 2차 |
| 2 | 주식등변동상황명세서 가산세, 원천세 반기납 20인 기준 | 2차 |
| 2 | 유한회사 감사·의사록·정관 기재사항, 명의개서(337조), 지점 등기 기한 | 미확인 |
| 2 | 건보 보수총액 통보 개정의 시행일(2026-10-01로 검색 요약) | 원문 미확인 |
| 3 | 인증 유효기간(벤처·이노비즈·중소기업확인서), 등기 수수료 | 블로그·보도 |
| 3 | SaaS 가격(ZUZU·비즈넵·모두싸인·flex) | 상충 또는 현재가 미확인 |
| 3 | 2027 임시·대체공휴일, 국세청 기한 연장 공지, 지방세 순연 | 날짜 계산 전 확인 |
| 미조사 | 원천세·4대보험 가산세, 부가세 무신고 가산세, 법인세율, 개인 신규 사업자등록 기한, 서식 번호 대부분, 폐업 후 종소세, 현금영수증 가맹점 가입 기한 | 추가 조사 |

## deck 설계 시사점

**의무를 거르려면 회사 프로필에 다음 값이 필요하다.** 개인·법인(주식회사·유한회사), 과세유형(일반·간이·면세), 직전연도 공급가액과 수입금액, 해당연도 수입금액, 업종, 결산월, 직원 유무와 상시근로자 수, 원천세 반기납 여부, 자본금·이사 수·감사 유무다. 일정은 "원칙일"과 "실제일"을 구분해야 휴일 순연과 다음 해 재사용이 가능하다. 국세청이 기한을 연장하면 실제일은 바뀐다.

기한은 **정기 일정, 사유 발생 후 D+N, 만료일과 갱신 가능 기간**의 세 종류다(추론). 법인 전용 객체(등기, 주주·사원명부, 의사록)는 개인사업자에게 해당이 없고, 유한회사는 주주명부 자리에 사원명부가 필요하다. 주민번호, 계좌, 급여, 비밀번호는 다른 회사정보와 보호 수준이 다르며, 보존 기간도 서류 유형에 따라 3년·5년·10년으로 갈린다.
