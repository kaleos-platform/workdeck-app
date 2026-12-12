import { render, screen } from '@testing-library/react'
import AdminFeedbackPage from '../../../../app/admin/feedback/page'

jest.mock('@/lib/admin/auth', () => ({
  requireAdminPermission: jest.fn().mockResolvedValue({ ok: true }),
}))
jest.mock('@/lib/feedback/usage', () => ({
  feedbackStorageUsedBytes: jest.fn().mockResolvedValue(0),
}))
jest.mock('@/lib/prisma', () => ({
  prisma: {
    userFeedback: {
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([]),
      groupBy: jest.fn().mockResolvedValue([]),
    },
  },
}))
jest.mock('@/components/admin/feedback-table', () => ({
  FeedbackTable: () => <div>기존 의견 목록</div>,
}))

const originalEnabled = process.env.NEXT_PUBLIC_APP_INQUIRY_ENABLED
const originalFormId = process.env.NEXT_PUBLIC_INQUIRY_FORM_ID

afterEach(() => {
  if (originalEnabled === undefined) delete process.env.NEXT_PUBLIC_APP_INQUIRY_ENABLED
  else process.env.NEXT_PUBLIC_APP_INQUIRY_ENABLED = originalEnabled
  if (originalFormId === undefined) delete process.env.NEXT_PUBLIC_INQUIRY_FORM_ID
  else process.env.NEXT_PUBLIC_INQUIRY_FORM_ID = originalFormId
})

it.each<[string | undefined, string | undefined, boolean]>([
  ['1', 'form-1', true],
  ['0', 'form-1', false],
  [undefined, 'form-1', false],
  ['1', undefined, false],
  ['1', '', false],
])(
  '문의 전환 설정 %s / %s에 맞춰 안내하고 기존 의견을 유지한다',
  async (enabled, formId, visible) => {
    if (enabled === undefined) delete process.env.NEXT_PUBLIC_APP_INQUIRY_ENABLED
    else process.env.NEXT_PUBLIC_APP_INQUIRY_ENABLED = enabled
    if (formId === undefined) delete process.env.NEXT_PUBLIC_INQUIRY_FORM_ID
    else process.env.NEXT_PUBLIC_INQUIRY_FORM_ID = formId

    render(await AdminFeedbackPage({ searchParams: Promise.resolve({}) }))
    expect(screen.getByText('기존 의견 목록')).toBeInTheDocument()
    const notice = screen.queryByText(/새 의견은 문의 관리\(워크덱 Space\)로 접수됩니다/)
    if (visible) expect(notice).toBeInTheDocument()
    else expect(notice).not.toBeInTheDocument()
  }
)
