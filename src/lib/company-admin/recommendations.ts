import type { CompanyDocumentKind } from '@/generated/prisma/enums'
import { COMPANY_DOCUMENT_KIND_LABELS, CORPORATE_ONLY_KINDS } from './kinds'
import { isCorporation, type ProfileDraft } from './profile'

export function recommendedKinds(
  profile: ProfileDraft
): { kind: CompanyDocumentKind; optional: boolean }[] {
  const kinds: CompanyDocumentKind[] = ['BUSINESS_REGISTRATION', 'BANK_ACCOUNT_COPY']
  if (isCorporation(profile.entityType)) {
    kinds.push('ARTICLES', 'CORP_REGISTRY', 'SHAREHOLDER_REGISTER', 'SEAL_CERTIFICATE')
  }
  const list = kinds.map((kind) => ({ kind, optional: false }))
  if (profile.hasEmployees === 'YES') list.push({ kind: 'INTERNAL_RULE', optional: true })
  return list
}

/** 업로드 분류 선택지. 프로필이 없으면 전체. */
export function allowedKinds(profile: ProfileDraft | null): CompanyDocumentKind[] {
  const all = Object.keys(COMPANY_DOCUMENT_KIND_LABELS) as CompanyDocumentKind[]
  if (!profile || isCorporation(profile.entityType)) return all
  return all.filter((k) => !CORPORATE_ONLY_KINDS.includes(k))
}
