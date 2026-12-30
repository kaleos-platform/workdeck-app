/** @jest-environment node */
/* eslint-disable @typescript-eslint/no-explicit-any -- 최소 prisma 목 */
import crypto from 'node:crypto'
import {
  consumeAttachGrant,
  isAttachTokenFormat,
  issueAttachGrant,
  peekAttachGrant,
} from '../grant'

const NOW = new Date('2026-12-29T00:00:00Z')
type Row = { id: string; spaceId: string; formUuid: string; hash: string | null; exp: Date | null }
let rows: Row[]
const sha = (t: string) => crypto.createHash('sha256').update(t).digest('hex')
const match = (r: Row, w: any) =>
  (w.id === undefined || r.id === w.id) &&
  r.hash !== null &&
  r.hash === w.attachGrantHash &&
  r.exp! > w.attachGrantExpiresAt.gt &&
  r.formUuid === w.form.uuid
const db = {
  inquiryConversation: {
    update: async ({ where, data }: any) => {
      const r = rows.find((x) => x.id === where.id)!
      r.hash = data.attachGrantHash
      r.exp = data.attachGrantExpiresAt
    },
    findFirst: async ({ where }: any) => rows.find((r) => match(r, where)) ?? null,
    updateMany: async ({ where, data }: any) => {
      const hit = rows.filter((r) => match(r, where))
      hit.forEach((r) => {
        r.hash = data.attachGrantHash
        r.exp = data.attachGrantExpiresAt
      })
      return { count: hit.length }
    },
  },
} as any

beforeEach(() => {
  rows = [{ id: 'c1', spaceId: 's1', formUuid: 'f1', hash: null, exp: null }]
})

describe('attach grant', () => {
  it('발급: 43자 토큰, DB엔 해시·만료(+10분)만', async () => {
    const g = await issueAttachGrant(db, 'c1', NOW)
    expect(g.token).toHaveLength(43)
    expect(isAttachTokenFormat(g.token)).toBe(true)
    expect(g.expiresAt).toBe(new Date(NOW.getTime() + 600_000).toISOString())
    expect(rows[0].hash).toBe(sha(g.token))
    expect(JSON.stringify(rows[0])).not.toContain(g.token)
  })

  it('소비는 한 번만, peek는 소비하지 않음', async () => {
    const { token } = await issueAttachGrant(db, 'c1', NOW)
    expect(await peekAttachGrant(db, 'f1', token, NOW)).toBe(true)
    expect(await peekAttachGrant(db, 'f1', token, NOW)).toBe(true)
    expect(await consumeAttachGrant(db, 'f1', token, NOW)).toEqual({
      conversationId: 'c1',
      spaceId: 's1',
    })
    expect(rows[0].hash).toBeNull()
    expect(rows[0].exp).toBeNull()
    expect(await consumeAttachGrant(db, 'f1', token, NOW)).toBeNull()
    expect(await peekAttachGrant(db, 'f1', token, NOW)).toBe(false)
  })

  it('동시 2회 소비 → 하나만 성공', async () => {
    const { token } = await issueAttachGrant(db, 'c1', NOW)
    const r = await Promise.all([
      consumeAttachGrant(db, 'f1', token, NOW),
      consumeAttachGrant(db, 'f1', token, NOW),
    ])
    expect(r.filter(Boolean)).toHaveLength(1)
  })

  it('만료·다른 formUuid·잘못된 형식은 null/false', async () => {
    const { token } = await issueAttachGrant(db, 'c1', NOW)
    const later = new Date(NOW.getTime() + 600_001)
    expect(await consumeAttachGrant(db, 'f1', token, later)).toBeNull()
    expect(await peekAttachGrant(db, 'f1', token, later)).toBe(false)
    expect(await consumeAttachGrant(db, 'f2', token, NOW)).toBeNull()
    expect(await consumeAttachGrant(db, 'f1', 'short', NOW)).toBeNull()
    expect(await peekAttachGrant(db, 'f1', 'a'.repeat(44), NOW)).toBe(false)
    expect(isAttachTokenFormat('a'.repeat(42) + '+')).toBe(false)
  })
})
