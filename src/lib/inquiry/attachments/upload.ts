/** 문의 사진 업로드 본체 — 검증 → 허가 소비 → 용량 예약 → 순차 업로드 → 확정. 경로·파일명은 로그에 남기지 않는다. */
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { prisma } from '@/lib/prisma'
import { extFromMime, sniffImage } from '@/lib/hiring/storage'
import { consumeAttachGrant } from './grant'
import { drainLedger } from './ledger'
import {
  INQUIRY_ATTACH_MAX_BYTES,
  INQUIRY_ATTACH_MAX_FILES,
  inquiryStorageCapBytes,
  inquiryStorageUsedBytes,
} from './policy'
import { assertInquiryBucket, uploadInquiryFile } from './storage'

const RESERVE_MS = 15 * 60 * 1000
const SHARP_FORMAT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/gif': 'gif',
  'image/webp': 'webp',
}

export type UploadResult =
  | { ok: true; count: number }
  | { ok: false; status: 400 | 403 | 410 | 413 | 503 }

type Validated = { bytes: Buffer; mime: string }

/** 매직 바이트 + 끝까지 디코딩 + sharp 형식 일치. 원본은 그대로 쓴다. */
async function validate(file: File): Promise<Validated | null> {
  if (file.size > INQUIRY_ATTACH_MAX_BYTES) return null
  const bytes = Buffer.from(await file.arrayBuffer())
  if (bytes.length === 0 || bytes.length > INQUIRY_ATTACH_MAX_BYTES) return null
  const mime = sniffImage(bytes)
  if (!mime) return null
  try {
    const img = sharp(bytes, { limitInputPixels: 25_000_000, animated: true, failOn: 'error' })
    const { format } = await img.metadata()
    if (format !== SHARP_FORMAT[mime]) return null
    // stats()는 전체를 디코딩하지만 출력 버퍼를 쌓지 않는다
    await sharp(bytes, { limitInputPixels: 25_000_000, animated: true, failOn: 'error' }).stats()
  } catch {
    return null
  }
  return { bytes, mime }
}

/** 예약 원장을 즉시 처리 대상으로 돌려 파일을 지운다. 실패해도 cron 이 이어받는다. */
async function releaseReservation(id: string): Promise<void> {
  try {
    await prisma.inquiryFileDeletion.update({ where: { id }, data: { claimableAt: new Date() } })
    await drainLedger([id], new Date())
  } catch {
    console.error('[inquiry-attach] reservation cleanup deferred')
  }
}

export async function uploadInquiryAttachments(args: {
  formUuid: string
  token: string
  files: File[]
  now: Date
}): Promise<UploadResult> {
  const { files, now } = args
  if (files.length < 1 || files.length > INQUIRY_ATTACH_MAX_FILES) return { ok: false, status: 400 }
  const valid: Validated[] = []
  for (const f of files) {
    const v = await validate(f)
    if (!v) return { ok: false, status: 400 }
    valid.push(v)
  }

  try {
    await assertInquiryBucket()
  } catch {
    console.error('[inquiry-attach] bucket check failed')
    return { ok: false, status: 503 }
  }

  const grant = await consumeAttachGrant(prisma, args.formUuid, args.token, now)
  if (!grant) return { ok: false, status: 403 }
  const { conversationId, spaceId } = grant

  const items = valid.map((v) => ({
    ...v,
    path: `${spaceId}/${conversationId}/${randomUUID()}.${extFromMime(v.mime)}`,
  }))
  const total = items.reduce((n, i) => n + i.bytes.length, 0)

  // 사용량 계산과 예약을 Space 단위로 직렬화한다
  let reservationId: string | null
  try {
    reservationId = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${'inquiry-attach:' + spaceId}))`
      const used = await inquiryStorageUsedBytes(tx, spaceId)
      if (used + total > inquiryStorageCapBytes(spaceId)) return null
      const row = await tx.inquiryFileDeletion.create({
        data: {
          spaceId,
          paths: items.map((i) => i.path),
          bytes: total,
          claimableAt: new Date(now.getTime() + RESERVE_MS),
        },
        select: { id: true },
      })
      return row.id
    })
  } catch {
    console.error('[inquiry-attach] reservation failed')
    return { ok: false, status: 503 }
  }
  if (!reservationId) return { ok: false, status: 413 }

  try {
    for (const i of items) await uploadInquiryFile(i.path, i.bytes, i.mime)
  } catch {
    console.error('[inquiry-attach] storage upload failed')
    await releaseReservation(reservationId)
    return { ok: false, status: 503 }
  }

  try {
    const alive = await prisma.$transaction(async (tx) => {
      // purge 와 같은 잠금 — 확정 직전 expire·삭제된 대화에 행을 만들지 않는다
      const rows = await tx.$queryRaw<{ rawPurgedAt: Date | null }[]>`
        SELECT "rawPurgedAt" FROM "InquiryConversation" WHERE id = ${conversationId} FOR UPDATE`
      if (rows.length === 0 || rows[0].rawPurgedAt) return false
      await tx.inquiryAttachment.createMany({
        data: items.map((i) => ({
          spaceId,
          conversationId,
          path: i.path,
          mimeType: i.mime,
          sizeBytes: i.bytes.length,
        })),
      })
      // 예약이 15분 넘어 cron 에 lease 로 잡혔으면 0 — 롤백해 행 없이 파일만 정리되게 한다
      const del = await tx.inquiryFileDeletion.deleteMany({ where: { id: reservationId! } })
      if (del.count !== 1) throw new Error('reservation lost')
      return true
    })
    if (!alive) {
      await releaseReservation(reservationId)
      return { ok: false, status: 410 }
    }
  } catch {
    console.error('[inquiry-attach] commit failed')
    await releaseReservation(reservationId)
    return { ok: false, status: 503 }
  }
  return { ok: true, count: items.length }
}
