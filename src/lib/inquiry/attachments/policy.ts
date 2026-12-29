/** 문의 사진 첨부 정책 — 한도 상수, Space 켜기·용량 상한, 사용량 계산. */
import type { Prisma } from '@/generated/prisma/client'

export const INQUIRY_ATTACH_MAX_FILES = 3
export const INQUIRY_ATTACH_MAX_BYTES = 1_048_576
export const INQUIRY_ATTACH_MAX_REQUEST_BYTES = 4_000_000
export const INQUIRY_ATTACH_GRANT_TTL_MS = 600_000
export const INQUIRY_ATTACH_RETENTION_DAYS = 30

const DEFAULT_CAP_MB = 200
const MIB = 1024 * 1024

type Env = Record<string, string | undefined>

export function inquiryAttachmentsEnabledForSpace(
  spaceId: string,
  env: Env = process.env
): boolean {
  const target = env.WORKDECK_INQUIRY_SPACE_ID
  return !!target && spaceId === target
}

/** INQUIRY_STORAGE_CAP_MB 기본 200. 비정수·음수·비숫자 → 0(첨부 끔, 운영 비상 스위치). */
export function inquiryStorageCapBytes(spaceId: string, env: Env = process.env): number {
  void spaceId
  const raw = env.INQUIRY_STORAGE_CAP_MB
  if (raw === undefined || raw === '') return DEFAULT_CAP_MB * MIB
  if (!/^\d+$/.test(raw.trim())) return 0
  return Number(raw.trim()) * MIB
}

export function attachmentsClientConfig(
  spaceId: string
): { maxFiles: number; maxBytes: number } | null {
  if (!inquiryAttachmentsEnabledForSpace(spaceId) || inquiryStorageCapBytes(spaceId) <= 0)
    return null
  return { maxFiles: INQUIRY_ATTACH_MAX_FILES, maxBytes: INQUIRY_ATTACH_MAX_BYTES }
}

/** 살아 있는 첨부 bytes + 삭제·예약 원장 bytes. */
export async function inquiryStorageUsedBytes(
  db: Pick<Prisma.TransactionClient, 'inquiryAttachment' | 'inquiryFileDeletion'>,
  spaceId: string
): Promise<number> {
  const [a, l] = await Promise.all([
    db.inquiryAttachment.aggregate({
      where: { spaceId, deletedAt: null },
      _sum: { sizeBytes: true },
    }),
    db.inquiryFileDeletion.aggregate({ where: { spaceId }, _sum: { bytes: true } }),
  ])
  return (a._sum.sizeBytes ?? 0) + (l._sum.bytes ?? 0)
}
