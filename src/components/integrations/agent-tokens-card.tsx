'use client'

import { useCallback, useEffect, useState } from 'react'
import { KeyRound } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { fetchWithMfa, redirectIfMfaRequired } from '@/lib/auth/mfa-client'
import { SCOPES, isDeckWriteScope } from '@/lib/agent/identity/principal'
import { flaggedTokenExpiry } from '@/lib/integrations/attention'
import { CopyCodeBlock } from './copy-code-block'
import {
  AgentMessengerSettings,
  type MessengerAgent,
  type MessengerMember,
} from './agent-messenger-settings'
import { CLAUDE_CODE_CMD, MCP_URL } from './mcp-guide-card'

type Token = {
  id: string
  createdAt: string
  lastUsedAt: string | null
  expiresAt: string | null
  revokedAt: string | null
}
type Agent = {
  id: string
  name: string
  kind: 'agent' | 'integration'
  scopes: string[]
  status: 'ACTIVE' | 'DISABLED'
  // 쓰기 scope 별 부여자 — 바로 실행 게이트의 근거. 없으면 아직 부여자 기록이 없는 기존 쓰기 권한.
  writeGrants?: Record<string, { userId: string; at: string; name: string | null }>
  tokens: Token[]
} & Partial<Omit<MessengerAgent, 'id' | 'name'>>
// 발급 직후 한 번만 보여 줄 토큰 — 대화상자를 닫으면 버린다.
type Issued = { agentId: string; token: string | null }
type EditTarget = { mode: 'create' } | { mode: 'scopes'; agent: Agent }

const NET_ERR = '네트워크 오류로 요청하지 못했습니다.'
const KIND_LABEL = { agent: '에이전트', integration: '연동 계정' } as const
// 업무별 읽기/쓰기. 쓰기는 워크덱 안에서 끝나는 작업만 바로 실행하고 외부 반영은 승인을 거친다.
const DECK_ROWS = [
  { key: 'sellerhub', label: '브랜드 운영' },
  { key: 'finance', label: '재무 관리' },
  { key: 'ads', label: '쿠팡 광고 관리' },
  { key: 'meta', label: '메타 광고' },
  { key: 'google', label: '구글 마케팅' },
  { key: 'naver', label: '네이버 광고' },
  { key: 'sc', label: '세일즈 콘텐츠' },
  { key: 'hiring', label: '모집 관리' },
  { key: 'inquiry', label: '문의 관리' },
  // 회사 관리(company:read)는 공개(released) 때 추가 — 비공개 deck 이름을 전체 사용자 설정에 보이지 않게.
  { key: 'feedback', label: 'Workdeck 의견 보내기' }, // 쓰기만
]
const WRITE_LABEL = '쓰기(워크덱 안 작업은 바로 실행, 외부 반영은 승인)'
const SAVE_NOTICE =
  '저장하면 체크된 쓰기 권한이 바로 실행으로 동작하고 저장한 분 이름으로 기록됩니다.'
const NO_GRANT_NOTE = '다시 저장하면 바로 실행으로 바뀝니다'
const hasScope = (s: string) => (SCOPES as readonly string[]).includes(s)
// 비밀값 권한 — secret:env(개발 키 wd run)는 에이전트에게만 노출한다(연동 계정에는 ENV 비밀값을 주지 않는다).
const SECRET_SCOPES = [
  { scope: 'secret:read', label: '읽기', ariaLabel: '비밀값 읽기' },
  {
    scope: 'secret:write',
    label: '쓰기(외부 API 호출은 OWNER 승인)',
    ariaLabel: '비밀값 쓰기(외부 API 호출은 OWNER 승인)',
  },
  { scope: 'secret:env', label: '개발 키(wd run)', ariaLabel: '개발 키(wd run)', agentOnly: true },
]
// 쓰기 scope 옆에 보여 줄 부여자 문구.
function grantNote(a: Pick<Agent, 'writeGrants'>, scope: string): string {
  const g = a.writeGrants?.[scope]
  return g ? `${g.name ?? '관리자'}님이 부여` : NO_GRANT_NOTE
}
const fmt = (d: string | null) => (d ? new Date(d).toLocaleDateString('ko-KR') : '-')
const tokenState = (t: Token) =>
  t.revokedAt ? '폐기' : t.expiresAt && new Date(t.expiresAt) < new Date() ? '만료' : '활성'
// 토큰을 명령에 직접 넣으면 셸 기록에 남는다 — 환경변수로 넘긴다.
const CONFIG_SNIPPET = `export WORKDECK_AGENT_TOKEN='<위 토큰>'\n${CLAUDE_CODE_CMD} --header "Authorization: Bearer $WORKDECK_AGENT_TOKEN"`

export function AgentTokensCard({
  onChanged,
  embedded = false,
}: {
  onChanged?: () => void
  embedded?: boolean
}) {
  const [spaceId, setSpaceId] = useState<string | null>(null)
  const [agents, setAgents] = useState<Agent[]>([])
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [edit, setEdit] = useState<EditTarget | null>(null)
  const [issue, setIssue] = useState<Issued | null>(null)
  const [messenger, setMessenger] = useState<Agent | null>(null)
  const [members, setMembers] = useState<MessengerMember[]>([])
  // 쓰기 대상(spaceId)과 같은 응답의 이름 — 다른 탭에서 전환해도 표시와 대상이 어긋나지 않는다.
  const [spaceName, setSpaceName] = useState<string | null>(null)

  const load = useCallback(async () => {
    setError(null)
    try {
      const res = await fetch('/api/spaces/members')
      const body = await res.json().catch(() => null)
      if (!res.ok) return setError(body?.message ?? '에이전트 목록을 불러오지 못했습니다')
      setSpaceId(body.spaceId)
      setSpaceName(body.spaceName ?? null)
      setMembers(body.members ?? [])
      const ar = await fetch(`/api/spaces/${body.spaceId}/agents`)
      const ab = await ar.json().catch(() => null)
      if (!ar.ok) return setError(ab?.message ?? '에이전트 목록을 불러오지 못했습니다')
      setAgents(ab.agents)
    } catch {
      setError(NET_ERR)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  // 변경 뒤에는 탭의 확인 필요 건수도 다시 계산한다.
  async function refresh() {
    await load()
    onChanged?.()
  }

  // 변경 요청 공통 — MFA 필요하면 단계 인증으로, 실패하면 메시지, 성공하면 응답 본문.
  async function mutate(path: string, init: RequestInit, failMessage: string) {
    setError(null)
    setPending(true)
    try {
      const res = await fetchWithMfa(`/api/spaces/${spaceId}/agents${path}`, {
        headers: { 'Content-Type': 'application/json' },
        ...init,
      })
      if (await redirectIfMfaRequired(res)) return null
      const body = await res.json().catch(() => null)
      if (!res.ok) {
        setError(body?.message ?? failMessage)
        return null
      }
      return body ?? {}
    } catch {
      setError(NET_ERR)
      return null
    } finally {
      setPending(false)
    }
  }

  async function toggle(a: Agent, on: boolean) {
    const body = { status: on ? 'ACTIVE' : 'DISABLED' }
    if (
      await mutate(
        `/${a.id}`,
        { method: 'PATCH', body: JSON.stringify(body) },
        '상태를 바꾸지 못했습니다'
      )
    )
      await refresh()
  }

  async function revoke(a: Agent, t: Token) {
    if (!confirm(`${a.name}의 토큰을 폐기할까요? 이 토큰을 쓰는 연결은 즉시 끊깁니다.`)) return
    if (await mutate(`/${a.id}/tokens/${t.id}`, { method: 'DELETE' }, '토큰을 폐기하지 못했습니다'))
      await refresh()
  }

  async function saveAgent(name: string, kind: Agent['kind'], scopes: string[]) {
    const ok =
      edit?.mode === 'scopes'
        ? await mutate(
            `/${edit.agent.id}`,
            { method: 'PATCH', body: JSON.stringify({ scopes }) },
            '권한을 저장하지 못했습니다'
          )
        : await mutate(
            '',
            { method: 'POST', body: JSON.stringify({ name: name.trim(), kind, scopes }) },
            '에이전트를 추가하지 못했습니다'
          )
    if (!ok) return
    setEdit(null)
    await refresh()
  }

  async function saveMessenger(body: Record<string, unknown>) {
    if (!messenger) return
    const ok = await mutate(
      `/${messenger.id}`,
      { method: 'PATCH', body: JSON.stringify(body) },
      '메신저 설정을 저장하지 못했습니다'
    )
    if (!ok) return
    setMessenger(null)
    await refresh()
  }

  async function issueToken(days: number) {
    if (!issue) return
    const body = await mutate(
      `/${issue.agentId}/tokens`,
      { method: 'POST', body: JSON.stringify({ expiresInDays: days }) },
      '토큰을 발급하지 못했습니다'
    )
    if (!body) return
    setIssue({ agentId: issue.agentId, token: body.token })
    // 1회용 토큰이 보이는 동안 서버 새로고침을 하지 않는다 — 대화상자를 닫을 때 건수를 갱신한다.
    await load()
  }

  return (
    <Card className={embedded ? 'border-0 bg-transparent py-0 shadow-none' : undefined}>
      {!embedded && (
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <KeyRound className="h-5 w-5" />
            에이전트·토큰 관리
          </CardTitle>
          <CardDescription>
            외부 에이전트와 연동 계정을 등록하고, 권한(scope)과 MCP 접속 토큰을 관리합니다.
          </CardDescription>
        </CardHeader>
      )}
      <CardContent className={embedded ? 'space-y-4 px-0 text-sm' : 'space-y-4 text-sm'}>
        {error && <p className="text-destructive">{error}</p>}
        <div>
          <Button size="sm" onClick={() => setEdit({ mode: 'create' })} disabled={!spaceId}>
            에이전트 추가
          </Button>
        </div>
        {agents.length === 0 && (
          <p className="text-muted-foreground">등록된 에이전트가 없습니다.</p>
        )}
        {agents.map((a) => (
          <div key={a.id} className="space-y-3 rounded-md border p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="font-medium">{a.name}</span>
                <Badge variant="outline">{KIND_LABEL[a.kind]}</Badge>
              </div>
              <div className="flex items-center gap-2">
                <Label htmlFor={`agent-${a.id}`} className="text-muted-foreground">
                  {a.status === 'ACTIVE' ? '활성' : '비활성'}
                </Label>
                <Switch
                  id={`agent-${a.id}`}
                  checked={a.status === 'ACTIVE'}
                  onCheckedChange={(v) => toggle(a, v)}
                  disabled={pending}
                  aria-label={`${a.name} 활성`}
                />
              </div>
            </div>
            <div className="flex flex-wrap gap-1">
              {a.scopes.length === 0 && <span className="text-muted-foreground">권한 없음</span>}
              {a.scopes.map((s) => (
                <Badge key={s} variant="secondary" className="font-mono text-xs">
                  {s}
                </Badge>
              ))}
            </div>
            {a.scopes.some((x) => isDeckWriteScope(x)) && (
              <ul className="space-y-0.5 text-xs text-muted-foreground">
                {a.scopes
                  .filter((x) => isDeckWriteScope(x))
                  .map((x) => (
                    <li key={x}>
                      <span className="font-mono">{x}</span> · {grantNote(a, x)}
                    </li>
                  ))}
              </ul>
            )}
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => setEdit({ mode: 'scopes', agent: a })}
              >
                권한 수정
              </Button>
              {a.kind === 'agent' && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setError(null)
                    setMessenger(a)
                  }}
                >
                  메신저 설정
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                onClick={() => setIssue({ agentId: a.id, token: null })}
                disabled={a.status !== 'ACTIVE'}
              >
                토큰 발급
              </Button>
            </div>
            {a.tokens.length > 0 && (
              <table className="w-full text-left text-xs">
                <thead className="text-muted-foreground">
                  <tr>
                    <th className="py-1 font-normal">발급일</th>
                    <th className="py-1 font-normal">마지막 사용</th>
                    <th className="py-1 font-normal">만료</th>
                    <th className="py-1 font-normal">상태</th>
                    <th />
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {a.tokens.map((t) => {
                    const state = tokenState(t)
                    const flagged =
                      a.status === 'ACTIVE'
                        ? flaggedTokenExpiry(a.tokens.filter((x) => !x.revokedAt))
                        : null
                    return (
                      <tr
                        key={t.id}
                        className={
                          flagged &&
                          t.expiresAt &&
                          new Date(t.expiresAt).getTime() === flagged.getTime()
                            ? 'bg-muted font-medium'
                            : undefined
                        }
                      >
                        <td className="py-1">{fmt(t.createdAt)}</td>
                        <td className="py-1">{fmt(t.lastUsedAt)}</td>
                        <td className="py-1">{fmt(t.expiresAt)}</td>
                        <td className="py-1">{state}</td>
                        <td className="py-1 text-right">
                          {state === '활성' && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => revoke(a, t)}
                              disabled={pending}
                            >
                              폐기
                            </Button>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          </div>
        ))}
      </CardContent>

      {edit && (
        <AgentDialog
          key={edit.mode === 'scopes' ? edit.agent.id : 'create'}
          target={edit}
          pending={pending}
          onClose={() => setEdit(null)}
          onSave={saveAgent}
        />
      )}
      {messenger && (
        <AgentMessengerSettings
          key={messenger.id}
          agent={{
            id: messenger.id,
            name: messenger.name,
            executor: messenger.executor ?? 'workdeck',
            persona: messenger.persona ?? null,
            model: messenger.model ?? null,
            callWord: messenger.callWord ?? null,
            iconUrl: messenger.iconUrl ?? null,
            restrictMembers: messenger.restrictMembers ?? false,
            allowedUserIds: messenger.allowedUserIds ?? [],
          }}
          members={members}
          pending={pending}
          error={error}
          onClose={() => setMessenger(null)}
          onSave={saveMessenger}
        />
      )}
      {issue && (
        <IssueDialog
          spaceName={spaceName}
          token={issue.token}
          pending={pending}
          onClose={() => {
            setIssue(null)
            onChanged?.()
          }}
          onIssue={issueToken}
        />
      )}
    </Card>
  )
}

function AgentDialog({
  target,
  pending,
  onClose,
  onSave,
}: {
  target: EditTarget
  pending: boolean
  onClose: () => void
  onSave: (name: string, kind: Agent['kind'], scopes: string[]) => void
}) {
  const creating = target.mode === 'create'
  const [name, setName] = useState('')
  const [kind, setKind] = useState<Agent['kind']>('agent')
  const [scopes, setScopes] = useState<string[]>(creating ? [] : target.agent.scopes)
  const effKind = creating ? kind : target.agent.kind
  const secretRows = SECRET_SCOPES.filter((r) => !r.agentOnly || effKind === 'agent')
  // 연동 계정으로 바꿨다면 숨겨진 에이전트 전용 권한을 보내지 않는다.
  const saveScopes = effKind === 'agent' ? scopes : scopes.filter((s) => s !== 'secret:env')
  const flip = (s: string, on: boolean) =>
    setScopes((prev) => (on ? [...prev, s] : prev.filter((x) => x !== s)))

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      {/* 제목·닫기·저장은 고정, 권한 목록만 안에서 스크롤(모바일에서 행이 길어짐) */}
      <DialogContent className="flex max-h-[90dvh] flex-col">
        <DialogHeader>
          <DialogTitle>
            {creating ? '에이전트 추가' : `권한 수정 — ${target.agent.name}`}
          </DialogTitle>
          <DialogDescription>{SAVE_NOTICE}</DialogDescription>
        </DialogHeader>
        <div className="-mx-1 min-h-0 flex-1 space-y-4 overflow-y-auto px-1 text-sm">
          {creating && (
            <div className="flex flex-wrap gap-2">
              <Input
                className="flex-1"
                placeholder="이름"
                aria-label="에이전트 이름"
                maxLength={60}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <Select value={kind} onValueChange={(v) => setKind(v as Agent['kind'])}>
                <SelectTrigger className="w-32" aria-label="종류">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="agent">{KIND_LABEL.agent}</SelectItem>
                  <SelectItem value="integration">{KIND_LABEL.integration}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="space-y-2">
            <div className="hidden grid-cols-[8rem_5rem_1fr] items-center gap-x-2 text-xs text-muted-foreground sm:grid">
              <span />
              <span>읽기</span>
              <span>{WRITE_LABEL}</span>
            </div>
            <p className="text-xs break-keep text-muted-foreground sm:hidden">
              쓰기: 워크덱 안 작업은 바로 실행, 외부 반영은 승인 후 실행
            </p>
            {DECK_ROWS.map((d) => {
              const read = `${d.key}:read`
              const write = `${d.key}:write`
              return (
                <div
                  key={d.key}
                  className="space-y-1 border-b pb-1 text-sm sm:grid sm:grid-cols-[8rem_5rem_1fr] sm:items-center sm:space-y-0 sm:gap-x-2 sm:border-0 sm:pb-0"
                >
                  <span className="block">{d.label}</span>
                  <div className="grid grid-cols-2 gap-2 sm:contents">
                    {hasScope(read) ? (
                      <label className="flex min-h-11 items-center gap-2 sm:min-h-0">
                        <Checkbox
                          aria-label={`${d.label} 읽기`}
                          checked={scopes.includes(read)}
                          onCheckedChange={(v) => flip(read, v === true)}
                        />
                        <span className="sm:sr-only">읽기</span>
                      </label>
                    ) : (
                      <span />
                    )}
                    {hasScope(write) ? (
                      <div className="flex flex-col sm:flex-row sm:items-center sm:gap-2">
                        <label className="flex min-h-11 items-center gap-2 sm:min-h-0">
                          <Checkbox
                            aria-label={`${d.label} 쓰기`}
                            checked={scopes.includes(write)}
                            onCheckedChange={(v) => flip(write, v === true)}
                          />
                          <span className="sm:sr-only">쓰기</span>
                        </label>
                        {!creating &&
                          isDeckWriteScope(write) &&
                          target.agent.scopes.includes(write) &&
                          scopes.includes(write) && (
                            <span className="text-xs break-keep text-muted-foreground">
                              {grantNote(target.agent, write)}
                            </span>
                          )}
                      </div>
                    ) : (
                      <span />
                    )}
                  </div>
                </div>
              )
            })}
          </div>
          <div className="space-y-2">
            <p className="font-medium">비밀값</p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {secretRows.map((r) => (
                <label
                  key={r.scope}
                  className="flex min-h-11 items-center gap-2 text-xs sm:min-h-0"
                >
                  <Checkbox
                    aria-label={r.ariaLabel}
                    checked={scopes.includes(r.scope)}
                    onCheckedChange={(v) => flip(r.scope, v === true)}
                  />
                  {r.label}
                </label>
              ))}
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            취소
          </Button>
          <Button
            onClick={() => onSave(name, kind, saveScopes)}
            disabled={pending || (creating && !name.trim())}
          >
            저장
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function IssueDialog({
  spaceName,
  token,
  pending,
  onClose,
  onIssue,
}: {
  spaceName: string | null
  token: string | null
  pending: boolean
  onClose: () => void
  onIssue: (days: number) => void
}) {
  const [days, setDays] = useState('90')
  const [copied, setCopied] = useState(false)

  async function copy() {
    if (!token) return
    try {
      await navigator.clipboard.writeText(token)
      setCopied(true)
    } catch {
      // 클립보드를 못 쓰면 읽기 전용 입력에서 직접 복사한다.
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{spaceName ? `「${spaceName}」 토큰 발급` : '토큰 발급'}</DialogTitle>
          <DialogDescription>
            MCP 클라이언트가 이 에이전트로 접속할 때 쓰는 토큰입니다.
          </DialogDescription>
        </DialogHeader>
        {token ? (
          <div className="space-y-3 text-sm">
            <p className="font-medium text-destructive">이 창을 닫으면 다시 볼 수 없습니다.</p>
            <div className="flex gap-2">
              <Input
                readOnly
                aria-label="발급된 토큰"
                className="font-mono text-xs"
                value={token}
                onFocus={(e) => e.currentTarget.select()}
              />
              <Button variant="outline" onClick={copy}>
                {copied ? '복사됨' : '복사'}
              </Button>
            </div>
            <div className="space-y-1.5">
              <p className="font-medium">MCP 서버 URL</p>
              <CopyCodeBlock code={MCP_URL} />
            </div>
            <div className="space-y-1.5">
              <p className="font-medium">Claude Code 예시</p>
              <CopyCodeBlock code={CONFIG_SNIPPET} />
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2 text-sm">
            <span>만료</span>
            <Select value={days} onValueChange={setDays}>
              <SelectTrigger className="w-32" aria-label="만료 기간">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="30">30일</SelectItem>
                <SelectItem value="90">90일</SelectItem>
                <SelectItem value="365">365일</SelectItem>
              </SelectContent>
            </Select>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            닫기
          </Button>
          {!token && (
            <Button onClick={() => onIssue(Number(days))} disabled={pending}>
              발급
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
