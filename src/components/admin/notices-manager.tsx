'use client'

import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { ServiceNoticeBanner } from '@/components/layout/service-notice-banner'
import { fetchWithMfa } from '@/lib/auth/mfa-client'
import type { ServiceNoticeLevel } from '@/generated/prisma/enums'

export type NoticeRow = {
  id: string
  level: ServiceNoticeLevel
  message: string
  linkUrl: string | null
  startsAt: string
  endsAt: string | null
  active: boolean
  updatedAt: string
}

const LEVEL_LABEL: Record<ServiceNoticeLevel, string> = {
  INFO: '안내',
  WARNING: '주의',
  OUTAGE: '장애',
}

const fmt = (iso: string) =>
  new Date(iso).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' })

// ISO(UTC) ↔ <input type="datetime-local">(브라우저 로컬 시각)
const toLocalInput = (iso: string | null) => {
  if (!iso) return ''
  const d = new Date(iso)
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}
const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null)

function statusOf(
  n: NoticeRow,
  now: number
): { label: string; variant: 'default' | 'secondary' | 'outline' } {
  if (!n.active) return { label: '꺼짐', variant: 'outline' }
  if (new Date(n.startsAt).getTime() > now) return { label: '예약', variant: 'secondary' }
  if (n.endsAt && new Date(n.endsAt).getTime() <= now) return { label: '종료', variant: 'outline' }
  return { label: '표시 중', variant: 'default' }
}

async function send(url: string, method: string, body?: unknown): Promise<string | null> {
  try {
    const res = await fetchWithMfa(url, {
      method,
      ...(body
        ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
        : {}),
    })
    if (res.ok) return null
    const data = await res.json().catch(() => null)
    return data?.message ?? '요청을 처리하지 못했습니다'
  } catch {
    return '요청을 처리하지 못했습니다'
  }
}

const EMPTY = {
  level: 'INFO' as ServiceNoticeLevel,
  message: '',
  linkUrl: '',
  startsAt: '',
  endsAt: '',
  active: true,
}

export function NoticesManager({ notices }: { notices: NoticeRow[] }) {
  const router = useRouter()
  const [editingId, setEditingId] = useState<string | null>(null)
  const [form, setForm] = useState(EMPTY)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [deleting, setDeleting] = useState<NoticeRow | null>(null)
  // 상태(예약·표시 중) 기준 시각. 저장 뒤 갱신해야 방금 만든 공지가 「예약」으로 보이지 않는다
  const [now, setNow] = useState(() => Date.now())

  const set = <K extends keyof typeof EMPTY>(k: K, v: (typeof EMPTY)[K]) =>
    setForm((f) => ({ ...f, [k]: v }))

  const preview = useMemo(
    () =>
      form.message.trim()
        ? {
            id: 'preview',
            level: form.level,
            message: form.message.trim(),
            linkUrl: form.linkUrl.trim() || null,
            updatedAt: 'preview',
          }
        : null,
    [form.level, form.message, form.linkUrl]
  )

  const run = async (p: Promise<string | null>, after?: () => void) => {
    setPending(true)
    setError(null)
    const err = await p
    setPending(false)
    if (err) return setError(err)
    after?.()
    setNow(Date.now())
    router.refresh()
  }

  const reset = () => {
    setEditingId(null)
    setForm(EMPTY)
  }

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    const body = {
      level: form.level,
      message: form.message.trim(),
      linkUrl: form.linkUrl.trim() || null,
      startsAt: fromLocalInput(form.startsAt) ?? undefined,
      endsAt: fromLocalInput(form.endsAt),
      active: form.active,
    }
    run(
      editingId
        ? send(`/api/admin/notices/${editingId}`, 'PATCH', body)
        : send('/api/admin/notices', 'POST', body),
      reset
    )
  }

  const edit = (n: NoticeRow) => {
    setEditingId(n.id)
    setError(null)
    setForm({
      level: n.level,
      message: n.message,
      linkUrl: n.linkUrl ?? '',
      startsAt: toLocalInput(n.startsAt),
      endsAt: toLocalInput(n.endsAt),
      active: n.active,
    })
  }

  return (
    <div className="space-y-8">
      <form onSubmit={submit} className="space-y-4 rounded-lg border p-4 md:p-6">
        <h2 className="text-lg font-semibold">{editingId ? '공지 수정' : '새 공지'}</h2>
        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="notice-level">단계</Label>
            <Select value={form.level} onValueChange={(v) => set('level', v as ServiceNoticeLevel)}>
              <SelectTrigger id="notice-level" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="INFO">안내 (닫기 가능)</SelectItem>
                <SelectItem value="WARNING">주의 (닫기 가능)</SelectItem>
                <SelectItem value="OUTAGE">장애 (닫기 불가)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="notice-link">자세히 보기 링크 (https, 선택)</Label>
            <Input
              id="notice-link"
              type="url"
              inputMode="url"
              placeholder="https://"
              value={form.linkUrl}
              onChange={(e) => set('linkUrl', e.target.value)}
            />
          </div>
        </div>
        <div className="space-y-2">
          <Label htmlFor="notice-message">
            메시지 <span className="text-muted-foreground">({form.message.length}/200)</span>
          </Label>
          <Input
            id="notice-message"
            required
            maxLength={200}
            value={form.message}
            onChange={(e) => set('message', e.target.value)}
          />
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="notice-starts">시작 (비우면 지금)</Label>
            <Input
              id="notice-starts"
              type="datetime-local"
              value={form.startsAt}
              onChange={(e) => set('startsAt', e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="notice-ends">종료 (비우면 직접 끌 때까지)</Label>
            <Input
              id="notice-ends"
              type="datetime-local"
              value={form.endsAt}
              onChange={(e) => set('endsAt', e.target.value)}
            />
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Switch
            id="notice-active"
            checked={form.active}
            onCheckedChange={(v) => set('active', v)}
          />
          <Label htmlFor="notice-active">켜기</Label>
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex gap-2">
          <Button type="submit" disabled={pending || !form.message.trim()}>
            {editingId ? '저장' : '공지 등록'}
          </Button>
          {editingId && (
            <Button type="button" variant="outline" onClick={reset}>
              취소
            </Button>
          )}
        </div>
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">미리보기</p>
          <div className="overflow-hidden rounded-md border">
            {preview ? (
              <ServiceNoticeBanner initial={preview} poll={false} />
            ) : (
              <p className="px-4 py-2 text-sm text-muted-foreground">메시지를 입력하면 보입니다.</p>
            )}
          </div>
        </div>
      </form>

      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>상태</TableHead>
              <TableHead>단계</TableHead>
              <TableHead>메시지</TableHead>
              <TableHead>기간</TableHead>
              <TableHead className="text-right">관리</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {notices.length === 0 && (
              <TableRow>
                <TableCell colSpan={5} className="text-center text-muted-foreground">
                  등록된 공지가 없습니다.
                </TableCell>
              </TableRow>
            )}
            {notices.map((n) => {
              const st = statusOf(n, now)
              return (
                <TableRow key={n.id}>
                  <TableCell>
                    <Badge variant={st.variant}>{st.label}</Badge>
                  </TableCell>
                  <TableCell>{LEVEL_LABEL[n.level]}</TableCell>
                  <TableCell className="min-w-64 break-words whitespace-normal">
                    {n.message}
                  </TableCell>
                  <TableCell className="text-sm whitespace-nowrap text-muted-foreground">
                    {fmt(n.startsAt)} ~ {n.endsAt ? fmt(n.endsAt) : '무기한'}
                  </TableCell>
                  <TableCell className="space-x-2 text-right whitespace-nowrap">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={pending}
                      onClick={() =>
                        run(send(`/api/admin/notices/${n.id}`, 'PATCH', { active: !n.active }))
                      }
                    >
                      {n.active ? '끄기' : '켜기'}
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => edit(n)}>
                      수정
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setDeleting(n)}>
                      삭제
                    </Button>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>

      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>공지를 삭제할까요?</AlertDialogTitle>
            <AlertDialogDescription>{deleting?.message}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              onClick={() =>
                deleting &&
                run(send(`/api/admin/notices/${deleting.id}`, 'DELETE'), () => setDeleting(null))
              }
            >
              삭제
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
