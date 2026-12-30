'use client'

import { useEffect, useState } from 'react'

type Item = { id: string; url: string | null; mimeType: string; sizeBytes: number }

/** 고객이 첨부한 사진. 불러오는 중·없음·실패면 아무것도 그리지 않는다. */
export function InquiryAttachments({ conversationId }: { conversationId: string }) {
  const [items, setItems] = useState<Item[]>([])

  useEffect(() => {
    let alive = true
    fetch(`/api/d/inquiry/conversations/${conversationId}/attachments`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { attachments?: Item[] } | null) => {
        if (alive && d?.attachments) setItems(d.attachments)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [conversationId])

  if (items.length === 0) return null
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap gap-2">
        {items.map((a, i) =>
          a.url ? (
            <a key={a.id} href={a.url} target="_blank" rel="noopener noreferrer">
              {/* 서명 URL은 매번 달라지고 원본 그대로 보여야 해서(변환 금지) next/image 를 쓰지 않는다 */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={a.url}
                alt={`첨부 사진 ${i + 1}`}
                loading="lazy"
                className="size-20 rounded-md border object-cover"
              />
            </a>
          ) : (
            <div
              key={a.id}
              className="flex size-20 items-center justify-center rounded-md border bg-muted p-1 text-center text-xs text-muted-foreground"
            >
              불러오지 못함
            </div>
          )
        )}
      </div>
      <p className="text-xs text-muted-foreground">종결 30일 뒤 자동 삭제돼요</p>
    </div>
  )
}
