/** @jest-environment node */
import { createHmac } from 'node:crypto'
import { NextRequest } from 'next/server'

const ingest = jest.fn()
jest.mock('@/lib/inquiry/workdeck-events', () => ({
  ingestResendEvent: (...a: unknown[]) => ingest(...a),
}))

import { POST } from '../route'

const raw = Buffer.from('route-secret-bytes').toString('base64')
const body = JSON.stringify({
  type: 'email.bounced',
  created_at: '2026-12-09T01:00:00.000Z',
  data: { email_id: 'em1', tags: { kind: 'inquiry_reply' } },
})
const req = (over: { sig?: string; ts?: string; id?: string; body?: string } = {}) => {
  const ts = over.ts ?? String(Math.floor(Date.now() / 1000))
  const id = over.id ?? 'msg_1'
  const b = over.body ?? body
  const sig =
    over.sig ??
    `v1,${createHmac('sha256', Buffer.from(raw, 'base64')).update(`${id}.${ts}.${b}`).digest('base64')}`
  return new NextRequest('http://localhost/api/webhooks/resend', {
    method: 'POST',
    headers: { 'svix-id': id, 'svix-timestamp': ts, 'svix-signature': sig },
    body: b,
  })
}

beforeEach(() => {
  jest.clearAllMocks()
  process.env.RESEND_WEBHOOK_SECRET = `whsec_${raw}`
  ingest.mockResolvedValue('applied')
})
afterAll(() => delete process.env.RESEND_WEBHOOK_SECRET)

describe('POST /api/webhooks/resend', () => {
  it('비밀값이 없으면 503', async () => {
    delete process.env.RESEND_WEBHOOK_SECRET
    expect((await POST(req())).status).toBe(503)
  })
  it('서명이 틀리면 401 — 저장하지 않는다', async () => {
    expect((await POST(req({ sig: 'v1,AAAA' }))).status).toBe(401)
    expect(ingest).not.toHaveBeenCalled()
  })
  it('본문이 바뀌면 401', async () => {
    const r = req()
    const tampered = new NextRequest('http://localhost/api/webhooks/resend', {
      method: 'POST',
      headers: r.headers,
      body: body.replace('em1', 'em2'),
    })
    expect((await POST(tampered)).status).toBe(401)
  })
  it('오래된 timestamp 는 401', async () => {
    expect((await POST(req({ ts: String(Math.floor(Date.now() / 1000) - 3600) }))).status).toBe(401)
  })
  it('정상 서명이면 이벤트를 넘긴다(svix-id·email_id·tags·created_at)', async () => {
    const res = await POST(req())
    expect(res.status).toBe(200)
    expect(ingest).toHaveBeenCalledWith({
      svixId: 'msg_1',
      type: 'email.bounced',
      emailId: 'em1',
      occurredAt: new Date('2026-12-09T01:00:00.000Z'),
      tags: { kind: 'inquiry_reply' },
      bounceType: null,
    })
  })
  it('bounce.type 을 넘긴다', async () => {
    const b = JSON.stringify({
      type: 'email.bounced',
      created_at: '2026-12-09T01:00:00.000Z',
      data: { email_id: 'em1', tags: { kind: 'inquiry_reply' }, bounce: { type: 'Temporary' } },
    })
    await POST(req({ body: b }))
    expect(ingest).toHaveBeenCalledWith(expect.objectContaining({ bounceType: 'Temporary' }))
  })
  it('저장 실패면 500 — Resend 가 다시 보낸다', async () => {
    ingest.mockRejectedValue(new Error('db down'))
    expect((await POST(req())).status).toBe(500)
  })
})
