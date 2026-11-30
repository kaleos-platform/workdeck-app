/**
 * 문의 관리 Gmail — 고객이 설정 화면에서 넣은 Google OAuth 클라이언트(Client ID·Secret).
 * secret 은 encryptField('space-secret')(운영에서도 v1 AES-GCM)로만 저장하고, 응답·로그에 싣지 않는다.
 */
import type { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { decryptField, encryptField } from '@/lib/crypto/field-crypto'
import { GMAIL_CLIENT_ID_RE, gmailClientLockKey } from '@/lib/inquiry/gmail-config'

export interface GmailClient {
  clientId: string
  clientSecret: string
}

/** 트랜잭션 클라이언트 또는 prisma — 발송·콜백이 락 안에서 같은 트랜잭션으로 읽을 수 있게 한다 */
type Db = Pick<Prisma.TransactionClient, 'inquirySettings'>

/** Space 의 현재 클라이언트 — 미설정이거나 복호화에 실패하면 null(호출부가 "연동 정보 없음"으로 처리) */
export async function gmailClientForSpace(
  spaceId: string,
  db: Db = prisma
): Promise<GmailClient | null> {
  const row = await db.inquirySettings.findUnique({
    where: { spaceId },
    select: { gmailClientId: true, gmailClientSecretEnc: true, gmailClientSecretIv: true },
  })
  if (!row?.gmailClientId || !row.gmailClientSecretEnc || !row.gmailClientSecretIv) return null
  try {
    return {
      clientId: row.gmailClientId,
      clientSecret: decryptField('space-secret', row.gmailClientSecretEnc, row.gmailClientSecretIv),
    }
  } catch (err) {
    // 저장돼 있는데 풀 수 없음(키 교체·설정 실수) — 미설정처럼 보이므로 원인 추적용으로 오류 이름만 남긴다
    console.warn(
      '[inquiry-gmail] client secret 복호화 실패',
      err instanceof Error ? err.name : typeof err
    )
    return null
  }
}

export type SaveGmailClientResult =
  | { ok: true; clientIdChanged: boolean; reauthMailboxes: number }
  | { ok: false; reason: 'invalid_client_id' | 'invalid_secret' | 'secret_required' }

/**
 * Client ID·Secret 저장 — 한 트랜잭션·Space advisory lock 안에서 처리한다.
 * secret 생략은 clientId 가 기존과 같을 때만. clientId 가 바뀌면 이 Space 의 ACTIVE 메일함 중
 * 다른 클라이언트로 발급된(또는 발급 정보 없는) 행을 REAUTH_REQUIRED(client_changed)로 돌린다.
 */
export async function saveGmailClient(
  spaceId: string,
  input: { clientId: string; clientSecret?: string }
): Promise<SaveGmailClientResult> {
  const clientId = input.clientId.trim()
  if (!GMAIL_CLIENT_ID_RE.test(clientId)) return { ok: false, reason: 'invalid_client_id' }
  const secret = input.clientSecret?.trim()
  if (secret !== undefined && (secret.length < 10 || secret.length > 200)) {
    return { ok: false, reason: 'invalid_secret' }
  }

  return prisma.$transaction(async (tx): Promise<SaveGmailClientResult> => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${gmailClientLockKey(spaceId)}))`
    const prev = await tx.inquirySettings.findUnique({
      where: { spaceId },
      select: { gmailClientId: true, gmailClientSecretEnc: true },
    })
    const clientIdChanged = prev?.gmailClientId !== clientId
    // 생략은 같은 clientId 이고 저장된 secret 이 있을 때만 — 다른 클라이언트에 옛 secret 을 붙이지 않는다
    if (!secret && (clientIdChanged || !prev?.gmailClientSecretEnc)) {
      return { ok: false, reason: 'secret_required' }
    }

    const enc = secret ? encryptField('space-secret', secret) : null
    const data = {
      gmailClientId: clientId,
      ...(enc ? { gmailClientSecretEnc: enc.encrypted, gmailClientSecretIv: enc.iv } : {}),
    }
    await tx.inquirySettings.upsert({
      where: { spaceId },
      create: { spaceId, ...data },
      update: data,
    })

    let reauthMailboxes = 0
    if (clientIdChanged) {
      const res = await tx.inquiryMailbox.updateMany({
        where: {
          spaceId,
          status: 'ACTIVE',
          OR: [{ issuedClientId: null }, { issuedClientId: { not: clientId } }],
        },
        data: { status: 'REAUTH_REQUIRED', lastError: 'client_changed' },
      })
      reauthMailboxes = res.count
    }
    return { ok: true, clientIdChanged, reauthMailboxes }
  })
}
