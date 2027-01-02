# 온보딩 안내 출처

문구의 단일 출처는 `src/lib/company-admin/onboarding-guides.ts`다. 이 표는 재확인할 때 쓰는 목록이다.

## 출처

| 질문               | 링크(국세청 1차 출처)                                                                                                                                                                                                   | 확인일     |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| 사업자 형태        | [국세청 사업자등록 안내](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2444&cntntsId=7777)                                                                                                                       | 2027-01-02 |
| 과세 유형          | [국세청 부가가치세 개요](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?cntntsId=7693&mi=2272)                                                                                                                       | 2027-01-02 |
| 결산월             | [국세청 2027 세무일정(3월)](https://www.nts.go.kr/nts/ad/taxSchdul/selectList.do?mi=135747&taxYear=2027&taxMonth=03)                                                                                                    | 2027-01-02 |
| 직원               | [국세청 간이지급명세서(근로) 안내](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=40678&cntntsId=239032)                                                                                                          | 2027-01-02 |
| 원천징수 지급      | [국세청 사업소득 원천징수 안내](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?cntntsId=7902&mi=6622)                                                                                                                | 2027-01-02 |
| 원천세 반기별 납부 | [국세청 원천세 신고납부기한](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2414&cntntsId=7702)<br>[국세청 간이지급명세서(근로) 안내](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=40678&cntntsId=239032) | 2027-01-02 |
| 성실신고(개인)     | [국세청 성실신고확인 안내](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2234&cntntsId=7672)                                                                                                                     | 2027-01-02 |
| 성실신고(법인)     | [국세청 2027 세무일정(4월)](https://www.nts.go.kr/nts/ad/taxSchdul/selectList.do?mi=135747&taxYear=2027&taxMonth=04)                                                                                                    | 2027-01-02 |
| 직전기 1.5억       | [국세청 부가세 신고납부기한](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2273&cntntsId=7694)                                                                                                                   | 2027-01-02 |
| 전자세금계산서     | [국세청 전자세금계산서 안내](https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2461&cntntsId=7787)                                                                                                                   | 2027-01-02 |

## 재확인

- 시기: 해마다 1월, 그리고 세법이 바뀔 때.
- 방법: 링크를 열어 기준 수치(1억 400만 원·4,800만 원, 15억·7.5억·5억, 1.5억, 8,000만 원, 20명)가 원문과 같은지 대조한다.
- 같으면 `checkedAt`과 이 표의 확인일을 바꾼다. 다르면 PRD §4.1과 상수를 함께 고친다.
- 세무일정 링크는 연도(`taxYear`)가 들어 있으므로 해가 바뀌면 같이 바꾼다.
- 2차 출처 수치는 싣지 않는다(법인 성실신고 수입 비중은 「세무사와 확인」).
