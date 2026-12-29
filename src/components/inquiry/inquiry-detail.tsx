'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { getInquiryConversationPath, safeInquiryReturnPath } from '@/lib/deck-routes'
import { InquiryCustomerBadge, type InquiryCustomerVia } from './inquiry-customer-badge'
import { InquiryAttachments } from './inquiry-attachments'
import { InquiryDeleteButton } from './inquiry-delete-button'
import { InquiryInternalMemo } from './inquiry-internal-memo'
import { InquiryDraftPanel, type DraftConversation } from './inquiry-draft-panel'
import { InquiryStatusBadge, formatInquiryDateTime, type InquiryStatus } from './inquiry-status'

type Answer = { id: string; label: string; value: string | number | boolean }

type Detail = {
  customer?: {
    verified: boolean
    via: InquiryCustomerVia
    account: string | null
    accountId: string | null
    uid: string | null
    page: string | null
    previousCount: number
  } | null
  conversation: Omit<DraftConversation, 'messages'> & {
    internalMemo?: string | null
    source: string | null
    spamReason: string | null
    rawPurgedAt: string | null
    createdAt: string
    form: { id: string; name: string }
    messages: {
      id: string
      direction: 'INBOUND' | 'OUTBOUND_DRAFT' | 'OUTBOUND_SENT'
      bodyText: string
      aiMeta: {
        company?: string | null
        answers?: Answer[]
        faqTurns?: { q: string; a: string }[]
        customerCategory?: string
        sentMail?: { via?: string }
      } | null
      delivery?: { status: string }
      createdAt: string
    }[]
  }
  contact: { name: string | null; email: string | null; phone: string | null }
  previous: { id: string; status: InquiryStatus; category: string | null; createdAt: string }[]
}

function Meta({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="truncate text-sm" title={typeof children === 'string' ? children : undefined}>
        {children || '-'}
      </dd>
    </div>
  )
}

export function InquiryDetail({ id, from }: { id: string; from?: string }) {
  const listHref = safeInquiryReturnPath(from)
  const [data, setData] = useState<Detail | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'notfound' | 'error'>('loading')

  // 처음 불러오기와 발송·분류 변경 뒤 다시 불러오기에 같이 쓴다(다시 불러올 때는 화면을 비우지 않는다)
  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/d/inquiry/conversations/${id}`)
      if (r.status === 404) return setState('notfound')
      if (!r.ok) return setState('error')
      setData((await r.json()) as Detail)
      setState('ready')
    } catch {
      setState('error')
    }
  }, [id])

  useEffect(() => {
    void Promise.resolve().then(load)
  }, [load])

  const back = (
    <Button variant="ghost" size="sm" asChild className="-ml-2 w-fit">
      <Link href={listHref}>
        <ArrowLeft aria-hidden /> 목록으로
      </Link>
    </Button>
  )

  if (state !== 'ready' || !data) {
    return (
      <div className="space-y-3">
        {back}
        <p className="text-sm text-muted-foreground">
          {state === 'loading'
            ? '불러오는 중…'
            : state === 'notfound'
              ? '문의를 찾을 수 없습니다.'
              : '문의를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.'}
        </p>
      </div>
    )
  }

  const { conversation: c, contact, previous, customer } = data
  const inbound = c.messages.find((m) => m.direction === 'INBOUND')
  const answers = inbound?.aiMeta?.answers ?? []
  const company = inbound?.aiMeta?.company ?? null
  const faqTurns = inbound?.aiMeta?.faqTurns ?? []
  const customerCategoryKey = inbound?.aiMeta?.customerCategory
  const customerCategoryLabel = customerCategoryKey
    ? (c.activeCategories.find((k) => k.key === customerCategoryKey)?.label ?? customerCategoryKey)
    : null
  const categoryLabel =
    c.activeCategories.find((k) => k.key === c.category)?.label ?? c.category ?? '미분류'

  return (
    <div className="space-y-4">
      {back}

      <header className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-bold tracking-tight">
            {contact.name ?? '(보관 기간 만료)'}
          </h1>
          <InquiryStatusBadge status={c.status} />
          <InquiryCustomerBadge via={customer?.via} />
          <div className="ml-auto">
            <InquiryDeleteButton id={c.id} returnTo={listHref} />
          </div>
        </div>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 md:grid-cols-4">
          <Meta label="회사·기관">{company}</Meta>
          <Meta label="이메일">{contact.email}</Meta>
          <Meta label="연락처">{contact.phone}</Meta>
          <Meta label="브랜드">{c.brand?.name}</Meta>
          <Meta label="분류">{categoryLabel}</Meta>
          {customerCategoryLabel && <Meta label="고객이 고른 유형">{customerCategoryLabel}</Meta>}
          <Meta label="접수 시각">{formatInquiryDateTime(c.createdAt)}</Meta>
          <Meta label="폼">{c.form.name}</Meta>
          <Meta label="출처">{c.source}</Meta>
          {customer && (
            <>
              <Meta label="계정">{customer.account}</Meta>
              <Meta label="계정 ID">{customer.accountId}</Meta>
              <Meta label="고객 UID">{customer.uid}</Meta>
              <Meta label="시작 화면">{customer.page}</Meta>
            </>
          )}
        </dl>
        {customer && (
          <p className="text-xs text-muted-foreground tabular-nums">
            이전 문의 {customer.previousCount}건
          </p>
        )}
      </header>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
        <section className="space-y-4" aria-label="문의 내용">
          <div>
            <h2 className="mb-1.5 text-sm font-semibold">문의 내용</h2>
            <div className="rounded-md border bg-card p-4 text-sm whitespace-pre-wrap">
              {inbound?.bodyText ?? '(보관 기간이 지나 삭제되었습니다)'}
            </div>
            <div className="mt-2">
              <InquiryAttachments key={id} conversationId={id} />
            </div>
          </div>
          {faqTurns.length > 0 && (
            <div>
              <h2 className="mb-1.5 text-sm font-semibold">
                자동 FAQ 답변(고객 측 대화 — 참고, 확인되지 않은 맥락)
              </h2>
              <ul className="divide-y rounded-md border bg-card text-sm">
                {faqTurns.map((t, i) => (
                  <li key={i} className="space-y-1 px-4 py-2">
                    <p className="break-words whitespace-pre-wrap">
                      <span className="text-muted-foreground">고객 </span>
                      {t.q}
                    </p>
                    <p className="break-words whitespace-pre-wrap">
                      <span className="text-muted-foreground">자동 답변 </span>
                      {t.a}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {answers.length > 0 && (
            <div>
              <h2 className="mb-1.5 text-sm font-semibold">추가 질문 답변</h2>
              <dl className="divide-y rounded-md border bg-card text-sm">
                {answers.map((a) => (
                  <div key={a.id} className="grid grid-cols-[minmax(0,140px)_1fr] gap-3 px-4 py-2">
                    <dt className="text-muted-foreground">{a.label}</dt>
                    <dd className="break-words">
                      {typeof a.value === 'boolean' ? (a.value ? '예' : '아니오') : String(a.value)}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
          <InquiryDraftPanel c={c} onChanged={load} />
        </section>

        <aside className="space-y-4" aria-label="관련 정보">
          {!c.rawPurgedAt && <InquiryInternalMemo id={c.id} initial={c.internalMemo ?? null} />}
          <div>
            <h2 className="mb-1.5 text-sm font-semibold">같은 이메일의 이전 문의</h2>
            {previous.length === 0 ? (
              <p className="text-sm text-muted-foreground">이전 문의가 없습니다.</p>
            ) : (
              <ul className="divide-y rounded-md border bg-card text-sm">
                {previous.map((p) => (
                  <li key={p.id}>
                    <Link
                      href={getInquiryConversationPath(p.id)}
                      className="flex items-center justify-between gap-2 px-3 py-2 hover:bg-muted/50"
                    >
                      <span className="tabular-nums">{formatInquiryDateTime(p.createdAt)}</span>
                      <InquiryStatusBadge status={p.status} />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </aside>
      </div>
    </div>
  )
}
