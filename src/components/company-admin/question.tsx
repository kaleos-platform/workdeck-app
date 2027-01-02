'use client'

import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import type { OnboardingGuide } from '@/lib/company-admin/onboarding-guides'
import {
  QUESTION_LABELS,
  questionOptions,
  type ProfileDraft,
  type QuestionId,
} from '@/lib/company-admin/profile'
import { GuideCard } from './guide-card'

export function QuestionControl({
  id,
  draft,
  onChange,
  disabled,
}: {
  id: QuestionId
  draft: ProfileDraft
  onChange: (id: QuestionId, value: string) => void
  disabled?: boolean
}) {
  const value = String(draft[id] ?? '')
  const options = questionOptions(id, draft)
  if (id === 'fiscalYearEndMonth') {
    return (
      <Select value={value} onValueChange={(v) => onChange(id, v)} disabled={disabled}>
        <SelectTrigger
          aria-label={QUESTION_LABELS[id]}
          className="w-36 data-[size=default]:h-11 md:data-[size=default]:h-9"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    )
  }
  return (
    <div role="group" aria-label={QUESTION_LABELS[id]} className="flex flex-wrap gap-2">
      {options.map((o) => (
        <Button
          key={o.value}
          type="button"
          variant={value === o.value ? 'default' : 'outline'}
          aria-pressed={value === o.value}
          disabled={disabled}
          onClick={() => onChange(id, o.value)}
          className="min-h-11 min-w-11 md:min-h-9"
        >
          {o.label}
        </Button>
      ))}
    </div>
  )
}

export function GuideFold({
  guide,
  defaultOpen,
  className,
}: {
  guide: OnboardingGuide
  defaultOpen?: boolean
  className?: string
}) {
  return (
    <Collapsible defaultOpen={defaultOpen} className={className}>
      <CollapsibleTrigger className="group flex min-h-11 cursor-pointer items-center gap-1 text-sm font-medium md:min-h-8">
        <ChevronRight className="size-4 transition-transform group-data-[state=open]:rotate-90" />
        기준 보기
      </CollapsibleTrigger>
      <CollapsibleContent className="rounded-md border p-3">
        <GuideCard guide={guide} />
      </CollapsibleContent>
    </Collapsible>
  )
}
