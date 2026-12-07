// 공개 문의 폼(server component, 무인증) — 쿠키·세션을 읽지 않는다. 스팸 토큰은 렌더 시각 서명이라 매 요청 새로 발급.
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { loadPublicInquiryForm } from '@/lib/inquiry/public-form'
import { issueFormToken } from '@/lib/inquiry/spam'
import { PublicInquiryForm } from '@/components/inquiry/public-inquiry-form'
import { PublicInquiryChat } from '@/components/inquiry/public-inquiry-chat'

export const dynamic = 'force-dynamic'

type Props = {
  params: Promise<{ formUuid: string }>
  searchParams: Promise<{ embed?: string; launcher?: string; source?: string }>
}

export const metadata: Metadata = {
  title: '문의하기',
  robots: { index: false, follow: false },
}

export default async function PublicInquiryPage({ params, searchParams }: Props) {
  const [{ formUuid }, { embed, launcher, source }] = await Promise.all([params, searchParams])
  const form = await loadPublicInquiryForm(formUuid)
  if (!form) notFound()

  const safeSource = source && /^[A-Za-z0-9_]{1,32}$/.test(source) ? source : undefined
  if (form.chat.enabled) {
    return (
      <div style={{ colorScheme: 'light' }}>
        <PublicInquiryChat
          form={form}
          token={issueFormToken(form.uuid)}
          embed={embed === '1'}
          launcher={embed === '1' && launcher === '1'}
          source={safeSource}
        />
      </div>
    )
  }

  return (
    <div style={{ colorScheme: 'light' }}>
      <PublicInquiryForm
        formUuid={form.uuid}
        fields={form.fields}
        retentionMonths={form.retentionMonths}
        token={issueFormToken(form.uuid)}
        embed={embed === '1'}
        preview={false}
        source={safeSource}
        brand={form.brand}
        formName={form.name}
        chips={form.chat.chips}
        fallbackContact={form.chat.fallbackContact}
        hasPublicFaq={form.hasPublicFaq}
      />
    </div>
  )
}
