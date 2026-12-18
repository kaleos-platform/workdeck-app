import { redirect } from 'next/navigation'
import { INQUIRY_HOME_PATH, INQUIRY_INBOX_PATH } from '@/lib/deck-routes'

// 예전 즐겨찾기·Slack 링크(/d/inquiry?status=…)는 문의함으로, 쿼리 없는 진입은 현황으로 보낸다.
export default async function InquiryIndexPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const sp = await searchParams
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(sp)) {
    for (const item of Array.isArray(v) ? v : v === undefined ? [] : [v]) q.append(k, item)
  }
  const qs = q.toString()
  redirect(qs ? `${INQUIRY_INBOX_PATH}?${qs}` : INQUIRY_HOME_PATH)
}
