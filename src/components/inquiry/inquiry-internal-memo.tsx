'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'

// 직원만 보는 메모 — 고객 화면·메일·AI 초안에는 쓰이지 않는다
export function InquiryInternalMemo({ id, initial }: { id: string; initial: string | null }) {
  const [saved, setSaved] = useState(initial ?? '')
  const [value, setValue] = useState(initial ?? '')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  async function save() {
    setBusy(true)
    setFailed(false)
    try {
      const r = await fetch(`/api/d/inquiry/conversations/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ internalMemo: value }),
      })
      if (!r.ok) throw new Error()
      setSaved(value)
      toast.success('메모를 저장했습니다')
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-1.5">
      <Label htmlFor={`memo-${id}`} className="text-sm font-semibold">
        내부 메모
      </Label>
      <p className="text-xs text-muted-foreground">
        직원만 볼 수 있어요. 고객에게는 보이지 않습니다.
      </p>
      <Textarea
        id={`memo-${id}`}
        value={value}
        maxLength={2000}
        rows={4}
        onChange={(e) => setValue(e.target.value)}
      />
      <div className="flex items-center justify-between gap-2">
        <span role="alert" className="text-xs text-destructive">
          {failed ? '메모를 저장하지 못했습니다' : ''}
        </span>
        <Button size="sm" onClick={save} disabled={busy || value === saved}>
          저장
        </Button>
      </div>
    </div>
  )
}
