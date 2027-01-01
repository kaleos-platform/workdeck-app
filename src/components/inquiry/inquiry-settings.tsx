'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { AlertTriangle, Loader2, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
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
import { Button, buttonVariants } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { SETTINGS_INTEGRATIONS_PATH } from '@/lib/deck-routes'
import { InquiryMailboxSummary } from './inquiry-mailbox-summary'
import { InquiryBrandSettings } from './inquiry-settings-brand'

export type SettingsData = {
  categories: { key: string; label: string; active: boolean }[]
  aiEnabled: boolean
  rawRetentionMonths: number
  slackInstalled: boolean
  inquiryChannel: { channelId: string; channelName: string | null } | null
  approvalsChannel: { channelId: string; channelName: string | null } | null
  // ADMIN 에게만 내려온다 — 보관 파기 뒤 Slack 에서 아직 지우지 못한 메시지
  slackTombstones?: {
    count: number
    items: { channelId: string; ts: string; attempts: number; lastError: string | null }[]
  }
}

const TABS = [
  { value: 'general', label: '공통' },
  { value: 'categories', label: '문의 분류' },
  { value: 'brand', label: '브랜드별 응대' },
] as const
type TabValue = (typeof TABS)[number]['value']

// '기타'는 AI가 분류하지 못한 문의의 도착지라 끌 수 없다
export const FALLBACK_CATEGORY_KEY = 'other'

async function saveSettings(patch: Record<string, unknown>): Promise<SettingsData | string> {
  try {
    const res = await fetch('/api/d/inquiry/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    })
    const data = (await res.json().catch(() => null)) as
      | (SettingsData & { message?: string })
      | null
    if (!res.ok) return data?.message ?? '저장하지 못했습니다. 입력값을 확인해 주세요.'
    return data as SettingsData
  } catch {
    return '네트워크 연결을 확인한 뒤 다시 시도해 주세요.'
  }
}

export function InquirySettings() {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const tab: TabValue = TABS.find((t) => t.value === params.get('tab'))?.value ?? 'general'
  const [data, setData] = useState<SettingsData | null>(null)
  const [error, setError] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/d/inquiry/settings')
      if (!res.ok) throw new Error()
      setData((await res.json()) as SettingsData)
      setError(false)
    } catch {
      setError(true)
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  if (error) {
    return (
      <p className="text-sm text-muted-foreground">
        설정을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.
      </p>
    )
  }
  if (!data) return <p className="text-sm text-muted-foreground">불러오는 중…</p>

  return (
    <Tabs
      value={tab}
      onValueChange={(v) => router.replace(v === 'general' ? pathname : `${pathname}?tab=${v}`)}
    >
      <TabsList className="w-full max-w-full justify-start overflow-x-auto">
        {TABS.map((t) => (
          <TabsTrigger key={t.value} value={t.value} className="flex-none">
            {t.label}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value="general" className="max-w-xl pt-2">
        <GeneralTab data={data} onSaved={setData} />
        <Separator className="my-6" />
        <InquiryMailboxSummary />
      </TabsContent>
      <TabsContent value="categories" className="max-w-xl pt-2">
        <CategoriesTab data={data} onSaved={setData} />
      </TabsContent>
      <TabsContent value="brand" className="max-w-3xl pt-2">
        <InquiryBrandSettings />
      </TabsContent>
    </Tabs>
  )
}

function GeneralTab({ data, onSaved }: { data: SettingsData; onSaved: (d: SettingsData) => void }) {
  const [aiEnabled, setAiEnabled] = useState(data.aiEnabled)
  const [months, setMonths] = useState(String(data.rawRetentionMonths))
  const [channelId, setChannelId] = useState(data.inquiryChannel?.channelId ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmShorten, setConfirmShorten] = useState(false)

  // 보관 기간을 줄이면 지워지는 범위가 넓어지므로 확인을 받는다(늘리거나 같으면 바로 저장)
  function save() {
    if (Number(months) < data.rawRetentionMonths) setConfirmShorten(true)
    else void doSave()
  }

  async function doSave() {
    setSaving(true)
    setError(null)
    const result = await saveSettings({ aiEnabled, rawRetentionMonths: Number(months) })
    if (typeof result === 'string') {
      setError(result)
      setSaving(false)
      return
    }
    // 채널은 Slack 연동 API 로 따로 저장한다
    const id = channelId.trim()
    const before = data.inquiryChannel?.channelId ?? ''
    let channelFailed = false
    if (data.slackInstalled && id !== before) {
      try {
        const res = id
          ? await fetch('/api/slack/channels', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ channelId: id, kind: 'inquiry' }),
            })
          : await fetch('/api/slack/channels?kind=inquiry', { method: 'DELETE' })
        channelFailed = !res.ok
      } catch {
        channelFailed = true
      }
    }
    setSaving(false)
    if (channelFailed) {
      setError('Slack 채널을 저장하지 못했습니다. 채널 ID와 봇 초대 여부를 확인해 주세요.')
    } else {
      toast.success('저장했습니다')
    }
    const res = await fetch('/api/d/inquiry/settings').catch(() => null)
    if (res?.ok) onSaved((await res.json()) as SettingsData)
  }

  const tombstones = data.slackTombstones
  return (
    <section className="space-y-5 text-sm" aria-label="기본">
      <h3 className="text-lg font-semibold">기본</h3>
      {tombstones && tombstones.count > 0 && (
        <Alert variant="destructive">
          <AlertTriangle aria-hidden />
          <AlertDescription>
            <p>
              Slack에서 지우지 못한 문의 메시지가 {tombstones.count}건 있습니다. 매일 다시 시도하며,
              봇이 채널에 있고 Slack 연동이 유지되어야 지워집니다.
            </p>
            <details className="mt-1">
              <summary className="cursor-pointer text-xs">채널·메시지 목록 보기</summary>
              <ul className="mt-1 space-y-0.5 text-xs">
                {tombstones.items.map((t) => (
                  <li key={`${t.channelId}:${t.ts}`} className="break-all">
                    {t.channelId} · {t.ts} · {t.attempts}회 시도
                    {t.lastError ? ` · ${t.lastError}` : ''}
                  </li>
                ))}
              </ul>
              {tombstones.count > tombstones.items.length && (
                <p className="mt-1 text-xs">외 {tombstones.count - tombstones.items.length}건</p>
              )}
            </details>
          </AlertDescription>
        </Alert>
      )}
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-0.5">
          <Label htmlFor="inq-ai">AI 사용</Label>
          <p className="text-xs text-muted-foreground">
            끄면 새 문의 알림만 오고, 답장은 직접 작성합니다.
          </p>
        </div>
        <Switch id="inq-ai" checked={aiEnabled} onCheckedChange={setAiEnabled} />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="inq-retention">문의 원문 보관 기간</Label>
        <Select value={months} onValueChange={setMonths}>
          <SelectTrigger id="inq-retention" className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {[3, 6, 12].map((m) => (
              <SelectItem key={m} value={String(m)}>
                {m}개월
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          이 기간이 지나면 고객 이름·연락처와 문의 원문이 지워집니다.
        </p>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="inq-channel">문의 Slack 채널</Label>
        {!data.slackInstalled && (
          <Alert>
            <AlertTriangle aria-hidden />
            <AlertDescription>
              <span>
                Slack이 연결되어 있지 않아 새 문의 알림이 오지 않습니다.{' '}
                <Link href={SETTINGS_INTEGRATIONS_PATH} className="underline underline-offset-2">
                  설정 &gt; 연동에서 Slack 연결하기
                </Link>
              </span>
            </AlertDescription>
          </Alert>
        )}
        <Input
          id="inq-channel"
          placeholder="C0123456789"
          className="max-w-64"
          value={channelId}
          disabled={!data.slackInstalled}
          onChange={(e) => setChannelId(e.target.value)}
        />
        <p className="text-xs text-muted-foreground">
          새 문의가 오면 이 채널에 원문과 함께 알려요. AI 답장 초안은 그 메시지의 댓글로 달려요.
        </p>
        <p className="text-xs text-muted-foreground">
          Slack 채널 ID를 적어 주세요. 비워 두면 승인 채널로 알립니다.
        </p>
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

      <AlertDialog open={confirmShorten} onOpenChange={setConfirmShorten}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>보관 기간을 줄일까요?</AlertDialogTitle>
            <AlertDialogDescription>
              보관 기간을 {months}개월로 줄이면, 마지막 처리 후 {months}개월이 지난 문의의 고객
              이름·연락처·원문이 매일 새벽 파기 작업에서 차례로 지워집니다. 지워진 내용은 되돌릴 수
              없습니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: 'destructive' })}
              onClick={() => {
                setConfirmShorten(false)
                void doSave()
              }}
            >
              줄여서 저장
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}

type CategoryRow = { key?: string; label: string; active: boolean }

function CategoriesTab({
  data,
  onSaved,
}: {
  data: SettingsData
  onSaved: (d: SettingsData) => void
}) {
  const [rows, setRows] = useState<CategoryRow[]>(data.categories)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const update = (i: number, patch: Partial<CategoryRow>) =>
    setRows((prev) => prev.map((r, idx) => (idx === i ? { ...r, ...patch } : r)))

  async function save() {
    if (rows.some((r) => r.label.trim() === '')) return setError('분류 이름을 모두 입력해 주세요.')
    setSaving(true)
    setError(null)
    const result = await saveSettings({
      categories: rows.map((r) => ({ ...r, label: r.label.trim() })),
    })
    setSaving(false)
    if (typeof result === 'string') return setError(result)
    toast.success('저장했습니다')
    setRows(result.categories)
    onSaved({ ...data, ...result })
  }

  return (
    <div className="space-y-4 text-sm">
      <p className="text-muted-foreground">
        AI가 문의를 이 분류로 나눕니다. 분류는 지울 수 없고, 쓰지 않으려면 꺼 주세요. 이미 붙은
        문의에는 영향이 없습니다.
      </p>
      <ul className="space-y-2">
        {rows.map((r, i) => {
          const fixed = r.key === FALLBACK_CATEGORY_KEY
          return (
            <li key={r.key ?? `new-${i}`} className="flex items-center gap-3">
              <Input
                aria-label={`분류 ${i + 1} 이름`}
                value={r.label}
                maxLength={30}
                onChange={(e) => update(i, { label: e.target.value })}
              />
              <Switch
                aria-label={`${r.label || '새 분류'} 사용`}
                checked={fixed ? true : r.active}
                disabled={fixed}
                onCheckedChange={(v) => update(i, { active: v })}
              />
              {fixed && (
                <span className="text-xs whitespace-nowrap text-muted-foreground">항상 사용</span>
              )}
            </li>
          )
        })}
      </ul>
      <Button
        variant="outline"
        size="sm"
        onClick={() => setRows((prev) => [...prev, { label: '', active: true }])}
      >
        <Plus aria-hidden /> 분류 추가
      </Button>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div>
        <Button onClick={save} disabled={saving}>
          {saving && <Loader2 className="animate-spin" aria-hidden />}
          저장
        </Button>
      </div>
    </div>
  )
}
