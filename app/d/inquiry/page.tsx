import { Suspense } from 'react'
import { InquiryInbox } from '@/components/inquiry/inquiry-inbox'

export default function InquiryInboxPage() {
  return (
    <div className="space-y-4 p-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">문의함</h1>
        <p className="text-sm text-muted-foreground">
          웹 문의 폼으로 접수된 문의를 상태별로 확인합니다.
        </p>
      </div>
      <Suspense>
        <InquiryInbox />
      </Suspense>
    </div>
  )
}
