import { getSenderIdentity } from '../profile'
import { prisma } from '@/lib/prisma'

jest.mock('@/lib/prisma', () => ({
  prisma: {
    space: { findUnique: jest.fn() },
    companyProfile: { findUnique: jest.fn() },
    brand: { findFirst: jest.fn() },
  },
}))

const company = {
  companyName: '칼레오스',
  logoUrl: 'https://c/logo.png',
  accentColor: '#0F766E',
  contactEmail: 'hello@c.kr',
  contactPhone: null,
  homepageUrl: null,
  address: '서울',
  businessNumber: '000-00-00000',
}

beforeEach(() => {
  jest.resetAllMocks()
  ;(prisma.space.findUnique as jest.Mock).mockResolvedValue({ name: '내 공간' })
  ;(prisma.companyProfile.findUnique as jest.Mock).mockResolvedValue(company)
})

it('브랜드 값을 먼저 쓰고 빈 칸은 회사 값을 쓴다', async () => {
  ;(prisma.brand.findFirst as jest.Mock).mockResolvedValue({
    name: '미닝랩',
    logoUrl: null,
    accentColor: '#B45309',
    contactEmail: 'cs@m.kr',
    contactPhone: null,
    homepageUrl: 'https://m.kr',
  })
  expect(await getSenderIdentity('s1', 'b1')).toEqual({
    name: '미닝랩',
    logoUrl: 'https://c/logo.png',
    accentColor: '#B45309',
    contactEmail: 'cs@m.kr',
    contactPhone: null,
    homepageUrl: 'https://m.kr',
    address: '서울',
    businessNumber: '000-00-00000',
  })
  expect(prisma.brand.findFirst).toHaveBeenCalledWith({ where: { id: 'b1', spaceId: 's1' } })
})

it('다른 Space 의 brandId 는 무시한다(조회 결과 없음 → 회사 값)', async () => {
  ;(prisma.brand.findFirst as jest.Mock).mockResolvedValue(null)
  const r = await getSenderIdentity('s1', 'other-space-brand')
  expect(r.name).toBe('칼레오스')
  expect(r.contactEmail).toBe('hello@c.kr')
})

it('name 만 공간 이름으로 채우고 나머지는 null 로 둔다', async () => {
  ;(prisma.companyProfile.findUnique as jest.Mock).mockResolvedValue(null)
  const r = await getSenderIdentity('s1', null)
  expect(r).toEqual({
    name: '내 공간',
    logoUrl: null,
    accentColor: null,
    contactEmail: null,
    contactPhone: null,
    homepageUrl: null,
    address: null,
    businessNumber: null,
  })
  expect(prisma.brand.findFirst).not.toHaveBeenCalled()
})
