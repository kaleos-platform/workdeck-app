'use client'

import { useCallback, useEffect, useState } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { ChevronDown, Copy, Loader2 } from 'lucide-react'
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
import { Button, buttonVariants } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { fetchWithMfa, redirectIfMfaRequired } from '@/lib/auth/mfa-client'

export type Mailbox = {
  id: string
  emailAddress: string
  sendAsAddress?: string | null
  status: 'ACTIVE' | 'REAUTH_REQUIRED'
  lastError: string | null
}

/** 메일함 표시 이름 — 발신 주소가 있으면 `발신 주소 (연결 계정 주소 계정)`, 없으면 연결 계정 주소 */
export function mailboxLabel(m: { emailAddress: string; sendAsAddress?: string | null }): string {
  return m.sendAsAddress ? `${m.sendAsAddress} (${m.emailAddress} 계정)` : m.emailAddress
}

/** 메일함별 발신 주소(답장 From 별칭) 입력·저장 — 서버가 Gmail 에 등록·인증된 주소인지 확인한다 */
function SendAsEditor({ mailbox, onSaved }: { mailbox: Mailbox; onSaved: () => Promise<void> }) {
  const [value, setValue] = useState(mailbox.sendAsAddress ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const id = `send-as-${mailbox.id}`

  async function save() {
    setSaving(true)
    setError(null)
    try {
      const res = await fetchWithMfa(`/api/d/inquiry/mailboxes/${mailbox.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sendAsAddress: value.trim() || null }),
      })
      if (await redirectIfMfaRequired(res)) return
      const body = (await res.json().catch(() => null)) as {
        message?: string
        sendAsAddress?: string | null
      } | null
      if (!res.ok) return void setError(body?.message ?? '발신 주소를 저장하지 못했습니다')
      // 서버가 연결 계정 주소와 같으면 비워 저장한다 — 입력칸도 저장된 값으로 맞춘다
      setValue(body?.sendAsAddress ?? '')
      toast.success('발신 주소를 저장했습니다')
      await onSaved()
    } catch {
      setError('네트워크 연결을 확인한 뒤 다시 시도해 주세요.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-xs">
        발신 주소
      </Label>
      <div className="flex gap-2">
        <Input
          id={id}
          type="email"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={mailbox.emailAddress}
          autoComplete="off"
          className="h-8"
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={saving || value.trim().toLowerCase() === (mailbox.sendAsAddress ?? '')}
          aria-label={`${mailbox.emailAddress} 발신 주소 저장`}
          onClick={() => void save()}
        >
          {saving && <Loader2 className="animate-spin" aria-hidden />}
          저장
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        연결한 Google 계정의 Gmail 「다른 주소에서 메일 보내기」에 등록·인증된 주소만 쓸 수
        있습니다. 비우면 연결 계정 주소로 보냅니다. 이미 연결된 메일함은 「다시 연결」을 한 번 해야
        확인할 수 있습니다.
      </p>
    </div>
  )
}

/** lastError 는 사유 코드만 저장된다 — 사람이 읽을 문구로 바꾼다 */
export function mailboxErrorText(code: string | null): string | null {
  if (!code) return null
  if (code === 'invalid_client') return 'Google 연동 정보(Client ID·Secret)를 확인해 주세요.'
  if (code === 'client_changed') return 'Google 연동 정보가 바뀌었습니다. 다시 연결해 주세요.'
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

export type GmailClientInfo = { clientId: string; hasSecret: boolean }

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
  // Google 연동 정보(ADMIN 만 응답에 포함) — 저장된 clientId 와 입력 폼 값
  const [gmail, setGmail] = useState<GmailClientInfo | null>(null)
  const [redirectUri, setRedirectUri] = useState('')
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const [confirmClient, setConfirmClient] = useState(false)
  // 사용자가 직접 펼치거나 접기 전에는 secret 이 저장돼 있으면 접고, 없으면 펼친다
  const [clientOpen, setClientOpen] = useState<boolean | null>(null)

  const load = useCallback(async () => {
    try {
      const [res, settingsRes] = await Promise.all([
        fetch('/api/d/inquiry/mailboxes'),
        fetch('/api/d/inquiry/settings'),
      ])
      if (res.status === 403) return setState('forbidden')
      if (!res.ok) throw new Error()
      setMailboxes(((await res.json()) as { mailboxes: Mailbox[] }).mailboxes)
      if (settingsRes.ok) {
        const s = (await settingsRes.json()) as {
          gmailClient?: GmailClientInfo | null
          gmailRedirectUri?: string
        }
        setGmail(s.gmailClient ?? null)
        setRedirectUri(s.gmailRedirectUri ?? '')
        setClientId((cur) => cur || s.gmailClient?.clientId || '')
      }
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

  // 저장된 clientId 와 다르게 바꾸면(연결된 메일함이 있을 때) 확인을 한 번 거친다
  function requestSaveClient() {
    const changing = gmail !== null && gmail.clientId !== clientId.trim()
    if (changing && (mailboxes?.length ?? 0) > 0) return setConfirmClient(true)
    void saveClient()
  }

  async function saveClient() {
    setConfirmClient(false)
    setBusy('client')
    try {
      const res = await fetchWithMfa('/api/d/inquiry/gmail/client', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: clientId.trim(),
          ...(clientSecret.trim() ? { clientSecret: clientSecret.trim() } : {}),
        }),
      })
      if (await redirectIfMfaRequired(res)) return
      const body = (await res.json().catch(() => null)) as { message?: string } | null
      if (!res.ok)
        return void toast.error(body?.message ?? 'Google 연동 정보를 저장하지 못했습니다')
      toast.success('Google 연동 정보를 저장했습니다')
      setClientSecret('')
      await load()
    } catch {
      toast.error('네트워크 연결을 확인한 뒤 다시 시도해 주세요.')
    } finally {
      setBusy(null)
    }
  }

  async function copyRedirectUri() {
    try {
      await navigator.clipboard.writeText(redirectUri)
      toast.success('리디렉션 URI를 복사했습니다')
    } catch {
      toast.error('복사하지 못했습니다. 직접 선택해 복사해 주세요')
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

  const googleSection = state === 'ok' && mailboxes && (
    <Collapsible
      open={clientOpen ?? !gmail?.hasSecret}
      onOpenChange={setClientOpen}
      className="space-y-3"
    >
      <h3 className="text-lg font-semibold">Google 연동 정보</h3>
      <CollapsibleTrigger asChild>
        <Button variant="ghost" size="sm" className="group -ml-2 h-auto py-1 text-xs">
          {gmail?.hasSecret
            ? `Client ID …${gmail.clientId.slice(-6)} 저장됨`
            : '아직 저장된 연동 정보가 없습니다'}
          <ChevronDown
            className="transition-transform group-data-[state=open]:rotate-180"
            aria-hidden
          />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor="gmail-client-id">Client ID</Label>
          <Input
            id="gmail-client-id"
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            placeholder="1234-abc.apps.googleusercontent.com"
            autoComplete="off"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="gmail-client-secret">Client secret</Label>
          <Input
            id="gmail-client-secret"
            type="password"
            value={clientSecret}
            onChange={(e) => setClientSecret(e.target.value)}
            placeholder={gmail?.hasSecret ? '저장됨 — 바꿀 때만 입력' : ''}
            autoComplete="new-password"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="gmail-redirect-uri">승인된 리디렉션 URI</Label>
          <div className="flex gap-2">
            <Input id="gmail-redirect-uri" value={redirectUri} readOnly />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void copyRedirectUri()}
            >
              <Copy aria-hidden /> 복사
            </Button>
          </div>
        </div>
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">Google에서 만드는 방법</summary>
          <ol className="mt-2 list-decimal space-y-1 pl-4">
            <li>Google Cloud 콘솔에서 프로젝트를 만들고 Gmail API를 사용 설정합니다.</li>
            <li>
              OAuth 동의 화면을 설정합니다. Google Workspace 계정이면 「내부(Internal)」를
              권장합니다(앱 검증이 필요 없고 토큰이 7일 만에 만료되지 않습니다). 외부라면 게시
              상태를 「프로덕션」으로 바꿔야 합니다. 데이터 액세스 범위에 gmail.send 와 (발신 주소를
              쓸 때) gmail.settings.basic 을 추가합니다.
            </li>
            <li>
              사용자 인증 정보에서 OAuth 클라이언트 ID(웹 애플리케이션)를 만들고, 위 승인된 리디렉션
              URI를 등록합니다.
            </li>
            <li>발급된 Client ID와 Client secret을 위에 붙여넣고 저장합니다.</li>
          </ol>
        </details>
        <Button size="sm" disabled={busy !== null || !clientId.trim()} onClick={requestSaveClient}>
          {busy === 'client' && <Loader2 className="animate-spin" aria-hidden />}
          연동 정보 저장
        </Button>
      </CollapsibleContent>
    </Collapsible>
  )

  return (
    <div className="space-y-5 text-sm">
      <section className="space-y-3" aria-label="발송 메일함">
        <h3 className="text-lg font-semibold">발송 메일함</h3>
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
                          className="border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-400"
                        >
                          다시 연결 필요
                        </Badge>
                      ) : (
                        <Badge variant="secondary">연결됨</Badge>
                      )}
                    </div>
                    {err && <p className="text-xs text-muted-foreground">{err}</p>}
                    <SendAsEditor
                      key={`${m.id}:${m.sendAsAddress ?? ''}`}
                      mailbox={m}
                      onSaved={load}
                    />
                  </div>
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy !== null || !gmail?.hasSecret}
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
        {state === 'ok' && !gmail?.hasSecret && (
          <p className="text-xs text-muted-foreground">
            Google 연동 정보를 저장하면 Gmail을 연결할 수 있습니다.
          </p>
        )}
        <Button
          size="sm"
          disabled={busy !== null || !gmail?.hasSecret}
          onClick={() => connect('new')}
        >
          {busy === 'new' && <Loader2 className="animate-spin" aria-hidden />}
          Gmail 연결
        </Button>
      </section>
      {googleSection && (
        <>
          <Separator />
          {googleSection}
        </>
      )}
      <AlertDialog open={removing !== null} onOpenChange={(o) => !o && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>메일함 연결을 해제할까요?</AlertDialogTitle>
            <AlertDialogDescription>
              {removing?.emailAddress} 연결을 해제하면 이 메일함으로는 답장을 보낼 수 없고, 브랜드별
              발신 메일함 설정도 풀립니다. 워크덱은 Google 쪽 접근 권한을 철회하지 않으니, Google
              계정 → 보안 → 서드파티 앱에서 직접 철회해 주세요.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy !== null}>취소</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: 'destructive' })}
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

      <AlertDialog open={confirmClient} onOpenChange={setConfirmClient}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Client ID를 바꿀까요?</AlertDialogTitle>
            <AlertDialogDescription>
              연결된 메일함은 다시 연결해야 합니다. 다시 연결하기 전까지 답장을 보낼 수 없습니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault()
                void saveClient()
              }}
            >
              바꾸고 저장
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
