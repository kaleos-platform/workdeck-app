import { redirect } from 'next/navigation'
import { COMPANY_ADMIN_DOCUMENTS_PATH } from '@/lib/deck-routes'

export default function CompanyAdminPage() {
  redirect(COMPANY_ADMIN_DOCUMENTS_PATH)
}
