/** @jest-environment node */
import { getUser } from '@/hooks/use-user'
import { prisma } from '@/lib/prisma'
import { createClient } from '@/lib/supabase/server'
import { requireAdminPermission } from '../auth'

jest.mock('server-only', () => ({}))
jest.mock('@/hooks/use-user', () => ({ getUser: jest.fn() }))
jest.mock('@/lib/prisma', () => ({ prisma: { user: { findUnique: jest.fn() } } }))
jest.mock('@/lib/supabase/server', () => ({ createClient: jest.fn() }))

const now = Math.floor(Date.now() / 1000)
function aal(level: string, totpAgeSec: number | null) {
  ;(createClient as jest.Mock).mockResolvedValue({
    auth: {
      getClaims: jest.fn().mockResolvedValue({ data: { claims: { sub: 'op' } }, error: null }),
      mfa: {
        getAuthenticatorAssuranceLevel: jest.fn().mockResolvedValue({
          data: {
            currentLevel: level,
            currentAuthenticationMethods:
              totpAgeSec === null ? [] : [{ method: 'totp', timestamp: now - totpAgeSec }],
          },
          error: null,
        }),
      },
    },
  })
}

function db(role: string, perms: string[]) {
  ;(prisma.user.findUnique as jest.Mock).mockResolvedValue({
    platformRole: role,
    email: 'op@x',
    adminPermissions: perms,
  })
}

beforeEach(() => {
  delete process.env.ADMIN_REQUIRE_MFA
  ;(getUser as jest.Mock).mockResolvedValue({ id: 'op' })
})

test('권한 있음 + aal2 → ok, permissions 포함', async () => {
  db('OPERATOR', ['USERS'])
  aal('aal2', 60)
  const r = await requireAdminPermission('USERS')
  expect(r.ok && r.user.permissions).toEqual(['USERS'])
})

test('OPERATOR 인데 권한 없음 → 404', async () => {
  db('OPERATOR', ['BILLING'])
  aal('aal2', 60)
  const r = await requireAdminPermission('USERS')
  expect(!r.ok && r.reason).toBe('NOT_OPERATOR')
  expect(!r.ok && r.response.status).toBe(404)
})

test('권한 없음 + aal1 → 403 이 아니라 404', async () => {
  db('OPERATOR', [])
  aal('aal1', null)
  const r = await requireAdminPermission('USERS')
  expect(!r.ok && r.response.status).toBe(404)
})

test('권한 있음 + aal1 → 403 MFA_REQUIRED', async () => {
  db('OPERATOR', ['USERS'])
  aal('aal1', null)
  const r = await requireAdminPermission('USERS')
  expect(!r.ok && r.reason).toBe('MFA_REQUIRED')
  expect(!r.ok && r.response.status).toBe(403)
})

test('비운영자는 DB 에 권한 값이 있어도 404', async () => {
  db('USER', ['USERS'])
  aal('aal2', 60)
  const r = await requireAdminPermission('USERS')
  expect(!r.ok && r.response.status).toBe(404)
})

test('로그인한 비운영자 → signedInEmail 포함 404', async () => {
  ;(getUser as jest.Mock).mockResolvedValue({ id: 'u', email: 'u@x.com' })
  db('USER', [])
  const r = await requireAdminPermission('USERS')
  expect(!r.ok && r.reason === 'NOT_OPERATOR' && r.signedInEmail).toBe('u@x.com')
  expect(!r.ok && r.response.status).toBe(404)
})

test('미로그인 → signedInEmail 없음', async () => {
  ;(getUser as jest.Mock).mockResolvedValue(null)
  const r = await requireAdminPermission('USERS')
  expect(!r.ok && r.reason === 'NOT_OPERATOR' && r.signedInEmail).toBeUndefined()
})

test('OPERATOR 권한 없음 → signedInEmail 없음', async () => {
  db('OPERATOR', ['BILLING'])
  aal('aal2', 60)
  const r = await requireAdminPermission('USERS')
  expect(!r.ok && r.reason === 'NOT_OPERATOR' && r.signedInEmail).toBeUndefined()
  expect(!r.ok && r.response.status).toBe(404)
})
