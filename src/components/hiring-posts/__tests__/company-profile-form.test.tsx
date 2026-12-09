import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { CompanyProfileForm } from '../company-profile-form'

jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }))

const profile = {
  companyName: '미닝카페',
  homepageUrl: 'https://a.com',
  blogUrl: null,
  instagramUrl: 'https://i.com',
  youtubeUrl: null,
  logoUrl: null,
  showIntro: true,
}

it('입력 칸 없이 안내 배너·요약 카드·스위치만 보이고, 설정으로 가는 링크가 있다', () => {
  render(
    <CompanyProfileForm initialProfile={profile} defaultCompanyName="내 공간" postingUuid="u1" />
  )
  expect(screen.getByRole('link', { name: /회사 정보 열기/ })).toHaveAttribute(
    'href',
    '/settings/company'
  )
  expect(screen.getByText('미닝카페')).toBeInTheDocument()
  expect(screen.getByText('홈페이지 · 인스타그램 연결됨')).toBeInTheDocument()
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  expect(screen.getByRole('switch', { name: '공고에 기업 소개 표시' })).toBeChecked()
  expect(screen.getByRole('link', { name: '공고에서 보기' })).toHaveAttribute('href', '/p/u1')
})

it('저장 전에는 공간 이름을 보이고 공고 보기 링크는 숨긴다', () => {
  render(<CompanyProfileForm initialProfile={null} defaultCompanyName="내 공간" postingUuid="u1" />)
  expect(screen.getByText('내 공간')).toBeInTheDocument()
  expect(screen.queryByRole('link', { name: '공고에서 보기' })).not.toBeInTheDocument()
})

it('스위치를 바꾸면 showIntro 만 PUT 한다', async () => {
  const fetchMock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({}) })
  global.fetch = fetchMock as unknown as typeof fetch
  render(
    <CompanyProfileForm initialProfile={profile} defaultCompanyName="내 공간" postingUuid={null} />
  )
  fireEvent.click(screen.getByRole('switch', { name: '공고에 기업 소개 표시' }))
  await waitFor(() => expect(fetchMock).toHaveBeenCalled())
  expect(fetchMock.mock.calls[0][0]).toBe('/api/hiring-posts/company-profile')
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ showIntro: false })
  await waitFor(() =>
    expect(screen.getByRole('switch', { name: '공고에 기업 소개 표시' })).not.toBeChecked()
  )
})
