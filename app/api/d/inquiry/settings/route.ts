import { randomBytes } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { resolveDeckContext, assertRole, errorResponse } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { buildAppUrl } from '@/lib/domain'
import { GMAIL_CALLBACK_PATH } from '@/lib/inquiry/gmail-oauth'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import {
  FALLBACK_CATEGORY_KEY,
  getInquirySettings,
  type InquiryCategory,
} from '@/lib/inquiry/categories'
import { MAX_INQUIRY_CATEGORIES, updateInquirySettingsSchema } from '@/lib/validations/inquiry'

// 응대 설정 조회 — MEMBER 이상(문의함 분류 목록·Slack 경고용, 비밀값 없음). 수정은 ADMIN 이상.
export async function GET() {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID)
  if ('error' in resolved) return resolved.error
  const spaceId = resolved.space.id

  const [settings, installation, channels] = await Promise.all([
    getInquirySettings(spaceId),
    prisma.slackInstallation.findUnique({ where: { spaceId }, select: { spaceId: true } }),
    prisma.spaceSlackChannel.findMany({
      where: { spaceId, kind: { in: ['inquiry', 'approvals'] } },
      select: { kind: true, channelId: true, channelName: true },
    }),
  ])
  const pick = (kind: string) => channels.find((c) => c.kind === kind) ?? null
  // Slack 에서 아직 지우지 못한 문의 메시지 위치(ADMIN 만, 개인정보 없음)
  const slackTombstones =
    assertRole(resolved.role, 'ADMIN') === null
      ? {
          count: await prisma.inquirySlackTombstone.count({ where: { spaceId } }),
          items: await prisma.inquirySlackTombstone.findMany({
            where: { spaceId },
            orderBy: { createdAt: 'asc' },
            take: 20,
            select: { channelId: true, ts: true, attempts: true, lastError: true },
          }),
        }
      : undefined
  // Gmail 클라이언트 — ADMIN 만. secret 값·암호문은 싣지 않고 저장 여부(hasSecret)만 준다.
  let gmail: object | undefined
  if (assertRole(resolved.role, 'ADMIN') === null) {
    const row = await prisma.inquirySettings.findUnique({
      where: { spaceId },
      select: { gmailClientId: true, gmailClientSecretEnc: true },
    })
    gmail = {
      gmailClient: row?.gmailClientId
        ? { clientId: row.gmailClientId, hasSecret: Boolean(row.gmailClientSecretEnc) }
        : null,
      gmailRedirectUri: buildAppUrl(GMAIL_CALLBACK_PATH),
    }
  }
  return NextResponse.json({
    ...settings,
    ...gmail,
    ...(slackTombstones ? { slackTombstones } : {}),
    slackInstalled: installation !== null,
    inquiryChannel: pick('inquiry'),
    approvalsChannel: pick('approvals'),
  })
}

// 설정 수정 — ADMIN 이상. 분류는 삭제 대신 비활성(이미 붙은 문의 유지), key 는 서버가 만든다.
export async function PUT(req: NextRequest) {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID, { write: true })
  if ('error' in resolved) return resolved.error
  const denied = assertRole(resolved.role, 'ADMIN')
  if (denied) return denied
  const spaceId = resolved.space.id

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return errorResponse('잘못된 요청 형식입니다', 400)
  }
  const parsed = updateInquirySettingsSchema.safeParse(body)
  if (!parsed.success) {
    return errorResponse('invalid input', 400, { errors: parsed.error.flatten() })
  }
  const { aiEnabled, rawRetentionMonths, categories: input } = parsed.data

  let categories: InquiryCategory[] | undefined
  if (input) {
    const existing = (await getInquirySettings(spaceId)).categories
    const known = new Map(existing.map((c) => [c.key, c]))
    const used = new Set<string>()
    const next: InquiryCategory[] = []
    for (const c of input) {
      let key = c.key
      if (key !== undefined && (!known.has(key) || used.has(key))) {
        return errorResponse('알 수 없거나 중복된 분류입니다', 400)
      }
      key ??= `c_${randomBytes(5).toString('hex')}`
      used.add(key)
      // '기타'는 AI 분류 실패의 도착지라 항상 켠다
      next.push({ key, label: c.label, active: key === FALLBACK_CATEGORY_KEY || c.active })
    }
    // 목록에서 빠진 기존 분류는 지우지 않고 비활성으로 남긴다
    for (const c of existing) {
      if (!used.has(c.key)) next.push({ ...c, active: c.key === FALLBACK_CATEGORY_KEY })
    }
    if (next.length > MAX_INQUIRY_CATEGORIES) {
      return errorResponse(`분류는 최대 ${MAX_INQUIRY_CATEGORIES}개입니다`, 400)
    }
    const labels = next.filter((c) => c.active).map((c) => c.label)
    if (new Set(labels).size !== labels.length) {
      return errorResponse('활성 분류 이름이 중복되었습니다', 400)
    }
    categories = next
  }

  const data = {
    ...(aiEnabled !== undefined ? { aiEnabled } : {}),
    ...(rawRetentionMonths !== undefined ? { rawRetentionMonths } : {}),
    ...(categories ? { categories } : {}),
  }
  await prisma.inquirySettings.upsert({
    where: { spaceId },
    create: { spaceId, ...data },
    update: data,
  })
  return NextResponse.json(await getInquirySettings(spaceId))
}
