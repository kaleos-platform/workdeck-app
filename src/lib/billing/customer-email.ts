import { z } from 'zod'
import { prisma } from '@/lib/prisma'

const LOOKUP_TIMEOUT_MS = 2_000
// 토스 자동결제 승인 API customerEmail 최대 100자 — 넘으면 승인 자체가 4xx 로 거절된다.
const tossEmail = z.string().email().max(100)

async function lookup(customerKey: string): Promise<string | undefined> {
  const sub = await prisma.spaceSubscription.findUnique({
    where: { customerKey },
    select: { spaceId: true },
  })
  if (!sub) return warn('구독 없음')
  // 결제수단 등록·삭제는 OWNER 전용 → OWNER 가 결제 담당. 여러 명이면 임의로 고르지 않는다.
  const owners = await prisma.spaceMember.findMany({
    where: { spaceId: sub.spaceId, role: 'OWNER' },
    select: { user: { select: { email: true } } },
    take: 2,
  })
  if (owners.length !== 1) return warn(owners.length ? 'OWNER 여러 명' : 'OWNER 없음')
  const parsed = tossEmail.safeParse(owners[0].user.email)
  return parsed.success ? parsed.data : warn('이메일 형식·길이')
}

function warn(reason: string): undefined {
  console.warn('[billing] customerEmail 생략', { reason })
  return undefined
}

/**
 * 토스 결제 결과 메일 수신 주소(Space OWNER). 부가 기능이라 결제를 절대 막지 않는다 —
 * 조회 실패·지연(2초 초과)·조건 불충족이면 undefined 를 돌려 이메일 없이 승인한다.
 */
export async function billingCustomerEmail(customerKey: string): Promise<string | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(warn('조회 시간 초과')), LOOKUP_TIMEOUT_MS)
  })
  try {
    return await Promise.race([lookup(customerKey).catch(() => warn('조회 실패')), timeout])
  } finally {
    clearTimeout(timer)
  }
}
