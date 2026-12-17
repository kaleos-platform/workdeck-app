import { render, screen } from '@testing-library/react'
import Page from '../page'
import { prisma } from '@/lib/prisma'
import { getUser } from '@/hooks/use-user'
const mockWithdrawn = { user: false, owner: false }
jest.mock('@/lib/account/withdrawn', () => ({
  isUserWithdrawn: async () => mockWithdrawn.user,
  isSpaceOwnerWithdrawing: async () => mockWithdrawn.owner,
}))

jest.mock('@/lib/prisma', () => ({
  prisma: { hiringPosting: { findUnique: jest.fn() }, spaceMember: { findFirst: jest.fn() } },
}))
jest.mock('@/hooks/use-user', () => ({ getUser: jest.fn() }))
jest.mock('next/navigation', () => ({
  notFound: () => {
    throw Error('404')
  },
  redirect: () => {
    throw Error('redirect')
  },
}))
jest.mock('@/components/hiring-public/apply-form', () => ({
  ApplyForm: ({ preview }: { preview: boolean }) => (
    <form aria-label="지원서" data-preview={String(preview)} />
  ),
}))
const props = { params: Promise.resolve({ uuid: 'qa' }), searchParams: Promise.resolve({}) }
beforeEach(() => jest.clearAllMocks())
it.each(['DRAFT', 'CLOSED'])(
  '%s는 개인정보 입력 없이 접수 불가 안내를 표시한다',
  async (status) => {
    jest
      .mocked(prisma.hiringPosting.findUnique)
      .mockResolvedValue({ status, title: '비공개 제목', spaceId: 's' } as never)
    render(await Page(props))
    expect(
      screen.getByRole('heading', { name: '현재 지원할 수 없는 공고입니다' })
    ).toBeInTheDocument()
    expect(screen.queryByText('비공개 제목')).not.toBeInTheDocument()
    expect(screen.queryByRole('form')).not.toBeInTheDocument()
  }
)
it('초안의 권한 없는 미리보기도 접수 불가 안내를 표시한다', async () => {
  jest.mocked(getUser).mockResolvedValue(null)
  jest
    .mocked(prisma.hiringPosting.findUnique)
    .mockResolvedValue({ status: 'DRAFT', spaceId: 's' } as never)
  render(await Page({ ...props, searchParams: Promise.resolve({ preview: '1' }) }))
  expect(
    screen.getByRole('heading', { name: '현재 지원할 수 없는 공고입니다' })
  ).toBeInTheDocument()
})
it('공간 구성원은 초안 지원서의 제출 불가 미리보기를 볼 수 있다', async () => {
  jest.mocked(getUser).mockResolvedValue({ id: 'user' } as never)
  jest.mocked(prisma.spaceMember.findFirst).mockResolvedValue({ id: 'member' } as never)
  jest.mocked(prisma.hiringPosting.findUnique).mockResolvedValue({
    status: 'DRAFT',
    spaceId: 's',
    title: '검증',
    positions: [],
    stores: [],
    applicationEntries: [],
  } as never)
  render(await Page({ ...props, searchParams: Promise.resolve({ preview: '1' }) }))
  expect(screen.getByRole('form', { name: '지원서' })).toHaveAttribute('data-preview', 'true')
  expect(screen.getByRole('link', { name: '← 공고로 돌아가기' })).toHaveAttribute(
    'href',
    '/p/qa?preview=1'
  )
})
it.each(['DRAFT', 'ACTIVE', 'CLOSED'])(
  '%s 지원서 미리보기에서 발행 여부 대신 제출 불가를 안내한다',
  async (status) => {
    jest.mocked(getUser).mockResolvedValue({ id: 'user' } as never)
    jest.mocked(prisma.spaceMember.findFirst).mockResolvedValue({ id: 'member' } as never)
    jest.mocked(prisma.hiringPosting.findUnique).mockResolvedValue({
      status,
      spaceId: 's',
      title: '검증',
      positions: [],
      stores: [],
      applicationEntries: [],
    } as never)
    render(await Page({ ...props, searchParams: Promise.resolve({ preview: '1' }) }))
    expect(screen.getByText('미리보기 — 지원서를 제출할 수 없습니다')).toBeInTheDocument()
    expect(screen.queryByText('미리보기 — 발행 전 화면입니다')).not.toBeInTheDocument()
  }
)
it('존재하지 않는 공고는 404를 유지한다', async () => {
  jest.mocked(prisma.hiringPosting.findUnique).mockResolvedValue(null)
  await expect(Page(props)).rejects.toThrow('404')
})
it('발행 상태라도 과거 마감일이면 폼을 노출하지 않는다', async () => {
  jest.mocked(prisma.hiringPosting.findUnique).mockResolvedValue({
    status: 'ACTIVE',
    closingDate: new Date('2023-11-30'),
    title: '과거 공고',
    positions: [],
    stores: [],
    applicationEntries: [],
  } as never)
  render(await Page(props))
  expect(
    screen.getByRole('heading', { name: '현재 지원할 수 없는 공고입니다' })
  ).toBeInTheDocument()
  expect(screen.queryByRole('form')).not.toBeInTheDocument()
})
it('발행된 상시 모집 공고는 정상 지원서를 표시한다', async () => {
  jest.mocked(prisma.hiringPosting.findUnique).mockResolvedValue({
    status: 'ACTIVE',
    closingDate: null,
    title: '채용',
    positions: [],
    stores: [],
    applicationEntries: [],
  } as never)
  render(await Page(props))
  expect(screen.getByRole('form', { name: '지원서' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: '← 공고로 돌아가기' })).toHaveAttribute('href', '/p/qa')
})
