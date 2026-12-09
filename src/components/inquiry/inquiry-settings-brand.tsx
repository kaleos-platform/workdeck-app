'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { Loader2, Plus, Trash2 } from 'lucide-react'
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
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { INQUIRY_KNOWLEDGE_PATH } from '@/lib/deck-routes'
import { mailboxLabel } from './inquiry-mailbox-card'

type InfoRow = { id?: string; kind: string; label: string; publicQuestion: string }
type BrandSetting = {
  brandId: string | null
  replyTemplateMd: string
  signatureMd: string
  requiredInfo: InfoRow[]
  mailboxId: string | null
}

const COMMON = '__common__'
const NO_MAILBOX = '__none__'
const MAX_ROWS = 15

/** 브랜드별 응대 설정 — 공통(brandId null) + Space 브랜드. 브랜드 설정이 없으면 공통을 쓴다. */
export function InquiryBrandSettings() {
  const [brands, setBrands] = useState<{ id: string; name: string }[]>([])
  const [settings, setSettings] = useState<BrandSetting[] | null>(null)
  const [mailboxes, setMailboxes] = useState<
    { id: string; emailAddress: string; sendAsAddress?: string | null }[]
  >([])
  const [failed, setFailed] = useState(false)
  const [selected, setSelected] = useState(COMMON)
  // 현재 편집 내용이 저장본과 다른지(BrandForm 이 알려 준다) / 확인을 기다리는 전환 대상
  const dirtyRef = useRef(false)
  const [pending, setPending] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const [b, s] = await Promise.all([
        fetch('/api/d/inquiry/brands'),
        fetch('/api/d/inquiry/brand-settings'),
      ])
      if (!b.ok || !s.ok) throw new Error()
      setBrands(((await b.json()) as { brands: { id: string; name: string }[] }).brands)
      setSettings(((await s.json()) as { settings: BrandSetting[] }).settings)
      // 메일함 목록은 없어도 나머지 설정은 쓸 수 있다
      const m = await fetch('/api/d/inquiry/mailboxes').catch(() => null)
      if (m?.ok) setMailboxes(((await m.json()) as { mailboxes: typeof mailboxes }).mailboxes)
    } catch {
      setFailed(true)
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  if (failed) {
    return <p className="text-sm text-muted-foreground">설정을 불러오지 못했습니다.</p>
  }
  if (!settings) return <p className="text-sm text-muted-foreground">불러오는 중…</p>

  const brandId = selected === COMMON ? null : selected
  const current = settings.find((s) => s.brandId === brandId) ?? null

  return (
    <div className="space-y-4 text-sm">
      <div className="space-y-1.5">
        <Label htmlFor="inq-brand">브랜드</Label>
        <Select
          value={selected}
          onValueChange={(v) =>
            dirtyRef.current && v !== selected ? setPending(v) : setSelected(v)
          }
        >
          <SelectTrigger id="inq-brand" className="w-56">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={COMMON}>공통</SelectItem>
            {brands.map((b) => (
              <SelectItem key={b.id} value={b.id}>
                {b.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">브랜드 설정이 없으면 공통 설정을 씁니다.</p>
      </div>
      <BrandForm
        key={selected}
        brandId={brandId}
        initial={current}
        dirtyRef={dirtyRef}
        mailboxes={mailboxes}
        onSaved={(saved) =>
          setSettings((prev) => [...(prev ?? []).filter((s) => s.brandId !== saved.brandId), saved])
        }
      />
      <AlertDialog open={pending !== null} onOpenChange={(o) => !o && setPending(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>이동할까요?</AlertDialogTitle>
            <AlertDialogDescription>
              저장하지 않은 변경이 있습니다. 버리고 이동할까요?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (pending) setSelected(pending)
                setPending(null)
              }}
            >
              버리고 이동
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

const snapshot = (
  s: Pick<BrandSetting, 'replyTemplateMd' | 'signatureMd' | 'requiredInfo'> & {
    mailboxId: string | null
  }
) =>
  JSON.stringify([
    s.replyTemplateMd,
    s.signatureMd,
    s.requiredInfo.map((r) => [r.kind, r.label, r.publicQuestion]),
    s.mailboxId ?? NO_MAILBOX,
  ])

function BrandForm({
  brandId,
  initial,
  dirtyRef,
  mailboxes,
  onSaved,
}: {
  brandId: string | null
  initial: BrandSetting | null
  dirtyRef: { current: boolean }
  mailboxes: { id: string; emailAddress: string; sendAsAddress?: string | null }[]
  onSaved: (s: BrandSetting) => void
}) {
  const [template, setTemplate] = useState(initial?.replyTemplateMd ?? '')
  const [signature, setSignature] = useState(initial?.signatureMd ?? '')
  const [rows, setRows] = useState<InfoRow[]>(initial?.requiredInfo ?? [])
  const [mailboxId, setMailboxId] = useState(initial?.mailboxId ?? NO_MAILBOX)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // 저장본(initial)과 현재 편집 내용 비교 — 저장 성공 시 initial 이 갱신되어 다시 깨끗해진다
  const dirty =
    snapshot({
      replyTemplateMd: template,
      signatureMd: signature,
      requiredInfo: rows,
      mailboxId: mailboxId === NO_MAILBOX ? null : mailboxId,
    }) !==
    snapshot({
      replyTemplateMd: initial?.replyTemplateMd ?? '',
      signatureMd: initial?.signatureMd ?? '',
      requiredInfo: initial?.requiredInfo ?? [],
      mailboxId: initial?.mailboxId ?? null,
    })
  useEffect(() => {
    dirtyRef.current = dirty
  }, [dirty, dirtyRef])

  const update = (i: number, patch: Partial<InfoRow>) =>
    setRows((prev) => prev.map((r, idx) => (idx === i ? { ...r, ...patch } : r)))

  async function save() {
    if (rows.some((r) => !r.kind.trim() || !r.label.trim() || !r.publicQuestion.trim())) {
      return setError('필요 정보의 종류·항목 이름·질문 문구를 모두 입력해 주세요.')
    }
    setSaving(true)
    setError(null)
    try {
      const res = await fetch('/api/d/inquiry/brand-settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          brandId,
          replyTemplateMd: template,
          signatureMd: signature,
          requiredInfo: rows,
          mailboxId: mailboxId === NO_MAILBOX ? null : mailboxId,
        }),
      })
      const data = (await res.json().catch(() => null)) as {
        setting?: BrandSetting
        message?: string
      } | null
      if (!res.ok || !data?.setting) {
        setError(data?.message ?? '저장하지 못했습니다. 입력값을 확인해 주세요.')
        return
      }
      setRows(data.setting.requiredInfo)
      onSaved(data.setting)
      toast.success('저장했습니다')
    } catch {
      setError('네트워크 연결을 확인한 뒤 다시 시도해 주세요.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <Label>고객에게 더 물어볼 정보</Label>
        <p className="text-xs text-muted-foreground">
          문의를 받은 뒤, 아직 알려 주지 않은 정보만 최대 3개까지 고객에게 묻습니다.
        </p>
        {rows.map((r, i) => (
          <div key={r.id ?? `new-${i}`} className="grid gap-2 sm:grid-cols-[120px_1fr_1.5fr_auto]">
            <Input
              aria-label={`필요 정보 ${i + 1} 종류`}
              placeholder="종류 (예: 수량)"
              maxLength={30}
              value={r.kind}
              onChange={(e) => update(i, { kind: e.target.value })}
            />
            <Input
              aria-label={`필요 정보 ${i + 1} 항목 이름`}
              placeholder="항목 이름"
              maxLength={100}
              value={r.label}
              onChange={(e) => update(i, { label: e.target.value })}
            />
            <Input
              aria-label={`필요 정보 ${i + 1} 고객에게 보일 질문`}
              placeholder="고객에게 보일 질문"
              maxLength={200}
              value={r.publicQuestion}
              onChange={(e) => update(i, { publicQuestion: e.target.value })}
            />
            <Button
              variant="ghost"
              size="icon"
              aria-label={`필요 정보 ${i + 1} 삭제`}
              onClick={() => setRows((prev) => prev.filter((_, idx) => idx !== i))}
            >
              <Trash2 aria-hidden />
            </Button>
          </div>
        ))}
        <Button
          variant="outline"
          size="sm"
          disabled={rows.length >= MAX_ROWS}
          onClick={() => setRows((prev) => [...prev, { kind: '', label: '', publicQuestion: '' }])}
        >
          <Plus aria-hidden /> 항목 추가
        </Button>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="inq-template">답장 템플릿</Label>
        <Textarea
          id="inq-template"
          rows={5}
          maxLength={5000}
          value={template}
          onChange={(e) => setTemplate(e.target.value)}
        />
        <p className="text-xs text-muted-foreground">
          AI를 쓰지 않거나 분석에 실패했을 때 시작 문구입니다.
        </p>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="inq-mailbox">발신 메일함</Label>
        <Select value={mailboxId} onValueChange={setMailboxId}>
          <SelectTrigger id="inq-mailbox" className="w-full sm:w-80">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_MAILBOX}>
              {brandId === null ? '선택 안 함' : '선택 안 함(공통 설정 사용)'}
            </SelectItem>
            {mailboxes.map((m) => (
              <SelectItem key={m.id} value={m.id}>
                {mailboxLabel(m)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          이 브랜드 문의에 답장할 때 쓰는 Gmail입니다. 메일함 연결은 설정 → 외부 서비스 연결 →
          Gmail에서 합니다.
        </p>
      </div>

      <p className="text-xs text-muted-foreground">
        공개 FAQ와 응대 지식은 응대 지식 화면에서 관리합니다.{' '}
        <Link href={INQUIRY_KNOWLEDGE_PATH} className="underline underline-offset-2">
          응대 지식 열기
        </Link>
      </p>

      <div className="space-y-1.5">
        <Label htmlFor="inq-signature">서명</Label>
        <Textarea
          id="inq-signature"
          rows={3}
          maxLength={1000}
          value={signature}
          onChange={(e) => setSignature(e.target.value)}
        />
        <p className="text-xs text-muted-foreground">모든 답장 끝에 붙는 고정 문구입니다.</p>
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button onClick={save} disabled={saving}>
        {saving && <Loader2 className="animate-spin" aria-hidden />}
        저장
      </Button>
    </div>
  )
}
