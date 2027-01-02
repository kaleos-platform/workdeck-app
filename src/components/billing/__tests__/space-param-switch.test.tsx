import { render, screen, waitFor } from '@testing-library/react'
import { SpaceParamSwitch } from '../space-param-switch'

let mockQuery = ''
const replace = jest.fn()
jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace }),
  usePathname: () => '/settings/billing',
  useSearchParams: () => new URLSearchParams(mockQuery),
}))

const locationReplace = jest.fn()

beforeEach(() => {
  replace.mockReset()
  locationReplace.mockReset()
  global.fetch = jest.fn()
})

test('space 없음: 아무것도 하지 않는다', () => {
  mockQuery = 'subscribe=finance'
  const { container } = render(
    <SpaceParamSwitch currentSpaceId="sp_1" navigate={locationReplace} />
  )
  expect(container).toBeEmptyDOMElement()
  expect(global.fetch).not.toHaveBeenCalled()
  expect(replace).not.toHaveBeenCalled()
})

test('같은 공간: fetch 없이 space 만 지운다', () => {
  mockQuery = 'subscribe=finance&space=sp_1'
  render(<SpaceParamSwitch currentSpaceId="sp_1" navigate={locationReplace} />)
  expect(global.fetch).not.toHaveBeenCalled()
  expect(replace).toHaveBeenCalledWith('/settings/billing?subscribe=finance')
})

test('다른 공간 성공: POST 1회 후 space 없는 URL 로 새로고침, 대기 문구 표시', async () => {
  mockQuery = 'subscribe=finance&space=sp_2'
  ;(global.fetch as jest.Mock).mockResolvedValue({ ok: true, status: 204 })
  const { rerender } = render(<SpaceParamSwitch currentSpaceId="sp_1" navigate={locationReplace} />)
  expect(screen.getByText('작업 공간 확인 중…')).toBeInTheDocument()
  await waitFor(() =>
    expect(locationReplace).toHaveBeenCalledWith('/settings/billing?subscribe=finance')
  )
  rerender(<SpaceParamSwitch currentSpaceId="sp_1" navigate={locationReplace} />)
  expect(global.fetch).toHaveBeenCalledTimes(1)
  expect(global.fetch).toHaveBeenCalledWith(
    '/api/spaces/current',
    expect.objectContaining({ body: JSON.stringify({ spaceId: 'sp_2' }) })
  )
})

test.each([
  ['404', () => Promise.resolve({ ok: false, status: 404 })],
  ['네트워크 오류', () => Promise.reject(new Error('net'))],
])('실패(%s): 전환 없이 subscribe·space 를 지우고 안내를 보인다', async (_n, impl) => {
  mockQuery = 'subscribe=finance&space=sp_2&x=1'
  ;(global.fetch as jest.Mock).mockImplementation(impl)
  const { rerender } = render(<SpaceParamSwitch currentSpaceId="sp_1" navigate={locationReplace} />)
  await waitFor(() => expect(replace).toHaveBeenCalledWith('/settings/billing?x=1'))
  expect(locationReplace).not.toHaveBeenCalled()
  // URL 에서 space 가 지워진 뒤에도 안내는 유지되고 다시 전환하지 않는다.
  mockQuery = 'x=1'
  rerender(<SpaceParamSwitch currentSpaceId="sp_1" navigate={locationReplace} />)
  expect(screen.getByRole('status')).toHaveTextContent('링크의 작업 공간으로 바꾸지 못해')
  expect(global.fetch).toHaveBeenCalledTimes(1)
})

test('전환 실패: 내보내기 창도 열리지 않게 export 를 지운다', async () => {
  mockQuery = 'space=sp_2&export=company-admin'
  ;(global.fetch as jest.Mock).mockResolvedValue({ ok: false, status: 403 })
  render(<SpaceParamSwitch currentSpaceId="sp_1" navigate={locationReplace} />)
  await waitFor(() => expect(replace).toHaveBeenCalledWith('/settings/billing'))
})
