import { parseLinkMarkdown } from '@/lib/inquiry/form-client'

/** 머리말·완료 문구용 — 링크와 줄바꿈만 렌더하고 raw HTML 은 쓰지 않는다 */
export function LinkMarkdown({ text, className }: { text: string; className?: string }) {
  return (
    <div className={className}>
      {text.split('\n').map((line, i) => (
        <p key={i} className="min-h-[1em] whitespace-pre-wrap">
          {parseLinkMarkdown(line).map((part, j) =>
            part.href ? (
              <a
                key={j}
                href={part.href}
                {...(part.href.startsWith('mailto:')
                  ? {}
                  : { target: '_blank', rel: 'noopener noreferrer' })}
                className="text-primary underline underline-offset-2"
              >
                {part.text}
              </a>
            ) : (
              <span key={j}>{part.text}</span>
            )
          )}
        </p>
      ))}
    </div>
  )
}
