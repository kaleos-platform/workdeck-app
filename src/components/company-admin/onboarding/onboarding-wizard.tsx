'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2 } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { COMPANY_DOCUMENT_KIND_LABELS } from '@/lib/company-admin/kinds'
import { guideFor } from '@/lib/company-admin/onboarding-guides'
import {
  answerLabel,
  applyAnswer,
  isAnswered,
  normalizeProfile,
  QUESTION_LABELS,
  QUESTION_STEPS,
  visibleQuestions,
  type ProfileDraft,
  type QuestionId,
} from '@/lib/company-admin/profile'
import { recommendedKinds } from '@/lib/company-admin/recommendations'
import { COMPANY_ADMIN_DOCUMENTS_PATH } from '@/lib/deck-routes'
import { GuideCard } from '../guide-card'
import { GuideFold, QuestionControl } from '../question'
import { WizardStepper } from './wizard-stepper'

// 중간 답은 저장하지 않는다 — 마지막 단계에서 PUT 한 번.
export function OnboardingWizard() {
  const router = useRouter()
  const [step, setStep] = useState(0)
  const [draft, setDraft] = useState<ProfileDraft>({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const root = useRef<HTMLDivElement>(null)

  // 스크롤은 바깥 main 이 갖고 있어 단계를 바꿔도 그대로다 — 첫 질문부터 보이게 올린다.
  useEffect(() => {
    root.current?.scrollIntoView({ block: 'start' })
  }, [step])

  const visible = visibleQuestions(draft)
  const ids = QUESTION_STEPS[step].ids.filter((id) => visible.includes(id))
  const incomplete = QUESTION_STEPS.findIndex((s) => !isAnswered(draft, s.ids))
  const reachable = incomplete === -1 ? QUESTION_STEPS.length - 1 : incomplete
  const last = step === QUESTION_STEPS.length - 1
  const answer = (id: QuestionId, value: string) => setDraft((d) => applyAnswer(d, id, value))

  async function save() {
    const normalized = normalizeProfile(draft)
    if ('error' in normalized) return setError(normalized.error)
    setSaving(true)
    setError(null)
    try {
      const res = await fetch('/api/company-admin/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(normalized.data),
      })
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { message?: string } | null
        throw new Error(body?.message ?? '저장하지 못했습니다')
      }
      router.push(COMPANY_ADMIN_DOCUMENTS_PATH)
    } catch (e) {
      setError(e instanceof Error ? e.message : '저장하지 못했습니다')
      setSaving(false)
    }
  }

  return (
    <div ref={root} className="mx-auto max-w-5xl space-y-4">
      <h1 className="sr-only">회사 관리 시작하기</h1>
      <WizardStepper current={step} reachable={reachable} onSelect={setStep} />

      <div className="divide-y border-y">
        {ids.map((id, i) => {
          const guide = guideFor(id, draft.entityType)
          return (
            <section key={id} className="grid gap-2 py-4 md:grid-cols-2 md:gap-4">
              <div className="space-y-2">
                <h2 className="text-sm font-semibold">{QUESTION_LABELS[id]}</h2>
                <QuestionControl id={id} draft={draft} onChange={answer} />
              </div>
              <Card className="hidden py-4 md:block">
                <CardContent className="px-4">
                  <GuideCard guide={guide} />
                </CardContent>
              </Card>
              <GuideFold guide={guide} defaultOpen={i === 0} className="md:hidden" />
            </section>
          )
        })}
      </div>

      {last && (
        <>
          <Card>
            <CardHeader>
              <CardTitle className="text-sm font-medium">답한 내용</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="divide-y text-sm">
                {visible.map((id) => (
                  <div key={id} className="flex justify-between gap-3 py-1.5">
                    <dt>{QUESTION_LABELS[id]}</dt>
                    <dd className="shrink-0 font-medium">{answerLabel(id, draft)}</dd>
                  </div>
                ))}
              </dl>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="text-sm font-medium">올려 두면 좋은 서류</CardTitle>
              <CardDescription>
                답에 맞춰 골랐습니다. 서류함에서 올린 것과 빠진 것을 볼 수 있습니다.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="divide-y text-sm">
                {recommendedKinds(draft).map(({ kind, optional }) => (
                  <li key={kind} className="py-1.5">
                    {kind === 'SEAL_CERTIFICATE'
                      ? '법인 인감증명'
                      : COMPANY_DOCUMENT_KIND_LABELS[kind]}
                    {optional && <span className="ml-1 text-xs text-muted-foreground">선택</span>}
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </>
      )}

      <p className="rounded-md border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
        「모름」을 골라도 됩니다. 설정에서 언제든 고칠 수 있습니다.
      </p>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="flex justify-between">
        <Button
          variant="outline"
          className="min-h-11 md:min-h-9"
          disabled={step === 0 || saving}
          onClick={() => setStep(step - 1)}
        >
          이전
        </Button>
        {last ? (
          <Button
            className="min-h-11 md:min-h-9"
            disabled={saving || !isAnswered(draft)}
            onClick={save}
          >
            {saving && <Loader2 className="animate-spin" />}
            저장하고 서류함으로
          </Button>
        ) : (
          <Button
            className="min-h-11 md:min-h-9"
            disabled={!isAnswered(draft, QUESTION_STEPS[step].ids)}
            onClick={() => setStep(step + 1)}
          >
            다음
          </Button>
        )}
      </div>
    </div>
  )
}
