'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { ChevronDown, Loader2, Plus, Trash2 } from 'lucide-react'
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { INQUIRY_KNOWLEDGE_PATH, SETTINGS_COMPANY_PATH } from '@/lib/deck-routes'
import {
  DEFAULT_REPLY_MAIL_SHOW,
  FOOTER_NOTE_MAX,
  type ReplyMailIdentity,
  type ReplyMailShow,
} from '@/lib/inquiry/reply-mail'
import { mailboxLabel } from './inquiry-mailbox-card'
import { ReplyMailPreview } from './reply-mail-preview'

type InfoRow = { id?: string; kind: string; label: string; publicQuestion: string }
type BrandSetting = {
  brandId: string | null
  replyTemplateMd: string
  signatureMd: string
  mailFooterNote: string
  /** null = 상위(브랜드는 공통, 공통은 기본값) 값을 쓴다 */
  mailFooterShow: ReplyMailShow | null
  requiredInfo: InfoRow[]
  mailboxId: string | null
  /** 'workdeck' = 워크덱 기본 발송(mailboxId 는 null) */
  replyVia: 'workdeck' | null
}

/** 기본 발송 상태 — available=false 면 서버 env 가 없거나 이 작업 공간이 아직 켜지지 않았다(준비 중) */
type WorkdeckSend = {
  available: boolean
  fromAddress: string | null
  suspendedUntil: string | null
  sentToday: number
  dailyLimit: number
}

const SAMPLE_BODY = [
  '안녕하세요. 문의 주셔서 감사합니다.',
  '문의하신 내용은 확인 후 안내해 드리겠습니다. 추가로 궁금한 점이 있으시면 이 메일에 회신해 주세요.',
  '감사합니다.',
].join('\n\n')

const COMMON = '__common__'
const NO_MAILBOX = '__none__'
const WORKDECK = '__workdeck__'
const DOMAIN_SOON = '__own_domain__'
const MAX_ROWS = 15

/** 브랜드별 응대 설정 — 공통(brandId null) + Space 브랜드. 브랜드 설정이 없으면 공통을 쓴다. */
export function InquiryBrandSettings() {
  const [brands, setBrands] = useState<{ id: string; name: string }[]>([])
  const [settings, setSettings] = useState<BrandSetting[] | null>(null)
  const [mailboxes, setMailboxes] = useState<
    { id: string; emailAddress: string; sendAsAddress?: string | null }[]
  >([])
  const [identities, setIdentities] = useState<Record<string, ReplyMailIdentity>>({})
  const [workdeck, setWorkdeck] = useState<WorkdeckSend | null>(null)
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
      const sj = (await s.json()) as {
        settings: BrandSetting[]
        mailPreview?: { identities: Record<string, ReplyMailIdentity> }
        workdeckSend?: WorkdeckSend
      }
      setSettings(sj.settings)
      setWorkdeck(sj.workdeckSend ?? null)
      setIdentities(sj.mailPreview?.identities ?? {})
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
        workdeck={workdeck}
        identity={identities[brandId ?? 'common'] ?? null}
        common={settings.find((x) => x.brandId === null) ?? null}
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
  s: Pick<
    BrandSetting,
    'replyTemplateMd' | 'signatureMd' | 'requiredInfo' | 'mailFooterNote' | 'mailFooterShow'
  > & {
    /** 발신 선택값 — 메일함 id·WORKDECK·null */
    mailboxId: string | null
  }
) =>
  JSON.stringify([
    s.replyTemplateMd,
    s.signatureMd,
    s.mailFooterNote,
    s.mailFooterShow,
    s.requiredInfo.map((r) => [r.kind, r.label, r.publicQuestion]),
    s.mailboxId ?? NO_MAILBOX,
  ])

function WorkdeckSenderNotice({
  workdeck,
  name,
  replyTo,
}: {
  workdeck: WorkdeckSend | null
  name: string | null
  replyTo: string | null
}) {
  if (!workdeck?.available) {
    return (
      <p className="text-xs text-amber-700 dark:text-amber-400">
        워크덱 기본 발송은 준비 중입니다.
      </p>
    )
  }
  return (
    <div className="space-y-1 rounded-md border bg-muted/40 p-3 text-xs">
      <p>
        보낸 사람: {name ? `${name} ` : ''}&lt;{workdeck.fromAddress}&gt; ·{' '}
        {replyTo ? `고객 회신은 ${replyTo}로 갑니다` : '고객 회신 주소가 아직 없습니다'}
      </p>
      {!replyTo && (
        <p className="text-amber-700 dark:text-amber-400">
          회신 주소가 없으면 답장을 보낼 수 없습니다.{' '}
          <Link href={SETTINGS_COMPANY_PATH} className="underline underline-offset-2">
            회사·브랜드에서 이메일 입력
          </Link>
        </p>
      )}
      {workdeck.suspendedUntil && (
        <p className="text-destructive">
          반송이 많아 {new Date(workdeck.suspendedUntil).toLocaleDateString('ko-KR')}까지 기본
          발송이 멈췄습니다. Gmail을 연결하면 바로 보낼 수 있습니다.
        </p>
      )}
      <p className="text-muted-foreground">
        오늘 {workdeck.sentToday}통 / 하루 {workdeck.dailyLimit}통
      </p>
    </div>
  )
}

function BrandForm({
  brandId,
  initial,
  dirtyRef,
  mailboxes,
  workdeck,
  identity,
  common,
  onSaved,
}: {
  brandId: string | null
  initial: BrandSetting | null
  dirtyRef: { current: boolean }
  mailboxes: { id: string; emailAddress: string; sendAsAddress?: string | null }[]
  workdeck: WorkdeckSend | null
  /** 이 브랜드(또는 공통)로 나갈 발신자 정보 — 미리보기용. 없으면 미리보기를 숨긴다 */
  identity: ReplyMailIdentity | null
  common: BrandSetting | null
  onSaved: (s: BrandSetting) => void
}) {
  const [template, setTemplate] = useState(initial?.replyTemplateMd ?? '')
  const [signature, setSignature] = useState(initial?.signatureMd ?? '')
  const [footerNote, setFooterNote] = useState(initial?.mailFooterNote ?? '')
  const [show, setShow] = useState<ReplyMailShow | null>(initial?.mailFooterShow ?? null)
  const [importing, setImporting] = useState(false)
  const [rows, setRows] = useState<InfoRow[]>(initial?.requiredInfo ?? [])
  const [mailboxId, setMailboxId] = useState(
    initial?.replyVia === 'workdeck' ? WORKDECK : (initial?.mailboxId ?? NO_MAILBOX)
  )
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // 저장본(initial)과 현재 편집 내용 비교 — 저장 성공 시 initial 이 갱신되어 다시 깨끗해진다
  const dirty =
    snapshot({
      replyTemplateMd: template,
      signatureMd: signature,
      mailFooterNote: footerNote,
      mailFooterShow: show,
      requiredInfo: rows,
      mailboxId: mailboxId === NO_MAILBOX ? null : mailboxId,
    }) !==
    snapshot({
      replyTemplateMd: initial?.replyTemplateMd ?? '',
      signatureMd: initial?.signatureMd ?? '',
      mailFooterNote: initial?.mailFooterNote ?? '',
      mailFooterShow: initial?.mailFooterShow ?? null,
      requiredInfo: initial?.requiredInfo ?? [],
      mailboxId: initial?.replyVia === 'workdeck' ? WORKDECK : (initial?.mailboxId ?? null),
    })
  useEffect(() => {
    dirtyRef.current = dirty
  }, [dirty, dirtyRef])

  const update = (i: number, patch: Partial<InfoRow>) =>
    setRows((prev) => prev.map((r, idx) => (idx === i ? { ...r, ...patch } : r)))

  async function importSignature(mailboxId: string) {
    setImporting(true)
    try {
      const res = await fetch('/api/d/inquiry/brand-settings/import-signature', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mailboxId }),
      })
      const data = (await res.json().catch(() => null)) as {
        text?: string
        message?: string
      } | null
      if (!res.ok || !data?.text) {
        toast.error(data?.message ?? 'Gmail 서명을 불러오지 못했습니다')
        return
      }
      setSignature(data.text)
      toast.success('서명 칸에 채웠습니다. 저장해야 반영됩니다')
    } catch {
      toast.error('네트워크 연결을 확인한 뒤 다시 시도해 주세요')
    } finally {
      setImporting(false)
    }
  }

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
          mailFooterNote: footerNote,
          mailFooterShow: show,
          requiredInfo: rows,
          mailboxId: mailboxId === NO_MAILBOX || mailboxId === WORKDECK ? null : mailboxId,
          // 보내는 방법이 바뀐 경우에만 보낸다 — 기능이 꺼진 뒤에도 다른 칸은 저장할 수 있게
          ...((mailboxId === WORKDECK) !== (initial?.replyVia === 'workdeck')
            ? { replyVia: mailboxId === WORKDECK ? 'workdeck' : null }
            : {}),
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
      setShow(data.setting.mailFooterShow)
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
            <SelectItem value={WORKDECK} disabled={!workdeck?.available}>
              워크덱 기본 발송
              {!workdeck?.available ? ' · 준비 중' : mailboxes.length === 0 ? ' · 추천' : ''}
            </SelectItem>
            {mailboxes.map((m) => (
              <SelectItem key={m.id} value={m.id}>
                {mailboxLabel(m)}
              </SelectItem>
            ))}
            <SelectItem value={DOMAIN_SOON} disabled>
              내 도메인으로 보내기 · 준비 중
            </SelectItem>
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          이 브랜드 문의에 답장할 때 쓰는 보내는 방법입니다. Gmail 연결은 설정 → 외부 서비스 연결 →
          Gmail에서 합니다.
        </p>
        {mailboxId === WORKDECK && (
          <WorkdeckSenderNotice
            workdeck={workdeck}
            name={identity?.name || null}
            replyTo={identity?.contactEmail ?? null}
          />
        )}
      </div>

      <p className="text-xs text-muted-foreground">
        공개 FAQ와 응대 지식은 응대 지식 화면에서 관리합니다.{' '}
        <Link href={INQUIRY_KNOWLEDGE_PATH} className="underline underline-offset-2">
          응대 지식 열기
        </Link>
      </p>

      <ReplyMailSection
        brandId={brandId}
        identity={identity}
        common={common}
        signature={signature}
        onSignature={setSignature}
        footerNote={footerNote}
        onFooterNote={setFooterNote}
        show={show}
        onShow={setShow}
        importMailboxId={mailboxId !== NO_MAILBOX ? mailboxId : (common?.mailboxId ?? null)}
        mailboxes={mailboxes}
        importing={importing}
        onImport={importSignature}
      />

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

const SHOW_OPTIONS: { key: keyof ReplyMailShow; label: string }[] = [
  { key: 'logo', label: '로고' },
  { key: 'contact', label: '주소·연락처' },
  { key: 'links', label: '홈페이지·SNS' },
]

/** 「답장 메일」 구역 — 서명·하단 안내·하단 정보와 발송과 같은 렌더러의 실시간 미리보기 */
function ReplyMailSection({
  brandId,
  identity,
  common,
  signature,
  onSignature,
  footerNote,
  onFooterNote,
  show,
  onShow,
  importMailboxId,
  mailboxes,
  importing,
  onImport,
}: {
  brandId: string | null
  identity: ReplyMailIdentity | null
  common: BrandSetting | null
  signature: string
  onSignature: (v: string) => void
  footerNote: string
  onFooterNote: (v: string) => void
  show: ReplyMailShow | null
  onShow: (v: ReplyMailShow | null) => void
  importMailboxId: string | null
  mailboxes: { id: string }[]
  importing: boolean
  onImport: (mailboxId: string) => void
}) {
  // 미리보기는 데스크톱(lg)에서 항상 보이고, 모바일에선 접어 둔다(접어도 마운트는 유지)
  const [previewOpen, setPreviewOpen] = useState(false)

  // 브랜드 칸이 비면 공통 값으로 그린다(서버 발송과 같은 대체 규칙)
  const inheritsSignature = brandId !== null && !signature.trim() && !!common?.signatureMd.trim()
  const inheritsNote = brandId !== null && !footerNote.trim() && !!common?.mailFooterNote.trim()
  const inheritsShow = brandId !== null && show === null
  const effShow =
    show ?? (brandId !== null ? common?.mailFooterShow : null) ?? DEFAULT_REPLY_MAIL_SHOW
  const effSignature = signature.trim()
    ? signature
    : brandId !== null
      ? (common?.signatureMd ?? '')
      : ''
  const effNote = footerNote.trim()
    ? footerNote
    : brandId !== null
      ? (common?.mailFooterNote ?? '')
      : ''

  const context = useMemo(
    () => (identity ? { identity, footerNote: effNote, show: effShow } : null),
    [identity, effNote, effShow]
  )
  const body = [SAMPLE_BODY, effSignature.trim()].filter(Boolean).join('\n\n')
  const canImport = !!importMailboxId && mailboxes.some((m) => m.id === importMailboxId)

  return (
    <section className="space-y-3 border-t pt-5" aria-labelledby="inq-reply-mail">
      <div>
        <h3 id="inq-reply-mail" className="text-sm font-semibold">
          답장 메일
        </h3>
        <p className="text-xs text-muted-foreground">
          서명은 답장 본문 끝에 붙고, 로고·강조색·하단 정보는 보낼 때 자동으로 붙습니다.{' '}
          <Link href={SETTINGS_COMPANY_PATH} className="underline underline-offset-2">
            회사·브랜드에서 로고·색 바꾸기
          </Link>
        </p>
      </div>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
        <div className="space-y-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor="inq-signature">서명</Label>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!canImport || importing}
                onClick={() => importMailboxId && onImport(importMailboxId)}
              >
                {importing && <Loader2 className="animate-spin" aria-hidden />}
                Gmail 서명 불러오기
              </Button>
            </div>
            <Textarea
              id="inq-signature"
              rows={4}
              maxLength={1000}
              value={signature}
              onChange={(e) => onSignature(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              {inheritsSignature
                ? '비어 있어 공통 서명을 씁니다. '
                : '모든 답장 끝에 붙는 고정 문구입니다. '}
              {!canImport && '발신 메일함을 고르면 Gmail 서명을 불러올 수 있습니다.'}
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="inq-footer-note">하단 안내 문구</Label>
            <Textarea
              id="inq-footer-note"
              rows={2}
              maxLength={FOOTER_NOTE_MAX}
              value={footerNote}
              onChange={(e) => onFooterNote(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              {inheritsNote
                ? '비어 있어 공통 안내 문구를 씁니다. '
                : '메일 카드 아래에 작게 보입니다. (예: 운영 시간, 자동 발송 안내) '}
              {Array.from(footerNote).length}/{FOOTER_NOTE_MAX}
            </p>
          </div>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">하단에 보일 정보</legend>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              {SHOW_OPTIONS.map((o) => (
                <label key={o.key} className="flex min-h-9 items-center gap-2 text-sm">
                  <Checkbox
                    checked={effShow[o.key]}
                    disabled={inheritsShow}
                    onCheckedChange={(v) => onShow({ ...effShow, [o.key]: v === true })}
                  />
                  {o.label}
                </label>
              ))}
            </div>
            {brandId !== null && (
              <label className="flex min-h-9 items-center gap-2 text-xs text-muted-foreground">
                <Checkbox
                  checked={inheritsShow}
                  onCheckedChange={(v) => onShow(v === true ? null : { ...effShow })}
                />
                공통 설정 사용
              </label>
            )}
          </fieldset>
        </div>

        {context && (
          <div className="space-y-2 lg:sticky lg:top-4 lg:self-start">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="group w-full justify-between lg:hidden"
              aria-expanded={previewOpen}
              data-state={previewOpen ? 'open' : 'closed'}
              onClick={() => setPreviewOpen((o) => !o)}
            >
              메일 미리보기
              <ChevronDown
                className="transition-transform group-data-[state=open]:rotate-180"
                aria-hidden
              />
            </Button>
            <div className={cn('space-y-1.5', previewOpen ? 'block' : 'hidden', 'lg:block')}>
              <p className="hidden text-xs font-medium text-muted-foreground lg:block">
                메일 미리보기
              </p>
              <ReplyMailPreview context={context} body={body} />
              {(inheritsSignature || inheritsNote || inheritsShow) && (
                <p className="text-xs text-muted-foreground">
                  공통 설정 사용 중인 항목이 있습니다.
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  )
}
