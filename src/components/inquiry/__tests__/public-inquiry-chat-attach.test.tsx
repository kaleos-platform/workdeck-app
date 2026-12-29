import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { PublicInquiryChat } from '../public-inquiry-chat'
import type { PublicInquiryForm } from '@/lib/inquiry/public-form'

const res = (status: number, body: unknown) => ({
  status,
  ok: status < 300,
  json: async () => body,
})
const fetchMock = jest.fn()
const form: PublicInquiryForm = {
  uuid: 'f1',
  name: '문의',
  brand: { name: '에이엠엘', logoUrl: null },
  fields: {
    phone: { enabled: false, required: false },
    company: { enabled: false, required: false },
    questions: [],
  },
  hasPublicFaq: true,
  retentionMonths: 3,
  chat: { enabled: true, greeting: '안녕하세요', chips: [], fallbackContact: null },
  requiredInfo: [],
  attachments: { maxFiles: 3, maxBytes: 1048576 },
  consentItems: ['이름'],
}
const token = (uid = 'u1') => {
  const now = Math.floor(Date.now() / 1000)
  return `${Buffer.from(JSON.stringify({ v: 1, uid, name: 'A', email: 'a@example.com', iat: now, exp: now + 600 })).toString('base64url')}.sig`
}
const identify = (uid = 'u1') =>
  fireEvent(
    window,
    new MessageEvent('message', {
      source: window.parent,
      data: { type: 'workdeck-inquiry:identify', token: token(uid) },
    })
  )
async function toSummary(f: PublicInquiryForm, withIdentity = true) {
  render(<PublicInquiryChat form={f} token="tok" embed={false} />)
  if (withIdentity) identify()
  fireEvent.change(screen.getByLabelText('메시지 입력'), { target: { value: '본문' } })
  fireEvent.click(screen.getByRole('button', { name: '보내기' }))
  if (withIdentity) await screen.findByRole('button', { name: '이대로 접수하기' })
  else {
    for (const v of ['홍길동', 'h@example.com']) {
      fireEvent.change(await screen.findByLabelText('메시지 입력'), { target: { value: v } })
      fireEvent.click(screen.getByRole('button', { name: '보내기' }))
    }
    await screen.findByRole('button', { name: '이대로 접수하기' })
  }
}
const file = (name: string, type = 'image/png', size = 10) =>
  new File([new Uint8Array(size)], name, { type })
const pick = (files: File[]) =>
  fireEvent.change(document.querySelector('input[type=file]')!, { target: { files } })
async function submit() {
  fireEvent.click(screen.getByRole('button', { name: '이대로 접수하기' }))
  fireEvent.click(screen.getByLabelText(/동의합니다/))
  fireEvent.click(screen.getByRole('button', { name: '동의하고 접수하기' }))
}
const uploads = () =>
  fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/submissions/attachments'))
function mockApi(uploadStatus = 201, withToken = true) {
  fetchMock.mockImplementation(async (url: string) => {
    const u = String(url)
    if (u.endsWith('/answer')) return res(200, { kind: 'intake' })
    if (u.endsWith('/submissions/attachments')) return res(uploadStatus, { ok: uploadStatus < 300 })
    if (u.endsWith('/submissions'))
      return res(
        201,
        withToken
          ? { ok: true, attachUpload: { token: 'T'.repeat(43), expiresAt: 'x' } }
          : { ok: true }
      )
    return res(204, {})
  })
}

beforeEach(() => {
  fetchMock.mockReset()
  global.fetch = fetchMock as unknown as typeof fetch
  Element.prototype.scrollIntoView = jest.fn()
  URL.createObjectURL = jest.fn(() => 'blob:x')
  URL.revokeObjectURL = jest.fn()
  mockApi()
})

it('attachments null 또는 identity 없음 → 사진 추가 없음', async () => {
  await toSummary({ ...form, attachments: null })
  expect(screen.queryByRole('button', { name: '사진 추가' })).toBeNull()
})
it('identity 없음 → 사진 추가 없음', async () => {
  await toSummary(form, false)
  expect(screen.queryByRole('button', { name: '사진 추가' })).toBeNull()
})
it('2장 고르고 접수 → 업로드 1회, files 2·토큰 헤더', async () => {
  await toSummary(form)
  expect(screen.getByText('PNG·JPG·GIF·WEBP, 장당 1MB, 최대 3장')).toBeInTheDocument()
  pick([file('a.png'), file('b.jpg', 'image/jpeg')])
  expect(screen.getByRole('button', { name: '사진 2 삭제' })).toBeInTheDocument()
  await submit()
  await waitFor(() => expect(uploads()).toHaveLength(1))
  const [url, init] = uploads()[0]
  expect(url).toBe('/api/inquiry-public/forms/f1/submissions/attachments')
  expect(init.headers['x-inquiry-attach-token']).toBe('T'.repeat(43))
  expect((init.body as FormData).getAll('files')).toHaveLength(2)
  await screen.findByRole('button', { name: '다른 문의하기' })
  expect(screen.queryByText(/사진은 올리지 못했어요/)).toBeNull()
})
it('업로드 실패 → ② 문구, 접수 완료 유지', async () => {
  mockApi(500)
  await toSummary(form)
  pick([file('a.png')])
  await submit()
  expect(
    await screen.findByText(
      /문의는 접수됐어요\. 사진은 올리지 못했어요\. 회신 메일에 사진을 첨부해 보내 주세요\./
    )
  ).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '다른 문의하기' })).toBeInTheDocument()
})
it('사진을 골랐는데 응답에 attachUpload 없음 → ② 문구', async () => {
  mockApi(201, false)
  await toSummary(form)
  pick([file('a.png')])
  await submit()
  expect(await screen.findByText(/사진은 올리지 못했어요/)).toBeInTheDocument()
  expect(uploads()).toHaveLength(0)
})
it('1MiB 초과 → 안내, 미추가', async () => {
  await toSummary(form)
  pick([file('big.png', 'image/png', 1048577)])
  expect(screen.getByText('장당 1MB 이하 PNG·JPG·GIF·WEBP만 올릴 수 있어요')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '사진 1 삭제' })).toBeNull()
})
it('사진 없으면 업로드 안 함', async () => {
  await toSummary(form)
  await submit()
  await screen.findByRole('button', { name: '다른 문의하기' })
  expect(uploads()).toHaveLength(0)
})

it('계정이 바뀌면 고른 사진을 버리고 업로드하지 않는다', async () => {
  await toSummary(form)
  pick([file('a.png')])
  expect(screen.getByRole('button', { name: '사진 1 삭제' })).toBeInTheDocument()
  identify('u2')
  await waitFor(() => expect(screen.queryByRole('button', { name: '사진 1 삭제' })).toBeNull())
  await submit()
  await screen.findByRole('button', { name: '다른 문의하기' })
  expect(uploads()).toHaveLength(0)
})
