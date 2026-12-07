/** @jest-environment node */
import { NextRequest } from 'next/server'

const ctx = { role: 'ADMIN' }
jest.mock('@/lib/api-helpers', () => ({
  ...jest.requireActual('@/lib/api-helpers'),
  resolveDeckContext: async () => ({ user: { id: 'u1' }, space: { id: 's1' }, role: ctx.role }),
}))
const aal2 = jest.fn()
jest.mock('@/lib/auth/mfa', () => ({ requireAal2: () => aal2() }))
jest.mock('@/lib/domain', () => ({ getAppOrigin: () => 'https://app.test' }))
const order: string[] = []
const tx = {
  $queryRaw: jest.fn(async (_s: unknown, key: string) => {
    order.push(`lock:${key}`)
  }),
  inquiryMailbox: {
    deleteMany: jest.fn(async () => {
      order.push('delete')
      return { count: 1 }
    }),
    updateMany: jest.fn(async () => {
      order.push('update')
      return { count: 1 }
    }),
  },
}
const p = {
  inquiryMailbox: { findMany: jest.fn(), findFirst: jest.fn() },
  $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
}
jest.mock('@/lib/prisma', () => ({
  get prisma() {
    return p
  },
}))
// Google 토큰 철회 호출이 코드에 남아 있지 않은지 — fetch 가 불리면 실패
const fetchSpy = jest.fn()
const checkSendAs = jest.fn()
jest.mock('@/lib/inquiry/gmail-send', () => ({
  checkSendAsAddress: (...a: unknown[]) => checkSendAs(...a),
}))

import { GET } from '../route'
import { DELETE, PATCH } from '../[id]/route'

beforeEach(() => {
  jest.clearAllMocks()
  order.length = 0
  ctx.role = 'ADMIN'
  aal2.mockResolvedValue(null)
  global.fetch = fetchSpy as unknown as typeof fetch
  p.inquiryMailbox.findFirst.mockResolvedValue({
    emailAddress: 'devops@workdeck.work',
    refreshTokenEnc: 'e',
    refreshTokenIv: 'i',
    issuedClientId: 'cid',
  })
  checkSendAs.mockResolvedValue('ok')
})
const patch = (body: unknown, origin: string | null = 'https://app.test') =>
  PATCH(
    new NextRequest('http://localhost/x', {
      method: 'PATCH',
      headers: origin ? { origin } : {},
      body: JSON.stringify(body),
    }),
    {
      params: Promise.resolve({ id: 'mb1' }),
    }
  )
const del = () =>
  DELETE(new NextRequest('http://localhost/x', { method: 'DELETE' }), {
    params: Promise.resolve({ id: 'mb1' }),
  })

it('목록 — 토큰 컬럼은 select 하지 않는다', async () => {
  p.inquiryMailbox.findMany.mockResolvedValue([])
  await GET()
  const select = p.inquiryMailbox.findMany.mock.calls[0][0].select
  expect(Object.keys(select).sort()).toEqual([
    'emailAddress',
    'id',
    'lastError',
    'sendAsAddress',
    'status',
    'updatedAt',
  ])
  expect(p.inquiryMailbox.findMany.mock.calls[0][0].where).toEqual({ spaceId: 's1' })
})

it('MEMBER 는 목록·삭제 모두 403', async () => {
  ctx.role = 'MEMBER'
  expect((await GET())!.status).toBe(403)
  expect((await del())!.status).toBe(403)
  expect(p.$transaction).not.toHaveBeenCalled()
})

it('삭제 — exclusive 락 안에서 행만 삭제하고 Google 철회(revoke)는 호출하지 않는다', async () => {
  const res = await del()
  expect(res!.status).toBe(200)
  expect(order).toEqual(['lock:inquiry-mailbox:mb1', 'delete'])
  expect(tx.inquiryMailbox.deleteMany).toHaveBeenCalledWith({ where: { id: 'mb1', spaceId: 's1' } })
  expect(fetchSpy).not.toHaveBeenCalled()
})

it('없는(다른 Space) 메일함은 404', async () => {
  tx.inquiryMailbox.deleteMany.mockResolvedValueOnce({ count: 0 })
  expect((await del())!.status).toBe(404)
  expect(fetchSpy).not.toHaveBeenCalled()
})

describe('PATCH 발신 주소', () => {
  it.each(['https://evil.test', null])(
    '다른 Origin·누락 %j는 Gmail 확인 전에 403',
    async (origin) => {
      expect((await patch({ sendAsAddress: 'cs@workdeck.work' }, origin))!.status).toBe(403)
      expect(p.inquiryMailbox.findFirst).not.toHaveBeenCalled()
      expect(checkSendAs).not.toHaveBeenCalled()
      expect(p.$transaction).not.toHaveBeenCalled()
    }
  )

  it('MFA 만료는 Gmail 확인·갱신 없이 거부', async () => {
    aal2.mockResolvedValue(new Response(JSON.stringify({ code: 'MFA_REQUIRED' }), { status: 403 }))
    const res = await patch({ sendAsAddress: 'cs@workdeck.work' })
    expect(res!.status).toBe(403)
    expect(await res!.json()).toEqual({ code: 'MFA_REQUIRED' })
    expect(p.inquiryMailbox.findFirst).not.toHaveBeenCalled()
    expect(checkSendAs).not.toHaveBeenCalled()
    expect(p.$transaction).not.toHaveBeenCalled()
  })

  it('MEMBER 는 403', async () => {
    ctx.role = 'MEMBER'
    expect((await patch({ sendAsAddress: 'cs@workdeck.work' }))!.status).toBe(403)
    expect(checkSendAs).not.toHaveBeenCalled()
  })

  it.each([[{}], [{ sendAsAddress: 'not-an-email' }], [{ sendAsAddress: 5 }], [null]])(
    '잘못된 본문 %j → 400',
    async (body) => {
      expect((await patch(body))!.status).toBe(400)
      expect(p.$transaction).not.toHaveBeenCalled()
    }
  )

  it('254자 초과 → 400', async () => {
    const long = `${'a'.repeat(250)}@b.co`
    expect((await patch({ sendAsAddress: long }))!.status).toBe(400)
  })

  it('다른 Space/없는 메일함 → 404(Gmail 호출 없음)', async () => {
    p.inquiryMailbox.findFirst.mockResolvedValue(null)
    expect((await patch({ sendAsAddress: 'cs@workdeck.work' }))!.status).toBe(404)
    expect(p.inquiryMailbox.findFirst.mock.calls[0][0].where).toEqual({ id: 'mb1', spaceId: 's1' })
    expect(checkSendAs).not.toHaveBeenCalled()
  })

  it('확인 통과 → trim·소문자로 exclusive 락 안에서 spaceId 범위 updateMany', async () => {
    const res = await patch({ sendAsAddress: '  CS@Workdeck.work ' })
    expect(res!.status).toBe(200)
    expect(checkSendAs).toHaveBeenCalledWith('s1', expect.anything(), 'cs@workdeck.work')
    expect(order).toEqual(['lock:inquiry-mailbox:mb1', 'update'])
    expect((tx.$queryRaw.mock.calls[0] as unknown as [string[]])[0].join('?')).toContain(
      'pg_advisory_xact_lock('
    )
    expect((p.$transaction.mock.calls[0] as unknown[])[1]).toEqual({
      timeout: 45_000,
      maxWait: 10_000,
    })
    expect(tx.inquiryMailbox.updateMany).toHaveBeenCalledWith({
      where: { id: 'mb1', spaceId: 's1' },
      data: { sendAsAddress: 'cs@workdeck.work' },
    })
  })

  it('연결 계정 주소와 같으면 null 저장(Gmail 확인 없음)', async () => {
    expect((await patch({ sendAsAddress: 'DevOps@workdeck.work' }))!.status).toBe(200)
    expect(checkSendAs).not.toHaveBeenCalled()
    expect(tx.inquiryMailbox.updateMany).toHaveBeenCalledWith({
      where: { id: 'mb1', spaceId: 's1' },
      data: { sendAsAddress: null },
    })
  })

  it.each([[''], [null]])('%j → null 저장(해제)', async (v) => {
    expect((await patch({ sendAsAddress: v }))!.status).toBe(200)
    expect(checkSendAs).not.toHaveBeenCalled()
    expect(
      (tx.inquiryMailbox.updateMany.mock.calls[0] as unknown as [{ data: unknown }])[0].data
    ).toEqual({ sendAsAddress: null })
  })

  it('send-as 에 없거나 인증 대기 → 400, 저장 없음', async () => {
    checkSendAs.mockResolvedValue('not_found')
    const res = await patch({ sendAsAddress: 'cs@workdeck.work' })
    expect(res!.status).toBe(400)
    expect((await res!.json()).message).toContain('등록·인증된 주소만')
    expect(p.$transaction).not.toHaveBeenCalled()
  })

  it('권한 부족(reconnect) → 409 재연결 안내, Gmail 오류 → 502', async () => {
    checkSendAs.mockResolvedValue('reconnect')
    const res = await patch({ sendAsAddress: 'cs@workdeck.work' })
    expect(res!.status).toBe(409)
    expect((await res!.json()).message).toBe('발신 주소를 쓰려면 Gmail을 다시 연결해 주세요')
    checkSendAs.mockResolvedValue('error')
    expect((await patch({ sendAsAddress: 'cs@workdeck.work' }))!.status).toBe(502)
    expect(p.$transaction).not.toHaveBeenCalled()
  })

  it('락 안에서 행이 사라졌으면 404', async () => {
    tx.inquiryMailbox.updateMany.mockResolvedValueOnce({ count: 0 })
    expect((await patch({ sendAsAddress: 'cs@workdeck.work' }))!.status).toBe(404)
  })
})
