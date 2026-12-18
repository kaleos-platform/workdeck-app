import { InquiryDetail } from '@/components/inquiry/inquiry-detail'

export default async function InquiryDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ from?: string | string[] }>
}) {
  const { id } = await params
  const { from } = await searchParams
  return (
    <div className="space-y-4 p-6">
      <InquiryDetail id={id} from={typeof from === 'string' ? from : undefined} />
    </div>
  )
}
