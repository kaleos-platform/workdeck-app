'use client'

import { Check } from 'lucide-react'
import { QUESTION_STEPS } from '@/lib/company-admin/profile'
import { cn } from '@/lib/utils'

type Props = {
  current: number
  /** 앞 단계를 다 답해야 갈 수 있는 마지막 단계 */
  reachable: number
  onSelect: (step: number) => void
}

export function WizardStepper({ current, reachable, onSelect }: Props) {
  return (
    <nav aria-label="설문 단계" className="flex items-center justify-center gap-1 sm:gap-2">
      {QUESTION_STEPS.map((s, idx) => (
        <div key={s.title} className="flex items-center gap-1 sm:gap-2">
          <button
            type="button"
            onClick={() => onSelect(idx)}
            disabled={idx > reachable}
            aria-current={idx === current ? 'step' : undefined}
            className="flex min-h-11 cursor-pointer items-center gap-1.5 disabled:cursor-default"
          >
            <span
              className={cn(
                'flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-medium',
                idx <= current
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border text-muted-foreground'
              )}
            >
              {idx < current ? <Check className="size-3.5" aria-hidden /> : idx + 1}
            </span>
            <span
              className={cn(
                'text-sm font-medium whitespace-nowrap',
                idx === current ? 'text-foreground' : 'text-muted-foreground'
              )}
            >
              {s.title}
            </span>
          </button>
          {idx < QUESTION_STEPS.length - 1 && (
            <span className="h-px w-3 bg-border sm:w-6" aria-hidden />
          )}
        </div>
      ))}
    </nav>
  )
}
