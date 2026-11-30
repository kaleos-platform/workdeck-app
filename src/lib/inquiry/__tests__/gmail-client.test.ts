/** @jest-environment node */
// 고객 Gmail OAuth 클라이언트 저장 — 형식·secret 생략 규칙·메일함 REAUTH 전환·암호문 v1 형식.
const queryRaw = jest.fn()
const tx = {
  $queryRaw: (...a: unknown[]) => queryRaw(...a),
  inquirySettings: { findUnique: jest.fn(), upsert: jest.fn() },
  inquiryMailbox: { updateMany: jest.fn() },
}
jest.mock('@/lib/prisma', () => ({
  prisma: {
    $transaction: (fn: (t: unknown) => unknown) => fn(tx),
    inquirySettings: { findUnique: (a: unknown) => tx.inquirySettings.findUnique(a) },
  },
}))

import { decryptField, encryptField, isV1 } from '@/lib/crypto/field-crypto'
import { gmailClientForSpace, saveGmailClient } from '../gmail-client'

const CID = '1234-abc.apps.googleusercontent.com'
const SECRET = 'GOCSPX-super-secret-value'

beforeEach(() => {
  jest.clearAllMocks()
  process.env.ENCRYPTION_KEY_V1 = 'b'.repeat(64)
  tx.inquirySettings.findUnique.mockResolvedValue(null)
  tx.inquirySettings.upsert.mockResolvedValue({})
  tx.inquiryMailbox.updateMany.mockResolvedValue({ count: 0 })
})
afterEach(() => {
  delete process.env.VERCEL_ENV
  delete process.env.ENCRYPTION_WRITE_VERSION
})

describe('saveGmailClient', () => {
  it('Space 락 안에서 저장하고 secret 은 v1 암호문(운영 env 흉내에서도)이며 평문이 새지 않는다', async () => {
    process.env.VERCEL_ENV = 'production' // 쓰기 버전 미설정 — 일반 용도는 v0, space-secret 은 v1 강제
    const r = await saveGmailClient('sp1', { clientId: CID, clientSecret: SECRET })
    expect(r).toEqual({ ok: true, clientIdChanged: true, reauthMailboxes: 0 })
    expect(queryRaw.mock.calls[0][1]).toBe('inquiry-gmail-client:sp1')
    const arg = tx.inquirySettings.upsert.mock.calls[0][0]
    expect(arg.update.gmailClientId).toBe(CID)
    expect(isV1(arg.update.gmailClientSecretEnc)).toBe(true)
    expect(arg.update.gmailClientSecretIv).toBe('v1')
    expect(JSON.stringify(arg)).not.toContain(SECRET)
    expect(
      decryptField('space-secret', arg.update.gmailClientSecretEnc, arg.update.gmailClientSecretIv)
    ).toBe(SECRET)
  })

  it('변조된 암호문은 복호화에 실패한다', () => {
    const enc = encryptField('space-secret', SECRET)
    const parts = enc.encrypted.split(':')
    const ct = Buffer.from(parts[4], 'base64')
    ct[0] ^= 1
    parts[4] = ct.toString('base64')
    expect(() => decryptField('space-secret', parts.join(':'), enc.iv)).toThrow()
  })

  it.each([
    ['http://x.apps.googleusercontent.com'],
    ['abc.googleusercontent.com'],
    ['ABC.apps.googleusercontent.com'],
    [''],
  ])('Client ID 형식 오류(%s) → 저장 없음', async (clientId) => {
    const r = await saveGmailClient('sp1', { clientId, clientSecret: SECRET })
    expect(r).toEqual({ ok: false, reason: 'invalid_client_id' })
    expect(tx.inquirySettings.upsert).not.toHaveBeenCalled()
  })

  it('secret 길이 10~200 밖이면 거부', async () => {
    for (const clientSecret of ['short', 'x'.repeat(201)]) {
      expect(await saveGmailClient('sp1', { clientId: CID, clientSecret })).toEqual({
        ok: false,
        reason: 'invalid_secret',
      })
    }
    expect(tx.inquirySettings.upsert).not.toHaveBeenCalled()
  })

  it('secret 생략 — clientId 가 같고 저장된 secret 이 있을 때만 허용(암호문은 건드리지 않음)', async () => {
    tx.inquirySettings.findUnique.mockResolvedValue({
      gmailClientId: CID,
      gmailClientSecretEnc: 'enc',
    })
    const r = await saveGmailClient('sp1', { clientId: CID })
    expect(r).toMatchObject({ ok: true, clientIdChanged: false })
    expect(tx.inquirySettings.upsert.mock.calls[0][0].update).toEqual({ gmailClientId: CID })
    expect(tx.inquiryMailbox.updateMany).not.toHaveBeenCalled() // secret 만 바뀌면 메일함 유지
  })

  it('secret 생략 — clientId 가 다르거나 저장된 secret 이 없으면 거부', async () => {
    tx.inquirySettings.findUnique.mockResolvedValue({
      gmailClientId: 'old.apps.googleusercontent.com',
      gmailClientSecretEnc: 'enc',
    })
    expect(await saveGmailClient('sp1', { clientId: CID })).toEqual({
      ok: false,
      reason: 'secret_required',
    })
    tx.inquirySettings.findUnique.mockResolvedValue(null)
    expect(await saveGmailClient('sp1', { clientId: CID })).toEqual({
      ok: false,
      reason: 'secret_required',
    })
    expect(tx.inquirySettings.upsert).not.toHaveBeenCalled()
  })

  it('secret 만 바꾸면 메일함 상태를 건드리지 않는다', async () => {
    tx.inquirySettings.findUnique.mockResolvedValue({
      gmailClientId: CID,
      gmailClientSecretEnc: 'enc',
    })
    await saveGmailClient('sp1', { clientId: CID, clientSecret: SECRET })
    expect(tx.inquiryMailbox.updateMany).not.toHaveBeenCalled()
  })

  it('clientId 가 바뀌면 다른 클라이언트로 발급된(또는 정보 없는) ACTIVE 메일함만 REAUTH(client_changed)', async () => {
    tx.inquirySettings.findUnique.mockResolvedValue({
      gmailClientId: 'old.apps.googleusercontent.com',
      gmailClientSecretEnc: 'enc',
    })
    tx.inquiryMailbox.updateMany.mockResolvedValue({ count: 2 })
    const r = await saveGmailClient('sp1', { clientId: CID, clientSecret: SECRET })
    expect(r).toEqual({ ok: true, clientIdChanged: true, reauthMailboxes: 2 })
    expect(tx.inquiryMailbox.updateMany).toHaveBeenCalledWith({
      where: {
        spaceId: 'sp1',
        status: 'ACTIVE',
        OR: [{ issuedClientId: null }, { issuedClientId: { not: CID } }],
      },
      data: { status: 'REAUTH_REQUIRED', lastError: 'client_changed' },
    })
  })
})

describe('gmailClientForSpace', () => {
  it('저장된 secret 을 복호화해 돌려주고, 미설정·복호화 실패는 null', async () => {
    const enc = encryptField('space-secret', SECRET)
    tx.inquirySettings.findUnique.mockResolvedValue({
      gmailClientId: CID,
      gmailClientSecretEnc: enc.encrypted,
      gmailClientSecretIv: enc.iv,
    })
    expect(await gmailClientForSpace('sp1')).toEqual({ clientId: CID, clientSecret: SECRET })
    tx.inquirySettings.findUnique.mockResolvedValue({
      gmailClientId: CID,
      gmailClientSecretEnc: `${enc.encrypted}x`,
      gmailClientSecretIv: enc.iv,
    })
    expect(await gmailClientForSpace('sp1')).toBeNull()
    tx.inquirySettings.findUnique.mockResolvedValue(null)
    expect(await gmailClientForSpace('sp1')).toBeNull()
  })
})
