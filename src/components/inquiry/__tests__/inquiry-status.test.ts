import { formatInquiryWait } from '../inquiry-status'

it.each([
  [5 * 60e3, '5분'],
  [3 * 3600e3, '3시간'],
  [26 * 3600e3, '1일 2시간'],
  [48 * 3600e3, '2일'],
  [0, '1분 미만'],
])('formatInquiryWait(%d) = %s', (ms, expected) => {
  expect(formatInquiryWait(ms)).toBe(expected)
})
