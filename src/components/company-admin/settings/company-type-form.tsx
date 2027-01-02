'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Loader2 } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { guideFor } from '@/lib/company-admin/onboarding-guides'
import {
  applyAnswer,
  isAnswered,
  normalizeProfile,
  QUESTION_LABELS,
  QUESTION_STEPS,
  visibleQuestions,
  type ProfileDraft,
  type QuestionId,
} from '@/lib/company-admin/profile'
import { COMPANY_ADMIN_ONBOARDING_PATH, SETTINGS_COMPANY_PATH } from '@/lib/deck-routes'
import { GuideFold, QuestionControl } from '../question'

const GROUP_TITLES = ['사업자', '사람과 지급', '규모']

type Props = {
  initialProfile: ProfileDraft | null
  company: { name: string; businessNumber: string | null } | null
  canEdit: boolean
}

export function CompanyTypeForm({ initialProfile, company, canEdit }: Props) {
  const [draft, setDraft] = useState<ProfileDraft>(initialProfile ?? {})
  const [saving, setSaving] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null)
  const visible = visibleQuestions(draft)

  function answer(id: QuestionId, value: string) {
    setResult(null)
    setDraft((d) => applyAnswer(d, id, value))
  }

  async function save() {
    const normalized = normalizeProfile(draft)
    if ('error' in normalized) return setResult({ ok: false, message: normalized.error })
    setSaving(true)
    setResult(null)
    try {
      const res = await fetch('/api/company-admin/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(normalized.data),
      })
      const body = (await res.json().catch(() => null)) as { message?: string } | null
      setResult(
        res.ok
          ? { ok: true, message: '저장했습니다' }
          : { ok: false, message: body?.message ?? '저장하지 못했습니다' }
      )
    } catch {
      setResult({ ok: false, message: '저장하지 못했습니다' })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="max-w-3xl space-y-4">
      <div className="space-y-1">
        <h1 className="text-2xl font-bold tracking-tight">설정</h1>
        <h2 className="text-lg font-semibold">회사 유형</h2>
      </div>
      <p className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
        {company
          ? `${company.name} · ${company.businessNumber || '사업자번호 없음'}`
          : '상호·사업자번호가 아직 없습니다'}
        {' — '}
        <Link href={SETTINGS_COMPANY_PATH} className="underline underline-offset-4">
          회사·브랜드 설정
        </Link>
        에서 바꿉니다
      </p>
      {!canEdit && (
        <p className="text-sm text-muted-foreground">관리자(OWNER·ADMIN)만 바꿀 수 있습니다.</p>
      )}

      {!initialProfile ? (
        <Card>
          <CardContent className="space-y-3 text-sm">
            <p>아직 회사 유형을 정하지 않았습니다.</p>
            {canEdit && (
              <Button asChild className="min-h-11 md:min-h-9">
                <Link href={COMPANY_ADMIN_ONBOARDING_PATH}>회사 유형 정하기</Link>
              </Button>
            )}
          </CardContent>
        </Card>
      ) : (
        <>
          {QUESTION_STEPS.map((step, i) => (
            <Card key={step.title}>
              <CardHeader>
                <CardTitle className="text-base font-semibold">{GROUP_TITLES[i]}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                {step.ids
                  .filter((id) => visible.includes(id))
                  .map((id) => (
                    <div key={id} className="space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold">{QUESTION_LABELS[id]}</h3>
                        {draft[id] === 'UNKNOWN' && (
                          <Badge
                            variant="outline"
                            className="border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-400"
                          >
                            확인 필요
                          </Badge>
                        )}
                      </div>
                      <QuestionControl
                        id={id}
                        draft={draft}
                        onChange={answer}
                        disabled={!canEdit}
                      />
                      <GuideFold guide={guideFor(id, draft.entityType)} />
                    </div>
                  ))}
              </CardContent>
            </Card>
          ))}
          <p className="rounded-md border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
            바꾸면 서류함의 분류 선택지와 추천 서류가 바뀝니다. 이미 올린 서류는 그대로입니다.
          </p>
          {result && !result.ok && (
            <Alert variant="destructive">
              <AlertDescription>{result.message}</AlertDescription>
            </Alert>
          )}
          <div className="flex items-center justify-end gap-3">
            <span role="status" className="text-sm text-muted-foreground">
              {result?.ok ? result.message : ''}
            </span>
            <Button
              className="min-h-11 md:min-h-9"
              disabled={!canEdit || saving || !isAnswered(draft)}
              onClick={save}
            >
              {saving && <Loader2 className="animate-spin" />}
              저장
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
