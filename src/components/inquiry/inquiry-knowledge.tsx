'use client'

import { useCallback, useEffect, useState } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { InquiryKnowledgeItems } from './inquiry-knowledge-items'
import { InquiryKnowledgeGaps } from './inquiry-knowledge-gaps'
import { InquiryKnowledgeEditor, type EditorTarget } from './inquiry-knowledge-editor'

export type Visibility = 'PUBLIC' | 'INTERNAL'
export type KnowledgeItem = {
  id: string
  brandId: string | null
  visibility: Visibility
  question: string
  answer: string
  useCount: number
  lastUsedAt: string | null
  updatedAt: string
  sourceConversationId: string | null
  resolvedGapCount?: number
}
export type KnowledgeGap = {
  conversationId: string
  brandId: string | null
  category: string | null
  summary: string | null
  createdAt: string
  reason: 'FAQ_UNANSWERED' | 'MISSING_INFO'
  missingInfo: string[]
}
export type Brand = { id: string; name: string }
type ItemsData = {
  items: KnowledgeItem[]
  gapCount: number
  nearLimit: { brandId: string | null; length: number }[]
}

const TABS = [
  { value: 'items', label: '항목' },
  { value: 'gaps', label: '답 못한 질문' },
] as const
type TabValue = (typeof TABS)[number]['value']

export function InquiryKnowledge() {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const tab: TabValue = TABS.find((t) => t.value === params.get('tab'))?.value ?? 'items'
  const [data, setData] = useState<ItemsData | null>(null)
  const [brands, setBrands] = useState<Brand[]>([])
  const [error, setError] = useState(false)
  const [editor, setEditor] = useState<EditorTarget | null>(null)
  // 답 못한 질문 목록 새로고침 신호
  const [gapsVersion, setGapsVersion] = useState(0)

  const load = useCallback(async () => {
    try {
      const [k, b] = await Promise.all([
        fetch('/api/d/inquiry/knowledge'),
        fetch('/api/d/inquiry/brands'),
      ])
      if (!k.ok || !b.ok) throw new Error()
      setData((await k.json()) as ItemsData)
      setBrands(((await b.json()) as { brands: Brand[] }).brands)
      setError(false)
    } catch {
      setError(true)
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  if (error) {
    return (
      <p className="text-sm text-muted-foreground">
        응대 지식을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.
      </p>
    )
  }
  if (!data) return <p className="text-sm text-muted-foreground">불러오는 중…</p>

  const goTab = (v: string) => router.replace(v === 'items' ? pathname : `${pathname}?tab=${v}`)
  const refresh = () => {
    void load()
    setGapsVersion((v) => v + 1)
  }

  return (
    <>
      <Tabs value={tab} onValueChange={goTab}>
        <TabsList className="w-full max-w-full justify-start overflow-x-auto">
          <TabsTrigger value="items" className="flex-none">
            항목
          </TabsTrigger>
          <TabsTrigger value="gaps" className="flex-none">
            답 못한 질문{data.gapCount > 0 ? ` (${data.gapCount})` : ''}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="items" className="pt-2">
          <InquiryKnowledgeItems
            items={data.items}
            brands={brands}
            nearLimit={data.nearLimit}
            onEdit={(item) => setEditor({ item })}
            onNew={() => setEditor({})}
            onShowGaps={() => goTab('gaps')}
          />
        </TabsContent>
        <TabsContent value="gaps" className="pt-2">
          <InquiryKnowledgeGaps
            brands={brands}
            version={gapsVersion}
            items={data.items}
            onAnswer={(gap) => setEditor({ gap })}
            onReinforce={(gap, itemId, onSaved) =>
              setEditor({
                item: data.items.find((i) => i.id === itemId),
                gap,
                reinforce: true,
                onSaved,
              })
            }
            onChanged={() => void load()}
          />
        </TabsContent>
      </Tabs>
      <InquiryKnowledgeEditor
        target={editor}
        items={data.items}
        brands={brands}
        onClose={() => setEditor(null)}
        onChanged={refresh}
      />
    </>
  )
}
