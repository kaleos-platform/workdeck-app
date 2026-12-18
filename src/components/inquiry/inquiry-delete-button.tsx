'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2, Trash2 } from 'lucide-react'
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
import { Button, buttonVariants } from '@/components/ui/button'
import { INQUIRY_INBOX_PATH } from '@/lib/deck-routes'

// 고객 삭제 요청 처리 — 권한(ADMIN 이상)은 서버가 판정하고, 거절되면 안내만 보인다.
export function InquiryDeleteButton({
  id,
  returnTo = INQUIRY_INBOX_PATH,
}: {
  id: string
  returnTo?: string
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  async function remove() {
    setBusy(true)
    try {
      const res = await fetch(`/api/d/inquiry/conversations/${id}`, { method: 'DELETE' })
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean
        message?: string
        slackRemaining?: number
      } | null
      if (!res.ok) {
        toast.error(
          res.status === 403
            ? '관리자만 문의를 삭제할 수 있습니다.'
            : (body?.message ?? '삭제하지 못했습니다. 잠시 후 다시 시도해 주세요.')
        )
        setOpen(false)
        return
      }
      toast.success('문의를 삭제했습니다')
      if (body?.slackRemaining) {
        toast.warning(
          `Slack 메시지 ${body.slackRemaining}건은 아직 지우지 못했습니다. 응대 설정에서 확인할 수 있습니다.`
        )
      }
      router.push(returnTo)
    } catch {
      toast.error('네트워크 연결을 확인한 뒤 다시 시도해 주세요.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <Trash2 aria-hidden /> 문의 삭제
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>이 문의를 삭제할까요?</AlertDialogTitle>
            <AlertDialogDescription>
              원문과 분석 기록이 모두 지워지며 되돌릴 수 없습니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>취소</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: 'destructive' })}
              disabled={busy}
              onClick={(e) => {
                e.preventDefault()
                void remove()
              }}
            >
              {busy && <Loader2 className="animate-spin" aria-hidden />}
              삭제
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
