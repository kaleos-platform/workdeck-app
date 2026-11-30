import { render, screen } from '@testing-library/react'
import { headers } from 'next/headers'
import NotFound from '../not-found'

jest.mock('next/headers', () => ({ headers: jest.fn() }))
jest.mock('../_components/back-button', () => ({ BackButton: () => null }))

const withHost = (host: string) => (headers as jest.Mock).mockResolvedValue(new Headers({ host }))

it('어드민 도메인에서는 「홈으로」가 앱 홈을 가리킨다(같은 404 로 돌아오지 않게)', async () => {
  withHost('admin.workdeck.work')
  render(await NotFound())
  expect(screen.getByRole('link', { name: '홈으로' })).toHaveAttribute(
    'href',
    expect.stringMatching(/^https?:\/\/.+\/$/)
  )
  expect(screen.getByRole('link', { name: '홈으로' }).getAttribute('href')).not.toContain('admin')
})

it('그 밖의 도메인에서는 「홈으로」가 / 그대로', async () => {
  withHost('app.workdeck.work')
  render(await NotFound())
  expect(screen.getByRole('link', { name: '홈으로' })).toHaveAttribute('href', '/')
})
