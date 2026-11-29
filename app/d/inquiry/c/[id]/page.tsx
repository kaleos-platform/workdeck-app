import { InquiryDetail } from '@/components/inquiry/inquiry-detail'

export default async function InquiryDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return (
    <div className="space-y-4 p-6">
      <InquiryDetail id={id} />
    </div>
  )
}
