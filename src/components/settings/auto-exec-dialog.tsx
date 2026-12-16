'use client'

import { useState } from 'react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { AUTO_EXEC_SCOPES } from '@/lib/agent/identity/auto-exec-scopes'

type Props = {
  /** 대상 구성원 표시 이름(이름 또는 이메일). */
  name: string
  /** 연 시점의 유효 scope. */
  initial: string[]
  pending: boolean
  /** 저장 실패 메시지 — 모달 뒤 카드가 아니라 창 안에 보인다. */
  error?: string | null
  onClose: () => void
  /** 바꾼 업무만 담은 changes — 바꾼 것이 없으면 호출하지 않는다. */
  onSave: (changes: Record<string, boolean>) => void
}

// 부모가 대상 구성원이 있을 때만 그려서 열 때마다 initial 로 새로 시작한다.
export function AutoExecDialog({ name, initial, pending, error, onClose, onSave }: Props) {
  const [checked, setChecked] = useState(() => new Set(initial))

  function save() {
    const changes: Record<string, boolean> = {}
    for (const { scope } of AUTO_EXEC_SCOPES) {
      const on = checked.has(scope)
      if (on !== initial.includes(scope)) changes[scope] = on
    }
    if (Object.keys(changes).length === 0) return onClose()
    onSave(changes)
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{name} — 바로 실행할 업무</DialogTitle>
          <DialogDescription>
            체크한 업무는 이 사람의 개인 에이전트(Claude·ChatGPT 등) 요청을 승인 없이 바로
            실행합니다.
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {AUTO_EXEC_SCOPES.map(({ scope, label }) => (
            <label key={scope} className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={checked.has(scope)}
                onCheckedChange={(v) =>
                  setChecked((prev) => {
                    const next = new Set(prev)
                    if (v === true) next.add(scope)
                    else next.delete(scope)
                    return next
                  })
                }
              />
              {label}
            </label>
          ))}
        </div>
        <Alert className="bg-muted/40">
          <AlertDescription>
            <p>바로 실행돼도 외부 발송·결제는 계속 승인을 받습니다.</p>
            <p>하루 한도가 있고, 실행할 때마다 Slack 알림이 갑니다.</p>
            <p>비밀값은 지정할 수 없습니다.</p>
          </AlertDescription>
        </Alert>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={pending}>
            취소
          </Button>
          <Button onClick={save} disabled={pending}>
            저장
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
