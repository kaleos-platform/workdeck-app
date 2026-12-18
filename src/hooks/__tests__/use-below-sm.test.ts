import { act, renderHook } from '@testing-library/react'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { useBelowSm } from '../use-below-sm'

let matches = true
let change: (() => void) | undefined
const removeEventListener = jest.fn()
const media = {
  get matches() {
    return matches
  },
  addEventListener: jest.fn((_event: string, listener: () => void) => {
    change = listener
  }),
  removeEventListener,
}

beforeEach(() => {
  matches = true
  change = undefined
  jest.clearAllMocks()
  window.matchMedia = jest.fn(() => media as unknown as MediaQueryList)
})

test('서버에서는 데스크톱 스냅샷을 사용한다', () => {
  function Probe() {
    return createElement('span', null, String(useBelowSm()))
  }
  expect(renderToString(createElement(Probe))).toBe('<span>false</span>')
  expect(window.matchMedia).not.toHaveBeenCalled()
})

test('모바일 스냅샷과 폭 전환을 구독하고 unmount 때 해제한다', () => {
  const { result, unmount } = renderHook(() => useBelowSm())
  expect(result.current).toBe(true)
  expect(window.matchMedia).toHaveBeenCalledWith('(width < 40rem)')
  act(() => {
    matches = false
    change?.()
  })
  expect(result.current).toBe(false)
  unmount()
  expect(removeEventListener).toHaveBeenCalledWith('change', expect.any(Function))
})

test('폭 전환을 알리기 전에 입력의 blur 저장을 한 번 마친다', () => {
  const blur = jest.fn()
  const input = document.createElement('input')
  input.addEventListener('blur', blur)
  document.body.append(input)
  input.focus()
  const { unmount } = renderHook(() => useBelowSm())
  act(() => {
    matches = false
    change?.()
  })
  expect(blur).toHaveBeenCalledTimes(1)
  expect(document.activeElement).not.toBe(input)
  unmount()
  input.remove()
})
