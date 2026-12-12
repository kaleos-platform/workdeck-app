/** @jest-environment node */
process.env.ENCRYPTION_KEY_V1 = 'a'.repeat(64)
process.env.ENCRYPTION_WRITE_VERSION = 'v1'

import { NextRequest } from 'next/server'
import { POST, PATCH, DELETE } from '../route'
import { GET as getForm } from '../../route'
import {
  loadFormIdentitySecret,
  signInquiryIdentity,
  verifyInquiryIdentity,
} from '@/lib/inquiry/identity'

let role = 'ADMIN'
jest.mock('@/lib/api-helpers', () => ({
  ...jest.requireActual('@/lib/api-helpers'),
  resolveDeckContext: async () => ({ user: { id: 'u1' }, space: { id: 's1' }, role }),
}))

type Row = {
  id: string
  spaceId: string
  identitySecretEnc: string | null
  identitySecretIv: string | null
  identityRequired: boolean
}
let rows: Row[] = []
const match = (w: { id?: string; spaceId?: string }) =>
  rows.find((r) => (!w.id || r.id === w.id) && (!w.spaceId || r.spaceId === w.spaceId)) ?? null
const p = {
  inquiryForm: {
    findFirst: jest.fn(async ({ where }) => match(where)),
    findUnique: jest.fn(async ({ where }) => match(where)),
    update: jest.fn(async ({ where, data }) => Object.assign(match(where)!, data)),
  },
}
jest.mock('@/lib/prisma', () => ({
  get prisma() {
    return p
  },
}))

const ctx = (id = 'f1') => ({ params: Promise.resolve({ id }) })
const req = (method: string, body?: unknown) =>
  new NextRequest('http://localhost/x', { method, body: body ? JSON.stringify(body) : undefined })
const claims = (n = Math.floor(Date.now() / 1000)) => ({
  v: 1 as const,
  uid: 'u',
  iat: n,
  exp: n + 60,
})

beforeEach(() => {
  jest.clearAllMocks()
  role = 'ADMIN'
  rows = [
    {
      id: 'f1',
      spaceId: 's1',
      identitySecretEnc: null,
      identitySecretIv: null,
      identityRequired: false,
    },
    {
      id: 'f2',
      spaceId: 'other',
      identitySecretEnc: null,
      identitySecretIv: null,
      identityRequired: false,
    },
  ]
})

it('POST 는 secret 을 한 번 돌려주고 DB 에는 암호문만 있다', async () => {
  const res = await POST(req('POST'), ctx())
  expect(res.status).toBe(200)
  const { secret } = await res.json()
  expect(secret).toEqual(expect.any(String))
  const row = rows[0]
  expect(row.identitySecretEnc).toBeTruthy()
  expect(JSON.stringify(row)).not.toContain(secret)
  expect(await loadFormIdentitySecret('f1')).toBe(secret)
})

it('POST 를 다시 하면 이전 secret 으로 서명한 값은 signature 로 거부된다', async () => {
  const first = (await (await POST(req('POST'), ctx())).json()).secret
  const token = signInquiryIdentity(claims(), first)
  const second = (await (await POST(req('POST'), ctx())).json()).secret
  expect(second).not.toBe(first)
  const current = (await loadFormIdentitySecret('f1'))!
  expect(verifyInquiryIdentity(token, current, Date.now())).toEqual({
    ok: false,
    reason: 'signature',
  })
  expect(verifyInquiryIdentity(signInquiryIdentity(claims(), second), current, Date.now()).ok).toBe(
    true
  )
})

it('다른 Space 폼이면 404 이고 저장하지 않는다', async () => {
  for (const call of [POST(req('POST'), ctx('f2')), DELETE(req('DELETE'), ctx('f2'))])
    expect((await call).status).toBe(404)
  expect((await PATCH(req('PATCH', { required: false }), ctx('f2'))).status).toBe(404)
  expect(rows[1].identitySecretEnc).toBeNull()
  expect(p.inquiryForm.update).not.toHaveBeenCalled()
})

it('권한 없는 역할이면 403', async () => {
  role = 'MEMBER'
  expect((await POST(req('POST'), ctx())).status).toBe(403)
  expect((await PATCH(req('PATCH', { required: true }), ctx())).status).toBe(403)
  expect((await DELETE(req('DELETE'), ctx())).status).toBe(403)
  expect(rows[0].identitySecretEnc).toBeNull()
})

it('키 없이 PATCH required:true 면 400, 키가 있으면 저장', async () => {
  expect((await PATCH(req('PATCH', { required: true }), ctx())).status).toBe(400)
  expect(rows[0].identityRequired).toBe(false)
  await POST(req('POST'), ctx())
  expect((await PATCH(req('PATCH', { required: true }), ctx())).status).toBe(200)
  expect(rows[0].identityRequired).toBe(true)
})

it('DELETE 후 loadFormIdentitySecret 은 null 이고 required 도 꺼진다', async () => {
  await POST(req('POST'), ctx())
  await PATCH(req('PATCH', { required: true }), ctx())
  expect((await DELETE(req('DELETE'), ctx())).status).toBe(200)
  expect(await loadFormIdentitySecret('f1')).toBeNull()
  expect(rows[0].identityRequired).toBe(false)
})

it('폼 GET 응답에는 비밀키 칸이 없고 identityEnabled·identityRequired 만 있다', async () => {
  await POST(req('POST'), ctx())
  const res = await getForm(req('GET'), ctx())
  const { form } = await res!.json()
  expect(form).toMatchObject({ identityEnabled: true, identityRequired: false })
  expect(form).not.toHaveProperty('identitySecretEnc')
  expect(form).not.toHaveProperty('identitySecretIv')
})
