'use client'

import { useEffect, useState, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { toast } from 'sonner'
import { Checkbox } from '@/components/ui/checkbox'
import { fetchWithMfa } from '@/lib/auth/mfa-client'
import { buildAppUrl } from '@/lib/domain'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

type SpaceMembership = {
  spaceId: string
  spaceName: string
  spaceType: string
  role: 'OWNER' | 'ADMIN' | 'MEMBER'
  memberCount: number
  joinedAt: string
  activeDeckAppIds: string[]
  subscription: {
    status: string
    exemptFlag: boolean
    currentPeriodEnd: string | null
  } | null
}

type AdminUserDetail = {
  id: string
  email: string
  name: string | null
  avatarUrl: string | null
  createdAt: string
  isOperator: boolean
  mfaRequired: boolean
  totpEnrolled: boolean | null
  spaceMemberships: SpaceMembership[]
}

type AuthInfo = { bannedUntil: string | null; lastSignInAt: string | null } | null

function isCurrentlyBanned(bannedUntil: string | null): boolean {
  if (!bannedUntil) return false
  return new Date(bannedUntil).getTime() > Date.now()
}

export function UserDetail({ userId }: { userId: string }) {
  const router = useRouter()
  const [user, setUser] = useState<AdminUserDetail | null>(null)
  const [authInfo, setAuthInfo] = useState<AuthInfo>(null)
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)
  const [banPending, setBanPending] = useState(false)
  const [mfaPending, setMfaPending] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleteConfirmEmail, setDeleteConfirmEmail] = useState('')
  const [deletePending, setDeletePending] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [addSpaceId, setAddSpaceId] = useState('')
  const [addRole, setAddRole] = useState<'ADMIN' | 'MEMBER'>('ADMIN')
  const [addPending, setAddPending] = useState(false)
  const [newSpaceName, setNewSpaceName] = useState('')
  const [enableRecruiting, setEnableRecruiting] = useState(true)
  const [createPending, setCreatePending] = useState(false)
  const [createResult, setCreateResult] = useState<{ spaceId: string; message: string } | null>(
    null
  )
  const [blockingSpaces, setBlockingSpaces] = useState<{ id: string; name: string }[]>([])

  const [resetOpen, setResetOpen] = useState(false)
  const [resetPending, setResetPending] = useState(false)
  const [resetReason, setResetReason] = useState('')
  const [resetEvidence, setResetEvidence] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetch(`/api/admin/users/${userId}`)
    if (res.status === 404) {
      setNotFound(true)
      setLoading(false)
      return
    }
    const data = await res.json()
    setUser(data.user)
    setAuthInfo(data.auth)
    setLoading(false)
  }, [userId])

  useEffect(() => {
    load()
  }, [load])

  async function toggleBan(nextBan: boolean) {
    setBanPending(true)
    try {
      const res = await fetch(`/api/admin/users/${userId}/ban`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ban: nextBan }),
      })
      if (res.ok) await load()
    } finally {
      setBanPending(false)
    }
  }

  async function resetMfa() {
    setResetPending(true)
    try {
      const res = await fetchWithMfa(`/api/admin/users/${userId}/mfa-reset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: resetReason, evidence: resetEvidence }),
      })
      const data = await res.json().catch(() => null)
      const mailNote = data?.notified === false && data?.deleted > 0 ? ' (안내 메일 발송 실패)' : ''
      if (res.ok) {
        toast.success(`인증 앱 ${data?.deleted ?? 0}개를 초기화했습니다${mailNote}`)
      } else if (data?.failed > 0) {
        toast.error(`일부만 초기화됨: 성공 ${data.deleted}개, 실패 ${data.failed}개${mailNote}`)
      } else {
        toast.error(data?.message ?? '인증 앱 초기화에 실패했습니다')
      }
      if (res.ok || data?.failed > 0) {
        setResetOpen(false)
        setResetReason('')
        setResetEvidence('')
        await load()
      }
    } finally {
      setResetPending(false)
    }
  }

  async function toggleMfaRequired(next: boolean) {
    setMfaPending(true)
    try {
      const res = await fetch(`/api/admin/users/${userId}/mfa-required`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mfaRequired: next }),
      })
      if (res.ok) {
        await load()
      } else {
        const data = await res.json().catch(() => null)
        alert(data?.message ?? '2단계 인증 설정 변경에 실패했습니다')
      }
    } finally {
      setMfaPending(false)
    }
  }

  async function changeRole(spaceId: string, role: string) {
    const res = await fetch(`/api/admin/users/${userId}/memberships/${spaceId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role }),
    })
    if (res.ok) {
      await load()
    } else {
      const data = await res.json().catch(() => null)
      alert(data?.message ?? '역할 변경에 실패했습니다')
    }
  }

  async function addMembership() {
    const spaceId = addSpaceId.trim()
    if (!spaceId) return
    setAddPending(true)
    try {
      const res = await fetch(
        `/api/admin/users/${userId}/memberships/${encodeURIComponent(spaceId)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ role: addRole }),
        }
      )
      if (res.ok) {
        setAddSpaceId('')
        await load()
      } else {
        const data = await res.json().catch(() => null)
        alert(data?.message ?? '구성원 추가에 실패했습니다')
      }
    } finally {
      setAddPending(false)
    }
  }

  async function createSpace() {
    const name = newSpaceName.trim()
    if (!name) return
    if (
      !confirm(
        `${user?.email ?? '이 사용자'}를 OWNER 로 하는 새 Space "${name}"을(를) 만듭니다. 계속할까요?`
      )
    )
      return
    setCreatePending(true)
    try {
      const res = await fetchWithMfa(`/api/admin/users/${userId}/spaces`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, enableRecruiting }),
      })
      const data = await res.json().catch(() => null)
      if (res.status === 201 && data?.space?.id) {
        const blocked = Number(data.blockedJobs ?? 0)
        setCreateResult({
          spaceId: data.space.id,
          message:
            blocked > 0
              ? `새 Space 를 만들었습니다. 진행 중이던 오프닝 이전 job ${blocked}건은 차단되어 다시 계획해야 합니다.`
              : '새 Space 를 만들었습니다.',
        })
        setNewSpaceName('')
        await load()
        router.refresh()
      } else if (res.status === 409 && data?.spaceId) {
        setCreateResult({ spaceId: data.spaceId, message: '같은 이름의 Space 가 이미 있습니다.' })
        await load()
        router.refresh()
      } else {
        alert(data?.message ?? 'Space 생성에 실패했습니다')
      }
    } catch {
      alert('Space 생성 요청에 실패했습니다')
    } finally {
      setCreatePending(false)
    }
  }

  async function removeMembership(spaceId: string) {
    if (!confirm('이 Space 멤버십을 제거하시겠습니까?')) return
    const res = await fetch(`/api/admin/users/${userId}/memberships/${spaceId}`, {
      method: 'DELETE',
    })
    if (res.ok) {
      await load()
    } else {
      const data = await res.json().catch(() => null)
      alert(data?.message ?? '멤버십 제거에 실패했습니다')
    }
  }

  async function handleDelete() {
    setDeletePending(true)
    setDeleteError(null)
    try {
      const res = await fetch(`/api/admin/users/${userId}`, { method: 'DELETE' })
      const data = await res.json().catch(() => null)
      if (res.status === 400 && data?.blockingSpaces) {
        setBlockingSpaces(data.blockingSpaces)
        setDeleteError(data.message)
        return
      }
      if (!res.ok) {
        setDeleteError(data?.message ?? '삭제에 실패했습니다')
        return
      }
      router.push('/admin/users')
    } finally {
      setDeletePending(false)
    }
  }

  if (loading) return <p className="text-sm text-muted-foreground">불러오는 중...</p>
  if (notFound || !user)
    return <p className="text-sm text-muted-foreground">사용자를 찾을 수 없습니다</p>

  const solelyOwnedSoloSpaces = user.spaceMemberships.filter((m) => m.memberCount === 1)
  const banned = isCurrentlyBanned(authInfo?.bannedUntil ?? null)
  const emailMatches = deleteConfirmEmail.trim() === user.email

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <Link
            href="/admin/users"
            className="inline-flex min-h-11 items-center text-sm text-muted-foreground hover:underline sm:min-h-0"
          >
            ← 사용자 목록
          </Link>
          <h1 className="text-lg font-semibold break-all">{user.email}</h1>
        </div>
        {user.isOperator && (
          <Badge variant="secondary" className="self-start sm:self-auto">
            운영자
          </Badge>
        )}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>기본 정보</CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-4">
          <div>
            <p className="text-muted-foreground">이름</p>
            <p>{user.name ?? '-'}</p>
          </div>
          <div>
            <p className="text-muted-foreground">가입일</p>
            <p>{new Date(user.createdAt).toLocaleString('ko-KR')}</p>
          </div>
          <div>
            <p className="text-muted-foreground">최근 로그인</p>
            <p>
              {authInfo?.lastSignInAt
                ? new Date(authInfo.lastSignInAt).toLocaleString('ko-KR')
                : '-'}
            </p>
          </div>
          <div>
            <p className="text-muted-foreground">계정 상태</p>
            <p>
              {banned ? (
                <Badge variant="destructive">정지됨</Badge>
              ) : (
                <Badge variant="outline">정상</Badge>
              )}
            </p>
          </div>
          <div>
            <p className="text-muted-foreground">2단계 인증</p>
            <div className="flex items-center gap-2">
              <Switch
                checked={user.isOperator || user.mfaRequired}
                disabled={user.isOperator || mfaPending}
                onCheckedChange={toggleMfaRequired}
                aria-label="2단계 인증 필수"
              />
              <span>
                {user.totpEnrolled === null ? '—' : user.totpEnrolled ? '인증 앱 등록' : '미등록'}
              </span>
            </div>
            {user.totpEnrolled === true && !user.isOperator && (
              <Button
                variant="outline"
                size="sm"
                className="mt-2 max-sm:min-h-11"
                onClick={() => setResetOpen(true)}
              >
                인증 앱 초기화
              </Button>
            )}
            {user.isOperator && <p className="text-xs text-muted-foreground">운영자는 항상 필수</p>}
            {(user.isOperator || user.mfaRequired) && user.totpEnrolled === false && (
              <p className="text-xs text-muted-foreground">
                그 계정으로{' '}
                <a
                  href={buildAppUrl('/auth/mfa')}
                  target="_blank"
                  rel="noreferrer"
                  className="underline underline-offset-2 max-sm:inline-flex max-sm:min-h-11 max-sm:items-center max-sm:break-all"
                >
                  {buildAppUrl('/auth/mfa')}
                </a>{' '}
                (또는 계정 설정 → 2단계 인증)에서 인증 앱을 등록해야 적용됩니다
              </p>
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Space 멤버십</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="flex flex-col gap-3 sm:hidden">
            {user.spaceMemberships.length === 0 && (
              <li className="text-center text-sm text-muted-foreground">소속된 Space가 없습니다</li>
            )}
            {user.spaceMemberships.map((m) => (
              <li key={m.spaceId} className="flex flex-col gap-2 rounded-md border p-3 text-sm">
                <div>
                  <p className="font-medium break-words">{m.spaceName}</p>
                  <p className="text-xs text-muted-foreground">{m.spaceType}</p>
                </div>
                <Select value={m.role} onValueChange={(role) => changeRole(m.spaceId, role)}>
                  <SelectTrigger
                    className="w-full data-[size=default]:h-11"
                    aria-label={`${m.spaceName} 역할`}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="OWNER">OWNER</SelectItem>
                    <SelectItem value="ADMIN">ADMIN</SelectItem>
                    <SelectItem value="MEMBER">MEMBER</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  설치 deck {m.activeDeckAppIds.join(', ') || '-'}
                </p>
                <p className="flex items-center gap-1 text-xs text-muted-foreground">
                  구독 {m.subscription ? m.subscription.status : '-'}
                  {m.subscription?.exemptFlag && <Badge variant="outline">면제</Badge>}
                </p>
                <Button
                  variant="ghost"
                  className="h-11"
                  onClick={() => removeMembership(m.spaceId)}
                >
                  제거
                </Button>
              </li>
            ))}
          </ul>
          <div className="hidden sm:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Space</TableHead>
                  <TableHead>유형</TableHead>
                  <TableHead>역할</TableHead>
                  <TableHead>설치 deck</TableHead>
                  <TableHead>구독 상태</TableHead>
                  <TableHead></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {user.spaceMemberships.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={6} className="text-center text-muted-foreground">
                      소속된 Space가 없습니다
                    </TableCell>
                  </TableRow>
                )}
                {user.spaceMemberships.map((m) => (
                  <TableRow key={m.spaceId}>
                    <TableCell className="font-medium">{m.spaceName}</TableCell>
                    <TableCell>{m.spaceType}</TableCell>
                    <TableCell>
                      <Select value={m.role} onValueChange={(role) => changeRole(m.spaceId, role)}>
                        <SelectTrigger size="sm">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="OWNER">OWNER</SelectItem>
                          <SelectItem value="ADMIN">ADMIN</SelectItem>
                          <SelectItem value="MEMBER">MEMBER</SelectItem>
                        </SelectContent>
                      </Select>
                    </TableCell>
                    <TableCell>{m.activeDeckAppIds.join(', ') || '-'}</TableCell>
                    <TableCell>
                      {m.subscription ? (
                        <span className="flex items-center gap-1">
                          {m.subscription.status}
                          {m.subscription.exemptFlag && <Badge variant="outline">면제</Badge>}
                        </span>
                      ) : (
                        '-'
                      )}
                    </TableCell>
                    <TableCell>
                      <Button variant="ghost" size="sm" onClick={() => removeMembership(m.spaceId)}>
                        제거
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Input
              className="h-11 w-full sm:h-9 sm:w-80"
              placeholder="추가할 Space ID"
              value={addSpaceId}
              onChange={(e) => setAddSpaceId(e.target.value)}
            />
            <Select value={addRole} onValueChange={(v) => setAddRole(v as 'ADMIN' | 'MEMBER')}>
              <SelectTrigger
                size="sm"
                className="w-32 data-[size=sm]:h-11 sm:data-[size=sm]:h-8"
                aria-label="추가할 역할"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ADMIN">ADMIN</SelectItem>
                <SelectItem value="MEMBER">MEMBER</SelectItem>
              </SelectContent>
            </Select>
            <Button
              size="sm"
              className="h-11 w-full sm:h-8 sm:w-auto"
              onClick={addMembership}
              disabled={addPending || !addSpaceId.trim()}
            >
              Space에 추가
            </Button>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-2 border-t pt-4">
            <Input
              className="h-11 w-full sm:h-9 sm:w-80"
              aria-label="새 Space 이름"
              placeholder="새 Space 이름"
              maxLength={60}
              value={newSpaceName}
              onChange={(e) => setNewSpaceName(e.target.value)}
            />
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={enableRecruiting}
                onCheckedChange={(checked) => setEnableRecruiting(checked === true)}
              />
              모집 관리 켜기
            </label>
            <Button
              size="sm"
              className="h-11 w-full sm:h-8 sm:w-auto"
              onClick={createSpace}
              disabled={createPending || !newSpaceName.trim()}
            >
              새 Space 만들기
            </Button>
          </div>
          {createResult && (
            <p className="mt-2 text-sm text-muted-foreground" role="status">
              {createResult.message} Space ID: <code>{createResult.spaceId}</code>
            </p>
          )}
        </CardContent>
      </Card>

      <Card className="border-destructive/40">
        <CardHeader>
          <CardTitle className="text-destructive">위험 구역</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-sm font-medium">계정 정지</p>
              <p className="text-sm text-muted-foreground">
                정지 시 신규 로그인이 차단됩니다. 이미 발급된 세션은 만료 전까지 유효할 수 있습니다.
              </p>
            </div>
            <Switch
              checked={banned}
              disabled={banPending}
              onCheckedChange={toggleBan}
              aria-label="계정 정지"
            />
          </div>

          <div className="flex flex-col gap-3 border-t pt-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-sm font-medium">계정 삭제</p>
              <p className="text-sm text-muted-foreground">
                되돌릴 수 없습니다. 이 사용자가 유일한 멤버인 Space도 함께 삭제됩니다.
              </p>
            </div>
            <Button
              variant="destructive"
              className="w-full sm:w-auto"
              onClick={() => {
                setDeleteError(null)
                setBlockingSpaces([])
                setDeleteConfirmEmail('')
                setDeleteOpen(true)
              }}
            >
              계정 삭제
            </Button>
          </div>
        </CardContent>
      </Card>

      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{user.email} 계정을 삭제하시겠습니까?</DialogTitle>
            <DialogDescription>
              이 작업은 되돌릴 수 없습니다. Supabase Auth 계정과 소유한 데이터가 삭제됩니다.
            </DialogDescription>
          </DialogHeader>

          {solelyOwnedSoloSpaces.length > 0 && (
            <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
              <p className="font-medium">함께 삭제되는 Space</p>
              <ul className="mt-1 list-inside list-disc">
                {solelyOwnedSoloSpaces.map((s) => (
                  <li key={s.spaceId}>{s.spaceName}</li>
                ))}
              </ul>
            </div>
          )}

          {deleteError && (
            <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
              <p>{deleteError}</p>
              {blockingSpaces.length > 0 && (
                <ul className="mt-1 list-inside list-disc">
                  {blockingSpaces.map((s) => (
                    <li key={s.id}>{s.name}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="flex flex-col gap-2">
            <label className="text-sm text-muted-foreground">
              확인을 위해 이메일 주소({user.email})를 입력하세요
            </label>
            <Input
              value={deleteConfirmEmail}
              onChange={(e) => setDeleteConfirmEmail(e.target.value)}
              placeholder={user.email}
            />
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteOpen(false)}>
              취소
            </Button>
            <Button
              variant="destructive"
              disabled={!emailMatches || deletePending}
              onClick={handleDelete}
            >
              {deletePending ? '삭제 중...' : '영구 삭제'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={resetOpen} onOpenChange={(open) => !resetPending && setResetOpen(open)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>인증 앱 초기화</DialogTitle>
            <DialogDescription>
              이 사용자의 인증 앱 등록을 모두 지웁니다. 본인 확인을 마친 뒤에만 진행하세요.
              사용자에게 안내 메일이 갑니다.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3 text-sm">
            <label className="flex flex-col gap-1">
              확인 근거(문의 번호·확인한 항목 이름 — 카드 번호·결제일 같은 값은 적지 않음)
              <Textarea
                value={resetEvidence}
                onChange={(e) => setResetEvidence(e.target.value)}
                maxLength={500}
              />
            </label>
            <label className="flex flex-col gap-1">
              사유
              <Textarea
                value={resetReason}
                onChange={(e) => setResetReason(e.target.value)}
                maxLength={500}
              />
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={resetPending} onClick={() => setResetOpen(false)}>
              취소
            </Button>
            <Button
              variant="destructive"
              disabled={
                resetPending || resetReason.trim().length < 5 || resetEvidence.trim().length < 5
              }
              onClick={resetMfa}
            >
              {resetPending ? '초기화 중...' : '초기화'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
