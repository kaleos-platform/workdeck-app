'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ArrowDown, ArrowLeft, ArrowUp, ChevronDown, Loader2, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { INQUIRY_FORMS_PATH, getInquiryFormPath } from '@/lib/deck-routes'
import {
  DEFAULT_INQUIRY_FIELDS,
  MAX_INQUIRY_QUESTIONS,
  createInquiryFormSchema,
  inquiryFormFieldsSchema,
  inquiryQuestionSchema,
  inquirySourceSchema,
  updateInquiryFormSchema,
  type InquiryChatConfig,
  type InquiryFormFields,
  type InquiryQuestion,
} from '@/lib/validations/inquiry'
import type { PublicInquiryForm as PublicInquiryFormData } from '@/lib/inquiry/public-form'
import { InquiryIdentitySection } from './inquiry-identity-section'
import { PublicInquiryChat } from './public-inquiry-chat'
import { PublicInquiryForm } from './public-inquiry-form'
import {
  CopyButton,
  EmbedSnippetPicker,
  buildEmbedSnippet,
  buildPublicFormUrl,
  type EmbedMode,
} from './inquiry-embed-code'

type Draft = {
  name: string
  brandId: string // '' = 브랜드 없음
  isActive: boolean
  phone: { enabled: boolean; required: boolean }
  company: { enabled: boolean; required: boolean }
  intro: string
  completion: string
  questions: (InquiryQuestion & { optionsText?: string })[]
  chatEnabled: boolean
  greeting: string
  chips: { label: string; categoryKey: string | null }[]
  fallbackContact: string
}

const MAX_CHIPS = 6
// 폼 머리말·대화창 인사말을 한 입력으로 합칠 수 있는 상한(인사말 스키마 상한)
const GREETING_MAX = 300

type View = 'chat' | 'form'

const NO_BRAND = '__none__'
const QUESTION_LABEL_ERROR = '질문 문구를 입력해 주세요.'
const TYPE_LABELS: Record<InquiryQuestion['type'], string> = {
  short: '단답',
  number: '숫자',
  select: '단일 선택',
  checkbox: '체크박스',
}

function toDraft(
  name: string,
  brandId: string | null,
  isActive: boolean,
  fields: InquiryFormFields
): Draft {
  return {
    name,
    brandId: brandId ?? '',
    isActive,
    phone: fields.phone,
    company: fields.company,
    chatEnabled: fields.chat?.enabled ?? false,
    greeting: fields.chat?.greeting ?? '',
    chips: fields.chat?.chips ?? [],
    fallbackContact: fields.chat?.fallbackContact ?? '',
    intro: fields.intro ?? '',
    completion: fields.completion ?? '',
    questions: fields.questions.map((q) => ({
      ...q,
      optionsText: q.type === 'select' ? q.options.join('\n') : undefined,
    })),
  }
}

function toFields(d: Draft): InquiryFormFields {
  return {
    phone: d.phone,
    company: d.company,
    chat: {
      enabled: d.chatEnabled,
      chips: d.chips.filter((c) => c.label.trim()),
      ...(d.greeting.trim() ? { greeting: d.greeting } : {}),
      ...(d.fallbackContact.trim() ? { fallbackContact: d.fallbackContact } : {}),
    } satisfies InquiryChatConfig,
    ...(d.intro.trim() ? { intro: d.intro } : {}),
    ...(d.completion.trim() ? { completion: d.completion } : {}),
    questions: d.questions.map((q) => {
      const { optionsText, ...rest } = q
      return q.type === 'select'
        ? {
            ...rest,
            options: (optionsText ?? '')
              .split('\n')
              .map((o) => o.trim())
              .filter(Boolean),
          }
        : rest
    }) as InquiryQuestion[],
  }
}

function newQuestionId() {
  return `q${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`
}

export function InquiryFormEditor({
  formId,
  canAdmin,
}: {
  formId: string | null
  canAdmin: boolean
}) {
  const router = useRouter()
  const [draft, setDraft] = useState<Draft | null>(
    formId ? null : toDraft('', null, true, DEFAULT_INQUIRY_FIELDS)
  )
  // 저장(또는 불러온) 시점의 draft 직렬화 값 — 현재 draft 와 다르면 저장 안 한 변경이 있다
  const [baseline, setBaseline] = useState<string | null>(() =>
    formId ? null : JSON.stringify(toDraft('', null, true, DEFAULT_INQUIRY_FIELDS))
  )
  const [leaveOpen, setLeaveOpen] = useState(false)
  const [uuid, setUuid] = useState<string | null>(null)
  const [identity, setIdentity] = useState({ enabled: false, required: false })
  const [categories, setCategories] = useState<{ key: string; label: string }[]>([])
  const [brands, setBrands] = useState<{ id: string; name: string; logoUrl: string | null }[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [source, setSource] = useState('')
  const [embedMode, setEmbedMode] = useState<EmbedMode>('launcher')
  const [embedOpen, setEmbedOpen] = useState(false)
  const [origin, setOrigin] = useState('')
  // 미리보기 머리 토글로 방문자 화면과 다른 쪽을 고른 경우만 값이 있다(null = 방문자 화면을 따름)
  const [previewOverride, setPreviewOverride] = useState<View | null>(null)
  // 불러온 인사말·머리말이 서로 다르거나 머리말이 길어 한 입력으로 합칠 수 없으면 두 입력을 그대로 보인다
  const [splitIntro, setSplitIntro] = useState(false)
  // 저장 검증에 걸린 추가 질문 id → 안내 문구. 해당 질문을 고치면 지운다
  const [questionErrors, setQuestionErrors] = useState<Record<string, string>>({})
  const barRef = useRef<HTMLDivElement>(null)
  const [barH, setBarH] = useState(56)
  const ready = draft !== null

  useEffect(() => setOrigin(window.location.origin), [])

  // 상단 고정 줄은 좁은 폭에서 줄바꿈으로 높이가 변하므로 실측해 미리보기 sticky 오프셋에 쓴다
  useEffect(() => {
    const el = barRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setBarH(el.offsetHeight))
    ro.observe(el)
    setBarH(el.offsetHeight)
    return () => ro.disconnect()
  }, [ready])

  const persistedChatEnabled = baseline !== null && (JSON.parse(baseline) as Draft).chatEnabled
  const dirty = draft !== null && baseline !== null && JSON.stringify(draft) !== baseline
  useEffect(() => {
    if (!dirty) return
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  useEffect(() => {
    fetch('/api/d/inquiry/brands')
      .then((r) => (r.ok ? r.json() : { brands: [] }))
      .then((d: { brands: { id: string; name: string; logoUrl: string | null }[] }) =>
        setBrands(d.brands)
      )
      .catch(() => setBrands([]))
  }, [])

  useEffect(() => {
    fetch('/api/d/inquiry/settings')
      .then((r) => (r.ok ? r.json() : { categories: [] }))
      .then((d: { categories: { key: string; label: string; active: boolean }[] }) =>
        setCategories(d.categories.filter((c) => c.active))
      )
      .catch(() => setCategories([]))
  }, [])

  useEffect(() => {
    if (!formId) return
    let alive = true
    fetch(`/api/d/inquiry/forms/${formId}`)
      .then(async (r) => {
        if (!alive) return
        if (!r.ok)
          return setLoadError(
            r.status === 404 ? '폼을 찾을 수 없습니다.' : '폼을 불러오지 못했습니다.'
          )
        const { form } = (await r.json()) as {
          form: {
            uuid: string
            name: string
            brandId: string | null
            isActive: boolean
            fields: unknown
            identityEnabled?: boolean
            identityRequired?: boolean
          }
        }
        const parsed = inquiryFormFieldsSchema.safeParse(form.fields)
        const loaded = toDraft(
          form.name,
          form.brandId,
          form.isActive,
          parsed.success ? parsed.data : { ...DEFAULT_INQUIRY_FIELDS, chat: undefined }
        )
        setUuid(form.uuid)
        setIdentity({ enabled: !!form.identityEnabled, required: !!form.identityRequired })
        setDraft(loaded)
        const g = loaded.greeting.trim()
        const i = loaded.intro.trim()
        setSplitIntro((!!g && !!i && g !== i) || loaded.intro.length > GREETING_MAX)
        setBaseline(JSON.stringify(loaded))
      })
      .catch(() => alive && setLoadError('폼을 불러오지 못했습니다.'))
    return () => {
      alive = false
    }
  }, [formId])

  const back = (
    <Button variant="ghost" size="sm" asChild className="-ml-2 w-fit">
      <Link
        href={INQUIRY_FORMS_PATH}
        aria-disabled={saving}
        className={saving ? 'pointer-events-none opacity-50' : undefined}
        onClick={(e) => {
          if (saving) return e.preventDefault()
          if (dirty) {
            e.preventDefault()
            setLeaveOpen(true)
          }
        }}
      >
        <ArrowLeft aria-hidden /> 폼 관리
      </Link>
    </Button>
  )

  if (!draft) {
    return (
      <div className="space-y-3">
        {back}
        <p className="text-sm text-muted-foreground">{loadError ?? '불러오는 중…'}</p>
      </div>
    )
  }

  const set = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d))
  const setQuestion = (i: number, patch: Record<string, unknown>) => {
    const qid = draft.questions[i]?.id
    if (qid && questionErrors[qid]) {
      setQuestionErrors((prev) => {
        const next = { ...prev }
        delete next[qid]
        return next
      })
    }
    set({
      questions: draft.questions.map((q, j) =>
        j === i ? ({ ...q, ...patch } as Draft['questions'][number]) : q
      ),
    })
  }
  const move = (i: number, dir: -1 | 1) => {
    const qs = [...draft.questions]
    const [item] = qs.splice(i, 1)
    qs.splice(i + dir, 0, item!)
    set({ questions: qs })
  }
  const setChip = (i: number, patch: Partial<Draft['chips'][number]>) =>
    set({ chips: draft.chips.map((c, j) => (j === i ? { ...c, ...patch } : c)) })
  const addQuestion = () =>
    set({
      questions: [
        ...draft.questions,
        { id: newQuestionId(), type: 'short', label: '', required: false },
      ],
    })

  async function save() {
    if (!draft) return
    const payload = {
      name: draft.name,
      brandId: draft.brandId || null,
      fields: toFields(draft),
      ...(formId ? { isActive: draft.isActive } : {}),
    }
    const check = (formId ? updateInquiryFormSchema : createInquiryFormSchema).safeParse(payload)
    if (!check.success) {
      const errors: Record<string, string> = {}
      payload.fields.questions.forEach((q) => {
        if (inquiryQuestionSchema.safeParse(q).success) return
        errors[q.id] = !q.label.trim()
          ? QUESTION_LABEL_ERROR
          : '선택지는 서로 다른 값 2개 이상이어야 합니다.'
      })
      setQuestionErrors(errors)
      const badIndex = payload.fields.questions.findIndex((q) => errors[q.id])
      if (badIndex >= 0) {
        const bad = payload.fields.questions[badIndex]!
        const target = document.getElementById(
          errors[bad.id] === QUESTION_LABEL_ERROR ? `q-${bad.id}-label` : `q-${bad.id}-options`
        )
        target?.focus({ preventScroll: true })
        target?.scrollIntoView({ block: 'center' })
      }
      toast.error(
        badIndex >= 0
          ? `추가 질문 ${badIndex + 1}번을 확인해 주세요. 질문 문구는 비울 수 없고, 선택지는 서로 다른 값 2개 이상이어야 합니다.`
          : '입력값을 확인해 주세요. 폼 이름은 비울 수 없습니다.'
      )
      return
    }
    // 저장 중 추가 편집은 dirty 로 남도록, 요청에 보낸 시점의 draft 를 기준값으로 삼는다
    const sent = JSON.stringify(draft)
    setSaving(true)
    try {
      const res = await fetch(formId ? `/api/d/inquiry/forms/${formId}` : '/api/d/inquiry/forms', {
        method: formId ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(check.data),
      })
      if (!res.ok) {
        const d = (await res.json().catch(() => null)) as { message?: string } | null
        toast.error(
          res.status === 403
            ? '폼은 관리자만 수정할 수 있습니다.'
            : (d?.message ?? '저장하지 못했습니다.')
        )
        return
      }
      const { form } = (await res.json()) as { form: { id: string } }
      toast.success('저장했습니다')
      setBaseline(sent)
      if (!formId) router.replace(getInquiryFormPath(form.id))
    } catch {
      toast.error('저장하지 못했습니다. 네트워크를 확인해 주세요.')
    } finally {
      setSaving(false)
    }
  }

  const validSource = source === '' || inquirySourceSchema.safeParse(source).success
  const readOnly = !canAdmin
  const visitorView: View = draft.chatEnabled ? 'chat' : 'form'
  const view: View = previewOverride ?? visitorView
  const selectedBrand = brands.find((b) => b.id === draft.brandId)
  const previewBrand = selectedBrand
    ? { name: selectedBrand.name, logoUrl: selectedBrand.logoUrl }
    : null

  return (
    <div className="space-y-4">
      <div
        ref={barRef}
        className="sticky top-0 z-10 flex flex-wrap items-center gap-x-3 gap-y-1 border-b bg-background py-2"
      >
        {back}
        <h1 className="min-w-0 flex-1 truncate text-xl font-bold tracking-tight">
          {formId ? '폼 설정' : '새 폼'}
        </h1>
        {dirty && <span className="text-xs text-muted-foreground">저장하지 않은 변경 있음</span>}
        {canAdmin && (
          <Button onClick={save} disabled={saving}>
            {saving && <Loader2 className="animate-spin" aria-hidden />}
            저장
          </Button>
        )}
      </div>
      <AlertDialog open={leaveOpen} onOpenChange={setLeaveOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>이동할까요?</AlertDialogTitle>
            <AlertDialogDescription>
              저장하지 않은 변경이 있습니다. 버리고 이동할까요?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction onClick={() => router.push(INQUIRY_FORMS_PATH)}>
              버리고 이동
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {uuid && (
        <Collapsible
          open={embedOpen}
          onOpenChange={setEmbedOpen}
          className="rounded-md border bg-card p-3"
          aria-label="삽입 코드"
        >
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="mr-auto text-sm font-medium">삽입 코드</h2>
            <CopyButton label="링크 복사" text={buildPublicFormUrl(origin, uuid)} />
            <CopyButton
              label="코드 복사"
              text={buildEmbedSnippet(origin, uuid, validSource ? source : undefined, embedMode)}
            />
            <CollapsibleTrigger asChild>
              <Button type="button" variant="ghost" size="sm" className="group">
                {embedOpen ? '접기' : '펼치기'}
                <ChevronDown
                  className="transition-transform group-data-[state=open]:rotate-180"
                  aria-hidden
                />
              </Button>
            </CollapsibleTrigger>
          </div>
          <CollapsibleContent className="mt-3 space-y-2">
            <EmbedSnippetPicker
              origin={origin}
              uuid={uuid}
              source={validSource ? source : undefined}
              mode={embedMode}
              onModeChange={setEmbedMode}
              showCode
              showCopy={false}
            />
            <code className="block truncate rounded bg-muted px-2 py-1.5 text-xs">
              {buildPublicFormUrl(origin, uuid)}
            </code>
            <div className="flex flex-wrap items-center gap-2">
              <Label htmlFor="embed-source" className="text-xs font-normal text-muted-foreground">
                출처 값(선택) — 어느 페이지에서 접수됐는지 문의에 남습니다. 영문·숫자·_ 32자 이하
              </Label>
              <Input
                id="embed-source"
                value={source}
                onChange={(e) => setSource(e.target.value)}
                className="h-8 w-40"
                aria-invalid={!validSource}
                placeholder="예: homepage"
              />
              {!validSource && (
                <p role="alert" className="w-full text-xs text-destructive">
                  영문·숫자·_ 만 32자까지 쓸 수 있습니다. 올바르지 않은 값은 코드에 넣지 않습니다.
                </p>
              )}
            </div>
          </CollapsibleContent>
        </Collapsible>
      )}

      <div
        className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,440px)]"
        style={{ '--editor-bar-h': `${barH}px` } as React.CSSProperties}
      >
        <div className="min-w-0 space-y-6">
          <fieldset disabled={readOnly || saving} className="min-w-0 space-y-6">
            <div className="space-y-1">
              <h2 className="text-base font-semibold">문의 폼 설정</h2>
              <p className="text-xs text-muted-foreground">
                여기 입력한 내용은 대화창과 폼 모두에 적용됩니다. 방문자에게 보이는 화면만 다릅니다.
              </p>
            </div>
            <section className="space-y-3" aria-label="기본 정보">
              <h2 className="text-sm font-medium">기본 정보</h2>
              <div className="space-y-1.5">
                <Label htmlFor="form-name">폼 이름</Label>
                <Input
                  id="form-name"
                  value={draft.name}
                  maxLength={100}
                  onChange={(e) => set({ name: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="form-brand">브랜드</Label>
                <Select
                  value={draft.brandId || NO_BRAND}
                  onValueChange={(v) => set({ brandId: v === NO_BRAND ? '' : v })}
                >
                  <SelectTrigger id="form-brand" className="w-full sm:w-64">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_BRAND}>브랜드 없음(공통)</SelectItem>
                    {brands.map((b) => (
                      <SelectItem key={b.id} value={b.id}>
                        {b.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {formId && (
                <div className="flex items-center gap-2">
                  <Switch
                    id="form-active"
                    checked={draft.isActive}
                    onCheckedChange={(v) => set({ isActive: v })}
                  />
                  <Label htmlFor="form-active">사용 중 (끄면 공개 주소가 열리지 않습니다)</Label>
                </div>
              )}
            </section>

            <section className="space-y-2" aria-label="방문자 화면">
              <h2 className="text-sm font-medium" id="visitor-screen-label">
                방문자 화면
              </h2>
              <div role="radiogroup" aria-labelledby="visitor-screen-label" className="flex gap-6">
                {(
                  [
                    [true, '대화창'],
                    [false, '폼'],
                  ] as const
                ).map(([value, label]) => (
                  <div key={label} className="flex items-center gap-2">
                    <input
                      type="radio"
                      id={`visitor-${value ? 'chat' : 'form'}`}
                      name="visitor-screen"
                      className="size-4 accent-primary"
                      checked={draft.chatEnabled === value}
                      onChange={() => {
                        set({ chatEnabled: value })
                        setPreviewOverride(null)
                      }}
                    />
                    <Label htmlFor={`visitor-${value ? 'chat' : 'form'}`} className="font-normal">
                      {label}
                    </Label>
                  </div>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                {draft.chatEnabled
                  ? '대화로 먼저 안내합니다. 공개 FAQ로 답하고, 해결 안 되면 접수로 이어집니다.'
                  : '입력 폼을 바로 보여 줍니다. 공개 FAQ가 있으면 「다음」에서 먼저 답을 확인합니다.'}
              </p>
            </section>

            <section className="space-y-3" aria-label="첫 안내 문구">
              <h2 className="text-sm font-medium">첫 안내 문구</h2>
              {splitIntro ? (
                <>
                  <p role="note" className="text-xs text-muted-foreground">
                    두 화면 문구가 다릅니다. 지금은 각각 따로 고칠 수 있고, 저장해도 그대로
                    유지됩니다.
                  </p>
                  <div className="space-y-1.5">
                    <Label htmlFor="chat-greeting">대화창 인사말</Label>
                    <Textarea
                      id="chat-greeting"
                      rows={2}
                      maxLength={GREETING_MAX}
                      value={draft.greeting}
                      onChange={(e) => set({ greeting: e.target.value })}
                      placeholder="비워 두면 「안녕하세요, 브랜드명입니다. 궁금한 점을 편하게 물어보세요.」가 표시됩니다."
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="form-intro">폼 머리말</Label>
                    <Textarea
                      id="form-intro"
                      rows={3}
                      maxLength={1000}
                      value={draft.intro}
                      onChange={(e) => set({ intro: e.target.value })}
                    />
                  </div>
                </>
              ) : (
                <div className="space-y-1.5">
                  <Label htmlFor="first-intro">첫 안내 문구</Label>
                  <Textarea
                    id="first-intro"
                    rows={2}
                    maxLength={GREETING_MAX}
                    // 고치기 전에는 저장 값을 바꾸지 않는다 — 고칠 때만 대화창·폼 양쪽에 같은 값을 쓴다
                    value={draft.greeting.trim() ? draft.greeting : draft.intro}
                    onChange={(e) => set({ greeting: e.target.value, intro: e.target.value })}
                    placeholder="비워 두면 대화창은 「안녕하세요, 브랜드명입니다. 궁금한 점을 편하게 물어보세요.」가 표시됩니다."
                  />
                </div>
              )}
            </section>

            <section className="space-y-2" aria-label="문의 유형">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-medium">
                  문의 유형{' '}
                  <span className="text-xs font-normal text-muted-foreground tabular-nums">
                    {draft.chips.length}/{MAX_CHIPS}
                  </span>
                </h2>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={draft.chips.length >= MAX_CHIPS}
                  onClick={() => set({ chips: [...draft.chips, { label: '', categoryKey: null }] })}
                >
                  <Plus aria-hidden /> 유형 추가
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                대화창에서는 추천 질문 칩, 폼에서는 「문의 유형」 선택으로 보입니다.
              </p>
              {draft.chips.map((c, i) => (
                <div key={i} className="flex flex-wrap items-center gap-2">
                  <Input
                    value={c.label}
                    maxLength={20}
                    onChange={(e) => setChip(i, { label: e.target.value })}
                    placeholder="유형 이름 (20자 이내)"
                    aria-label={`유형 ${i + 1} 이름`}
                    className="min-w-40 flex-1"
                  />
                  <Select
                    value={c.categoryKey ?? NO_BRAND}
                    onValueChange={(v) => setChip(i, { categoryKey: v === NO_BRAND ? null : v })}
                  >
                    <SelectTrigger className="w-36" aria-label={`유형 ${i + 1} 분류`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_BRAND}>분류 없음</SelectItem>
                      {categories.map((cat) => (
                        <SelectItem key={cat.key} value={cat.key}>
                          {cat.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-8"
                    onClick={() => set({ chips: draft.chips.filter((_, j) => j !== i) })}
                    aria-label={`유형 ${i + 1} 삭제`}
                  >
                    <Trash2 aria-hidden />
                  </Button>
                </div>
              ))}
            </section>

            <section className="space-y-3" aria-label="접수 항목">
              <h2 className="text-sm font-medium">접수 항목</h2>
              <p className="text-xs text-muted-foreground">
                이름·이메일·문의 내용·동의는 항상 들어갑니다. 대화창은 이 항목들을 대화로 묻습니다.
              </p>
              {(
                [
                  ['phone', '연락처'],
                  ['company', '회사·기관명'],
                ] as const
              ).map(([key, label]) => (
                <div key={key} className="flex items-center gap-4">
                  <div className="flex w-40 items-center gap-2">
                    <Switch
                      id={`field-${key}`}
                      checked={draft[key].enabled}
                      onCheckedChange={(v) =>
                        set({ [key]: { enabled: v, required: v && draft[key].required } })
                      }
                    />
                    <Label htmlFor={`field-${key}`}>{label}</Label>
                  </div>
                  <div className="flex items-center gap-2">
                    <Checkbox
                      id={`field-${key}-req`}
                      checked={draft[key].required}
                      disabled={!draft[key].enabled}
                      onCheckedChange={(v) =>
                        set({ [key]: { ...draft[key], required: v === true } })
                      }
                    />
                    <Label htmlFor={`field-${key}-req`} className="font-normal">
                      필수
                    </Label>
                  </div>
                </div>
              ))}

              <div className="space-y-2 pt-1">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-medium">
                    추가 질문{' '}
                    <span className="text-xs font-normal text-muted-foreground tabular-nums">
                      {draft.questions.length}/{MAX_INQUIRY_QUESTIONS}
                    </span>
                  </h3>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={addQuestion}
                    disabled={draft.questions.length >= MAX_INQUIRY_QUESTIONS}
                  >
                    <Plus aria-hidden /> 질문 추가
                  </Button>
                </div>
                {draft.questions.map((q, i) => (
                  <div key={q.id} className="space-y-2 rounded-md border p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        id={`q-${q.id}-label`}
                        value={q.label}
                        maxLength={100}
                        onChange={(e) => setQuestion(i, { label: e.target.value })}
                        placeholder="질문 문구"
                        aria-label={`질문 ${i + 1} 문구`}
                        aria-invalid={questionErrors[q.id] === QUESTION_LABEL_ERROR}
                        className="min-w-40 flex-1"
                      />
                      <Select
                        value={q.type}
                        onValueChange={(v) =>
                          setQuestion(i, {
                            type: v,
                            ...(v === 'select'
                              ? { optionsText: q.type === 'select' ? q.optionsText : '' }
                              : {}),
                          })
                        }
                      >
                        <SelectTrigger className="w-32" aria-label={`질문 ${i + 1} 유형`}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {Object.entries(TYPE_LABELS).map(([v, l]) => (
                            <SelectItem key={v} value={v}>
                              {l}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <div className="flex items-center gap-1.5">
                        <Checkbox
                          id={`q-${q.id}-req`}
                          checked={q.required}
                          onCheckedChange={(v) => setQuestion(i, { required: v === true })}
                        />
                        <Label htmlFor={`q-${q.id}-req`} className="font-normal">
                          필수
                        </Label>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8"
                        onClick={() => move(i, -1)}
                        disabled={i === 0}
                        aria-label={`질문 ${i + 1} 위로`}
                      >
                        <ArrowUp aria-hidden />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8"
                        onClick={() => move(i, 1)}
                        disabled={i === draft.questions.length - 1}
                        aria-label={`질문 ${i + 1} 아래로`}
                      >
                        <ArrowDown aria-hidden />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8"
                        onClick={() =>
                          set({ questions: draft.questions.filter((_, j) => j !== i) })
                        }
                        aria-label={`질문 ${i + 1} 삭제`}
                      >
                        <Trash2 aria-hidden />
                      </Button>
                    </div>
                    {q.type === 'select' && (
                      <Textarea
                        id={`q-${q.id}-options`}
                        value={q.optionsText ?? ''}
                        onChange={(e) => setQuestion(i, { optionsText: e.target.value })}
                        rows={3}
                        placeholder="선택지를 한 줄에 하나씩 (2개 이상)"
                        aria-label={`질문 ${i + 1} 선택지`}
                        aria-invalid={
                          !!questionErrors[q.id] && questionErrors[q.id] !== QUESTION_LABEL_ERROR
                        }
                      />
                    )}
                    {questionErrors[q.id] && (
                      <p role="alert" className="text-xs text-destructive">
                        {questionErrors[q.id]}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </section>

            <section className="space-y-1.5" aria-label="대체 연락처">
              <h2 className="text-sm font-medium">대체 연락처</h2>
              <Label htmlFor="chat-fallback" className="font-normal">
                AI가 답하지 못하거나 접수를 원하지 않을 때 안내합니다
              </Label>
              <Textarea
                id="chat-fallback"
                rows={2}
                maxLength={500}
                value={draft.fallbackContact}
                onChange={(e) => set({ fallbackContact: e.target.value })}
                placeholder="예: 급한 문의는 070-0000-0000 으로 연락 주세요."
              />
            </section>

            <section className="space-y-3" aria-label="완료 문구">
              <h2 className="text-sm font-medium">완료 문구</h2>
              <div className="space-y-1.5">
                <Label htmlFor="form-completion">완료 문구 (접수 후 안내)</Label>
                <Textarea
                  id="form-completion"
                  rows={3}
                  maxLength={2000}
                  value={draft.completion}
                  onChange={(e) => set({ completion: e.target.value })}
                  placeholder="비워 두면 기본 문구가 표시됩니다. 링크는 [글자](https://주소) 형식으로 씁니다."
                />
              </div>
            </section>

            {formId && (
              <InquiryIdentitySection
                formId={formId}
                initialEnabled={identity.enabled}
                initialRequired={identity.required}
                chatEnabled={draft.chatEnabled && persistedChatEnabled}
              />
            )}
          </fieldset>
        </div>

        <aside
          className="space-y-2 lg:sticky lg:top-[var(--editor-bar-h)] lg:flex lg:max-h-[calc(100dvh-3.75rem-var(--editor-bar-h)-1rem)] lg:flex-col lg:self-start"
          aria-label="미리보기"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-medium">미리보기</h2>
            <Tabs value={view} onValueChange={(v) => setPreviewOverride(v as View)}>
              <TabsList>
                <TabsTrigger value="chat">대화창</TabsTrigger>
                <TabsTrigger value="form">폼</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
          {view !== visitorView && (
            <p className="text-xs text-muted-foreground">
              방문자에게는 {visitorView === 'chat' ? '대화창' : '폼'}이 보입니다.
            </p>
          )}
          <div className="lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
            <PreviewPane draft={draft} view={view} brand={previewBrand} />
          </div>
          <p className="text-xs text-muted-foreground">
            편집 중인 설정이 바로 반영됩니다. 미리보기에서는 문의가 접수되지 않습니다.
          </p>
        </aside>
      </div>
    </div>
  )
}

/** 편집 중인 초안을 실제 공개 컴포넌트로 그린다. view 는 미리보기 머리의 「대화창 | 폼」 선택. */
function PreviewPane({
  draft,
  view,
  brand,
}: {
  draft: Draft
  view: View
  brand: { name: string; logoUrl: string | null } | null
}) {
  const parsed = useMemo(() => inquiryFormFieldsSchema.safeParse(toFields(draft)), [draft])
  const chips = draft.chips.filter((c) => c.label.trim())
  const fallbackContact = draft.fallbackContact.trim() || null
  if (view === 'form') {
    return !parsed.success ? (
      <p className="rounded-md border border-dashed p-4 text-sm text-muted-foreground">
        질문 문구와 선택지를 모두 입력하면 미리보기가 나타납니다.
      </p>
    ) : (
      <div className="rounded-md border bg-background p-3" style={{ colorScheme: 'light' }}>
        <PublicInquiryForm
          // 질문 구성이 바뀌면 폼 상태를 초기화한다
          key={JSON.stringify(parsed.data.questions)}
          formUuid="preview"
          fields={parsed.data}
          retentionMonths={12}
          token=""
          embed
          preview
          brand={brand}
          formName={draft.name}
          chips={chips}
          fallbackContact={fallbackContact}
        />
      </div>
    )
  }

  const title = brand?.name ?? draft.name
  // 추가 질문이 미완성이어도 초안의 나머지 값은 그대로 쓰고, 완성된 질문만 보여 준다
  const draftFields = toFields(draft)
  const chatForm: PublicInquiryFormData = {
    uuid: 'preview',
    name: draft.name,
    brand,
    fields: {
      ...draftFields,
      questions: draftFields.questions.filter((q) => inquiryQuestionSchema.safeParse(q).success),
    },
    hasPublicFaq: false,
    retentionMonths: 12,
    chat: {
      enabled: true,
      greeting:
        draft.greeting.trim() ||
        (draft.intro.trim().length <= 300 ? draft.intro.trim() : '') ||
        `안녕하세요, ${title}입니다. 궁금한 점을 편하게 물어보세요.`,
      chips,
      fallbackContact,
    },
    requiredInfo: [],
    attachments: null,
    consentItems: [],
  }
  return (
    <div className="rounded-md border bg-background" style={{ colorScheme: 'light' }}>
      <PublicInquiryChat form={chatForm} token="" embed preview />
    </div>
  )
}
