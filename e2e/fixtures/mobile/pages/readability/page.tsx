import { TemplatesManager } from '@/components/hiring-posts/templates-manager'
import { IntegrationCatalog } from '@/components/sh/settings/integration-catalog'

export default function Page() {
  return (
    <div className="space-y-6">
      <IntegrationCatalog />
      <TemplatesManager
        initialTemplates={[
          {
            id: 'long',
            name: '[서울특별시]2026상반기신규직원공개채용지원서필수서류안내및제출마감일확인',
            blockCount: 0,
            updatedAt: '2026-12-16T00:00:00Z',
            isSample: true,
          },
        ]}
      />
    </div>
  )
}
