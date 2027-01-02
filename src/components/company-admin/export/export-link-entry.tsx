'use client'

import { usePathname, useSearchParams } from 'next/navigation'
import { EXPORT_PARAM } from '@/lib/company-admin/export'
import { ExportDialog } from './export-dialog'

/** 설정 → 업무 구독의 `?export=company-admin`(파기 안내 메일·업무 행 링크)에서 내보내기 창을 연다. */
export function ExportLinkEntry({ spaceId, allowed }: { spaceId: string; allowed: boolean }) {
  const params = useSearchParams()
  const pathname = usePathname()
  if (params.get('export') !== EXPORT_PARAM) return null
  if (!allowed) {
    return (
      <p role="status" className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
        서류 내보내기는 OWNER·ADMIN만 할 수 있습니다.
      </p>
    )
  }
  return (
    <ExportDialog
      spaceId={spaceId}
      onClose={() => window.history.replaceState(null, '', pathname)}
    />
  )
}
