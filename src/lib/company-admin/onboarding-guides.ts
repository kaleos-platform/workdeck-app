import type { CompanyEntityType } from '@/generated/prisma/enums'
import { isCorporation, type QuestionId } from './profile'

// 안내 문구 — PRD §4.1 + 구현 계획 S2 의 링크 대조 결과. 1차 출처(국세청)만 쓴다.
export type OnboardingGuide = {
  definition: string
  criteria: string[]
  whereToCheck: string
  sources: { label: string; url: string; checkedAt: string }[]
}

const NTS = 'https://www.nts.go.kr/nts/'
const CNT = `${NTS}cm/cntnts/cntntsView.do?`
const SCHEDULE = `${NTS}ad/taxSchdul/selectList.do?mi=135747&taxYear=2027&taxMonth=`
const source = (label: string, url: string) => ({ label, url, checkedAt: '2027-01-02' })

const SEMI_SOURCE = source('국세청 간이지급명세서(근로) 안내', `${CNT}mi=40678&cntntsId=239032`)

export const ONBOARDING_GUIDES: Record<QuestionId | 'sincereFilingTargetCorp', OnboardingGuide> = {
  entityType: {
    definition: '개인사업자는 대표 개인이, 법인은 회사 자체가 세금을 냅니다.',
    criteria: [
      '법인등록번호(13자리)가 있으면 법인',
      '사업자등록증 제목이 「사업자등록증(법인사업자)」이면 법인',
    ],
    whereToCheck: '사업자등록증',
    sources: [source('국세청 사업자등록 안내', `${CNT}mi=2444&cntntsId=7777`)],
  },
  taxType: {
    definition: '부가세를 내는 방식입니다.',
    criteria: [
      '간이과세: 1년 매출액(공급대가) 1억 400만 원 미만 개인사업자(부동산임대업·과세유흥장소는 4,800만 원)',
      '간이과세가 배제되는 업종·지역은 일반과세',
      '면세: 농·축·수산물, 의료, 교육처럼 부가세가 면제되는 것만 파는 경우',
      '법인은 간이과세가 없습니다',
    ],
    whereToCheck: '사업자등록증의 과세 유형(「간이과세자」「면세사업자」 표기)',
    sources: [source('국세청 부가가치세 개요', `${CNT}cntntsId=7693&mi=2272`)],
  },
  fiscalYearEndMonth: {
    definition: '회사 회계연도가 끝나는 달입니다.',
    criteria: [
      '정관의 사업연도 조항',
      '대부분 12월',
      '법인세는 결산월 말일부터 3개월 안에 신고합니다',
    ],
    whereToCheck: '정관, 법인등기부',
    sources: [source('국세청 2027 세무일정(3월)', `${SCHEDULE}03`)],
  },
  hasEmployees: {
    definition: '근로계약을 맺고 급여를 주는 사람입니다.',
    criteria: [
      '아르바이트·일용직 포함',
      '대표 본인은 제외(법인 대표가 급여를 받으면 다음 질문에 「예」)',
    ],
    whereToCheck: '급여 이체 내역, 4대보험 가입 내역',
    sources: [SEMI_SOURCE],
  },
  hasWithholdingPayments: {
    definition: '돈을 줄 때 세금을 떼고 주는 지급입니다.',
    criteria: [
      '프리랜서에게 준 대가(사업소득 3%, 지방소득세를 더해 흔히 3.3%)',
      '강사료·원고료 같은 기타소득, 이자·배당',
      '법인 대표 급여',
    ],
    whereToCheck: '이체 내역에서 3.3% 뗀 금액',
    sources: [source('국세청 사업소득 원천징수 안내', `${CNT}cntntsId=7902&mi=6622`)],
  },
  withholdingSemiAnnual: {
    definition: '원천세를 매달 대신 6개월에 한 번(7/10·1/10) 내는 것입니다.',
    criteria: [
      '직전 연도 상시 종업원 20명 이하 사업자가 신청해 승인을 받은 경우만 「예」',
      '승인 통지를 받은 적 없으면 「아니오」',
    ],
    whereToCheck: '홈택스 신청 내역, 세무서 승인 통지',
    sources: [source('국세청 원천세 신고납부기한', `${CNT}mi=2414&cntntsId=7702`), SEMI_SOURCE],
  },
  sincereFilingTarget: {
    definition:
      '수입이 큰 사업자가 세무사 확인을 받아 신고하는 제도입니다(신고 기한이 한 달 늦습니다).',
    criteria: [
      '올해 수입금액이 농업·도소매업 등 15억 원 이상',
      '제조업·음식·숙박업 등 7.5억 원 이상',
      '서비스업 등 5억 원 이상',
    ],
    whereToCheck: '올해 매출 추이, 담당 세무사',
    sources: [source('국세청 성실신고확인 안내', `${CNT}mi=2234&cntntsId=7672`)],
  },
  sincereFilingTargetCorp: {
    definition: '세무사 확인을 받아 신고하는 제도입니다(신고 기한이 한 달 늦습니다).',
    criteria: [
      '부동산임대업이 주업인 소규모 법인 등',
      '성실신고 확인 대상 개인사업자가 법인으로 바꾼 지 3년 안',
      '수입 비중 기준은 세무사와 확인하세요',
    ],
    whereToCheck: '담당 세무사',
    sources: [source('국세청 2027 세무일정(4월)', `${SCHEDULE}04`)],
  },
  prevPeriodSupplyOver150M: {
    definition: '직전 6개월 과세기간의 부가세 제외 매출입니다.',
    criteria: ['1.5억 원 이상이면 4·10월에 예정신고', '미만이면 세무서가 보낸 고지서로 납부'],
    whereToCheck: '직전 부가세 신고서',
    sources: [source('국세청 부가세 신고납부기한', `${CNT}mi=2273&cntntsId=7694`)],
  },
  eTaxInvoiceRequired: {
    definition: '세금계산서를 홈택스 등으로 전자 발급할 의무입니다.',
    criteria: ['사업장별 직전 연도 공급가액(과세+면세) 8,000만 원 이상이면 다음 해 7/1부터 의무'],
    whereToCheck: '국세청 안내 우편·홈택스',
    sources: [source('국세청 전자세금계산서 안내', `${CNT}mi=2461&cntntsId=7787`)],
  },
}

export function guideFor(
  id: QuestionId,
  entityType: CompanyEntityType | null | undefined
): OnboardingGuide {
  return ONBOARDING_GUIDES[
    id === 'sincereFilingTarget' && isCorporation(entityType) ? 'sincereFilingTargetCorp' : id
  ]
}
