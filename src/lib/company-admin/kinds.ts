import type { CompanyDocumentKind } from '@/generated/prisma/enums'

// 표시 순서는 PRD §6.1 — 분류 선택지·추천 목록이 이 순서를 따른다.
export const COMPANY_DOCUMENT_KIND_LABELS: Record<CompanyDocumentKind, string> = {
  BUSINESS_REGISTRATION: '사업자등록증',
  ARTICLES: '정관',
  CORP_REGISTRY: '법인등기부',
  SHAREHOLDER_REGISTER: '주주·사원명부 사본',
  BANK_ACCOUNT_COPY: '통장 사본',
  CONTRACT: '계약서',
  INTERNAL_RULE: '사내 규정',
  CERTIFICATION: '인증·특허·확인서',
  TAX_CERTIFICATE: '국세·지방세 증명',
  SEAL_CERTIFICATE: '인감증명',
  MEETING_MINUTES: '의사록',
  OTHER: '기타',
}

export const CORPORATE_ONLY_KINDS: readonly CompanyDocumentKind[] = [
  'ARTICLES',
  'CORP_REGISTRY',
  'SHAREHOLDER_REGISTER',
  'MEETING_MINUTES',
]

export const SENSITIVE_DEFAULT_KINDS: readonly CompanyDocumentKind[] = [
  'SHAREHOLDER_REGISTER',
  'BANK_ACCOUNT_COPY',
  'CORP_REGISTRY',
  'SEAL_CERTIFICATE',
]
