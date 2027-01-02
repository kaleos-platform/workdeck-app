import type { Prisma } from '@/generated/prisma/client'
import type { CompanyDocumentAccessAction } from '@/generated/prisma/enums'

/** 민감 서류 URL 발급·내보내기 기록. db 는 prisma 또는 트랜잭션. */
export function logAccess(
  db: Prisma.TransactionClient,
  data: {
    spaceId: string
    userId: string
    documentId?: string
    exportId?: string
    action: CompanyDocumentAccessAction
  }
) {
  return db.companyDocumentAccessLog.create({ data })
}
