'use client'

import { useCallback, useEffect, useState } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { Loader2, Mail } from 'lucide-react'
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
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { fetchWithMfa, redirectIfMfaRequired } from '@/lib/auth/mfa-client'

export type Mailbox = {
  id: string
  emailAddress: string
  status: 'ACTIVE' | 'REAUTH_REQUIRED'
  lastError: string | null
}

/** lastError 는 사유 코드만 저장된다 — 사람이 읽을 문구로 바꾼다 */
export function mailboxErrorText(code: string | null): string | null {
  if (!code) return null
  if (['invalid_grant', 'unauthorized', 'refresh_failed'].includes(code))
    return 'Gmail 인증이 만료되었습니다. 다시 연결해 주세요.'
  if (['forbidden', 'autherror', 'insufficientPermissions'].includes(code))
    return 'Gmail 권한이 없습니다. 다시 연결해 주세요.'
  if (code === 'rate_limited' || /limit/i.test(code))
    return 'Gmail 발송 한도에 도달했습니다. 잠시 뒤 다시 시도해 주세요.'
  return 'Gmail 연결 상태를 확인해 주세요.'
}

// ?gmail=<결과> 안내 문구
const OUTCOME: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: 'Gmail 메일함을 연결했습니다' },
  denied: { ok: false, text: 'Gmail 연결을 취소했습니다' },
  error: { ok: false, text: 'Gmail 연결에 실패했습니다. 잠시 뒤 다시 시도해 주세요' },
  scope_missing: { ok: false, text: '메일 보내기 권한을 허용해 주세요' },
  mfa_required: { ok: false, text: '2단계 인증을 마친 뒤 다시 연결해 주세요' },
  forbidden: { ok: false, text: '관리자만 메일함을 연결할 수 있습니다' },
  expired: { ok: false, text: '연결 시간이 지났습니다. 처음부터 다시 연결해 주세요' },
}

/** 화면 이동 — jsdom 의 location 은 가로챌 수 없어 테스트에서 이 함수를 대체한다 */
export const gmailNav = { go: (url: string) => window.location.assign(url) }

/** 응대 설정 공통 탭 — 발송 메일함(고객사 Gmail) 목록·연결·해제 */
export function InquiryMailboxCard() {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const [mailboxes, setMailboxes] = useState<Mailbox[] | null>(null)
  const [state, setState] = useState<'ok' | 'forbidden' | 'error'>('ok')
  const [busy, setBusy] = useState<string | null>(null)
  const [removing, setRemoving] = useState<Mailbox | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/d/inquiry/mailboxes')
      if (res.status === 403) return setState('forbidden')
      if (!res.ok) throw new Error()
      setMailboxes(((await res.json()) as { mailboxes: Mailbox[] }).mailboxes)
      setState('ok')
    } catch {
      setState('error')
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  // 연결 결과 토스트 — 한 번 보여 주고 주소에서 지운다
  const outcome = params.get('gmail')
  useEffect(() => {
    if (!outcome) return
    const o = OUTCOME[outcome]
    if (o) (o.ok ? toast.success : toast.error)(o.text)
    const next = new URLSearchParams(params.toString())
    next.delete('gmail')
    const qs = next.toString()
    router.replace(qs ? `${pathname}?${qs}` : pathname)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- outcome 이 바뀔 때만
  }, [outcome])

  async function connect(key: string) {
    setBusy(key)
    try {
      const res = await fetchWithMfa('/api/d/inquiry/gmail/install', { method: 'POST' })
      if (await redirectIfMfaRequired(res)) return
      const body = (await res.json().catch(() => null)) as { url?: string; message?: string } | null
      if (res.status === 503) return void toast.error('Gmail 연동이 아직 설정되지 않았습니다')
      if (!res.ok || !body?.url)
        return void toast.error(body?.message ?? '연결을 시작하지 못했습니다')
      // 심층 방어 — Google 동의 화면 주소로만 이동한다
      if (new URL(body.url).origin !== 'https://accounts.google.com')
        return void toast.error('연결을 시작하지 못했습니다')
      gmailNav.go(body.url)
    } catch {
      toast.error('네트워크 연결을 확인한 뒤 다시 시도해 주세요.')
    } finally {
      setBusy(null)
    }
  }

  async function remove(m: Mailbox) {
    setBusy(`del-${m.id}`)
    try {
      const res = await fetch(`/api/d/inquiry/mailboxes/${m.id}`, { method: 'DELETE' })
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { message?: string } | null
        return void toast.error(body?.message ?? '연결을 해제하지 못했습니다')
      }
      toast.success('연결을 해제했습니다')
      setRemoving(null)
      await load()
    } catch {
      toast.error('네트워크 연결을 확인한 뒤 다시 시도해 주세요.')
    } finally {
      setBusy(null)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-sm">
          <Mail className="size-4" aria-hidden /> 발송 메일함
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-xs text-muted-foreground">
          고객사 Gmail 주소로 답장을 보냅니다. 보낸 메일은 그 Gmail 보낸편지함에 남습니다.
        </p>
        {state === 'forbidden' && (
          <p className="text-muted-foreground">관리자만 메일함을 볼 수 있습니다.</p>
        )}
        {state === 'error' && (
          <p className="text-muted-foreground">메일함을 불러오지 못했습니다.</p>
        )}
        {state === 'ok' && mailboxes && mailboxes.length === 0 && (
          <p className="text-muted-foreground">연결된 메일함이 없습니다.</p>
        )}
        {state === 'ok' && mailboxes && mailboxes.length > 0 && (
          <ul className="divide-y rounded-md border">
            {mailboxes.map((m) => {
              const reauth = m.status === 'REAUTH_REQUIRED'
              const err = mailboxErrorText(m.lastError)
              return (
                <li
                  key={m.id}
                  className="flex flex-col gap-2 px-3 py-2 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium break-all">{m.emailAddress}</span>
                      {reauth ? (
                        <Badge
                          variant="outline"
                          className="border-amber-300 text-amber-700 dark:text-amber-400"
                        >
                          다시 연결 필요
                        </Badge>
                      ) : (
                        <Badge variant="secondary">연결됨</Badge>
                      )}
                    </div>
                    {err && <p className="text-xs text-muted-foreground">{err}</p>}
                  </div>
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy !== null}
                      onClick={() => connect(`re-${m.id}`)}
                    >
                      {busy === `re-${m.id}` && <Loader2 className="animate-spin" aria-hidden />}
                      다시 연결
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy !== null}
                      aria-label={`${m.emailAddress} 연결 해제`}
                      onClick={() => setRemoving(m)}
                    >
                      연결 해제
                    </Button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
        <Button size="sm" disabled={busy !== null} onClick={() => connect('new')}>
          {busy === 'new' && <Loader2 className="animate-spin" aria-hidden />}
          Gmail 연결
        </Button>
      </CardContent>

      <AlertDialog open={removing !== null} onOpenChange={(o) => !o && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>메일함 연결을 해제할까요?</AlertDialogTitle>
            <AlertDialogDescription>
              {removing?.emailAddress} 연결을 해제하면 이 메일함으로는 답장을 보낼 수 없고, 브랜드별
              발신 메일함 설정도 풀립니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy !== null}>취소</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy !== null}
              onClick={(e) => {
                e.preventDefault()
                if (removing) void remove(removing)
              }}
            >
              {busy?.startsWith('del-') && <Loader2 className="animate-spin" aria-hidden />}
              연결 해제
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  )
}
