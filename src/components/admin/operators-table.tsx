'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Plus } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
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
import { fetchWithMfa } from '@/lib/auth/mfa-client'
import { buildAppUrl } from '@/lib/domain'
import { ADMIN_PERMISSIONS, type AdminPermission } from '@/lib/admin/permissions'

export type OperatorRow = {
  id: string
  email: string
  name: string | null
  permissions: AdminPermission[]
  mfaEnrolled: boolean
}

const NOT_MINE = '내가 가진 권한만 줄 수 있습니다'
const SELF_OPERATORS = '자기 자신의 운영자 권한 관리 권한은 회수할 수 없습니다'
const LAST_OPERATORS = '운영자 권한 관리 권한을 가진 사람이 최소 1명 있어야 합니다'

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

/** 12개 Checkbox(2열). lockReason(key)이 있으면 비활성 + 사유 표시. */
function PermissionGrid({
  checked,
  onToggle,
  lockReason,
}: {
  checked: AdminPermission[]
  onToggle: (key: AdminPermission) => void
  lockReason: (key: AdminPermission) => string | null
}) {
  return (
    <div className="grid grid-cols-2 gap-x-4 gap-y-3 max-sm:gap-y-0">
      {ADMIN_PERMISSIONS.map(({ key, label }) => {
        const reason = lockReason(key)
        return (
          <div key={key} className="space-y-0.5">
            {/* 라벨이 체크박스를 감싸 행 전체가 누르는 영역(모바일 44px 은 globals.css .admin-touch). */}
            <Label htmlFor={`perm-${key}`} className="text-sm">
              <Checkbox
                id={`perm-${key}`}
                aria-label={label}
                checked={checked.includes(key)}
                disabled={!!reason}
                onCheckedChange={() => onToggle(key)}
              />
              <span className="peer-disabled:opacity-50">{label}</span>
            </Label>
            {reason && <p className="pl-6 text-xs text-muted-foreground">{reason}</p>}
          </div>
        )
      })}
    </div>
  )
}

function PermissionSummary({ permissions }: { permissions: AdminPermission[] }) {
  if (permissions.length === ADMIN_PERMISSIONS.length)
    return <Badge>전체({permissions.length})</Badge>
  if (permissions.length === 0) return <span className="text-sm text-muted-foreground">없음</span>
  const labels = ADMIN_PERMISSIONS.filter((p) => permissions.includes(p.key)).map((p) => p.label)
  return (
    <div className="flex flex-wrap gap-1">
      {labels.slice(0, 4).map((l) => (
        <Badge key={l} variant="secondary">
          {l}
        </Badge>
      ))}
      {labels.length > 4 && <Badge variant="outline">외 {labels.length - 4}</Badge>}
    </div>
  )
}

export function OperatorsTable({
  operators,
  currentUserId,
  currentUserPermissions,
}: {
  operators: OperatorRow[]
  currentUserId: string
  currentUserPermissions: AdminPermission[]
}) {
  const router = useRouter()
  const [target, setTarget] = useState<OperatorRow | null>(null)
  const [adding, setAdding] = useState(false)
  const [confirmRevoke, setConfirmRevoke] = useState(false)
  const [checked, setChecked] = useState<AdminPermission[]>([])
  const [email, setEmail] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  const operatorsHolders = operators.filter((o) => o.permissions.includes('OPERATORS'))
  const isMine = (p: AdminPermission) => currentUserPermissions.includes(p)

  function open(op: OperatorRow | null) {
    setTarget(op)
    setAdding(op === null)
    setChecked(op ? op.permissions : [])
    setEmail('')
    setError(null)
  }
  function close() {
    setTarget(null)
    setAdding(false)
    setConfirmRevoke(false)
  }
  function toggle(key: AdminPermission) {
    setChecked((c) => (c.includes(key) ? c.filter((k) => k !== key) : [...c, key]))
  }

  // 서버가 최종 판정한다. 여기는 잠금 표시만(내가 줄 수 있는 것·자기 권한은 빼기만·마지막 OPERATORS 보호).
  function editLock(key: AdminPermission): string | null {
    if (!target) return null
    const onTarget = target.permissions.includes(key)
    if (key === 'OPERATORS') {
      if (target.id === currentUserId) return SELF_OPERATORS
      if (onTarget && operatorsHolders.length <= 1) return LAST_OPERATORS
    }
    if (!onTarget && !isMine(key)) return NOT_MINE
    if (target.id === currentUserId && !onTarget) return NOT_MINE
    return null
  }
  const addLock = (key: AdminPermission) => (isMine(key) ? null : NOT_MINE)

  const onlyHolder =
    !!target && target.permissions.includes('OPERATORS') && operatorsHolders.length <= 1

  async function run(req: Promise<string | null>) {
    setPending(true)
    setError(null)
    const msg = await req
    setPending(false)
    if (msg) {
      setError(msg)
      setConfirmRevoke(false)
      return
    }
    close()
    router.refresh()
  }

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button onClick={() => open(null)}>
          <Plus /> 운영자 추가
        </Button>
      </div>
      <ul className="flex flex-col gap-2 sm:hidden">
        {operators.map((op) => (
          <li key={op.id} className="space-y-2 rounded-md border p-3">
            <p className="text-sm font-medium break-all">
              {op.id === currentUserId ? `${op.email} (나)` : op.email}
            </p>
            <p className="text-xs text-muted-foreground">
              {op.name ?? '-'} · 2단계 인증 {op.mfaEnrolled ? '등록됨' : '미등록'}
            </p>
            <PermissionSummary permissions={op.permissions} />
            <Button variant="outline" className="w-full" onClick={() => open(op)}>
              권한 수정
            </Button>
          </li>
        ))}
      </ul>
      <div className="hidden rounded-md border sm:block">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>
                이메일
              </TableHead>
              <TableHead>이름</TableHead>
              <TableHead>2단계 인증</TableHead>
              <TableHead>권한</TableHead>
              <TableHead className="w-28" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {operators.map((op) => (
              <TableRow key={op.id}>
                <TableCell>
                  {op.id === currentUserId ? `${op.email} (나)` : op.email}
                </TableCell>
                <TableCell>{op.name ?? '-'}</TableCell>
                <TableCell>
                  <Badge variant={op.mfaEnrolled ? 'secondary' : 'outline'}>
                    {op.mfaEnrolled ? '등록됨' : '미등록'}
                  </Badge>
                </TableCell>
                <TableCell>
                  <PermissionSummary permissions={op.permissions} />
                </TableCell>
                <TableCell className="text-right">
                  <Button variant="outline" size="sm" onClick={() => open(op)}>
                    권한 수정
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <Dialog open={!!target} onOpenChange={(o) => !o && close()}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>권한 수정</DialogTitle>
            <DialogDescription>{target?.email}</DialogDescription>
          </DialogHeader>
          <PermissionGrid checked={checked} onToggle={toggle} lockReason={editLock} />
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter className="sm:justify-between">
            {target && target.id !== currentUserId ? (
              <div className="space-y-1">
                <Button
                  variant="destructive"
                  className="w-full sm:w-auto"
                  disabled={onlyHolder || pending}
                  onClick={() => setConfirmRevoke(true)}
                >
                  운영자 해제
                </Button>
                {onlyHolder && <p className="text-xs text-muted-foreground">{LAST_OPERATORS}</p>}
              </div>
            ) : (
              <span />
            )}
            <div className="flex flex-col-reverse gap-2 sm:flex-row">
              <Button variant="outline" className="w-full sm:w-auto" onClick={close}>
                취소
              </Button>
              <Button
                className="w-full sm:w-auto"
                disabled={pending}
                onClick={() =>
                  target &&
                  run(
                    send(`/api/admin/operators/${target.id}`, 'PATCH', {
                      permissions: ADMIN_PERMISSIONS.map((p) => p.key).filter((k) =>
                        checked.includes(k)
                      ),
                    })
                  )
                }
              >
                저장
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmRevoke} onOpenChange={setConfirmRevoke}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>운영자 해제</AlertDialogTitle>
            <AlertDialogDescription>
              {target?.email} 운영자를 해제할까요? 모든 어드민 권한이 사라집니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault()
                if (target) run(send(`/api/admin/operators/${target.id}`, 'DELETE'))
              }}
            >
              해제
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={adding} onOpenChange={(o) => !o && close()}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>운영자 추가</DialogTitle>
            <DialogDescription>
              인증 앱을 등록한 계정만 추가할 수 있습니다. 등록은 그 계정으로{' '}
              <a
                href={buildAppUrl('/auth/mfa')}
                target="_blank"
                rel="noreferrer"
                className="underline underline-offset-2"
              >
                {buildAppUrl('/auth/mfa')}
              </a>
              에서 합니다.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="operator-email">이메일</Label>
            <Input
              id="operator-email"
              type="email"
              placeholder="가입된 계정 이메일"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <PermissionGrid checked={checked} onToggle={toggle} lockReason={addLock} />
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={close}>
              취소
            </Button>
            <Button
              disabled={pending || !email.trim()}
              onClick={() =>
                run(
                  send('/api/admin/operators', 'POST', {
                    email: email.trim(),
                    permissions: ADMIN_PERMISSIONS.map((p) => p.key).filter((k) =>
                      checked.includes(k)
                    ),
                  })
                )
              }
            >
              추가
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
