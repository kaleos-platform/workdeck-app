import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { WITHDRAWAL_GRACE_DAYS } from '@/lib/account/withdrawal-reasons'
import { buildMarketingUrl } from '@/lib/domain'
import { CONTACT_EMAIL } from '@/lib/marketing/company'

export const metadata: Metadata = {
  title: '탈퇴 신청이 접수됐습니다 — Workdeck',
  robots: { index: false, follow: false },
}

// until 은 ISO 날짜 문자열만 받는다 — 형식이 이상하면 일반 문구로 대체한다.
function parseUntil(value: string | string[] | undefined) {
  if (typeof value !== 'string' || value.length > 40) return null
  const d = new Date(value)
  // 신청 직후 이동만 정상 — 오늘 기준 유예 기간 범위 밖이면 임의로 만든 링크로 보고 일반 문구를 쓴다.
  const diff = d.getTime() - Date.now()
  if (Number.isNaN(diff) || diff < 0 || diff > (WITHDRAWAL_GRACE_DAYS + 1) * 86_400_000) return null
  return d
}

export default async function WithdrawnPage({
  searchParams,
}: {
  searchParams: Promise<{ until?: string | string[] }>
}) {
  const until = parseUntil((await searchParams).until)
  const dateText = until
    ? new Intl.DateTimeFormat('ko-KR', { dateStyle: 'long', timeZone: 'Asia/Seoul' }).format(until)
    : null

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center gap-6 px-6 py-12 text-center">
      <h1 className="text-2xl font-bold tracking-tight">탈퇴 신청이 접수됐습니다</h1>
      <p className="text-sm text-muted-foreground">
        이 계정으로는 더 이상 로그인할 수 없습니다.
        <br />
        {dateText
          ? `${dateText} 이후 계정과 데이터를 순차적으로 삭제합니다.`
          : `신청일로부터 ${WITHDRAWAL_GRACE_DAYS}일 뒤 계정과 데이터를 순차적으로 삭제합니다.`}
      </p>
      <div className="rounded-md border-l-2 bg-muted/50 p-3 text-left text-sm text-muted-foreground">
        그 전에 되돌리고 싶으면 {CONTACT_EMAIL} 로 가입한 이메일 주소에서 메일을 보내 주세요. 같은
        내용을 가입한 이메일로도 보냈습니다.
      </div>
      <Button variant="outline" className="h-11 w-full sm:h-9 sm:w-auto" asChild>
        <Link href={buildMarketingUrl('/')}>워크덱 홈으로</Link>
      </Button>
    </main>
  )
}
