/** @jest-environment node */
process.env.ENCRYPTION_KEY_V1 = 'a'.repeat(64)
process.env.ENCRYPTION_WRITE_VERSION = 'v1'

import { NextRequest } from 'next/server'
import { POST, PATCH, DELETE } from '../route'
import { GET as getForm, PATCH as updateForm } from '../../route'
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
  fields: {
    phone: { enabled: boolean; required: boolean }
    company: { enabled: boolean; required: boolean }
    questions: []
    chat?: { enabled: boolean; chips: [] }
  }
}
let rows: Row[] = []
type Where = {
  id?: string
  spaceId?: string
  identitySecretEnc?: { not: null }
  identitySecretIv?: { not: null }
  identityRequired?: boolean
  fields?: { path: string[]; equals: boolean }
}
const match = (w: Where) =>
  rows.find(
    (r) =>
      (!w.id || r.id === w.id) &&
      (!w.spaceId || r.spaceId === w.spaceId) &&
      (!w.identitySecretEnc || r.identitySecretEnc !== w.identitySecretEnc.not) &&
      (!w.identitySecretIv || r.identitySecretIv !== w.identitySecretIv.not) &&
      (w.identityRequired === undefined || r.identityRequired === w.identityRequired) &&
      (!w.fields || r.fields.chat?.enabled === w.fields.equals)
  ) ?? null
const p = {
  inquiryForm: {
    findFirst: jest.fn(async ({ where }) => {
      const row = match(where)
      return row ? { ...row } : null
    }),
    findUnique: jest.fn(async ({ where }) => match(where)),
    update: jest.fn(async ({ where, data }) => Object.assign(match(where)!, data)),
    updateMany: jest.fn(async ({ where, data }: { where: Where; data: Partial<Row> }) => {
      const row = match(where)
      if (!row) return { count: 0 }
      Object.assign(row, data)
      return { count: 1 }
    }),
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

const fields = (chat = true): Row['fields'] => ({
  phone: { enabled: false, required: false },
  company: { enabled: false, required: false },
  questions: [],
  chat: { enabled: chat, chips: [] },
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
      fields: fields(),
    },
    {
      id: 'f2',
      spaceId: 'other',
      identitySecretEnc: null,
      identitySecretIv: null,
      identityRequired: false,
      fields: fields(),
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

it('PATCH 조회 후 DELETE 가 먼저 끝나면 필수 활성화를 400 으로 거절한다', async () => {
  await POST(req('POST'), ctx())
  const patchReq = req('PATCH', { required: true })
  jest.spyOn(patchReq, 'json').mockImplementationOnce(async () => {
    expect((await DELETE(req('DELETE'), ctx())).status).toBe(200)
    return { required: true }
  })

  const res = await PATCH(patchReq, ctx())

  expect(res.status).toBe(400)
  expect(await res.json()).toMatchObject({
    message: '먼저 키를 발급하고 대화창을 켠 뒤 저장해 주세요',
  })
  expect(rows[0]).toMatchObject({
    identitySecretEnc: null,
    identitySecretIv: null,
    identityRequired: false,
  })
  expect(p.inquiryForm.updateMany).toHaveBeenCalledWith({
    where: {
      id: 'f1',
      identitySecretEnc: { not: null },
      identitySecretIv: { not: null },
      fields: { path: ['chat', 'enabled'], equals: true },
    },
    data: { identityRequired: true },
  })
})

it.each(['identitySecretEnc', 'identitySecretIv'] as const)(
  '%s 가 없으면 PATCH required:true 를 400 으로 거절한다',
  async (field) => {
    await POST(req('POST'), ctx())
    rows[0][field] = null

    expect((await PATCH(req('PATCH', { required: true }), ctx())).status).toBe(400)
    expect(rows[0].identityRequired).toBe(false)
  }
)

it('키가 없어도 PATCH required:false 로 필수를 해제할 수 있다', async () => {
  rows[0].identityRequired = true

  expect((await PATCH(req('PATCH', { required: false }), ctx())).status).toBe(200)
  expect(rows[0].identityRequired).toBe(false)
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

it.each([false, undefined])(
  '일반 폼에서는 키가 있어도 로그인 필수를 켤 수 없다: %s',
  async (chat) => {
    await POST(req('POST'), ctx())
    rows[0].fields = chat === undefined ? { ...fields(), chat: undefined } : fields(chat)
    const response = await PATCH(req('PATCH', { required: true }), ctx())
    expect(response.status).toBe(400)
    expect(rows[0].identityRequired).toBe(false)
  }
)

it.each([false, undefined])(
  '로그인 필수 폼은 대화창을 끄거나 생략한 fields 저장을 거부한다: %s',
  async (chat) => {
    await POST(req('POST'), ctx())
    await PATCH(req('PATCH', { required: true }), ctx())
    const nextFields = {
      ...fields(),
      chat: chat === undefined ? undefined : { enabled: chat, chips: [] },
    }
    const response = await updateForm(
      req('PATCH', { name: '변경 이름', fields: nextFields }),
      ctx()
    )
    if (!response) throw new Error('폼 수정 응답이 없습니다')
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({
      message: '먼저 로그인 확인 필수를 해제해 주세요',
    })
    expect(rows[0].fields.chat?.enabled).toBe(true)
    expect(rows[0]).not.toHaveProperty('name')
  }
)

it('필수 해제 뒤에는 대화창을 끄고 안전한 폼 DTO를 반환한다', async () => {
  await POST(req('POST'), ctx())
  const nextFields = fields(false)
  const response = await updateForm(req('PATCH', { fields: nextFields }), ctx())
  if (!response) throw new Error('폼 수정 응답이 없습니다')
  expect(response.status).toBe(200)
  const { form } = await response.json()
  expect(form.fields.chat.enabled).toBe(false)
  expect(form.identityRequired).toBe(false)
  expect(form).not.toHaveProperty('identitySecretEnc')
  expect(p.inquiryForm.updateMany).toHaveBeenCalledWith({
    where: { id: 'f1', spaceId: 's1', identityRequired: false },
    data: { fields: nextFields },
  })
})

it('로그인 필수여도 대화창을 유지하는 수정은 허용한다', async () => {
  rows[0].identityRequired = true
  const response = await updateForm(req('PATCH', { name: '새 이름', fields: fields() }), ctx())
  if (!response) throw new Error('폼 수정 응답이 없습니다')
  expect(response.status).toBe(200)
  expect(rows[0]).toMatchObject({ name: '새 이름', identityRequired: true })
})

it('필수 활성화 직전 대화창 비활성화가 먼저 저장되면 필수를 켜지 않는다', async () => {
  await POST(req('POST'), ctx())
  const write = p.inquiryForm.updateMany.getMockImplementation()
  if (!write) throw new Error('폼 저장 mock이 없습니다')
  p.inquiryForm.updateMany.mockImplementationOnce(async (args) => {
    const response = await updateForm(req('PATCH', { fields: fields(false) }), ctx())
    if (!response) throw new Error('폼 수정 응답이 없습니다')
    expect(response.status).toBe(200)
    return write(args)
  })
  expect((await PATCH(req('PATCH', { required: true }), ctx())).status).toBe(400)
  expect(rows[0]).toMatchObject({ identityRequired: false, fields: { chat: { enabled: false } } })
})

it('대화창 비활성화 직전 필수 활성화가 먼저 저장되면 대화창을 끄지 않는다', async () => {
  await POST(req('POST'), ctx())
  const write = p.inquiryForm.updateMany.getMockImplementation()
  if (!write) throw new Error('폼 저장 mock이 없습니다')
  p.inquiryForm.updateMany.mockImplementationOnce(async (args) => {
    expect((await PATCH(req('PATCH', { required: true }), ctx())).status).toBe(200)
    return write(args)
  })
  const response = await updateForm(req('PATCH', { fields: fields(false) }), ctx())
  if (!response) throw new Error('폼 수정 응답이 없습니다')
  expect(response.status).toBe(400)
  expect(rows[0]).toMatchObject({ identityRequired: true, fields: { chat: { enabled: true } } })
})
