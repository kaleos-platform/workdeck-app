/** @jest-environment node */
import { NextRequest } from 'next/server'
import { POST } from '../route'
import { requireSpaceAdmin } from '@/lib/agent/identity/space-admin'
import { uploadStorageBytes } from '@/lib/supabase/storage'

jest.mock('@/lib/api-helpers', () => ({
  errorResponse: (message: string, status: number) => Response.json({ message }, { status }),
}))
jest.mock('@/lib/domain', () => ({ getAppOrigin: () => 'https://app.test' }))
jest.mock('@/lib/agent/identity/space-admin', () => ({ requireSpaceAdmin: jest.fn() }))
jest.mock('@/lib/supabase/storage', () => ({
  SALES_CONTENT_BUCKET: 'sales-content-assets',
  uploadStorageBytes: jest.fn(),
}))

const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(32)])
const JPG = Buffer.concat([Buffer.from('ffd8ff', 'hex'), Buffer.alloc(32)])

// 테스트 환경은 멀티파트 Content-Length 를 자동으로 달지 않아 직접 단다(실제 브라우저는 항상 보낸다)
const upload = (bytes: Buffer, opts: { origin?: string | null; length?: number } = {}) => {
  const form = new FormData()
  form.set('file', new File([new Uint8Array(bytes)], 'logo.png', { type: 'image/png' }))
  const origin = opts.origin === undefined ? 'https://app.test' : opts.origin
  return new NextRequest('http://x/api', {
    method: 'POST',
    body: form,
    headers: {
      ...(origin ? { origin } : {}),
      'content-length': String(opts.length ?? bytes.length + 500),
    },
  })
}
const ctx = { params: Promise.resolve({ spaceId: 's1' }) }
const run = (r: NextRequest) => POST(r, ctx) as Promise<Response>

beforeEach(() => {
  jest.resetAllMocks()
  ;(requireSpaceAdmin as jest.Mock).mockResolvedValue({ userId: 'u1', role: 'ADMIN' })
  ;(uploadStorageBytes as jest.Mock).mockResolvedValue('https://p/pub/url.png')
})

it('PNG·JPG 는 {spaceId}/brand-assets/ 경로로 올리고 공개 URL 을 돌려준다', async () => {
  for (const [bytes, ext] of [
    [PNG, 'png'],
    [JPG, 'jpg'],
  ] as const) {
    const res = await run(upload(bytes))
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ url: 'https://p/pub/url.png' })
    expect((uploadStorageBytes as jest.Mock).mock.calls.at(-1)[1]).toMatch(
      new RegExp(`^s1/brand-assets/[0-9a-f-]{36}\\.${ext}$`)
    )
  }
})

it('SVG·위장 파일(확장자·MIME 만 이미지)은 매직 바이트로 거절한다(415)', async () => {
  expect(
    (await run(upload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')))).status
  ).toBe(415)
  expect((await run(upload(Buffer.from('GIF89a....')))).status).toBe(415)
  expect(uploadStorageBytes).not.toHaveBeenCalled()
})

it('1MB 초과는 본문을 읽기 전 Content-Length 로 거른다(413)', async () => {
  expect((await run(upload(PNG, { length: 2 * 1024 * 1024 }))).status).toBe(413)
  expect((await run(upload(Buffer.concat([PNG, Buffer.alloc(1024 * 1024)])))).status).toBe(413)
  expect(uploadStorageBytes).not.toHaveBeenCalled()
})

it('MEMBER 403, Origin 불일치 403 — 업로드하지 않는다', async () => {
  ;(requireSpaceAdmin as jest.Mock).mockResolvedValueOnce({
    error: Response.json({ message: 'x' }, { status: 403 }),
  })
  expect((await run(upload(PNG))).status).toBe(403)
  expect((await run(upload(PNG, { origin: 'https://evil.test' }))).status).toBe(403)
  expect(uploadStorageBytes).not.toHaveBeenCalled()
})
