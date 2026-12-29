/** @jest-environment node */
import { NextRequest } from 'next/server'
import { POST } from '../route'

const upload = jest.fn()
jest.mock('@/lib/inquiry/attachments/upload', () => ({
  uploadInquiryAttachments: (...a: unknown[]) => upload(...a),
}))
const peek = jest.fn()
jest.mock('@/lib/inquiry/attachments/grant', () => ({
  isAttachTokenFormat: (t: string) => /^[A-Za-z0-9_-]{43}$/.test(t),
  peekAttachGrant: (...a: unknown[]) => peek(...a),
}))
jest.mock('@/lib/prisma', () => ({ prisma: {} }))
const rate = jest.fn()
jest.mock('@/lib/hiring/applications', () => ({ checkRateLimit: (k: string) => rate(k) }))

const TOKEN = 'a'.repeat(43)
const ctx = { params: Promise.resolve({ formUuid: 'f1' }) }
const mk = (init: { headers?: Record<string, string>; body?: BodyInit | null }) =>
  new NextRequest('http://localhost/api/x', {
    method: 'POST',
    headers: init.headers,
    body: init.body,
    // @ts-expect-error node fetch 옵션
    duplex: 'half',
  })
const multipart = () => {
  const fd = new FormData()
  fd.append('files', new File([new Uint8Array([1, 2, 3])], 'a.png', { type: 'image/png' }))
  const r = new Response(fd)
  return r.arrayBuffer().then((buf) => ({ buf, ct: r.headers.get('content-type')! }))
}

beforeEach(() => {
  jest.clearAllMocks()
  rate.mockReturnValue(true)
  peek.mockResolvedValue(true)
  upload.mockResolvedValue({ ok: true, count: 1 })
})

describe('POST attachments', () => {
  it('Content-Length 없음 → 411', async () => {
    const res = await POST(mk({ headers: { 'x-inquiry-attach-token': TOKEN } }), ctx)
    expect(res.status).toBe(411)
  })

  it('Content-Length > 4MB → 413', async () => {
    const res = await POST(
      mk({ headers: { 'content-length': '4000001', 'x-inquiry-attach-token': TOKEN } }),
      ctx
    )
    expect(res.status).toBe(413)
  })

  it('레이트 리밋 → 429', async () => {
    rate.mockReturnValue(false)
    const res = await POST(
      mk({ headers: { 'content-length': '10', 'x-inquiry-attach-token': TOKEN } }),
      ctx
    )
    expect(res.status).toBe(429)
    expect(rate.mock.calls[0][0]).toMatch(/^inquiry-attach:/)
  })

  it('잘못된 형식 토큰 → 403, body 미파싱', async () => {
    const readSpy = jest.fn()
    const body = new ReadableStream(
      {
        pull(c) {
          readSpy()
          c.close()
        },
      },
      { highWaterMark: 0 }
    )
    const res = await POST(
      mk({ headers: { 'content-length': '10', 'x-inquiry-attach-token': 'bad' }, body }),
      ctx
    )
    expect(res.status).toBe(403)
    expect(readSpy).not.toHaveBeenCalled()
    expect(upload).not.toHaveBeenCalled()
  })

  it('만료·없는 토큰(peek false) → 403', async () => {
    peek.mockResolvedValue(false)
    const res = await POST(
      mk({ headers: { 'content-length': '10', 'x-inquiry-attach-token': TOKEN } }),
      ctx
    )
    expect(res.status).toBe(403)
  })

  it('거짓 Content-Length(작게 쓰고 5MB 전송) → 413', async () => {
    const body = new ReadableStream({
      start(c) {
        for (let i = 0; i < 5; i++) c.enqueue(new Uint8Array(1_000_000))
        c.close()
      },
    })
    const res = await POST(
      mk({
        headers: {
          'content-length': '100',
          'content-type': 'multipart/form-data; boundary=x',
          'x-inquiry-attach-token': TOKEN,
        },
        body,
      }),
      ctx
    )
    expect(res.status).toBe(413)
    expect(upload).not.toHaveBeenCalled()
  })

  it('깨진 multipart → 400', async () => {
    const res = await POST(
      mk({
        headers: {
          'content-length': '5',
          'content-type': 'multipart/form-data; boundary=x',
          'x-inquiry-attach-token': TOKEN,
        },
        body: 'hello',
      }),
      ctx
    )
    expect(res.status).toBe(400)
  })

  it('정상 → uploadInquiryAttachments 호출, 201 { ok, count }', async () => {
    const { buf, ct } = await multipart()
    const res = await POST(
      mk({
        headers: {
          'content-length': String(buf.byteLength),
          'content-type': ct,
          'x-inquiry-attach-token': TOKEN,
        },
        body: buf,
      }),
      ctx
    )
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ ok: true, count: 1 })
    const arg = upload.mock.calls[0][0]
    expect(arg.formUuid).toBe('f1')
    expect(arg.token).toBe(TOKEN)
    expect(arg.files).toHaveLength(1)
  })

  it('upload 실패 상태는 그대로 전달, 본문에 경로 없음', async () => {
    upload.mockResolvedValue({ ok: false, status: 413 })
    const { buf, ct } = await multipart()
    const res = await POST(
      mk({
        headers: {
          'content-length': String(buf.byteLength),
          'content-type': ct,
          'x-inquiry-attach-token': TOKEN,
        },
        body: buf,
      }),
      ctx
    )
    expect(res.status).toBe(413)
    expect(await res.json()).toEqual({ ok: false })
  })
})
