import { createClient } from '@supabase/supabase-js'
import { HIRING_ASSETS_BUCKET, HIRING_FILES_BUCKET } from './storage'

const STORAGE_TIMEOUT_MS = 3_000
const LIST_PAGE = 1000

export function cleanupFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const timeout = AbortSignal.timeout(STORAGE_TIMEOUT_MS)
  const originalSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
  const signal = originalSignal ? AbortSignal.any([originalSignal, timeout]) : timeout
  return fetch(input, { ...init, signal })
}

// 삭제·목록을 허용하는 버킷 — 원장 행의 bucket 값이 이 밖이면 실패로 본다.
const CLEANUP_BUCKETS: readonly string[] = [HIRING_FILES_BUCKET, HIRING_ASSETS_BUCKET]

function cleanupClient(bucket: string) {
  if (!CLEANUP_BUCKETS.includes(bucket)) throw Error('cleanup bucket not allowed')
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SUPABASE_SERVICE_KEY
  if (!url || !key) throw Error('cleanup storage unavailable')
  return createClient(url, key, {
    auth: { persistSession: false },
    global: { fetch: cleanupFetch },
  })
}

export async function removeCleanupFiles(bucket: string, paths: string[]): Promise<void> {
  if (!CLEANUP_BUCKETS.includes(bucket)) throw Error('cleanup bucket not allowed')
  if (!paths.length) return
  const { error } = await cleanupClient(bucket).storage.from(bucket).remove(paths)
  if (error) throw Error('cleanup storage unavailable')
}

/** 접두사 아래 모든 파일 경로(하위 폴더 재귀·페이지 순회). 폴더 항목은 id 가 null 이다. */
export async function listCleanupFiles(bucket: string, prefix: string): Promise<string[]> {
  const bucketApi = cleanupClient(bucket).storage.from(bucket)
  const files: string[] = []
  const walk = async (dir: string) => {
    for (let offset = 0; ; offset += LIST_PAGE) {
      const { data, error } = await bucketApi.list(dir, {
        limit: LIST_PAGE,
        offset,
        sortBy: { column: 'name', order: 'asc' },
      })
      if (error) throw Error('cleanup storage unavailable')
      for (const entry of data) {
        const path = `${dir}/${entry.name}`
        if (entry.id === null) await walk(path)
        else files.push(path)
      }
      if (data.length < LIST_PAGE) return
    }
  }
  await walk(prefix)
  return files
}
