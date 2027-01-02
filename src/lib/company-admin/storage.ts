/** 서류함 Storage 어댑터 — 비공개 버킷 `company-files`. 경로·파일명은 로그에 남기지 않는다. */
import { getSupabaseAdminClient } from '@/lib/supabase/admin'
import { COMPANY_FILE_MAX_BYTES, COMPANY_FILES_BUCKET, SIGNED_URL_TTL_SEC } from './policy'

export * from './policy'

const bucket = () => getSupabaseAdminClient().storage.from(COMPANY_FILES_BUCKET)

/** 버킷이 없거나 공개이거나 용량 제한이 다르면 거부(fail closed). */
export async function assertCompanyBucket(): Promise<void> {
  const { data, error } = await getSupabaseAdminClient().storage.getBucket(COMPANY_FILES_BUCKET)
  if (error || !data || data.public || data.file_size_limit !== COMPANY_FILE_MAX_BYTES)
    throw new Error('서류 버킷 설정을 확인하세요')
}

export async function createDocumentUploadUrl(path: string): Promise<{ token: string }> {
  const { data, error } = await bucket().createSignedUploadUrl(path, { upsert: false })
  if (error || !data) throw new Error('업로드 권한 발급에 실패했습니다')
  return { token: data.token }
}

export async function signedFileUrl(path: string, opts: { download?: string } = {}) {
  // storage-js 는 파일 이름을 encodeURI 로만 감싼다 — 쿼리를 깨는 문자는 바꾼다.
  const download = opts.download?.replace(/[&#?=+]/g, '_')
  const { data, error } = await bucket().createSignedUrl(
    path,
    SIGNED_URL_TTL_SEC,
    download ? { download } : undefined
  )
  if (error || !data) throw new Error('서류 링크 발급에 실패했습니다')
  return data.signedUrl
}

/** 저장된 객체 크기. 객체가 없거나 확인하지 못하면 null. */
export async function statObject(path: string): Promise<{ size: number } | null> {
  const { data, error } = await bucket().info(path)
  if (error || !data) return null
  const size = data.size ?? data.metadata?.size
  return typeof size === 'number' ? { size } : null
}

/** 실패 경로를 돌려준다(throw 안 함). 호출자가 원장에 남겨 재시도한다. */
export async function removeCompanyFiles(paths: string[]): Promise<{ failed: string[] }> {
  const failed: string[] = []
  for (let i = 0; i < paths.length; i += 1000) {
    const chunk = paths.slice(i, i + 1000)
    try {
      const { error } = await bucket().remove(chunk)
      if (error) failed.push(...chunk)
    } catch {
      failed.push(...chunk)
    }
  }
  return { failed }
}
