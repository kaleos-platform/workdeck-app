import { Badge } from '@/components/ui/badge'

export type InquiryCustomerVia = 'signed' | 'agent' | null

export function InquiryCustomerBadge({ via }: { via?: InquiryCustomerVia }) {
  if (!via) return null
  return <Badge variant="secondary">{via === 'agent' ? '에이전트 제보' : '로그인 확인됨'}</Badge>
}
