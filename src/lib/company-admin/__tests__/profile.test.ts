/** @jest-environment node */
import { onboardingRedirect } from '../gate'
import { CORPORATE_ONLY_KINDS } from '../kinds'
import { ONBOARDING_GUIDES } from '../onboarding-guides'
import { applyAnswer, normalizeProfile, visibleQuestions, type ProfileDraft } from '../profile'
import { allowedKinds, recommendedKinds } from '../recommendations'

const common = {
  hasEmployees: 'NO',
  hasWithholdingPayments: 'YES',
  withholdingSemiAnnual: 'NO',
  sincereFilingTarget: 'NO',
} as const

// PRD §3 시나리오
const S1: ProfileDraft = { ...common, entityType: 'SOLE', taxType: 'SIMPLIFIED' }
const S2: ProfileDraft = {
  ...common,
  entityType: 'SOLE',
  taxType: 'GENERAL',
  hasEmployees: 'YES',
  hasWithholdingPayments: 'UNKNOWN',
  eTaxInvoiceRequired: 'YES',
}
const S3: ProfileDraft = {
  ...common,
  entityType: 'STOCK',
  taxType: 'GENERAL',
  fiscalYearEndMonth: 12,
  hasEmployees: 'YES',
  sincereFilingTarget: 'UNKNOWN',
  prevPeriodSupplyOver150M: 'YES',
}

const base = [
  'entityType',
  'taxType',
  'hasEmployees',
  'hasWithholdingPayments',
  'withholdingSemiAnnual',
  'sincereFilingTarget',
]

describe.each([
  ['S1', S1, base, ['BUSINESS_REGISTRATION', 'BANK_ACCOUNT_COPY'], 8],
  [
    'S2',
    S2,
    [...base, 'eTaxInvoiceRequired'],
    ['BUSINESS_REGISTRATION', 'BANK_ACCOUNT_COPY', 'INTERNAL_RULE?'],
    8,
  ],
  [
    'S3',
    S3,
    [...base.slice(0, 2), 'fiscalYearEndMonth', ...base.slice(2), 'prevPeriodSupplyOver150M'],
    [
      'BUSINESS_REGISTRATION',
      'BANK_ACCOUNT_COPY',
      'ARTICLES',
      'CORP_REGISTRY',
      'SHAREHOLDER_REGISTER',
      'SEAL_CERTIFICATE',
      'INTERNAL_RULE?',
    ],
    12,
  ],
])('%s', (_name, profile, questions, recommended, kindCount) => {
  it('표시 질문·추천 서류·허용 분류', () => {
    expect(visibleQuestions(profile)).toEqual(questions)
    expect(recommendedKinds(profile).map((r) => r.kind + (r.optional ? '?' : ''))).toEqual(
      recommended
    )
    expect(allowedKinds(profile)).toHaveLength(kindCount)
    expect(normalizeProfile(profile)).toHaveProperty('data')
    if (profile.entityType === 'SOLE') {
      for (const kind of CORPORATE_ONLY_KINDS) expect(allowedKinds(profile)).not.toContain(kind)
    } else {
      expect(allowedKinds(profile)).toEqual(expect.arrayContaining([...CORPORATE_ONLY_KINDS]))
    }
  })
})

it('프로필이 없으면 분류 전체', () => {
  expect(allowedKinds(null)).toHaveLength(12)
})

it('개인이 법인 필드를 보내면 null 로 버린다', () => {
  expect(
    normalizeProfile({ ...S1, fiscalYearEndMonth: 3, prevPeriodSupplyOver150M: 'YES' })
  ).toEqual({
    data: expect.objectContaining({
      fiscalYearEndMonth: null,
      prevPeriodSupplyOver150M: null,
      eTaxInvoiceRequired: null,
    }),
  })
})

it('법인: 전자세금계산서는 버리고 결산월 기본 12, 면세 허용, 간이 거부', () => {
  const corp = { ...S3, fiscalYearEndMonth: undefined, eTaxInvoiceRequired: 'YES' }
  expect(normalizeProfile({ ...corp, taxType: 'EXEMPT' })).toEqual({
    data: expect.objectContaining({ fiscalYearEndMonth: 12, eTaxInvoiceRequired: null }),
  })
  expect(normalizeProfile({ ...corp, taxType: 'SIMPLIFIED' })).toHaveProperty('error')
})

it('보이는 질문에 답이 빠지면 거부', () => {
  expect(normalizeProfile({ ...S3, prevPeriodSupplyOver150M: null })).toHaveProperty('error')
})

it('법인으로 바꾸면 결산월 12, 간이는 일반으로', () => {
  expect(applyAnswer(S1, 'entityType', 'LLC')).toMatchObject({
    fiscalYearEndMonth: 12,
    taxType: 'GENERAL',
  })
})

it('모든 안내에 국세청 https 출처와 확인일이 있다', () => {
  for (const guide of Object.values(ONBOARDING_GUIDES)) {
    expect(guide.sources.length).toBeGreaterThan(0)
    for (const s of guide.sources) {
      expect(s.url).toMatch(/^https:\/\/www\.nts\.go\.kr\//)
      expect(s.checkedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    }
  }
})

it('온보딩 gate — 프로필 없는 ADMIN 이상만 보낸다', () => {
  expect(onboardingRedirect(false, 'OWNER')).toBe('/d/company-admin/onboarding')
  expect(onboardingRedirect(false, 'ADMIN')).toBe('/d/company-admin/onboarding')
  expect(onboardingRedirect(false, 'MEMBER')).toBeNull()
  expect(onboardingRedirect(true, 'OWNER')).toBeNull()
})
