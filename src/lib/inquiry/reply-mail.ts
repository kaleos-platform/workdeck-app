// 문의 답장 HTML 메일 렌더러 — 순수 함수(prisma·server-only·node 내장 모듈 없음).
// 설정 화면 미리보기(클라이언트)와 발송(서버)이 같은 코드를 쓴다.
// 본문(bodyText, 서명 포함)은 그대로 그리고 머리(로고·색)와 하단 정보만 더한다.
import { escapeHtml, renderEmail } from '@/lib/email/layout'

export type ReplyMailLink = { label: string; url: string }

export type ReplyMailIdentity = {
  name: string
  logoUrl: string | null
  accentColor: string | null
  contactEmail: string | null
  contactPhone: string | null
  homepageUrl: string | null
  address: string | null
  businessNumber: string | null
  links: ReplyMailLink[]
}

export type ReplyMailShow = { logo: boolean; contact: boolean; links: boolean }

/** 본문을 뺀 메일 컨텍스트 — 승인 요청 해시·발송 기록(aiMeta.sentMail)의 단위 */
export type ReplyMailContext = {
  identity: ReplyMailIdentity
  footerNote: string
  show: ReplyMailShow
}

export const DEFAULT_REPLY_MAIL_SHOW: ReplyMailShow = { logo: true, contact: true, links: true }
export const FOOTER_NOTE_MAX = 500

// ── 자동 링크 ────────────────────────────────────────────────────────

// URL → 이메일 → 전화 순(왼쪽부터 가장 먼저 시작하는 것이 이긴다)
const TOKEN_RE =
  /https?:\/\/[^\s<>"']+|(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}|(?<![\d-])0\d{1,2}-?\d{3,4}-?\d{4}(?![\d-])/g
const TRAILING_PUNCT = /[.,;:!?)\]}>'"。、]+$/

type Piece = { text: string; href?: string }

/** 원문을 [글자 | 링크] 조각으로 나눈다. escape 는 조각마다 따로 한다. href 는 https?·mailto·tel 만. */
export function tokenizeLinks(text: string): Piece[] {
  const out: Piece[] = []
  let last = 0
  for (const m of text.matchAll(TOKEN_RE)) {
    let tok = m[0]
    const start = m.index ?? 0
    if (/^https?:/i.test(tok)) tok = tok.replace(TRAILING_PUNCT, '')
    if (!tok) continue
    if (start > last) out.push({ text: text.slice(last, start) })
    let href: string | undefined
    if (/^https?:\/\//i.test(tok)) href = tok
    else if (tok.includes('@')) href = `mailto:${tok}`
    else href = `tel:${tok.replace(/-/g, '')}`
    out.push({ text: tok, href })
    last = start + tok.length
  }
  if (last < text.length) out.push({ text: text.slice(last) })
  return out
}

function linkStyle(accent: string) {
  return `color:${accent};text-decoration:underline;word-break:break-all;`
}

function linkifyHtml(text: string, accent: string): string {
  return tokenizeLinks(text)
    .map((p) => {
      const t = escapeHtml(p.text).replace(/\r\n|\r|\n/g, '<br>')
      return p.href
        ? `<a href="${escapeHtml(p.href)}" class="lk" style="${linkStyle(accent)}">${t}</a>`
        : t
    })
    .join('')
}

// ── 렌더 ─────────────────────────────────────────────────────────────

const DEFAULT_ACCENT = '#2563eb'
export const replyMailAccent = (c: string | null) =>
  c && /^#[0-9a-fA-F]{6}$/.test(c) ? c : DEFAULT_ACCENT
const accentOf = replyMailAccent

function contactLine(id: ReplyMailIdentity): string {
  return [
    id.name,
    id.address,
    id.contactPhone,
    id.contactEmail,
    id.businessNumber ? `사업자번호 ${id.businessNumber}` : null,
  ]
    .filter((v): v is string => !!v && v.trim().length > 0)
    .join(' · ')
}

/** 링크 목록 — 홈페이지는 identity.homepageUrl, 나머지는 links. 같은 주소는 한 번만 */
function linkList(id: ReplyMailIdentity): ReplyMailLink[] {
  const all: ReplyMailLink[] = [
    ...(id.homepageUrl ? [{ label: '홈페이지', url: id.homepageUrl }] : []),
    ...id.links,
  ]
  const seen = new Set<string>()
  return all.filter((l) => {
    if (!/^https?:\/\//i.test(l.url) || seen.has(l.url)) return false
    seen.add(l.url)
    return true
  })
}

/**
 * 회사·브랜드 하단 정보(연락처 줄 + 링크 줄) — 문의 답장 외 메일(모집 접수 완료 등)용.
 * 연락처 줄은 이름 외 항목(주소·전화·이메일·사업자번호)이 하나라도 있을 때만 넣는다.
 */
export function renderIdentityFooter(
  identity: ReplyMailIdentity,
  show: ReplyMailShow,
  accent: string
): { html: string; textLines: string[] } {
  const hasContact = [
    identity.address,
    identity.contactPhone,
    identity.contactEmail,
    identity.businessNumber,
  ].some((v) => !!v && v.trim().length > 0)
  const contact = show.contact && hasContact ? contactLine(identity) : ''
  const links = show.links ? linkList(identity) : []
  const html: string[] = []
  const textLines: string[] = []
  if (contact) {
    html.push(linkifyHtml(contact, accent))
    textLines.push(contact)
  }
  if (links.length > 0) {
    html.push(
      links
        .map(
          (l) =>
            `<a href="${escapeHtml(l.url)}" class="lk" style="${linkStyle(accent)}">${escapeHtml(l.label)}</a>`
        )
        .join(' · ')
    )
    for (const l of links) textLines.push(`${l.label}: ${l.url}`)
  }
  return { html: html.join('<br>'), textLines }
}

export function renderReplyMail(input: ReplyMailContext & { body: string }): {
  html: string
  text: string
  preheader: string
} {
  const { identity, footerNote, show } = input
  const accent = accentOf(identity.accentColor)
  const body = input.body.replace(/\r\n|\r/g, '\n').trim()

  const paragraphs = body.split(/\n{2,}/).map((p) => {
    return `<p class="t" style="margin:0 0 14px 0;font-size:14px;line-height:1.7;word-break:keep-all;overflow-wrap:anywhere;color:#18181b;">${linkifyHtml(p.replace(/^\n+|\n+$/g, ''), accent)}</p>`
  })

  const note = footerNote.trim()
  const contact = show.contact ? contactLine(identity) : ''
  const links = show.links ? linkList(identity) : []

  const footerHtmlLines: string[] = []
  if (contact) footerHtmlLines.push(linkifyHtml(contact, accent))
  if (links.length > 0) {
    footerHtmlLines.push(
      links
        .map(
          (l) =>
            `<a href="${escapeHtml(l.url)}" class="lk" style="${linkStyle(accent)}">${escapeHtml(l.label)}</a>`
        )
        .join(' · ')
    )
  }

  const preheader = body.replace(/\s+/g, ' ').slice(0, 90)
  const html = renderEmail({
    preheader,
    header: {
      kind: 'brand',
      name: identity.name,
      logoUrl: show.logo ? identity.logoUrl : null,
      accent,
    },
    body: paragraphs,
    footer: note ? note.split(/\r\n|\r|\n/) : [],
    footerHtml: footerHtmlLines.join('<br>'),
  })

  const textLines: string[] = []
  if (note) textLines.push(note)
  if (contact) textLines.push(contact)
  for (const l of links) textLines.push(`${l.label}: ${l.url}`)
  const text = textLines.length > 0 ? `${body}\n\n${textLines.join('\n')}` : body
  return { html, text, preheader }
}

// ── Gmail 서명 HTML → 텍스트 ─────────────────────────────────────────

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m
    }
    return ENTITIES[e.toLowerCase()] ?? m
  })
}

export const SIGNATURE_TEXT_MAX = 1000

/** Gmail sendAs.signature(HTML) → 평문. 링크는 글자와 주소가 다를 때만 `글자 (주소)`. */
export function htmlSignatureToText(html: string): string {
  const withLinks = html.replace(
    /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a\s*>/gi,
    (_m, d: string | undefined, s: string | undefined, inner: string) => {
      const href = decodeEntities(d ?? s ?? '').trim()
      const label = decodeEntities(inner.replace(/<[^>]*>/g, '')).trim()
      const bare = (v: string) => v.replace(/^(https?:\/\/|mailto:|tel:)/i, '').replace(/\/$/, '')
      if (!/^(https?:|mailto:|tel:)/i.test(href) || !label || bare(href) === bare(label))
        return label
      return `${label} (${href})`
    }
  )
  const text = decodeEntities(
    withLinks
      .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|tr|li|h[1-6])\s*>/gi, '\n')
      .replace(/<[^>]*>/g, '')
  )
  return text
    .replace(/\r\n|\r/g, '\n')
    .replace(/[ \t ]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, SIGNATURE_TEXT_MAX)
}
