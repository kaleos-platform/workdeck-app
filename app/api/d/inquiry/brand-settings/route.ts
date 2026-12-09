import { randomBytes } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { resolveDeckContext, assertRole, errorResponse } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { Prisma } from '@/generated/prisma/client'
import {
  loadReplyMailIdentity,
  parseMailShow,
  parseRequiredInfo,
  type RequiredInfoItem,
} from '@/lib/inquiry/brand-setting'
import { mailboxLockKey } from '@/lib/inquiry/gmail-config'
import { workdeckFromAddress, WORKDECK_DAILY_LIMIT } from '@/lib/inquiry/workdeck-config'
import { isSpaceBrand } from '@/lib/sc/brand-profile'
import { updateBrandSettingSchema } from '@/lib/validations/inquiry'

const select = {
  id: true,
  brandId: true,
  replyTemplateMd: true,
  signatureMd: true,
  mailFooterNote: true,
  mailFooterShow: true,
  requiredInfo: true,
  mailboxId: true,
  replyVia: true,
  updatedAt: true,
} as const

// 브랜드별 응대 설정 목록(공통 brandId=null 포함) — ADMIN 이상(응대 지식은 내부 자료)
export async function GET() {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID)
  if ('error' in resolved) return resolved.error
  const denied = assertRole(resolved.role, 'ADMIN')
  if (denied) return denied

  const rows = await prisma.inquiryBrandSetting.findMany({
    where: { spaceId: resolved.space.id },
    orderBy: { createdAt: 'asc' },
    select,
  })
  // 답장 메일 미리보기용 발신자 정보 — 'common' 과 브랜드 id 별(브랜드 값 → 회사 값 순으로 채워진 것)
  const brands = await prisma.brand.findMany({
    where: { spaceId: resolved.space.id },
    select: { id: true },
  })
  const identities = Object.fromEntries(
    await Promise.all(
      [null, ...brands.map((b) => b.id)].map(
        async (id) => [id ?? 'common', await loadReplyMailIdentity(resolved.space.id, id)] as const
      )
    )
  )
  // 워크덱 기본 발송 상태 — env 가 없거나 허용 Space 가 아니면 available=false(화면은 「준비 중」)
  const fromAddress = workdeckFromAddress(resolved.space.id)
  const [suspended, sentToday] = await Promise.all([
    prisma.inquirySettings.findUnique({
      where: { spaceId: resolved.space.id },
      select: { workdeckSendSuspendedUntil: true },
    }),
    fromAddress
      ? prisma.inquiryReplyDelivery.count({
          where: {
            spaceId: resolved.space.id,
            createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
            status: { not: 'FAILED' },
          },
        })
      : 0,
  ])
  const until = suspended?.workdeckSendSuspendedUntil
  return NextResponse.json({
    settings: rows.map(serialize),
    mailPreview: { identities },
    workdeckSend: {
      available: !!fromAddress,
      fromAddress,
      suspendedUntil: until && until > new Date() ? until : null,
      sentToday,
      dailyLimit: WORKDECK_DAILY_LIMIT,
    },
  })
}

const serialize = <T extends { requiredInfo: unknown; mailFooterShow: unknown }>(r: T) => ({
  ...r,
  requiredInfo: parseRequiredInfo(r.requiredInfo),
  mailFooterShow: parseMailShow(r.mailFooterShow),
})

// brandId(또는 null=공통)별 upsert — ADMIN 이상. 보낸 필드만 바꾼다.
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
  // 옛 화면(배포 전 열린 탭)이 보낸 FAQ·지식 입력은 조용히 버리지 않고 거부한다
  if (body && typeof body === 'object' && ('publicFaqMd' in body || 'knowledgeMd' in body)) {
    return errorResponse(
      '공개 FAQ와 응대 지식은 응대 지식 화면에서 관리합니다. 화면을 새로 고친 뒤 다시 저장해 주세요',
      400
    )
  }
  const parsed = updateBrandSettingSchema.safeParse(body)
  if (!parsed.success) {
    return errorResponse('invalid input', 400, { errors: parsed.error.flatten() })
  }
  const {
    brandId,
    requiredInfo: inputInfo,
    mailboxId,
    replyVia,
    mailFooterShow,
    ...texts
  } = parsed.data
  if (brandId && !(await isSpaceBrand(spaceId, brandId))) {
    return errorResponse('브랜드를 찾을 수 없습니다', 404)
  }
  // 기본 발송은 Gmail 메일함과 함께 고를 수 없고, 켜져 있는 Space 에서만 고를 수 있다(opt-in)
  if (replyVia === 'workdeck') {
    if (mailboxId)
      return errorResponse('발신 메일함과 워크덱 기본 발송을 함께 고를 수 없습니다', 400)
  }

  const saved = await prisma.$transaction(
    async (tx) => {
      // 공통(null) 1개 제약 — Postgres 가 NULL 을 서로 다른 값으로 봐 unique 가 안 걸리므로 advisory lock
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${`inquiry-brand-setting:${spaceId}`}))`
      if (mailboxId) {
        // 메일함 삭제(exclusive)와 직렬화 — 이 Space 의 메일함인지 확인한 뒤 묶는다
        await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock_shared(hashtext(${mailboxLockKey(mailboxId)}))`
        const owned = await tx.inquiryMailbox.findFirst({
          where: { id: mailboxId, spaceId },
          select: { id: true },
        })
        if (!owned) return null
      }
      const current = await tx.inquiryBrandSetting.findFirst({
        where: { spaceId, brandId },
        select: { id: true, requiredInfo: true, replyVia: true },
      })
      // 가용성은 기본 발송을 새로 고를 때만 확인한다 — 이미 선택된 값을 그대로 보내는 저장(롤백 뒤 다른 칸 수정)은 막지 않는다
      if (
        replyVia === 'workdeck' &&
        current?.replyVia !== 'workdeck' &&
        !workdeckFromAddress(spaceId)
      )
        return 'unavailable' as const

      let requiredInfo: RequiredInfoItem[] | undefined
      if (inputInfo) {
        const known = new Set(parseRequiredInfo(current?.requiredInfo).map((i) => i.id))
        const used = new Set<string>()
        requiredInfo = inputInfo.map((i) => {
          // 모르는 id·중복 id 는 믿지 않고 새로 만든다
          const id =
            i.id && known.has(i.id) && !used.has(i.id)
              ? i.id
              : `ri_${randomBytes(5).toString('hex')}`
          used.add(id)
          return { id, kind: i.kind, label: i.label, publicQuestion: i.publicQuestion }
        })
      }
      const data = {
        ...texts,
        ...(requiredInfo ? { requiredInfo } : {}),
        ...(mailboxId !== undefined ? { mailboxId } : {}),
        // Gmail 메일함을 고르면 기본 발송은 해제, 기본 발송을 고르면 메일함을 비운다
        ...(replyVia === 'workdeck' ? { replyVia: 'workdeck', mailboxId: null } : {}),
        ...(mailboxId || replyVia === null ? { replyVia: null } : {}),
        ...(mailFooterShow !== undefined
          ? { mailFooterShow: mailFooterShow ?? Prisma.DbNull }
          : {}),
      }
      return current
        ? tx.inquiryBrandSetting.update({ where: { id: current.id }, data, select })
        : tx.inquiryBrandSetting.create({ data: { spaceId, brandId, ...data }, select })
      // 발송 트랜잭션(메일함 shared 락, 최대 30초)이 끝날 때까지 기다릴 수 있게 기본 5초보다 길게
    },
    { timeout: 45_000, maxWait: 10_000 }
  )
  if (saved === 'unavailable') return errorResponse('워크덱 기본 발송은 준비 중입니다', 409)
  if (!saved) return errorResponse('메일함을 찾을 수 없습니다', 404)
  return NextResponse.json({ setting: serialize(saved) })
}
