'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { CopyButton } from './inquiry-embed-code'

// signInquiryIdentity 와 같은 형식: payload JSON → base64url, HMAC-SHA256 → base64url
const SERVER_EXAMPLE = `import crypto from 'node:crypto'

function signIdentity(user, secret) {
  const iat = Math.floor(Date.now() / 1000)
  const claims = { v: 1, uid: String(user.id), name: user.name, email: user.email, iat, exp: iat + 600 }
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url')
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url')
  return \`\${payload}.\${sig}\` // 이 값을 로그인한 고객의 브라우저로만 내려 주세요
}`

const CLIENT_EXAMPLE = `// 서버에서 받은 서명값(token)으로 문의창을 엽니다
WorkdeckInquiry.identify(token)
WorkdeckInquiry.open()
WorkdeckInquiry.onIdentityExpired(async () => WorkdeckInquiry.identify(await fetchNewToken()))`

type Props = {
  formId: string
  initialEnabled: boolean
  initialRequired: boolean
  chatEnabled: boolean
  disabled?: boolean
}

export function InquiryIdentitySection({
  formId,
  initialEnabled,
  initialRequired,
  chatEnabled,
  disabled,
}: Props) {
  const [enabled, setEnabled] = useState(initialEnabled)
  const [required, setRequired] = useState(initialRequired)
  // 발급 응답에서만 받는 원문 — 상태에만 두고 화면을 벗어나면 사라진다
  const [secret, setSecret] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const url = `/api/d/inquiry/forms/${formId}/identity-key`

  async function call(method: 'POST' | 'DELETE' | 'PATCH', body?: unknown) {
    setBusy(true)
    try {
      const res = await fetch(url, {
        method,
        ...(body
          ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
          : {}),
      })
      if (!res.ok) {
        const error: unknown = await res.json().catch(() => null)
        toast.error(
          res.status === 400 &&
            error &&
            typeof error === 'object' &&
            'message' in error &&
            typeof error.message === 'string' &&
            error.message.trim()
            ? error.message
            : '처리하지 못했습니다. 잠시 후 다시 시도해 주세요.'
        )
        return null
      }
      return (await res.json()) as { secret?: string }
    } catch {
      toast.error('처리하지 못했습니다. 잠시 후 다시 시도해 주세요.')
      return null
    } finally {
      setBusy(false)
    }
  }

  async function issue() {
    if (
      enabled &&
      !window.confirm('다시 발급하면 이전 키로 만든 서명값은 바로 무효가 됩니다. 계속할까요?')
    )
      return
    const r = await call('POST')
    if (!r?.secret) return
    setSecret(r.secret)
    setEnabled(true)
  }

  async function remove() {
    if (
      !window.confirm('키를 삭제하면 로그인 확인이 꺼지고 서명값은 모두 무효가 됩니다. 삭제할까요?')
    )
      return
    if (!(await call('DELETE'))) return
    setSecret(null)
    setEnabled(false)
    setRequired(false)
  }

  async function toggleRequired(next: boolean) {
    if (await call('PATCH', { required: next })) setRequired(next)
  }

  return (
    <section className="space-y-3" aria-label="로그인 고객 확인">
      <h2 className="text-sm font-medium">로그인 고객 확인</h2>
      <p className="text-xs text-muted-foreground">
        회원 고유 ID(uid)는 필수, 이름·이메일을 넣으면 고객이 입력하지 않아도 됩니다. 서명값은 고객
        사이트 서버에서 만들고, 키는 서버에만 보관하세요.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {!enabled ? (
          <Button type="button" size="sm" disabled={disabled || busy} onClick={issue}>
            키 발급
          </Button>
        ) : (
          <>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled || busy}
              onClick={issue}
            >
              다시 발급
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled || busy}
              onClick={remove}
            >
              키 삭제
            </Button>
            <div className="ml-2 flex items-center gap-2">
              <Switch
                aria-label="로그인 확인 필수"
                checked={required}
                disabled={disabled || busy || (!chatEnabled && !required)}
                onCheckedChange={toggleRequired}
              />
              <span className="text-sm">로그인 확인 필수</span>
            </div>
          </>
        )}
      </div>
      {!chatEnabled && (
        <p className="text-xs text-muted-foreground">
          로그인 확인을 필수로 하려면 대화창을 켜고 먼저 저장해 주세요.
        </p>
      )}
      {secret && (
        <div role="status" className="space-y-1.5 rounded-md border bg-muted p-3">
          <p className="text-xs font-medium">
            지금만 볼 수 있습니다. 복사해 서버 환경 변수에 저장하세요.
          </p>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 rounded bg-background px-2 py-1.5 text-xs break-all">
              {secret}
            </code>
            <CopyButton label="키 복사" text={secret} />
          </div>
        </div>
      )}
      {enabled && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">서버에서 서명값 만들기(Node)</p>
          <pre className="overflow-x-auto rounded bg-muted p-2 text-xs">{SERVER_EXAMPLE}</pre>
          <p className="text-xs text-muted-foreground">브라우저에서 문의창 열기</p>
          <pre className="overflow-x-auto rounded bg-muted p-2 text-xs">{CLIENT_EXAMPLE}</pre>
        </div>
      )}
    </section>
  )
}
