'use client'

import { useState } from 'react'
import { Loader2 } from 'lucide-react'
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import {
  canSaveForm,
  COMMON,
  formBody,
  formFromItem,
  KnowledgeFields,
  saveErrorMessage,
  type KnowledgeForm,
  type SaveErrorBody,
} from './inquiry-knowledge-fields'
import { InquiryKnowledgeTestPanel, TOUCH } from './inquiry-knowledge-test-panel'
import type { Brand, KnowledgeItem } from './inquiry-knowledge'

export type EditorTarget = { item?: KnowledgeItem }

export function InquiryKnowledgeEditor({
  target,
  items,
  brands,
  onClose,
  onChanged,
}: {
  target: EditorTarget | null
  items: KnowledgeItem[]
  brands: Brand[]
  onClose: () => void
  onChanged: () => void
}) {
  if (!target) return null
  return (
    <EditorDialog
      key={target.item?.id ?? 'new'}
      target={target}
      items={items}
      brands={brands}
      onClose={onClose}
      onChanged={onChanged}
    />
  )
}

function EditorDialog({
  target,
  items,
  brands,
  onClose,
  onChanged,
}: {
  target: EditorTarget
  items: KnowledgeItem[]
  brands: Brand[]
  onClose: () => void
  onChanged: () => void
}) {
  const { item } = target
  const [initial] = useState<KnowledgeForm>(() =>
    item ? formFromItem(item) : { visibility: 'PUBLIC', brandId: COMMON, question: '', answer: '' }
  )
  const [form, setForm] = useState(initial)
  const [contacts, setContacts] = useState<string[] | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmClose, setConfirmClose] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)

  const dirty = (Object.keys(initial) as (keyof KnowledgeForm)[]).some(
    (k) => form[k] !== initial[k]
  )
  const canSave = canSaveForm(form) && !saving && (!contacts || confirmed)

  function change(patch: Partial<KnowledgeForm>) {
    setForm((f) => ({ ...f, ...patch }))
    // 연락처 확인은 확인한 글에만 유효하다
    if (Object.keys(patch).some((k) => k !== 'brandId')) {
      setContacts(null)
      setConfirmed(false)
    }
  }

  function tryClose() {
    if (saving) return
    if (dirty) setConfirmClose(true)
    else onClose()
  }

  async function save() {
    setSaving(true)
    setError(null)
    const body = { ...formBody(form), ...(confirmed ? { confirmContacts: true } : {}) }
    try {
      const res = await fetch(
        item ? `/api/d/inquiry/knowledge/${item.id}` : '/api/d/inquiry/knowledge',
        {
          method: item ? 'PATCH' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      )
      if (res.ok) {
        toast.success('저장했습니다')
        onChanged()
        onClose()
        return
      }
      const b = (await res.json().catch(() => null)) as SaveErrorBody | null
      if (res.status === 422 && b?.code === 'CONTACTS_CONFIRM') {
        setContacts(b.contacts ?? [])
        return
      }
      setError(saveErrorMessage(res.status, b, brands))
    } catch {
      setError('네트워크 연결을 확인한 뒤 다시 시도해 주세요.')
    } finally {
      setSaving(false)
    }
  }

  async function remove() {
    if (!item) return
    setConfirmDelete(false)
    setSaving(true)
    try {
      const res = await fetch(`/api/d/inquiry/knowledge/${item.id}`, { method: 'DELETE' })
      if (!res.ok) throw new Error()
      toast.success('삭제했습니다')
      onChanged()
      onClose()
    } catch {
      setError('삭제하지 못했습니다. 잠시 후 다시 시도해 주세요.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <Dialog open onOpenChange={(o) => !o && tryClose()}>
        <DialogContent className="flex max-h-[90vh] flex-col overflow-hidden sm:max-w-xl lg:max-w-4xl">
          <DialogHeader>
            <DialogTitle>{item ? '항목 수정' : '항목 추가'}</DialogTitle>
            <DialogDescription>
              공개 FAQ는 고객 대화창 AI가 그대로 답에 쓰고, 내부 지식은 답장 초안에만 씁니다.
              {(item?.resolvedGapCount ?? 0) > 0 && ` · 해결한 질문 ${item!.resolvedGapCount}건`}
            </DialogDescription>
          </DialogHeader>

          <div className="-mx-1 min-h-0 flex-1 space-y-4 overflow-y-auto px-1 py-1">
            <div className="grid gap-6 text-sm lg:grid-cols-2">
              <div className="min-w-0 space-y-4">
                <KnowledgeFields
                  form={form}
                  onChange={change}
                  items={items}
                  editingId={item?.id}
                  brands={brands}
                  contacts={contacts}
                  confirmed={confirmed}
                  onConfirmed={setConfirmed}
                />

                {error && (
                  <p role="alert" className="text-sm text-destructive">
                    {error}
                  </p>
                )}
              </div>
              <div className="min-w-0 border-t pt-4 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-6">
                <InquiryKnowledgeTestPanel
                  draft={{
                    editingId: item?.id,
                    ...formBody(form),
                    question: form.question,
                    answer: form.answer,
                  }}
                  brands={brands}
                />
              </div>
            </div>
          </div>

          <DialogFooter className="gap-2 sm:justify-between">
            {item ? (
              <Button
                variant="ghost"
                className={cn('text-destructive hover:text-destructive', TOUCH)}
                disabled={saving}
                onClick={() => setConfirmDelete(true)}
              >
                삭제
              </Button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <Button variant="outline" className={TOUCH} onClick={tryClose}>
                취소
              </Button>
              <Button className={TOUCH} disabled={!canSave} onClick={() => void save()}>
                {saving && <Loader2 className="animate-spin" aria-hidden />}
                저장
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmClose} onOpenChange={setConfirmClose}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>저장하지 않고 닫을까요?</AlertDialogTitle>
            <AlertDialogDescription>입력한 내용이 사라집니다.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>계속 작성</AlertDialogCancel>
            <AlertDialogAction onClick={onClose}>닫기</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>이 항목을 삭제할까요?</AlertDialogTitle>
            <AlertDialogDescription>삭제하면 되돌릴 수 없습니다.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: 'destructive' })}
              onClick={() => void remove()}
            >
              삭제
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
