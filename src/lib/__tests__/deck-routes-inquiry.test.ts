import {
  INQUIRY_INBOX_PATH,
  getInquiryConversationPath,
  safeInquiryReturnPath,
} from '../deck-routes'

it('getInquiryConversationPath 는 from 을 인코딩해 붙인다', () => {
  expect(getInquiryConversationPath('c1')).toBe('/d/inquiry/c/c1')
  expect(getInquiryConversationPath('c1', '/d/inquiry/inbox?status=ON_HOLD')).toBe(
    '/d/inquiry/c/c1?from=%2Fd%2Finquiry%2Finbox%3Fstatus%3DON_HOLD'
  )
})

it.each(['/d/inquiry/home', '/d/inquiry/inbox?status=ALL', '/d/inquiry?status=ON_HOLD'])(
  'safeInquiryReturnPath 통과: %s',
  (p) => expect(safeInquiryReturnPath(p)).toBe(p)
)

it.each([
  '//evil.com',
  'https://evil.com',
  '/d/finance',
  '/d/inquiry/\\x',
  '/d/inquiry/../finance',
  '/d/inquiry/%2e%2e/finance',
  '/d/inquiry/%2E%2E/x',
  '/d/inquiry/%2f%2fevil.com',
  '/d/inquiry/%E0%A4%A',
  undefined,
  42,
])('safeInquiryReturnPath 거부: %p', (p) =>
  expect(safeInquiryReturnPath(p)).toBe(INQUIRY_INBOX_PATH)
)
