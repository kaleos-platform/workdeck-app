/** @jest-environment node */
import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { GET } from '../../../app/api/agent/actions/route'

const mockUserId = randomUUID()
const spaces = [randomUUID(), randomUUID()]
let mockSpaceId = spaces[0]
jest.mock('@/hooks/use-user', () => ({ getUser: async () => ({ id: mockUserId }) }))
jest.mock('next/headers', () => ({
  cookies: async () => ({
    get: (key: string) => (key === 'wd_space' ? { value: mockSpaceId } : undefined),
  }),
  headers: async () => new Headers(),
}))

// 로그인과 요청 쿠키만 대체한다. 데이터 생성·정리는 격리된 로컬 DB에서만 허용한다.
const url = process.env.DIRECT_URL ?? process.env.DATABASE_URL
const local = url && ['127.0.0.1', 'localhost'].includes(new URL(url).hostname)
if (process.env.CI && !local) throw new Error('로컬 PostgreSQL이 필요합니다')
const suite = local ? describe : describe.skip
suite('승인 표시 GET의 현재 Space 격리', () => {
  afterAll(async () => {
    await prisma.space.deleteMany({ where: { id: { in: spaces } } })
    await prisma.user.deleteMany({ where: { id: mockUserId } })
    await prisma.$disconnect()
  })
  it('두 Space의 구성원이 쿠키로 선택한 Space에 속하는 유효 대기만 본다', async () => {
    await prisma.user.create({ data: { id: mockUserId, email: mockUserId + '@example.test' } })
    for (const spaceId of spaces) {
      await prisma.space.create({ data: { id: spaceId, name: '테스트', type: 'PERSONAL' } })
      await prisma.spaceMember.create({ data: { spaceId, userId: mockUserId, role: 'MEMBER' } })
      const row = {
        spaceId,
        actorId: mockUserId,
        actionType: 'unknown',
        deckKey: 'finance',
        payload: {},
        summary: '가상 요청',
        source: 'WEB' as const,
        expiresAt: new Date(Date.now() + 60000),
      }
      await prisma.agentPendingAction.createMany({
        data: [
          { ...row, id: spaceId },
          { ...row, status: 'REJECTED' },
          { ...row, expiresAt: new Date(0) },
        ],
      })
    }
    for (const spaceId of spaces) {
      mockSpaceId = spaceId
      const res = await GET(
        new NextRequest('http://localhost/api/agent/actions?status=PENDING&view=indicator&limit=4')
      )
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({
        total: 1,
        items: [expect.objectContaining({ id: spaceId })],
      })
    }
  })
})
