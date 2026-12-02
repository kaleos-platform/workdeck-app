import { redirect } from 'next/navigation'
import { getUser } from '@/hooks/use-user'
import { prisma } from '@/lib/prisma'
import { findSignupLead, isLeadGateEnabled } from '@/lib/marketing/lead-signup'
import { sanitizeRedirectPath } from '@/lib/auth-redirect'
import { WorkspaceSetupForm } from '@/components/auth/workspace-setup-form'

export const metadata = {
  title: '작업 공간 설정',
  description: 'Workdeck 작업 공간을 만드세요',
}

export default async function WorkspaceSetupPage({
  searchParams,
}: {
  searchParams: Promise<{ redirectTo?: string }>
}) {
  const user = await getUser()
  // 도입 신청에 남긴 회사명을 작업 공간 이름 기본값으로 쓴다(수정 가능)
  const lead = user?.email ? await findSignupLead(user.email) : null
  if (
    isLeadGateEnabled() &&
    user &&
    !lead &&
    !(await prisma.user.findUnique({ where: { id: user.id }, select: { id: true } }))
  ) {
    redirect('/signup?blocked=lead')
  }
  const { redirectTo } = await searchParams

  return (
    <WorkspaceSetupForm
      redirectTo={sanitizeRedirectPath(redirectTo)}
      defaultName={lead?.companyName}
    />
  )
}
