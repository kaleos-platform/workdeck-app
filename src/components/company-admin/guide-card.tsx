import { ArrowUpRight } from 'lucide-react'
import type { OnboardingGuide } from '@/lib/company-admin/onboarding-guides'

// 안내 본문만 — 표면(Card·접기)은 쓰는 쪽이 정한다(카드 중첩 금지).
export function GuideCard({ guide }: { guide: OnboardingGuide }) {
  return (
    <div className="space-y-2 text-sm">
      <p>
        <b>정의</b> {guide.definition}
      </p>
      <p className="font-semibold">판단 기준</p>
      <ul className="list-disc space-y-1 pl-5">
        {guide.criteria.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <p>
        <b>확인하는 곳</b> {guide.whereToCheck}
      </p>
      <div className="flex flex-col items-start md:gap-1">
        {guide.sources.map((s) => (
          <a
            key={s.url}
            href={s.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center gap-1 underline underline-offset-4 md:min-h-0"
          >
            {s.label}
            <ArrowUpRight className="size-3.5" aria-hidden />
          </a>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        참고용 안내입니다. 확인 {guide.sources[0].checkedAt}
      </p>
    </div>
  )
}
