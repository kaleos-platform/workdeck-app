'use client'

/* eslint-disable @next/next/no-img-element -- 업로드된 공개 URL 로고 미리보기 */
import { useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { Switch } from '@/components/ui/switch'
import { Label } from '@/components/ui/label'
import { SETTINGS_COMPANY_PATH } from '@/lib/deck-routes'

export type CompanyProfileValues = {
  companyName: string
  homepageUrl: string | null
  blogUrl: string | null
  instagramUrl: string | null
  youtubeUrl: string | null
  logoUrl: string | null
  showIntro: boolean
}

// 모집 관리 기업 정보 — 회사명·소개·링크는 설정 → 회사·브랜드에서 관리하고, 여기서는 요약과 공고 전용 스위치만 둔다.
export function CompanyProfileForm({
  initialProfile,
  defaultCompanyName,
  postingUuid,
}: {
  initialProfile: CompanyProfileValues | null
  defaultCompanyName: string
  postingUuid: string | null
}) {
  const [showIntro, setShowIntro] = useState(initialProfile?.showIntro ?? true)
  const [saving, setSaving] = useState(false)

  const linked = [
    initialProfile?.homepageUrl && '홈페이지',
    initialProfile?.blogUrl && '블로그',
    initialProfile?.instagramUrl && '인스타그램',
    initialProfile?.youtubeUrl && '유튜브',
  ].filter(Boolean)

  async function onToggle(next: boolean) {
    setSaving(true)
    try {
      const res = await fetch('/api/hiring-posts/company-profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ showIntro: next }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => null)
        toast.error(
          res.status === 402
            ? '구독이 만료되어 저장할 수 없습니다. 구독을 갱신한 뒤 다시 저장해 주세요.'
            : (data?.message ?? '저장하지 못했습니다. 잠시 후 다시 시도해 주세요.')
        )
        return
      }
      setShowIntro(next)
      toast.success('공고 표시 설정을 저장했습니다')
    } catch {
      toast.error('네트워크 오류로 저장하지 못했습니다')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="max-w-2xl space-y-6">
      <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2.5 text-sm text-blue-900 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-100">
        회사명·소개·홈페이지·SNS는 <b>설정 → 회사·브랜드</b>에서 관리합니다.{' '}
        <Link href={SETTINGS_COMPANY_PATH} className="underline">
          회사 정보 열기 →
        </Link>
      </div>

      <div className="flex max-w-lg items-center gap-3 rounded-xl border p-4">
        <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-md border border-dashed text-[11px] text-muted-foreground">
          {initialProfile?.logoUrl ? (
            <img src={initialProfile.logoUrl} alt="" className="size-full object-contain" />
          ) : (
            '로고'
          )}
        </div>
        <div className="min-w-0">
          <p className="truncate font-semibold">
            {initialProfile?.companyName ?? defaultCompanyName}
          </p>
          <p className="text-xs text-muted-foreground">
            {linked.length > 0 ? `${linked.join(' · ')} 연결됨` : '연결된 링크 없음'}
          </p>
        </div>
        {postingUuid && initialProfile && (
          <Link
            href={`/p/${postingUuid}`}
            target="_blank"
            rel="noopener noreferrer"
            className="ml-auto shrink-0 text-sm text-primary hover:underline"
          >
            공고에서 보기
          </Link>
        )}
      </div>

      <section className="space-y-2 border-t pt-4">
        <h2 className="text-sm font-semibold">공고 표시</h2>
        <div className="flex items-center gap-3">
          <Switch
            id="showIntro"
            checked={showIntro}
            disabled={saving}
            onCheckedChange={(v) => void onToggle(v)}
          />
          <Label htmlFor="showIntro">공고에 기업 소개 표시</Label>
        </div>
        <p className="text-xs text-muted-foreground">
          끄면 소개와 링크는 숨기고, 기업명과 근무 장소는 계속 표시됩니다.
        </p>
      </section>
    </div>
  )
}
