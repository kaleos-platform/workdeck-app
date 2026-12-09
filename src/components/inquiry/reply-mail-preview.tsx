'use client'

import { useMemo } from 'react'
import { cn } from '@/lib/utils'
import { renderReplyMail, type ReplyMailContext } from '@/lib/inquiry/reply-mail'

/**
 * 답장 메일 미리보기 — 발송과 같은 렌더러로 그린 HTML 을 sandbox iframe 에 넣는다.
 * sandbox 속성을 비워 스크립트·폼·링크 이동을 모두 막는다(고객 입력이 섞인 본문을 안전하게 보여 준다).
 */
export function ReplyMailPreview({
  context,
  body,
  className,
}: {
  context: ReplyMailContext
  body: string
  className?: string
}) {
  const html = useMemo(() => {
    try {
      return renderReplyMail({ ...context, body }).html
    } catch {
      return null
    }
  }, [context, body])

  if (html === null) {
    return <p className="text-sm text-destructive">미리보기를 만들지 못했습니다.</p>
  }
  return (
    <iframe
      title="답장 메일 미리보기"
      sandbox=""
      srcDoc={html}
      className={cn('h-[28rem] w-full rounded-md border bg-muted', className)}
    />
  )
}
