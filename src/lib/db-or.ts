import { prisma } from '@/lib/prisma'
import type { Prisma } from '@/generated/prisma/client'

/**
 * 트랜잭션이 있으면 그것을, 없으면 전역 클라이언트를 돌려준다.
 * `db ?? prisma`·삼항식은 두 타입의 합집합을 만들며 subtype 비교를 해 TS2321(Excessive stack depth)이
 * 난다(검사 순서·캐시에 따라 위치가 바뀜). 합집합을 만들지 않도록 return 을 나눈다(각각 대입 검사만 한다).
 */
export function dbOr(db?: Prisma.TransactionClient | null): Prisma.TransactionClient {
  if (db) return db
  return prisma
}
