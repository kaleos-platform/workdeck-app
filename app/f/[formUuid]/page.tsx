// 공개 문의 폼(server component, 무인증) — 쿠키·세션을 읽지 않는다. 스팸 토큰은 렌더 시각 서명이라 매 요청 새로 발급.
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { loadPublicInquiryForm } from '@/lib/inquiry/public-form'
import { issueFormToken } from '@/lib/inquiry/spam'
import { InquiryForm } from './inquiry-form'

export const dynamic = 'force-dynamic'

type Props = {
  params: Promise<{ formUuid: string }>
  searchParams: Promise<{ embed?: string; source?: string; preview?: string }>
}

export const metadata: Metadata = {
  title: '문의하기',
  robots: { index: false, follow: false },
}

export default async function PublicInquiryPage({ params, searchParams }: Props) {
  const [{ formUuid }, { embed, source, preview }] = await Promise.all([params, searchParams])
  const form = await loadPublicInquiryForm(formUuid)
  if (!form) notFound()

  return (
    <InquiryForm
      formUuid={form.uuid}
      fields={form.fields}
      retentionMonths={form.retentionMonths}
      token={issueFormToken(form.uuid)}
      embed={embed === '1'}
      preview={preview === '1'}
      source={source && /^[A-Za-z0-9_]{1,32}$/.test(source) ? source : undefined}
    />
  )
}
