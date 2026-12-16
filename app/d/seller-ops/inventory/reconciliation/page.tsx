'use client'

import { useState } from 'react'
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  ReconciliationFileUploadButton,
  ReconciliationIntegrationButton,
} from '@/components/sh/inventory/reconciliation-upload'
import { ReconciliationHistory } from '@/components/sh/inventory/reconciliation-history'
import { ReconciliationPreview } from '@/components/sh/inventory/reconciliation-preview'

export default function ReconciliationPage() {
  const [refreshKey, setRefreshKey] = useState(0)
  const [previewId, setPreviewId] = useState<string | null>(null)
  const [sidebarOpen, setSidebarOpen] = useState(true)

  function handleUploaded(id: string) {
    setRefreshKey((k) => k + 1)
    setPreviewId(id)
  }

  function handleConfirmed() {
    setPreviewId(null)
    setRefreshKey((k) => k + 1)
  }

  // 미리보기를 닫지 않고 왼쪽 목록만 갱신 (부분 적용 등 상태 변경 실시간 반영)
  function handleChanged() {
    setRefreshKey((k) => k + 1)
  }

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between max-sm:flex-col max-sm:gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">재고 조정</h1>
          <p className="text-sm text-muted-foreground">
            실제 재고 파일을 업로드하거나 외부 데이터를 불러와 시스템 재고와 대조하고, 차이를 일괄
            반영합니다
          </p>
        </div>
        <div className="flex gap-2">
          <ReconciliationFileUploadButton onUploaded={handleUploaded} />
          <ReconciliationIntegrationButton onUploaded={handleUploaded} />
        </div>
      </div>

      <div className="flex gap-4 max-sm:flex-col">
        {/* 대조 테이블이 컬럼 수가 많아 가로 폭이 빠듯하다. 파일을 고른 뒤에는 목록이
            보조 정보이므로 접어서 테이블에 폭을 넘길 수 있게 한다. */}
        {sidebarOpen ? (
          <div className="w-64 shrink-0 max-sm:w-full">
            <div className="flex items-center justify-between pb-1">
              <span className="px-1 text-xs font-medium text-muted-foreground">파일 내역</span>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 w-6 p-0 text-muted-foreground"
                onClick={() => setSidebarOpen(false)}
                aria-label="파일 내역 접기"
                title="파일 내역 접기"
              >
                <PanelLeftClose className="h-3.5 w-3.5" />
              </Button>
            </div>
            <ReconciliationHistory
              refreshKey={refreshKey}
              onSelect={setPreviewId}
              selectedId={previewId}
              onDeleted={(id) => setPreviewId((cur) => (cur === id ? null : cur))}
            />
          </div>
        ) : (
          <div className="shrink-0">
            <Button
              variant="outline"
              size="sm"
              className="h-8 w-8 p-0"
              onClick={() => setSidebarOpen(true)}
              aria-label="파일 내역 펼치기"
              title="파일 내역 펼치기"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </Button>
          </div>
        )}
        <div className="min-w-0 flex-1">
          {previewId ? (
            <ReconciliationPreview
              reconciliationId={previewId}
              onClose={() => setPreviewId(null)}
              onConfirmed={handleConfirmed}
              onChanged={handleChanged}
            />
          ) : (
            <div className="rounded-lg border border-dashed p-12 text-center text-sm text-muted-foreground max-sm:p-4">
              <span className="sm:hidden">
                {sidebarOpen
                  ? '위 목록에서 파일을 선택하세요'
                  : '파일 내역을 펼쳐 파일을 선택하세요'}
              </span>
              <span className="hidden sm:inline">왼쪽 목록에서 파일을 선택하세요</span>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
