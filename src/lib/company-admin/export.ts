/** 서류 내보내기 — 서버(manifest)와 브라우저(zip)가 같이 쓰는 순수 함수. 서버 의존을 두지 않는다. */
import type { CompanyDocumentKind } from '@/generated/prisma/enums'
import { SETTINGS_BILLING_PATH } from '@/lib/deck-routes'
import { COMPANY_DOCUMENT_KIND_LABELS } from './kinds'

export const EXPORT_BUNDLE_MAX_FILES = 500
export const EXPORT_BUNDLE_MAX_BYTES = 200 * 1024 * 1024
export const EXPORT_CONCURRENCY = 4
export const EXPORT_PARAM = 'company-admin'

export const companyExportLinkPath = (spaceId: string) =>
  `${SETTINGS_BILLING_PATH}?space=${encodeURIComponent(spaceId)}&export=${EXPORT_PARAM}`

export type ExportItem = {
  id: string
  kind: CompanyDocumentKind
  title: string
  fileName: string
  sizeBytes: number
  issuedAt: string | null
  expiresAt: string | null
  sensitive: boolean
  version: number
  /** 이전 버전이 아닌 현재 버전 */
  latest: boolean
}

export type ExportManifest = { exportId: string; documents: ExportItem[]; bundles: string[][] }

/** zip 하나당 파일 수·용량 상한으로 순서대로 나눈다. */
export function splitBundles(items: { id: string; sizeBytes: number }[]): string[][] {
  const bundles: string[][] = []
  let bytes = 0
  for (const item of items) {
    const last = bundles.at(-1)
    if (
      !last ||
      last.length >= EXPORT_BUNDLE_MAX_FILES ||
      bytes + item.sizeBytes > EXPORT_BUNDLE_MAX_BYTES
    ) {
      bundles.push([item.id])
      bytes = item.sizeBytes
    } else {
      last.push(item.id)
      bytes += item.sizeBytes
    }
  }
  return bundles
}

const safeName = (name: string) =>
  name.replace(/[/\\:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '_') || 'file'

/** zip 안 경로(문서 id → `분류/파일명`). jszip 은 같은 경로를 덮어쓰므로 번호를 붙인다. */
export function zipPaths(items: ExportItem[]): Map<string, string> {
  const used = new Set<string>()
  return new Map(
    items.map((item) => {
      const folder = safeName(COMPANY_DOCUMENT_KIND_LABELS[item.kind])
      const name = safeName(item.fileName)
      const dot = name.lastIndexOf('.')
      const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, '']
      let path = `${folder}/${name}`
      // 맥·윈도우는 대소문자를 구분하지 않는다.
      for (let n = 2; used.has(path.toLowerCase()); n++) path = `${folder}/${stem} (${n})${ext}`
      used.add(path.toLowerCase())
      return [item.id, path]
    })
  )
}

// 엑셀이 수식으로 실행하지 않게 막고 따옴표로 감싼다.
const csvCell = (value: string | number) => {
  const text = String(value)
  return `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`
}

/** `목록.csv` — 받지 못한 파일은 경로 없이 「받지 못함」으로 남긴다. */
export function exportCsv(
  items: ExportItem[],
  paths: Map<string, string>,
  failed: ReadonlySet<string>
) {
  const rows = [
    ['분류', '이름', '파일', '버전', '발급일', '만료일', '민감', '크기(바이트)', '상태'],
    ...items.map((d) => [
      COMPANY_DOCUMENT_KIND_LABELS[d.kind],
      d.title,
      failed.has(d.id) ? '' : (paths.get(d.id) ?? ''),
      `v${d.version}`,
      d.issuedAt ?? '',
      d.expiresAt ?? '',
      d.sensitive ? '예' : '',
      d.sizeBytes,
      failed.has(d.id) ? '받지 못함' : '포함',
    ]),
  ]
  // BOM — 엑셀이 UTF-8 로 읽게 한다.
  return '\uFEFF' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n')
}
