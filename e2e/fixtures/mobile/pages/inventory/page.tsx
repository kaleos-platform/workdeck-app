'use client'

import { InventoryTable } from '@/components/inventory/inventory-table'
import { InventoryUploadForm } from '@/components/inventory/inventory-upload-form'

export default function Page() {
  return (
    <div className="space-y-4">
      <InventoryUploadForm onUploadComplete={() => {}} />
      <InventoryTable />
    </div>
  )
}
