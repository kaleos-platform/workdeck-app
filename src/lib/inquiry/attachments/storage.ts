/** 문의 첨부 Storage 어댑터 — 비공개 버킷 `inquiry-files`. 경로·파일명은 로그에 남기지 않는다. */
import { getSupabaseAdminClient } from '@/lib/supabase/admin'
import { INQUIRY_ATTACH_MAX_BYTES } from './policy'

export const INQUIRY_FILES_BUCKET = 'inquiry-files'

/** 버킷이 없거나 공개이거나 용량 제한이 1 MiB가 아니면 거부(fail closed). */
export async function assertInquiryBucket(): Promise<void> {
  const { data, error } = await getSupabaseAdminClient().storage.getBucket(INQUIRY_FILES_BUCKET)
  if (error || !data || data.public || data.file_size_limit !== INQUIRY_ATTACH_MAX_BYTES)
    throw new Error('문의 첨부 버킷 설정을 확인하세요')
}

export async function uploadInquiryFile(
  path: string,
  bytes: Uint8Array,
  mime: string
): Promise<void> {
  const { error } = await getSupabaseAdminClient()
    .storage.from(INQUIRY_FILES_BUCKET)
    .upload(path, bytes, { contentType: mime, upsert: false })
  if (error) throw new Error('문의 첨부 업로드 실패')
}

/** 실패 경로를 돌려준다(throw 안 함). 호출자가 원장에 남겨 재시도한다. */
export async function removeInquiryFiles(paths: string[]): Promise<{ failed: string[] }> {
  if (paths.length === 0) return { failed: [] }
  const failed: string[] = []
  for (let i = 0; i < paths.length; i += 1000) {
    const chunk = paths.slice(i, i + 1000)
    try {
      const { error } = await getSupabaseAdminClient()
        .storage.from(INQUIRY_FILES_BUCKET)
        .remove(chunk)
      if (error) failed.push(...chunk)
    } catch {
      failed.push(...chunk)
    }
  }
  return { failed }
}

export async function signInquiryFile(path: string, ttlSec = 600): Promise<string | null> {
  try {
    const { data, error } = await getSupabaseAdminClient()
      .storage.from(INQUIRY_FILES_BUCKET)
      .createSignedUrl(path, ttlSec)
    return error || !data ? null : data.signedUrl
  } catch {
    return null
  }
}
