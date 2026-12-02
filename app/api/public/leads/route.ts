// 도입 신청(리드) 공개 API — 무인증. 허니팟·레이트리밋·중복 방어, 연락처는 암호화 저장.
import { after, NextRequest, NextResponse } from 'next/server'
import type { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { errorResponse } from '@/lib/api-helpers'
import { checkRateLimit } from '@/lib/hiring/applications'
import { publicRequestKey } from '@/lib/hiring/public-request'
import { encryptPii } from '@/lib/del/encryption'
import { DECK_META } from '@/lib/deck-meta'
import { MARKETING_DECK_SLUGS } from '@/lib/marketing/routes'
import {
  notifyApplicant,
  notifyEmail,
  notifyRegisteredApplicant,
  notifySlack,
} from '@/lib/marketing/lead-notify'
import { findSignupLead, leadSignupUrl } from '@/lib/marketing/lead-signup'
import { getReleasedDeckIds, listReleasedDeckIdsStrict } from '@/lib/billing/deck-release'
import { employeeCountLabel, marketingLeadRequestSchema } from '@/lib/validations/marketing-lead'

export const runtime = 'nodejs'

const DUPLICATE_WINDOW_MS = 10 * 60 * 1000
const NOTIFY_HOURLY_LIMIT = 30

// ponytail: 인스턴스 로컬 근사치 — 가입자·공개 분기(리드 없음)의 10분 중복 방어. 공유 스토어가 필요하면 Redis 로 승격
const recentRegistered = new Map<string, number>()
function rememberRegistered(key: string) {
  const now = Date.now()
  if (recentRegistered.size > 1000) {
    for (const [k, t] of recentRegistered) {
      if (now - t >= DUPLICATE_WINDOW_MS) recentRegistered.delete(k)
    }
  }
  recentRegistered.set(key, now)
}

// 준비중 업무는 가입·구독 진입을 열지 않는다 — 조회 실패도 닫는다
const isReleased = (deck: string) =>
  getReleasedDeckIds().then(
    (ids) => ids.includes(deck),
    () => false
  )

function signupUrlForLead(lead: { id: string; email: string }) {
  try {
    return leadSignupUrl(lead)
  } catch (err) {
    console.error('[leads] 가입 링크 생성 실패:', (err as Error)?.message)
    return undefined
  }
}

export async function POST(req: NextRequest) {
  if (!checkRateLimit(`lead:${publicRequestKey(req)}`)) {
    return errorResponse('요청이 너무 잦습니다. 잠시 후 다시 시도해 주세요', 429)
  }

  if (!req.headers.get('content-type')?.includes('application/json')) {
    return errorResponse('Content-Type 은 application/json 이어야 합니다', 415)
  }

  const body = await req.json().catch(() => null)
  if (!body || typeof body !== 'object') return errorResponse('잘못된 요청입니다', 400)

  // 허니팟 — 봇은 성공으로 보이게 두고 저장하지 않는다
  if (typeof body.hp_extra === 'string' && body.hp_extra.length > 0) {
    return NextResponse.json({ ok: true })
  }

  const parsed = marketingLeadRequestSchema.safeParse(body)
  if (!parsed.success) {
    return errorResponse('입력한 정보를 확인해 주세요', 400, {
      fieldErrors: parsed.error.flatten().fieldErrors,
    })
  }
  const { name, email, companyName, position, employeeCount, phone, deck, utm, referrer } =
    parsed.data
  const fields = { name, email, companyName, position, employeeCount }
  if (!(MARKETING_DECK_SLUGS as readonly string[]).includes(deck)) {
    return errorResponse('잘못된 요청입니다', 400)
  }

  // 모든 경로가 같은 조회를 하도록 중복 판정 앞에서 먼저 수행한다.
  // 운영 중 업무는 fallback 없는 직접 조회 — 실패하면 가입 링크를 만들지 않는다.
  const runningIds = await listReleasedDeckIdsStrict().catch(() => null)
  // 가입 여부는 항상 조회한다(응답 시간 차이 최소화). 실패는 예외 전파(500).
  const registered = !!(await prisma.user.findFirst({
    where: { email: { equals: email, mode: 'insensitive' } },
    select: { id: true },
  }))
  const duplicate = await prisma.marketingLead.findFirst({
    where: {
      email: fields.email,
      deck,
      status: { not: 'DROPPED' },
      createdAt: { gte: new Date(Date.now() - DUPLICATE_WINDOW_MS) },
    },
    select: { id: true },
  })
  // 가입자·공개 분기는 리드를 만들지 않으므로 최근 처리 기록으로 같은 10분 중복 판정을 한다
  const registeredKey = `${deck}:${email}`
  const registeredRecently = recentRegistered.get(registeredKey)
  if (registeredRecently !== undefined && Date.now() - registeredRecently >= DUPLICATE_WINDOW_MS)
    recentRegistered.delete(registeredKey)
  // 응답은 가입 여부·업무 공개 여부와 무관하게 항상 같다 — 가입 링크는 메일로만 보낸다
  if (duplicate || (registered && recentRegistered.has(registeredKey)))
    return NextResponse.json({ ok: true }, { status: 201 })
  const deckName = DECK_META[deck as keyof typeof DECK_META].name

  // 가입자가 운영 중(공개) 업무를 신청 — 리드를 만들지 않고 로그인 안내 메일만 보낸다.
  // 리드 수 기반 한도에 안 잡히므로 전역 레이트리밋을 함께 건다. 모든 발송은 응답 뒤(after).
  if (registered && runningIds?.includes(deck)) {
    console.info('[leads] 기존 가입자 공개 업무 신청 — 로그인 안내', deck)
    rememberRegistered(registeredKey)
    const recentCount = await prisma.marketingLead.count({
      where: { createdAt: { gte: new Date(Date.now() - 60 * 60 * 1000) } },
    })
    if (recentCount > NOTIFY_HOURLY_LIMIT || !checkRateLimit('lead-registered:global')) {
      console.warn('[leads] 가입자 로그인 안내 한도 초과 — 메일 생략')
    } else {
      after(async () => {
        try {
          await notifyRegisteredApplicant({ deck, deckName, email })
        } catch (err) {
          console.error('[leads] 알림 실패:', (err as Error)?.message)
        }
      })
    }
    return NextResponse.json({ ok: true }, { status: 201 })
  }

  const enc = encryptPii(phone)
  const lead = await prisma.marketingLead.create({
    data: {
      ...fields,
      deck,
      phoneEnc: enc.encrypted,
      phoneIv: enc.iv,
      consentAt: new Date(),
      utm: utm as Prisma.InputJsonValue | undefined,
      referrer: (() => {
        if (!referrer) return null
        try {
          const host = new URL(referrer).hostname
          return host === 'workdeck.work' ||
            host.endsWith('.workdeck.work') ||
            host === req.nextUrl.hostname
            ? null
            : referrer
        } catch {
          return null
        }
      })(),
    },
  })

  // 스팸 폭주 시 알림 채널을 보호한다 — 저장은 유지하고 알림만 건너뛴다
  const recentCount = await prisma.marketingLead.count({
    where: { createdAt: { gte: new Date(Date.now() - 60 * 60 * 1000) } },
  })
  if (recentCount > NOTIFY_HOURLY_LIMIT) {
    console.warn('[leads] 최근 1시간 접수 과다 — 알림 생략:', recentCount)
    return NextResponse.json({ ok: true }, { status: 201 })
  }

  const notify = {
    leadId: lead.id,
    ...fields,
    employeeCount: employeeCountLabel(fields.employeeCount),
    deck,
    deckName,
    phone,
  }
  const released = runningIds ? runningIds.includes(deck) : await isReleased(deck)
  const runningDecks = (runningIds ?? []).flatMap((id) =>
    id in DECK_META ? [DECK_META[id as keyof typeof DECK_META].name] : []
  )
  const canResend = released || (runningIds !== null && !registered && runningDecks.length > 0)
  // 발송은 응답 뒤에 — 응답 시간으로 가입 여부가 드러나지 않게 한다(DB 쓰기 없음).
  after(async () => {
    // 메일 링크 — 응답에는 절대 싣지 않는다. 계산 실패 시 링크 없이 보낸다.
    let signupUrl: string | undefined
    try {
      if (runningIds) {
        if (released) signupUrl = signupUrlForLead(lead)
        else if (!registered && runningDecks.length > 0) {
          const first = await findSignupLead(email)
          if (first) signupUrl = signupUrlForLead(first)
        }
      }
    } catch (err) {
      console.error('[leads] 가입 링크 계산 실패:', (err as Error)?.message)
    }
    const results = await Promise.allSettled([
      // 버튼 표시는 힌트일 뿐 — 실제 재발송 가능 여부는 sendLeadInvite 가 주소 단위로 다시 판정한다.
      notifySlack(notify, { canResend }),
      notifyEmail(notify),
      notifyApplicant(notify, { released, signupUrl, runningDecks }),
    ])
    for (const r of results) {
      // 개인정보가 섞이지 않도록 메시지만 남긴다
      if (r.status === 'rejected') console.error('[leads] 알림 실패:', (r.reason as Error)?.message)
    }
  })

  return NextResponse.json({ ok: true }, { status: 201 })
}
