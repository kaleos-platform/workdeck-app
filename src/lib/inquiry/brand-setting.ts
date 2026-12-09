/** 브랜드 응대 설정 조회·필요 정보 항목 — 보충 질문(공개)·제출 검증·관리 API 가 같이 쓴다. */
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { getSenderIdentity } from '@/lib/company/profile'
import { sha256Hex } from '@/lib/inquiry/reply-rules'
import {
  DEFAULT_REPLY_MAIL_SHOW,
  type ReplyMailContext,
  type ReplyMailIdentity,
  type ReplyMailShow,
} from '@/lib/inquiry/reply-mail'

export const REQUIRED_INFO_MAX = 15

export const requiredInfoItemSchema = z.object({
  id: z.string().min(1).max(40),
  kind: z.string().trim().min(1).max(30),
  label: z.string().trim().min(1).max(100),
  publicQuestion: z.string().trim().min(1).max(200),
})
export type RequiredInfoItem = z.infer<typeof requiredInfoItemSchema>

const requiredInfoSchema = z.array(requiredInfoItemSchema)

/** DB Json → 항목 배열. 형식이 깨졌으면 빈 배열(공개 경로는 실패 대신 질문 없음으로 낮춘다) */
export function parseRequiredInfo(value: unknown): RequiredInfoItem[] {
  const parsed = requiredInfoSchema.safeParse(value)
  return parsed.success ? parsed.data : []
}

/**
 * 폼 brandId 정확 일치 설정, 없으면 Space 공통(null) 설정.
 * 서명(signatureMd)만 칸 단위로 대체한다 — 브랜드 행의 서명이 비어 있으면 공통 서명을 쓴다.
 */
export async function loadBrandSetting(spaceId: string, brandId: string | null) {
  const rows = await prisma.inquiryBrandSetting.findMany({
    where: { spaceId, OR: brandId ? [{ brandId }, { brandId: null }] : [{ brandId: null }] },
    select: {
      brandId: true,
      requiredInfo: true,
      replyTemplateMd: true,
      signatureMd: true,
    },
  })
  const common = rows.find((r) => r.brandId === null) ?? null
  const own = rows.find((r) => r.brandId === brandId) ?? common
  if (!own) return null
  return {
    ...own,
    signatureMd: own.signatureMd?.trim() ? own.signatureMd : (common?.signatureMd ?? ''),
  }
}

// ── 답장 메일 설정(서명·하단 안내·하단 정보) ─────────────────────────

const mailShowSchema = z.object({ logo: z.boolean(), contact: z.boolean(), links: z.boolean() })

/** DB Json → 하단 정보 선택. 형식이 깨졌으면 null(상위 값을 쓴다) */
export function parseMailShow(value: unknown): ReplyMailShow | null {
  const parsed = mailShowSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

type MailSettingRow = { signatureMd: string; mailFooterNote: string; mailFooterShow: unknown }

/**
 * 칸 단위 대체 — 브랜드 행이 비어 있으면 공통 행 값, show 는 null → 공통 → 기본값.
 * (mailboxId 와 같은 규칙. 행 단위로 고르던 이전 동작과 달리 브랜드 서명이 비면 공통 서명을 쓴다.)
 */
export function resolveReplyMailSettings(
  own: MailSettingRow | null | undefined,
  common: MailSettingRow | null | undefined
): { signatureMd: string; footerNote: string; show: ReplyMailShow } {
  const pick = (a: string | undefined, b: string | undefined) => (a?.trim() ? a : (b ?? ''))
  return {
    signatureMd: pick(own?.signatureMd, common?.signatureMd),
    footerNote: pick(own?.mailFooterNote, common?.mailFooterNote),
    show:
      parseMailShow(own?.mailFooterShow) ??
      parseMailShow(common?.mailFooterShow) ??
      DEFAULT_REPLY_MAIL_SHOW,
  }
}

const MAIL_SETTING_SELECT = {
  brandId: true,
  signatureMd: true,
  mailFooterNote: true,
  mailFooterShow: true,
} as const

export async function loadReplyMailSettings(spaceId: string, brandId: string | null) {
  const rows = await prisma.inquiryBrandSetting.findMany({
    where: { spaceId, OR: brandId ? [{ brandId }, { brandId: null }] : [{ brandId: null }] },
    select: MAIL_SETTING_SELECT,
  })
  const own = brandId ? rows.find((r) => r.brandId === brandId) : undefined
  return resolveReplyMailSettings(
    own,
    rows.find((r) => r.brandId === null)
  )
}

/** 발신자 정보 + 하단 링크(홈페이지 제외 SNS) — 설정 화면·초안 미리보기·발송이 같이 쓴다 */
export async function loadReplyMailIdentity(
  spaceId: string,
  brandId: string | null
): Promise<ReplyMailIdentity> {
  const [identity, company] = await Promise.all([
    getSenderIdentity(spaceId, brandId),
    prisma.companyProfile.findUnique({
      where: { spaceId },
      select: { blogUrl: true, instagramUrl: true, youtubeUrl: true },
    }),
  ])
  const links = [
    { label: '블로그', url: company?.blogUrl },
    { label: '인스타그램', url: company?.instagramUrl },
    { label: '유튜브', url: company?.youtubeUrl },
  ].filter((l): l is { label: string; url: string } => !!l.url)
  return { ...identity, links }
}

/** 본문을 뺀 메일 컨텍스트 — 승인 요청 해시·발송 때 이 값 하나만 쓴다 */
export async function loadReplyMailContext(
  spaceId: string,
  brandId: string | null
): Promise<ReplyMailContext> {
  const [identity, settings] = await Promise.all([
    loadReplyMailIdentity(spaceId, brandId),
    loadReplyMailSettings(spaceId, brandId),
  ])
  return { identity, footerNote: settings.footerNote, show: settings.show }
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonical(v)])
    )
  }
  return value
}

/** 키 순서와 무관한 컨텍스트 해시 — 승인 요청에 묶고 실행 때 다시 계산해 비교한다 */
export function replyMailContextHash(ctx: ReplyMailContext): string {
  return sha256Hex(JSON.stringify(canonical(ctx)))
}

export async function loadRequiredInfo(
  spaceId: string,
  brandId: string | null
): Promise<RequiredInfoItem[]> {
  const row = await loadBrandSetting(spaceId, brandId)
  return row ? parseRequiredInfo(row.requiredInfo) : []
}

/** 발신 메일함 결정 — 브랜드 응대 설정 → 없으면 공통 설정 순. 승인 요청 생성 시 params 에 묶는다. */
export async function resolveReplyMailboxId(
  spaceId: string,
  brandId: string | null
): Promise<string | null> {
  const rows = await prisma.inquiryBrandSetting.findMany({
    where: { spaceId, OR: brandId ? [{ brandId }, { brandId: null }] : [{ brandId: null }] },
    select: { brandId: true, mailboxId: true },
  })
  const own = brandId ? rows.find((r) => r.brandId === brandId) : undefined
  const common = rows.find((r) => r.brandId === null)
  return own?.mailboxId ?? common?.mailboxId ?? null
}
