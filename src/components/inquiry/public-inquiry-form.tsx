'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Controller, useForm, type Resolver } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { CheckCircle2, ChevronDown, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { LinkMarkdown } from '@/components/inquiry/link-markdown'
import { buildConsentText, buildInquiryClientSchema } from '@/lib/inquiry/form-client'
import { cn } from '@/lib/utils'
import type { InquiryFormFields } from '@/lib/validations/inquiry'

type FormValues = {
  name: string
  email: string
  phone?: string
  company?: string
  answers: Record<string, string | number | boolean | undefined>
  body: string
  consent: boolean
}

type Props = {
  formUuid: string
  fields: InquiryFormFields
  retentionMonths: number
  token: string
  embed: boolean
  /** 편집 화면 미리보기 — 실제로 접수하지 않는다 */
  preview: boolean
  source?: string
  /** 단독 페이지 머리: 브랜드·폼 이름 */
  header?: { brandName: string | null; logoUrl: string | null; formName: string }
}

type FollowupQuestion = { id: string; question: string }
// 서버 AI 타임아웃(5초)보다 조금 길게 — 그 뒤에는 질문 없이 진행한다
const FOLLOWUP_TIMEOUT_MS = 6000

const DEFAULT_COMPLETION = '문의가 접수되었습니다. 확인 후 입력하신 이메일로 답변드리겠습니다.'
const SERVER_FIELDS = ['name', 'email', 'phone', 'company', 'body'] as const

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null
  return (
    <p id={id} role="alert" className="text-sm text-destructive">
      {message}
    </p>
  )
}

export function PublicInquiryForm({
  formUuid,
  fields,
  retentionMonths,
  token,
  embed,
  preview,
  source,
  header,
}: Props) {
  const schema = useMemo(() => buildInquiryClientSchema(fields), [fields])
  const {
    register,
    control,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    resolver: zodResolver(schema) as unknown as Resolver<FormValues>,
    defaultValues: { name: '', email: '', phone: '', company: '', answers: {}, body: '' },
  })
  const [done, setDone] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [consentOpen, setConsentOpen] = useState(false)
  const [website, setWebsite] = useState('')
  // 단계: write(작성) → loading(질문 만드는 중) → followup(보충 질문) → 제출
  const [step, setStep] = useState<'write' | 'loading' | 'followup'>('write')
  const [questions, setQuestions] = useState<FollowupQuestion[]>([])
  const [followupAnswers, setFollowupAnswers] = useState<Record<string, string>>({})
  const [sending, setSending] = useState(false)
  const pendingRef = useRef<FormValues | null>(null)
  const lastBodyRef = useRef<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)

  // 삽입(iframe) 높이를 부모에 알린다 — 부모 스크립트(embed.js)가 이 iframe 의 메시지만 받는다
  useEffect(() => {
    if (!embed || window.parent === window || !rootRef.current) return
    const el = rootRef.current
    const post = () =>
      window.parent.postMessage(
        { type: 'workdeck-inquiry:height', height: Math.ceil(el.getBoundingClientRect().height) },
        '*'
      )
    // 폼 내용 요소(rootRef)의 실제 높이를 잰다 — 뷰포트 높이가 아니다. 크기 변화·창 폭 변화·완료 화면 전환마다 다시 알린다.
    const observer = new ResizeObserver(post)
    observer.observe(el)
    window.addEventListener('resize', post)
    post()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', post)
    }
  }, [embed, done])

  // 보충 질문 요청 — 실패·시간 초과·건너뛰기는 모두 "질문 없음"으로 본다
  async function fetchQuestions(body: string): Promise<FollowupQuestion[]> {
    const ctrl = new AbortController()
    abortRef.current = ctrl
    const timer = setTimeout(() => ctrl.abort(), FOLLOWUP_TIMEOUT_MS)
    try {
      const res = await fetch(`/api/inquiry-public/forms/${formUuid}/followup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body, website, token }),
        signal: ctrl.signal,
      })
      if (!res.ok) return []
      const data = (await res.json()) as { questions?: FollowupQuestion[] }
      return Array.isArray(data.questions) ? data.questions.slice(0, 3) : []
    } catch {
      return []
    } finally {
      clearTimeout(timer)
      abortRef.current = null
    }
  }

  // 단계 1 → 보충 질문이 있으면 단계 2, 없으면 바로 제출
  async function onNext(values: FormValues) {
    setFormError(null)
    if (preview) {
      setFormError('미리보기에서는 문의를 보낼 수 없습니다.')
      return
    }
    pendingRef.current = values
    // 본문이 그대로이고 이미 받은 질문이 있으면 다시 만들지 않는다([이전]으로 돌아온 경우)
    if (lastBodyRef.current === values.body && questions.length > 0) {
      setStep('followup')
      return
    }
    setStep('loading')
    const qs = await fetchQuestions(values.body)
    lastBodyRef.current = values.body
    setQuestions(qs)
    setFollowupAnswers({})
    if (qs.length === 0) {
      await submitInquiry(values, [])
    } else {
      setStep('followup')
    }
  }

  async function submitInquiry(values: FormValues, followup: { id: string; answer: string }[]) {
    setFormError(null)
    setSending(true)
    try {
      await doSubmit(values, followup)
    } finally {
      setSending(false)
    }
  }

  async function doSubmit(values: FormValues, followup: { id: string; answer: string }[]) {
    const answers: Record<string, string | number | boolean> = {}
    for (const [id, v] of Object.entries(values.answers ?? {})) {
      if (v !== undefined && v !== '' && v !== false) answers[id] = v
    }
    try {
      const res = await fetch(`/api/inquiry-public/forms/${formUuid}/submissions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: values.name,
          email: values.email,
          body: values.body,
          ...(fields.phone.enabled && values.phone ? { phone: values.phone } : {}),
          ...(fields.company.enabled && values.company ? { company: values.company } : {}),
          answers,
          ...(followup.length > 0 ? { followup } : {}),
          consent: true,
          ...(source ? { source } : {}),
          website,
          token,
        }),
      })
      if (res.ok) {
        setDone(true)
        return
      }
      const data = (await res.json().catch(() => null)) as {
        message?: string
        issues?: Record<string, string[] | undefined>
      } | null
      // 오류는 작성 단계에서 고칠 수 있게 돌아간다(작성 내용은 그대로)
      setStep('write')
      if (res.status === 429) {
        setFormError('접수가 몰려 지금은 보낼 수 없습니다. 잠시 후 다시 시도해 주세요.')
      } else if (res.status === 400) {
        let shown = false
        for (const key of SERVER_FIELDS) {
          const msg = data?.issues?.[key]?.[0]
          if (msg) {
            setError(key, { message: '입력값을 확인해 주세요' })
            shown = true
          }
        }
        setFormError(
          shown ? '입력값을 확인해 주세요.' : (data?.message ?? '입력값을 확인해 주세요.')
        )
      } else if (res.status === 404) {
        setFormError('이 문의 폼은 더 이상 사용할 수 없습니다.')
      } else {
        setFormError('문의를 보내지 못했습니다. 잠시 후 다시 시도해 주세요.')
      }
    } catch {
      setStep('write')
      setFormError('네트워크 연결을 확인한 뒤 다시 시도해 주세요.')
    }
  }

  const answerErrors = (errors.answers ?? {}) as Record<string, { message?: string } | undefined>

  return (
    <div className={cn(!embed && 'min-h-screen bg-muted/30')}>
      <div
        ref={rootRef}
        className={cn('mx-auto w-full max-w-xl', embed ? 'p-1' : 'px-4 py-8 sm:py-12')}
      >
        {!embed && header && (
          <div className="mb-4 flex items-center gap-3">
            {header.logoUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={header.logoUrl} alt="" className="size-10 rounded object-contain" />
            )}
            <div className="min-w-0">
              {header.brandName && (
                <p className="truncate text-xs text-muted-foreground">{header.brandName}</p>
              )}
              <h1 className="truncate text-lg font-semibold">{header.formName}</h1>
            </div>
          </div>
        )}
        {done ? (
          <div
            role="status"
            className="flex flex-col items-start gap-3 rounded-lg border bg-card p-5 text-sm"
          >
            <CheckCircle2 className="size-6 text-emerald-600 dark:text-emerald-400" aria-hidden />
            <LinkMarkdown
              text={fields.completion?.trim() || DEFAULT_COMPLETION}
              className="space-y-1"
            />
          </div>
        ) : (
          <form
            onSubmit={handleSubmit(onNext)}
            noValidate
            className={cn('space-y-5 text-sm', !embed && 'rounded-lg border bg-card p-5 sm:p-6')}
          >
            {step !== 'write' && (
              <p className="text-xs text-muted-foreground">
                1 작성 → <span className="font-semibold text-foreground">2 추가 확인</span>
              </p>
            )}

            {step === 'loading' && (
              <div role="status" aria-live="polite" className="space-y-3">
                <p className="text-muted-foreground">추가로 확인할 내용이 있는지 보고 있습니다…</p>
                <div className="space-y-2" aria-hidden>
                  <div className="h-4 w-2/3 animate-pulse rounded bg-muted" />
                  <div className="h-9 w-full animate-pulse rounded bg-muted" />
                </div>
                <button
                  type="button"
                  onClick={() => abortRef.current?.abort()}
                  className="text-sm text-muted-foreground underline underline-offset-2"
                >
                  건너뛰고 보내기
                </button>
              </div>
            )}

            {step === 'followup' && (
              <div className="space-y-4">
                <p className="text-muted-foreground">
                  빠르고 정확한 답변을 위해 몇 가지만 더 여쭙니다. 최대 {questions.length}개이며
                  답하지 않아도 보낼 수 있습니다.
                </p>
                {questions.map((q) => (
                  <div key={q.id} className="space-y-1.5">
                    <Label htmlFor={`inq-fu-${q.id}`}>{q.question}</Label>
                    <Input
                      id={`inq-fu-${q.id}`}
                      maxLength={1000}
                      value={followupAnswers[q.id] ?? ''}
                      onChange={(e) =>
                        setFollowupAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))
                      }
                    />
                  </div>
                ))}
              </div>
            )}

            {/* 작성 단계 입력칸 — 다른 단계에서도 값을 잃지 않도록 숨기기만 한다 */}
            <div className={cn('space-y-5', step !== 'write' && 'hidden')}>
              {fields.intro?.trim() && (
                <LinkMarkdown text={fields.intro} className="space-y-1 text-muted-foreground" />
              )}

              <div className="space-y-1.5">
                <Label htmlFor="inq-name">이름 *</Label>
                <Input
                  id="inq-name"
                  autoComplete="name"
                  aria-invalid={!!errors.name}
                  aria-describedby="inq-name-err"
                  {...register('name')}
                />
                <FieldError id="inq-name-err" message={errors.name?.message} />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="inq-email">이메일 *</Label>
                <Input
                  id="inq-email"
                  type="email"
                  autoComplete="email"
                  aria-invalid={!!errors.email}
                  aria-describedby="inq-email-err"
                  {...register('email')}
                />
                <FieldError id="inq-email-err" message={errors.email?.message} />
              </div>

              {fields.phone.enabled && (
                <div className="space-y-1.5">
                  <Label htmlFor="inq-phone">연락처{fields.phone.required && ' *'}</Label>
                  <Input
                    id="inq-phone"
                    type="tel"
                    autoComplete="tel"
                    aria-invalid={!!errors.phone}
                    aria-describedby="inq-phone-err"
                    {...register('phone')}
                  />
                  <FieldError id="inq-phone-err" message={errors.phone?.message} />
                </div>
              )}

              {fields.company.enabled && (
                <div className="space-y-1.5">
                  <Label htmlFor="inq-company">회사·기관명{fields.company.required && ' *'}</Label>
                  <Input
                    id="inq-company"
                    autoComplete="organization"
                    aria-invalid={!!errors.company}
                    aria-describedby="inq-company-err"
                    {...register('company')}
                  />
                  <FieldError id="inq-company-err" message={errors.company?.message} />
                </div>
              )}

              {fields.questions.map((q) => {
                const id = `inq-q-${q.id}`
                const err = answerErrors[q.id]?.message
                return (
                  <div key={q.id} className="space-y-1.5">
                    {q.type === 'checkbox' ? (
                      <Controller
                        control={control}
                        name={`answers.${q.id}`}
                        render={({ field }) => (
                          <div className="flex items-center gap-2">
                            <Checkbox
                              id={id}
                              checked={field.value === true}
                              onCheckedChange={(v) => field.onChange(v === true)}
                              aria-invalid={!!err}
                              aria-describedby={`${id}-err`}
                            />
                            <Label htmlFor={id}>
                              {q.label}
                              {q.required && ' *'}
                            </Label>
                          </div>
                        )}
                      />
                    ) : (
                      <>
                        <Label htmlFor={id}>
                          {q.label}
                          {q.required && ' *'}
                        </Label>
                        {q.type === 'select' ? (
                          <Controller
                            control={control}
                            name={`answers.${q.id}`}
                            render={({ field }) => (
                              <Select
                                value={typeof field.value === 'string' ? field.value : ''}
                                onValueChange={field.onChange}
                              >
                                <SelectTrigger
                                  id={id}
                                  className="w-full"
                                  aria-invalid={!!err}
                                  aria-describedby={`${id}-err`}
                                >
                                  <SelectValue placeholder="선택해 주세요" />
                                </SelectTrigger>
                                <SelectContent>
                                  {q.options.map((o) => (
                                    <SelectItem key={o} value={o}>
                                      {o}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            )}
                          />
                        ) : q.type === 'number' ? (
                          <Controller
                            control={control}
                            name={`answers.${q.id}`}
                            render={({ field }) => (
                              <Input
                                id={id}
                                type="number"
                                inputMode="decimal"
                                value={typeof field.value === 'number' ? field.value : ''}
                                onChange={(e) =>
                                  field.onChange(
                                    e.target.value === '' ? undefined : Number(e.target.value)
                                  )
                                }
                                aria-invalid={!!err}
                                aria-describedby={`${id}-err`}
                              />
                            )}
                          />
                        ) : (
                          <Input
                            id={id}
                            aria-invalid={!!err}
                            aria-describedby={`${id}-err`}
                            {...register(`answers.${q.id}`)}
                          />
                        )}
                      </>
                    )}
                    <FieldError id={`${id}-err`} message={err} />
                  </div>
                )
              })}

              <div className="space-y-1.5">
                <Label htmlFor="inq-body">문의 내용 *</Label>
                <Textarea
                  id="inq-body"
                  rows={6}
                  aria-invalid={!!errors.body}
                  aria-describedby="inq-body-err"
                  {...register('body')}
                />
                <FieldError id="inq-body-err" message={errors.body?.message} />
              </div>

              {/* 함정 입력칸 — 사람은 보지 못하고 채우지 않는다 */}
              <div
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  left: '-10000px',
                  top: 'auto',
                  width: 1,
                  height: 1,
                  overflow: 'hidden',
                }}
              >
                <label>
                  웹사이트
                  <input
                    type="text"
                    name="hp_extra"
                    tabIndex={-1}
                    autoComplete="off"
                    value={website}
                    onChange={(e) => setWebsite(e.target.value)}
                  />
                </label>
              </div>

              <div className="space-y-1.5">
                <Controller
                  control={control}
                  name="consent"
                  render={({ field }) => (
                    <div className="flex items-start gap-2">
                      <Checkbox
                        id="inq-consent"
                        className="mt-0.5"
                        checked={field.value === true}
                        onCheckedChange={(v) => field.onChange(v === true)}
                        aria-invalid={!!errors.consent}
                        aria-describedby="inq-consent-err"
                      />
                      <Label htmlFor="inq-consent" className="leading-snug font-normal">
                        개인정보 수집·이용에 동의합니다 (필수)
                      </Label>
                    </div>
                  )}
                />
                <button
                  type="button"
                  onClick={() => setConsentOpen((v) => !v)}
                  aria-expanded={consentOpen}
                  className="ml-6 flex items-center gap-1 text-xs text-muted-foreground underline underline-offset-2"
                >
                  자세히
                  <ChevronDown
                    className={cn('size-3 transition-transform', consentOpen && 'rotate-180')}
                    aria-hidden
                  />
                </button>
                {consentOpen && (
                  <p className="ml-6 text-xs text-muted-foreground">
                    {buildConsentText(fields, retentionMonths)}
                  </p>
                )}
                <FieldError id="inq-consent-err" message={errors.consent?.message} />
              </div>
            </div>

            {formError && (
              <p
                role="alert"
                className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
              >
                {formError}
              </p>
            )}

            {step === 'write' && (
              <Button type="submit" className="w-full sm:w-auto" disabled={isSubmitting}>
                {isSubmitting && <Loader2 className="animate-spin" aria-hidden />}
                다음
              </Button>
            )}
            {step === 'followup' && (
              <div className="flex flex-col-reverse gap-2 sm:flex-row">
                <Button
                  type="button"
                  variant="outline"
                  className="w-full sm:w-auto"
                  disabled={sending}
                  onClick={() => setStep('write')}
                >
                  이전
                </Button>
                <Button
                  type="button"
                  className="w-full sm:w-auto"
                  disabled={sending}
                  onClick={() =>
                    pendingRef.current &&
                    submitInquiry(
                      pendingRef.current,
                      questions.flatMap((q) => {
                        const answer = (followupAnswers[q.id] ?? '').trim()
                        return answer ? [{ id: q.id, answer }] : []
                      })
                    )
                  }
                >
                  {sending && <Loader2 className="animate-spin" aria-hidden />}
                  보내기
                </Button>
              </div>
            )}
          </form>
        )}
      </div>
    </div>
  )
}
