import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { CompanyBrandTabs } from '../company-brand-tabs'

const replace = jest.fn()
jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace }),
  usePathname: () => '/settings/company',
}))
jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }))

const brand = {
  id: 'b1',
  name: '미닝랩',
  memo: null,
  logoUrl: null,
  accentColor: '#B45309',
  homepageUrl: null,
  contactEmail: 'cs@meaninglab.kr',
  contactPhone: null,
  _count: { products: 42, inquiryForms: 1 },
}
const bare = {
  ...brand,
  id: 'b2',
  name: '에이엠엘',
  accentColor: null,
  contactEmail: null,
  _count: { products: 7, inquiryForms: 0 },
}

const renderTabs = (over: Partial<React.ComponentProps<typeof CompanyBrandTabs>> = {}) =>
  render(
    <CompanyBrandTabs
      spaceId="s1"
      canEdit
      initialTab="company"
      company={null}
      defaultCompanyName="칼레오스"
      brands={[brand, bare]}
      {...over}
    />
  )

beforeEach(() => {
  jest.clearAllMocks()
})

it('회사 정보 탭: 공간 이름 기본값과 새 칸, 모집 전용 스위치는 없다', () => {
  renderTabs()
  expect(screen.getByLabelText('회사명 *')).toHaveValue('칼레오스')
  for (const label of ['대표 이메일', '대표 연락처', '사업자등록번호 (선택)', '주소 (선택)'])
    expect(screen.getByLabelText(label)).toBeInTheDocument()
  expect(screen.queryByText('공고에 기업 소개 표시')).not.toBeInTheDocument()
})

it('브랜드 탭으로 바꾸면 URL ?tab=brands 로 반영하고 카드·상속 문구를 보인다', () => {
  renderTabs()
  fireEvent.mouseDown(screen.getByRole('tab', { name: '브랜드 2' }), { button: 0 })
  fireEvent.click(screen.getByRole('tab', { name: '브랜드 2' }))
  expect(replace).toHaveBeenCalledWith('/settings/company?tab=brands', { scroll: false })
  expect(screen.getByText('cs@meaninglab.kr')).toBeInTheDocument()
  expect(screen.getByText('로고·색·이메일 없음 → 회사 정보 사용')).toBeInTheDocument()
  expect(screen.getByText('상품 42')).toBeInTheDocument()
})

it('MEMBER 는 입력 칸 대신 값과 「관리자만 수정할 수 있습니다」를 본다', () => {
  renderTabs({
    canEdit: false,
    initialTab: 'brands',
    company: {
      companyName: '칼레오스',
      intro: null,
      homepageUrl: null,
      blogUrl: null,
      instagramUrl: null,
      youtubeUrl: null,
      logoUrl: null,
      accentColor: null,
      contactEmail: 'hello@c.kr',
      contactPhone: null,
      address: null,
      businessNumber: null,
    },
  })
  expect(screen.getByText(/관리자만 수정할 수 있습니다/)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /새 브랜드/ })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '미닝랩 수정' })).not.toBeInTheDocument()
  fireEvent.mouseDown(screen.getByRole('tab', { name: '회사 정보' }), { button: 0 })
  fireEvent.click(screen.getByRole('tab', { name: '회사 정보' }))
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  expect(screen.getByText('hello@c.kr')).toBeInTheDocument()
})

it('회사 정보 저장은 경로 Space 의 PUT 으로 보낸다', async () => {
  const fetchMock = jest
    .fn()
    .mockResolvedValue({ ok: true, json: async () => ({ profile: { companyName: '칼레오스' } }) })
  global.fetch = fetchMock as unknown as typeof fetch
  renderTabs()
  fireEvent.click(screen.getByRole('button', { name: '저장' }))
  await waitFor(() => expect(fetchMock).toHaveBeenCalled())
  expect(fetchMock.mock.calls[0][0]).toBe('/api/spaces/s1/company-profile')
  expect(fetchMock.mock.calls[0][1].method).toBe('PUT')
})

it('브랜드 삭제: 건수를 보여 주고, 그 건수를 expected 로 보낸다', async () => {
  const impact = { knowledge: 5, brandSettings: 1, scProfiles: 2 }
  const fetchMock = jest
    .fn()
    .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ brand, impact }) })
    .mockResolvedValueOnce({ ok: true, status: 204, json: async () => null })
  global.fetch = fetchMock as unknown as typeof fetch
  renderTabs({ initialTab: 'brands' })
  fireEvent.click(screen.getByRole('button', { name: '미닝랩 수정' }))
  fireEvent.click(await screen.findByRole('button', { name: '삭제' }))
  expect(await screen.findByText('응대 지식 5개가 함께 지워집니다.')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '삭제' }))
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
  const [url, init] = fetchMock.mock.calls[1]
  expect(url).toBe('/api/spaces/s1/brands/b1')
  expect(init.method).toBe('DELETE')
  expect(JSON.parse(init.body)).toEqual({ expected: impact })
  await waitFor(() => expect(screen.queryByText('미닝랩')).not.toBeInTheDocument())
})

it('삭제 중 건수가 바뀌어 409 면 새 건수로 다시 확인받는다', async () => {
  const fetchMock = jest
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ impact: { knowledge: 1, brandSettings: 0, scProfiles: 0 } }),
    })
    .mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: async () => ({
        message: '바뀜',
        impact: { knowledge: 2, brandSettings: 0, scProfiles: 0 },
      }),
    })
  global.fetch = fetchMock as unknown as typeof fetch
  renderTabs({ initialTab: 'brands' })
  fireEvent.click(screen.getByRole('button', { name: '미닝랩 수정' }))
  fireEvent.click(await screen.findByRole('button', { name: '삭제' }))
  await screen.findByText('응대 지식 1개가 함께 지워집니다.')
  fireEvent.click(screen.getByRole('button', { name: '삭제' }))
  expect(await screen.findByText('응대 지식 2개가 함께 지워집니다.')).toBeInTheDocument()
})
