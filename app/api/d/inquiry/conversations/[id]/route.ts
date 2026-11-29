import { NextRequest, NextResponse } from 'next/server'
import { resolveDeckContext, errorResponse } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { decryptInquiryContact } from '@/lib/inquiry/pii'

type Params = { params: Promise<{ id: string }> }

// 문의 상세(읽기 전용) — MEMBER 이상. 연락처는 서버에서만 복호화하고 해시·암호문은 응답에서 뺀다.
export async function GET(_req: NextRequest, { params }: Params) {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID)
  if ('error' in resolved) return resolved.error
  const { id } = await params

  const row = await prisma.inquiryConversation.findFirst({
    where: { id, spaceId: resolved.space.id },
    select: {
      // 응답에 싣는 컬럼(허용 목록)
      id: true,
      status: true,
      resolvedNote: true,
      category: true,
      summary: true,
      source: true,
      spamReason: true,
      consentAt: true,
      lastHandledAt: true,
      rawPurgedAt: true,
      triageState: true,
      sendState: true,
      createdAt: true,
      repliedAt: true,
      form: { select: { id: true, name: true } },
      brand: { select: { id: true, name: true } },
      messages: {
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          direction: true,
          channel: true,
          bodyText: true,
          aiMeta: true,
          createdAt: true,
        },
      },
      // 복호화·재문의 조회용 — 응답에는 싣지 않는다
      brandId: true,
      contactNameEnc: true,
      contactNameIv: true,
      contactEmailEnc: true,
      contactEmailIv: true,
      contactPhoneEnc: true,
      contactPhoneIv: true,
      contactEmailHash: true,
    },
  })
  if (!row) return errorResponse('문의를 찾을 수 없습니다', 404)

  const contact = decryptInquiryContact(row)

  // 재문의 — 같은 브랜드(null 은 null 끼리)·같은 이메일 해시의 이전 문의
  const previous = row.contactEmailHash
    ? await prisma.inquiryConversation.findMany({
        where: {
          spaceId: resolved.space.id,
          brandId: row.brandId,
          contactEmailHash: row.contactEmailHash,
          id: { not: row.id },
          createdAt: { lt: row.createdAt },
        },
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: { id: true, status: true, category: true, createdAt: true },
      })
    : []

  const conversation = {
    id: row.id,
    status: row.status,
    resolvedNote: row.resolvedNote,
    category: row.category,
    summary: row.summary,
    source: row.source,
    spamReason: row.spamReason,
    consentAt: row.consentAt,
    lastHandledAt: row.lastHandledAt,
    rawPurgedAt: row.rawPurgedAt,
    triageState: row.triageState,
    sendState: row.sendState,
    createdAt: row.createdAt,
    repliedAt: row.repliedAt,
    form: row.form,
    brand: row.brand,
    messages: row.messages,
  }
  return NextResponse.json({ conversation, contact, previous })
}
