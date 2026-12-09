import { SALES_CONTENT_BUCKET, deleteAsset } from '@/lib/supabase/storage'

/**
 * 교체·삭제로 더는 안 쓰는 로고 객체를 지운다. 우리 버킷의 `{spaceId}/brand-assets/` 경로일 때만 지우고,
 * 실패해도 저장 흐름은 막지 않는다(남은 객체는 감수).
 */
export async function deleteOwnedBrandAsset(spaceId: string, url: string | null | undefined) {
  if (!url) return
  const marker = `/object/public/${SALES_CONTENT_BUCKET}/`
  const at = url.indexOf(marker)
  if (at < 0) return
  let path: string
  try {
    path = decodeURIComponent(url.slice(at + marker.length).split('?')[0])
  } catch {
    return
  }
  if (!path.startsWith(`${spaceId}/brand-assets/`) || path.includes('..')) return
  await deleteAsset(path).catch((err) => console.error('[brand-assets] 이전 로고 삭제 실패', err))
}
