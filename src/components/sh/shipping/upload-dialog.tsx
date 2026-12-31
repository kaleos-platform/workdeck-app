'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  ArrowLeft,
  BookmarkPlus,
  Check,
  Copy,
  Info,
  Save,
  Settings2,
  Trash2,
  Upload,
  X,
} from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { PasswordInput } from '@/components/ui/password-input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { useBelowSm } from '@/hooks/use-below-sm'
import { PreviewOrderCard } from './preview-order-card'

// ---------- 상수 ----------

// Portal마다 적용해 모바일 조작 크기를 보장하고 데스크톱 밀도는 유지한다.
const mobileControlsClass =
  'max-sm:[&_button:not([data-slot=dialog-close])]:min-h-11 max-sm:[&_button:not([data-slot=dialog-close])]:min-w-11 max-sm:[&_input]:min-h-11 max-sm:[&_input]:text-base max-sm:[&_[data-slot=select-value]]:block max-sm:[&_[data-slot=select-value]]:min-w-0 max-sm:[&_[data-slot=select-value]]:truncate'
const mobileSelectClass =
  'max-w-[calc(100vw-2rem)] max-sm:[&_[data-slot=select-item]]:min-h-11 [&_[data-slot=select-item]]:break-words [&_[data-slot=select-item]>span:last-child]:min-w-0 [&_[data-slot=select-item]>span:last-child]:whitespace-normal'

type FieldDef = { value: string; label: string; required?: boolean }

const FIELDS: FieldDef[] = [
  { value: 'recipientName', label: '받는분', required: true },
  { value: 'phone', label: '전화', required: true },
  { value: 'address', label: '주소', required: true },
  { value: 'postalCode', label: '우편번호' },
  { value: 'deliveryMessage', label: '배송메시지' },
  { value: 'orderDate', label: '주문일자' },
  { value: 'orderNumber', label: '주문번호' },
  { value: 'paymentAmount', label: '결제금액' },
  { value: 'productName', label: '상품명' },
  { value: 'productQuantity', label: '수량' },
  { value: 'memo', label: '메모' },
]

const REQUIRED_FIELDS = ['recipientName', 'phone', 'address']

const HINT_MAP: Record<string, string> = {
  받는분: 'recipientName',
  성명: 'recipientName',
  수령인: 'recipientName',
  수취인명: 'recipientName',
  전화: 'phone',
  전화번호: 'phone',
  핸드폰: 'phone',
  핸드폰번호: 'phone',
  연락처: 'phone',
  수취인연락처1: 'phone',
  수취인연락처2: 'phone',
  주소: 'address',
  총주소: 'address',
  받는분주소: 'address',
  통합배송지: 'address',
  기본배송지: 'address',
  우편번호: 'postalCode',
  우편: 'postalCode',
  배송메시지: 'deliveryMessage',
  배송메세지: 'deliveryMessage',
  특기사항: 'deliveryMessage',
  특이사항: 'deliveryMessage',
  주문일: 'orderDate',
  주문일자: 'orderDate',
  주문일시: 'orderDate',
  결제일: 'orderDate',
  주문번호: 'orderNumber',
  결제금액: 'paymentAmount',
  '최종 상품별 총 주문금액': 'paymentAmount',
  금액: 'paymentAmount',
  품목명: 'productName',
  상품명: 'productName',
  품목: 'productName',
  수량: 'productQuantity',
  메모: 'memo',
}

// ---------- 타입 ----------

type Preview = {
  headers: string[]
  sampleRows: string[][]
  totalRows: number
  emptyColumns: number[]
}

type ImportResult = {
  skippedCount?: number
  created: number
  errorCount: number
  errors: { row: number; recipientName?: string; message: string }[]
}

type Retry = { created: number; rows: number[]; fileId: string }

type Draft = {
  retry?: Retry
  encrypted?: boolean
  fileName: string
  fileBase64?: string
  preview: Preview
  mapping: Record<string, number[]>
  orderDateFixed: string | null
  paymentIsOrderTotal?: boolean
}

// ---------- 프리셋 타입 ----------

type PresetMappingEntry = { headerName: string; field: string }

type PresetChannel = { id: string; name: string }

type Preset = {
  id: string
  name: string
  mapping: PresetMappingEntry[]
  channelId: string | null
  paymentIsOrderTotal?: boolean
  channel?: PresetChannel | null
  updatedAt: string
}

type Channel = { id: string; name: string }

type PresetApplyResult = {
  mapping: Record<string, number[]>
  matched: number
  total: number
  missingHeaders: string[] // preset에 있지만 파일에 없는 header
}

// preset의 header name → field 매핑을 현재 파일 headers에 적용
function applyPreset(preset: PresetMappingEntry[], headers: string[]): PresetApplyResult {
  const headerIndexMap = new Map<string, number>()
  headers.forEach((h, i) => {
    const normalized = h.trim()
    if (normalized && !headerIndexMap.has(normalized)) {
      headerIndexMap.set(normalized, i)
    }
  })

  const mapping: Record<string, number[]> = {}
  const missingHeaders: string[] = []
  let matched = 0

  for (const entry of preset) {
    const idx = headerIndexMap.get(entry.headerName)
    if (idx !== undefined) {
      const existing = mapping[entry.field] ?? []
      if (!existing.includes(idx)) {
        mapping[entry.field] = [...existing, idx]
      }
      matched++
    } else {
      missingHeaders.push(entry.headerName)
    }
  }

  return { mapping, matched, total: preset.length, missingHeaders }
}

// 현재 mapping + headers → 저장용 preset 매핑 배열로 변환
function mappingToPresetEntries(
  mapping: Record<string, number[]>,
  headers: string[]
): PresetMappingEntry[] {
  const entries: PresetMappingEntry[] = []
  for (const [field, indices] of Object.entries(mapping)) {
    for (const idx of indices) {
      const headerName = headers[idx]?.trim()
      if (headerName) {
        entries.push({ headerName, field })
      }
    }
  }
  return entries
}

// 헤더 목록과 프리셋 목록을 비교해 가장 적합한 프리셋을 찾는다
function findBestPreset(presets: Preset[], headers: string[]): Preset | null {
  const headerSet = new Set(headers.map((h) => h.trim()).filter(Boolean))
  let exact: Preset | null = null
  let best: { preset: Preset; matched: number } | null = null
  for (const p of presets) {
    const need = new Set(p.mapping.map((m) => m.headerName))
    let matched = 0
    for (const h of need) if (headerSet.has(h)) matched++
    if (matched === need.size && headerSet.size >= need.size && !exact) exact = p
    if (!best || matched > best.matched) best = { preset: p, matched }
  }
  if (exact) return exact
  if (best && best.matched / best.preset.mapping.length >= 0.7) return best.preset
  return null
}

// ---------- 유틸 ----------

function draftKey(batchId: string) {
  return `del:upload:${batchId}`
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(r.result as string)
    r.onerror = () => reject(r.error ?? new Error('파일 읽기 실패'))
    r.readAsDataURL(file)
  })
}

function dataUrlToFile(url: string, name: string): File {
  const [meta, b64] = url.split(',')
  const mime = /:(.+);/.exec(meta ?? '')?.[1] ?? 'application/octet-stream'
  const bin = atob(b64 ?? '')
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new File([bytes], name, { type: mime })
}

function autoMap(preview: Preview): Record<string, number[]> {
  const result: Record<string, number[]> = {}
  const assigned = new Set<string>()
  const empty = new Set(preview.emptyColumns ?? [])
  preview.headers.forEach((header, i) => {
    if (empty.has(i)) return
    const field = HINT_MAP[header.trim()]
    if (field && !assigned.has(field)) {
      result[field] = [i]
      assigned.add(field)
    }
  })
  return result
}

// 어제 날짜를 로컬 타임존 기준 YYYY-MM-DD 로 반환
function yesterdayLocal(): string {
  const d = new Date(Date.now() - 86400000)
  const yyyy = d.getFullYear()
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

// 파일은 선택 시 한 번만 인코딩한다. 늦게 끝난 FileReader가 재시도 범위를 덮어쓰지 않게 한다.
function saveDraft(batchId: string, { fileBase64, ...draft }: Draft) {
  if (!batchId) return
  const key = draftKey(batchId)
  try {
    sessionStorage.setItem(key, JSON.stringify({ ...draft, fileBase64 }))
  } catch {
    try {
      sessionStorage.setItem(key, JSON.stringify(draft))
      toast.message('파일이 너무 커 매핑만 저장됩니다. 다시 열면 파일 재선택이 필요합니다.')
    } catch {
      // 부분 성공 이전의 전체 파일을 복원하지 않는다.
      try {
        sessionStorage.removeItem(key)
      } catch {
        /* 저장소에 접근할 수 없음 */
      }
      toast.error('임시저장할 수 없습니다. 창을 닫기 전에 등록 결과를 확인해 주세요.')
    }
  }
}

// ---------- 메인 Dialog ----------

type Props = {
  open: boolean
  onOpenChange: (v: boolean) => void
  batchId: string
  /** 가져오기 완전 성공 시 호출 — 부모는 주문 목록 재fetch 처리 */
  onImported: (created: number) => void
}

export function UploadDialog({ open, onOpenChange, batchId, onImported }: Props) {
  const mobile = useBelowSm()
  const [sampleIndex, setSampleIndex] = useState<number | null>(null)
  const [showOptional, setShowOptional] = useState(false)
  const dateRow = useRef<HTMLDivElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [mapping, setMapping] = useState<Record<string, number[]>>({})
  const [fileMissing, setFileMissing] = useState(false)
  const [importing, setImporting] = useState(false)
  const [hoveredColumnIdx, setHoveredColumnIdx] = useState<number | null>(null)
  const [errorDialog, setErrorDialog] = useState<{ open: boolean } & ImportResult>({
    open: false,
    created: 0,
    errorCount: 0,
    errors: [],
  })

  // 주문일자 고정 날짜 모드 상태
  const [orderDateFixed, setOrderDateFixed] = useState<string | null>(null)

  // 결제금액이 "주문 총액"(행마다 반복)인지 — true면 동일 주문 그룹에서 행끼리 합산하지 않음
  const [paymentIsOrderTotal, setPaymentIsOrderTotal] = useState(false)

  // 프리셋 관련 상태
  const [presets, setPresets] = useState<Preset[]>([])
  const [presetMismatch, setPresetMismatch] = useState<{
    presetName: string
    matched: number
    total: number
    missingHeaders: string[]
  } | null>(null)

  // 채널 관련
  const [channels, setChannels] = useState<Channel[]>([])
  const [selectedChannelId, setSelectedChannelId] = useState<string | null>(null)
  // 암호 보호된 xlsx 처리 — 비밀번호는 다이얼로그가 열려 있는 동안만 메모리에 보관.
  // preview / import 두 단계 모두 같은 password를 사용해야 하므로 state로 유지.
  const [retry, setRetry] = useState<Retry>()
  const [encrypted, setEncrypted] = useState<boolean>()
  const [fileBase64, setFileBase64] = useState<string>()
  const [filePassword, setFilePassword] = useState('')
  const [passwordPrompt, setPasswordPrompt] = useState<{
    file: File
    forImport?: boolean
    error?: string
  } | null>(null)
  const [passwordInput, setPasswordInput] = useState('')

  const fileRef = useRef<HTMLInputElement>(null)
  const draftLoadedRef = useRef(false)
  // 자동 프리셋 적용이 이미 시도됐는지 추적 — 한 번만 실행되도록
  const autoPresetTriedRef = useRef(false)

  // 프리셋 목록 로드
  const loadPresets = useCallback(async () => {
    try {
      const res = await fetch('/api/sh/shipping/column-mapping-presets')
      if (res.ok) {
        const data = await res.json()
        setPresets(data.presets ?? [])
      }
    } catch {
      // 조용히 실패
    }
  }, [])

  // 프리셋 상태 변경 코어 — toast 없이 상태만 바꿈
  function applyPresetState(preset: Preset) {
    if (!preview) return
    const result = applyPreset(preset.mapping, preview.headers)
    setMapping(result.mapping)
    setSelectedChannelId(preset.channelId ?? null)
    setPaymentIsOrderTotal(preset.paymentIsOrderTotal ?? false)
    if (result.matched < result.total) {
      setPresetMismatch({
        presetName: preset.name,
        matched: result.matched,
        total: result.total,
        missingHeaders: result.missingHeaders,
      })
    } else {
      setPresetMismatch(null)
    }
    return result
  }

  // 프리셋 적용 (수동 — 토스트 포함)
  function handleApplyPreset(preset: Preset) {
    const result = applyPresetState(preset)
    if (!result) return
    if (result.matched < result.total) {
      // mismatch toast는 MappingView의 배너가 대신 표시
    } else {
      const chanSuffix = preset.channel?.name ? ` (판매채널: ${preset.channel.name})` : ''
      toast.success(`프리셋 "${preset.name}" 적용 완료${chanSuffix}`)
    }
  }

  // 프리셋 저장
  async function handleSavePreset(name: string, channelId: string | null) {
    if (!preview) return
    const entries = mappingToPresetEntries(mapping, preview.headers)
    if (entries.length === 0) {
      toast.error('저장할 매핑이 없습니다')
      return
    }

    try {
      const res = await fetch('/api/sh/shipping/column-mapping-presets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, mapping: entries, channelId, paymentIsOrderTotal }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data?.message ?? '저장 실패')
      }
      toast.success(`프리셋 "${name}" 저장 완료`)
      setSelectedChannelId(channelId)
      await loadPresets()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '프리셋 저장 실패')
    }
  }

  // 프리셋 삭제
  async function handleDeletePreset(preset: Preset) {
    if (!confirm(`프리셋 "${preset.name}"을 삭제하시겠습니까?`)) return
    try {
      const res = await fetch(`/api/sh/shipping/column-mapping-presets/${preset.id}`, {
        method: 'DELETE',
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data?.message ?? '삭제 실패')
      }
      toast.success(`프리셋 "${preset.name}" 삭제 완료`)
      await loadPresets()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '프리셋 삭제 실패')
    }
  }

  // 다이얼로그 열릴 때 초기 데이터 로드 + draft 복원
  useEffect(() => {
    setFilePassword('')
    setPasswordPrompt(null)
    setSampleIndex(null)
    setShowOptional(false)
    setPasswordInput('')
    setRetry(undefined)
    setFileBase64(undefined)
    setEncrypted(undefined)
    if (!open || !batchId) return

    let cancelled = false
    draftLoadedRef.current = false
    autoPresetTriedRef.current = false

    void (async () => {
      try {
        const res = await fetch('/api/channels?isActive=true')
        const data = await res.json()
        if (!cancelled) {
          setChannels(
            ((data.channels ?? []) as Array<{ id: string; name: string }>).map((c) => ({
              id: c.id,
              name: c.name,
            }))
          )
        }
      } catch {
        // 조용히 실패
      }
    })()

    void loadPresets()

    // draft 복원
    try {
      const raw = sessionStorage.getItem(draftKey(batchId))
      if (raw) {
        const draft: Draft = JSON.parse(raw)
        setPreview(draft.preview)
        setFileBase64(draft.fileBase64)
        setEncrypted(draft.encrypted)
        setRetry(draft.retry)
        autoPresetTriedRef.current = true
        setMapping(draft.mapping ?? {})
        setOrderDateFixed(draft.orderDateFixed ?? null)
        setPaymentIsOrderTotal(draft.paymentIsOrderTotal ?? false)
        if (draft.fileBase64) {
          setFile(dataUrlToFile(draft.fileBase64, draft.fileName))
          setFileMissing(false)
        } else {
          setFile(null)
          setFileMissing(true)
        }
      } else {
        // draft 없으면 초기 상태
        setFile(null)
        setPreview(null)
        setMapping({})
        setOrderDateFixed(null)
        setPaymentIsOrderTotal(false)
        setFileMissing(false)
      }
    } catch {
      // 손상된 draft — 초기화
      setFile(null)
      setPreview(null)
      setMapping({})
      setOrderDateFixed(null)
      setPaymentIsOrderTotal(false)
      setFileMissing(false)
    }
    draftLoadedRef.current = true

    return () => {
      cancelled = true
    }
  }, [open, batchId, loadPresets])

  // presets 로드 후 자동 프리셋 적용 재시도 —
  // 파일 업로드 시 presets가 아직 없었을 경우를 대비
  useEffect(() => {
    if (
      !preview ||
      presets.length === 0 ||
      autoPresetTriedRef.current ||
      Object.keys(mapping).length > 0
    )
      return
    autoPresetTriedRef.current = true
    const best = findBestPreset(presets, preview.headers)
    if (!best) return
    const result = applyPreset(best.mapping, preview.headers)
    setMapping(result.mapping)
    setSelectedChannelId(best.channelId ?? null)
    setPaymentIsOrderTotal(best.paymentIsOrderTotal ?? false)
    if (result.matched < result.total) {
      setPresetMismatch({
        presetName: best.name,
        matched: result.matched,
        total: result.total,
        missingHeaders: result.missingHeaders,
      })
    } else {
      setPresetMismatch(null)
    }
    toast.success(`프리셋 "${best.name}"이 자동 적용되었습니다`)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presets, preview])

  // mapping / orderDateFixed / paymentIsOrderTotal 변경 시 draft 갱신 (debounce)
  useEffect(() => {
    if (!open || !batchId || !preview || importing || !draftLoadedRef.current) return
    const t = setTimeout(() => {
      saveDraft(batchId, {
        fileName: file?.name ?? '',
        fileBase64,
        encrypted,
        retry,
        preview,
        mapping,
        orderDateFixed,
        paymentIsOrderTotal,
      })
    }, 300)
    return () => clearTimeout(t)
  }, [
    open,
    batchId,
    file,
    fileBase64,
    encrypted,
    retry,
    importing,
    preview,
    mapping,
    orderDateFixed,
    paymentIsOrderTotal,
  ])

  async function handleFileUpload(selectedFile: File, password = '') {
    const formData = new FormData()
    formData.append('file', selectedFile)
    if (password) formData.append('password', password)
    try {
      const res = await fetch('/api/sh/shipping/import/preview', {
        method: 'POST',
        body: formData,
      })
      if (res.status === 422) {
        const body = await res.json().catch(() => ({}))
        if (body?.code === 'ENCRYPTED_FILE_PASSWORD_REQUIRED') {
          // 첫 진입 — 비밀번호 모달 표시
          setPasswordPrompt({ file: selectedFile })
          setPasswordInput('')
          setFilePassword('')
          return
        }
        if (body?.code === 'WRONG_PASSWORD') {
          // 재시도 — 같은 모달에 오류 표시
          setPasswordPrompt({ file: selectedFile, error: '비밀번호가 올바르지 않습니다' })
          setPasswordInput('')
          setFilePassword('')
          return
        }
        throw new Error(body?.error ?? '파일 미리보기 실패')
      }
      if (!res.ok) throw new Error('파일 미리보기 실패')
      const data: Preview = await res.json()
      if (
        fileMissing &&
        preview &&
        JSON.stringify(data.headers) !== JSON.stringify(preview.headers)
      ) {
        toast.error('열 구성이 다릅니다. 임시저장한 원본 파일을 다시 선택해 주세요.')
        return
      }
      const encoded = await fileToDataUrl(selectedFile).catch(() => undefined)
      setFileBase64(encoded)
      setFile(selectedFile)
      setFileMissing(false)
      setEncrypted(!!password)
      if (fileMissing && preview) {
        // 복원 후 원본 재선택은 매핑과 재시도 범위를 덮어쓰지 않는다.
        setFilePassword(password)
        return
      }
      autoPresetTriedRef.current = false
      setPreview(data)
      // 복호화 성공 — 이후 import 요청에도 같은 비밀번호 사용
      setFilePassword(password)

      // 로드된 presets가 있으면 자동 프리셋 적용 시도, 없으면 autoMap 폴백
      let newMapping: Record<string, number[]>
      // 프리셋 적용 시 프리셋 값으로, 아니면 현재 토글 값 유지 (state 비동기 업데이트 대비 로컬 변수)
      let nextPaymentIsOrderTotal = paymentIsOrderTotal
      if (presets.length > 0) {
        autoPresetTriedRef.current = true
        const best = findBestPreset(presets, data.headers)
        if (best) {
          const result = applyPreset(best.mapping, data.headers)
          newMapping = result.mapping
          setSelectedChannelId(best.channelId ?? null)
          nextPaymentIsOrderTotal = best.paymentIsOrderTotal ?? false
          setPaymentIsOrderTotal(nextPaymentIsOrderTotal)
          if (result.matched < result.total) {
            setPresetMismatch({
              presetName: best.name,
              matched: result.matched,
              total: result.total,
              missingHeaders: result.missingHeaders,
            })
          } else {
            setPresetMismatch(null)
            toast.success(`프리셋 "${best.name}"이 자동 적용되었습니다`)
          }
        } else {
          newMapping = autoMap(data)
        }
      } else {
        newMapping = autoMap(data)
      }

      setMapping(newMapping)

      // 즉시 저장 (mapping effect debounce 안 탈 수 있으므로)
      saveDraft(batchId, {
        fileName: selectedFile.name,
        fileBase64: encoded,
        encrypted: !!password,
        preview: data,
        mapping: newMapping,
        orderDateFixed,
        paymentIsOrderTotal: nextPaymentIsOrderTotal,
      })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '파일 처리 실패')
    }
  }

  function addColumn(field: string, columnIdx: number) {
    setMapping((prev) => {
      const existing = prev[field] ?? []
      if (existing.includes(columnIdx)) return prev
      return { ...prev, [field]: [...existing, columnIdx] }
    })
  }

  function removeColumn(field: string, columnIdx: number) {
    setMapping((prev) => {
      const next = { ...prev }
      const arr = (next[field] ?? []).filter((i) => i !== columnIdx)
      if (arr.length === 0) delete next[field]
      else next[field] = arr
      return next
    })
  }

  function clearAll() {
    setSampleIndex(null)
    setShowOptional(false)
    setRetry(undefined)
    setFileBase64(undefined)
    setEncrypted(undefined)
    setFile(null)
    setPreview(null)
    setMapping({})
    setOrderDateFixed(null)
    setPaymentIsOrderTotal(false)
    setFileMissing(false)
    setErrorDialog({ open: false, created: 0, errorCount: 0, errors: [] })
    setFilePassword('')
    setPasswordPrompt(null)
    setPasswordInput('')
    autoPresetTriedRef.current = false
    try {
      sessionStorage.removeItem(draftKey(batchId))
    } catch {
      // 무시
    }
  }

  function handleDeleteDraft() {
    if (!confirm('임시저장된 업로드 내역을 삭제하시겠습니까? 복구할 수 없습니다.')) return
    clearAll()
    toast.success('임시저장이 삭제되었습니다')
    onOpenChange(false)
  }

  function requestOriginalFile() {
    setSampleIndex(null)
    setShowOptional(false)
    setFileMissing(true)
    setFile(null)
    setFileBase64(undefined)
    setFilePassword('')
  }

  function cancelPassword() {
    if (passwordPrompt?.forImport) requestOriginalFile()
    setPasswordPrompt(null)
    setPasswordInput('')
    setFilePassword('')
  }

  // 매핑·파일·채널·재시도 범위가 바뀌면 이전 미리보기와 허용 선택을 무효화한다.
  const buildForm = useCallback(
    (password: string) => {
      if (!file || !selectedChannelId) throw new Error('파일과 판매채널을 확인해 주세요')
      const formData = new FormData()
      formData.append('file', file)
      formData.append('batchId', batchId)
      formData.append('channelId', selectedChannelId)
      if (password) formData.append('password', password)
      if (retry) {
        formData.append('retryRows', JSON.stringify(retry.rows))
        formData.append('retryFileId', retry.fileId)
      }

      // 고정 날짜 모드면 orderDate를 { fixed: "YYYY-MM-DD" } 로 변환
      // 결제금액이 주문 총액이면 paymentIsOrderTotal 플래그를 함께 전달(행 합산 끄기)
      const finalMapping: Record<string, number[] | { fixed: string } | boolean> = {
        ...mapping,
        ...(orderDateFixed ? { orderDate: { fixed: orderDateFixed } } : {}),
        ...(paymentIsOrderTotal ? { paymentIsOrderTotal: true } : {}),
      }
      formData.append('columnMapping', JSON.stringify(finalMapping))

      return formData
    },
    [file, selectedChannelId, batchId, retry, mapping, orderDateFixed, paymentIsOrderTotal]
  )
  const [checked, setChecked] = useState<{
    request: typeof buildForm
    numbers: string[] | null
    allow: boolean
  } | null>(null)
  const currentCheck = checked?.request === buildForm ? checked : null

  async function handleImport(password = filePassword) {
    if (importing) return
    if (!file || !preview) {
      toast.error('파일을 다시 선택해 주세요')
      return
    }
    if (missingRequired) {
      toast.error('받는분, 전화, 주소는 필수 매핑입니다')
      return
    }
    if (missingDate) {
      toast.error('주문일자 컬럼을 매핑하거나 고정 날짜를 지정해 주세요')
      return
    }
    if (!selectedChannelId) {
      toast.error('판매채널을 지정해 주세요')
      return
    }

    if (encrypted && !password) {
      setPasswordPrompt({ file, forImport: true })
      return
    }
    setImporting(true)
    try {
      // 암호화 표시가 없는 구형 임시저장도 쓰기 전에 확인한다. 매핑 자동 적용은 건너뛴다.
      if (encrypted === undefined || password !== filePassword) {
        const check = buildForm(password)
        const res = await fetch('/api/sh/shipping/import/preview', { method: 'POST', body: check })
        if (!res.ok) {
          const data = await res.json()
          if (
            res.status === 422 &&
            ['ENCRYPTED_FILE_PASSWORD_REQUIRED', 'WRONG_PASSWORD'].includes(data.code)
          ) {
            setEncrypted(true)
            setFilePassword('')
            setPasswordPrompt({
              file,
              forImport: true,
              error: data.code === 'WRONG_PASSWORD' ? '비밀번호가 올바르지 않습니다' : undefined,
            })
            return
          }
          if (data.code === 'RETRY_FILE_MISMATCH') requestOriginalFile()
          throw new Error(data.message ?? data.error ?? '원본 파일 확인 실패')
        }
        const { duplicateOrderNumbers } = await res.json()
        if (mapping.orderNumber?.length && !Array.isArray(duplicateOrderNumbers))
          throw new Error('중복 확인 실패')
        setEncrypted(!!password)
        setFilePassword(password)
        if (duplicateOrderNumbers?.length) {
          setChecked({ request: buildForm, numbers: duplicateOrderNumbers, allow: false })
          return
        }
      }
      const formData = buildForm(password)
      const confirmed = currentCheck?.allow ? currentCheck.numbers : null
      formData.set('duplicatePolicy', confirmed?.length ? 'allow' : 'skip')
      for (const number of confirmed ?? []) formData.append('confirmedOrderNumber', number)
      const res = await fetch('/api/sh/shipping/import', { method: 'POST', body: formData })
      const data = await res.json()
      if (!res.ok) {
        if (data.code === 'RETRY_FILE_MISMATCH') requestOriginalFile()
        throw new Error(data?.message ?? data?.error ?? '가져오기 실패')
      }
      const created = (retry?.created ?? 0) + data.created

      if (data.errorCount === 0) {
        // 완전 성공 → 임시저장 삭제 후 부모에 알림 + 닫기
        try {
          sessionStorage.removeItem(draftKey(batchId))
        } catch {
          // 무시
        }
        toast.success(
          `${created}건 가져오기 완료` +
            (data.skippedCount ? ` · 이미 등록된 ${data.skippedCount}건 건너뜀` : '')
        )
        onImported(created)
        onOpenChange(false)
        return
      }

      if (created > 0 || data.skippedCount > 0) {
        const next = { created, rows: data.retryRows ?? [], fileId: data.retryFileId ?? '' }
        setRetry(next)
        // 즉시 닫거나 새로고침해도 이미 커밋된 행이 재전송되지 않도록 동기 저장한다.
        saveDraft(batchId, {
          fileName: file.name,
          fileBase64,
          encrypted: !!password,
          retry: next,
          preview,
          mapping,
          orderDateFixed,
          paymentIsOrderTotal,
        })
      }
      // 실패 또는 부분 성공 → 오류 Dialog 표시
      setErrorDialog({
        open: true,
        created,
        skippedCount: data.skippedCount,
        errorCount: data.errorCount,
        errors: data.errors ?? [],
      })
    } catch (err) {
      // 응답이 유실됐을 수 있으므로 새로 확인하고 허용 선택은 재사용하지 않는다.
      setChecked(null)
      toast.error(err instanceof Error ? err.message : '가져오기 실패')
    } finally {
      setImporting(false)
    }
  }

  // ---------- 파생 ----------

  const mappedFieldCount = FIELDS.filter((f) => (mapping[f.value]?.length ?? 0) > 0).length
  const requiredCount = REQUIRED_FIELDS.filter((key) => mapping[key]?.length).length
  const missingRequired = requiredCount < REQUIRED_FIELDS.length
  const missingDate = !mapping.orderDate?.length && !orderDateFixed
  const reviewing =
    mobile &&
    sampleIndex !== null &&
    !missingDate &&
    !missingRequired &&
    !!selectedChannelId &&
    !fileMissing

  const checkRequired = Boolean(
    open &&
    file &&
    selectedChannelId &&
    !missingRequired &&
    !missingDate &&
    mapping.orderNumber?.length &&
    (!mobile || reviewing) &&
    !errorDialog.open &&
    (encrypted === false || filePassword) &&
    (!retry || (retry.rows.length && retry.fileId))
  )
  useEffect(() => {
    if (!checkRequired) {
      setChecked(null)
      return
    }
    if (currentCheck || importing) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const res = await fetch('/api/sh/shipping/import/preview', {
          method: 'POST',
          body: buildForm(filePassword),
          signal: controller.signal,
        })
        const data = await res.json()
        if (controller.signal.aborted) return
        if (data.code === 'RETRY_FILE_MISMATCH') {
          requestOriginalFile()
          toast.error('처음 업로드한 파일을 다시 선택해 주세요')
          return
        }
        if (!res.ok || !Array.isArray(data.duplicateOrderNumbers)) throw new Error('중복 확인 실패')
        setChecked({ request: buildForm, numbers: data.duplicateOrderNumbers, allow: false })
      } catch {
        if (!controller.signal.aborted)
          setChecked({ request: buildForm, numbers: null, allow: false })
      }
    }, 200)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [checkRequired, buildForm, filePassword, currentCheck, importing])

  function reviewSample() {
    if (missingDate) {
      setShowOptional(true)
      requestAnimationFrame(() => dateRow.current?.scrollIntoView({ block: 'center' }))
      return
    }
    setSampleIndex(0)
  }

  const usedColumnSet = new Set<number>(Object.values(mapping).flat())
  const emptyColumnSet = new Set<number>(preview?.emptyColumns ?? [])
  const unusedColumns = preview
    ? preview.headers
        .map((h, i) => ({ header: h || `컬럼${i + 1}`, idx: i }))
        .filter(({ idx }) => !emptyColumnSet.has(idx) && !usedColumnSet.has(idx))
    : []

  const hasDraft = preview !== null

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!importing) onOpenChange(value)
        }}
      >
        <DialogContent
          showCloseButton={false}
          className={cn(
            '!top-0 !left-0 flex h-dvh max-h-dvh w-screen max-w-none min-w-0 !translate-x-0 !translate-y-0 flex-col gap-0 overflow-hidden rounded-none border-0 p-0 sm:max-w-none',
            mobileControlsClass
          )}
        >
          <DialogHeader className="shrink-0 border-b bg-background px-4 py-2.5">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 sm:gap-3">
              <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2 sm:flex-1 sm:flex-nowrap">
                <Button
                  variant="ghost"
                  size="sm"
                  className="-ml-1 h-8 shrink-0"
                  disabled={importing}
                  onClick={() => onOpenChange(false)}
                >
                  <ArrowLeft className="mr-1 h-4 w-4" />
                  배송 등록
                </Button>
                <div className="h-5 w-px bg-border" />
                <DialogTitle className="shrink-0 text-base font-semibold">
                  채널 파일 업로드
                </DialogTitle>
                {preview && (
                  <span
                    className="min-w-0 basis-full truncate text-left text-xs text-muted-foreground sm:basis-auto"
                    title={file?.name ?? '(재업로드 필요)'}
                  >
                    {mobile && (reviewing ? '2/2 샘플 검토 ' : '1/2 칸 연결 ')}· 파일:{' '}
                    {file?.name ?? '(재업로드 필요)'} · 총 {preview.totalRows}건
                  </span>
                )}
              </div>
              {hasDraft && !reviewing && (
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={importing}
                    onClick={handleDeleteDraft}
                    className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                  >
                    <Trash2 className="mr-1 h-4 w-4" />
                    임시저장 삭제
                  </Button>
                  <Button variant="outline" size="sm" disabled={importing} onClick={clearAll}>
                    <Upload className="mr-1 h-4 w-4" />
                    다른 파일 업로드
                  </Button>
                </div>
              )}
            </div>
            <DialogDescription className="sr-only">
              Excel 또는 CSV 파일을 업로드해 컬럼을 매핑하고 주문을 가져옵니다.
            </DialogDescription>
          </DialogHeader>

          <div
            key={reviewing ? 'sample' : 'mapping'}
            className="min-h-0 min-w-0 flex-1 overflow-y-auto"
          >
            {!preview ? (
              <UploadView onFile={handleFileUpload} fileRef={fileRef} />
            ) : reviewing ? (
              <UploadSample
                preview={preview}
                mapping={mapping}
                orderDateFixed={orderDateFixed}
                paymentIsOrderTotal={paymentIsOrderTotal}
                index={sampleIndex}
                onMove={setSampleIndex}
              />
            ) : (
              <MappingView
                mobile={mobile}
                showOptional={showOptional}
                onToggleOptional={() => setShowOptional(!showOptional)}
                dateRow={dateRow}
                missingDate={missingDate}
                preview={preview}
                mapping={mapping}
                addColumn={addColumn}
                removeColumn={removeColumn}
                hoveredColumnIdx={hoveredColumnIdx}
                setHoveredColumnIdx={setHoveredColumnIdx}
                usedColumnSet={usedColumnSet}
                emptyColumnSet={emptyColumnSet}
                unusedColumns={unusedColumns}
                fileMissing={fileMissing}
                onPickFile={() => fileRef.current?.click()}
                presets={presets}
                onApplyPreset={handleApplyPreset}
                onSavePreset={handleSavePreset}
                onDeletePreset={handleDeletePreset}
                presetMismatch={presetMismatch}
                onDismissMismatch={() => setPresetMismatch(null)}
                channels={channels}
                selectedChannelId={selectedChannelId}
                onChangeChannel={setSelectedChannelId}
                orderDateFixed={orderDateFixed}
                onOrderDateFixedChange={setOrderDateFixed}
                paymentIsOrderTotal={paymentIsOrderTotal}
                onPaymentIsOrderTotalChange={setPaymentIsOrderTotal}
              />
            )}
          </div>

          {preview && (
            <footer className="flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-2 border-t bg-background px-4 py-3 sm:px-6">
              {checkRequired && currentCheck?.numbers?.length !== 0 && (
                <div
                  className="flex w-full flex-wrap items-center justify-between gap-2 text-sm"
                  aria-live="polite"
                >
                  {!currentCheck ? (
                    '중복 주문 확인 중…'
                  ) : currentCheck.numbers === null ? (
                    <>
                      중복 확인 실패
                      <Button size="sm" variant="outline" onClick={() => setChecked(null)}>
                        다시 확인
                      </Button>
                    </>
                  ) : (
                    <>
                      <span className="font-medium">
                        이미 등록된 주문번호 {currentCheck.numbers.length}건
                      </span>
                      <div className="flex gap-2" role="group" aria-label="중복 주문 처리">
                        {[false, true].map((allow) => (
                          <Button
                            key={String(allow)}
                            variant={currentCheck.allow === allow ? 'secondary' : 'outline'}
                            size="sm"
                            className="gap-1 px-2 has-[>svg]:px-2"
                            aria-pressed={currentCheck.allow === allow}
                            disabled={importing}
                            onClick={() => setChecked({ ...currentCheck, allow })}
                          >
                            {currentCheck.allow === allow && (
                              <Check className="size-3.5" aria-hidden />
                            )}
                            {allow ? '그래도 등록' : '건너뛰기'}
                          </Button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )}
              {retry && retry.created > 0 && (
                <span className="text-xs font-medium">
                  {retry.created}건은 이미 등록됨
                  {!retry.rows.length || !retry.fileId ? ' · 재시도 범위를 확인할 수 없습니다' : ''}
                </span>
              )}
              {!reviewing && (
                <span className="text-xs text-muted-foreground">
                  {mobile && (
                    <span className="mr-3 font-medium text-foreground">
                      필수 {requiredCount} / {REQUIRED_FIELDS.length}
                    </span>
                  )}
                  <span>
                    매핑 완료 {mappedFieldCount} / {FIELDS.length}
                  </span>
                </span>
              )}
              <div className="flex min-w-0 basis-full flex-wrap items-center justify-end gap-2 sm:basis-auto sm:gap-3">
                {missingRequired && (
                  <span className="w-full text-xs text-destructive sm:w-auto">
                    받는분·전화·주소를 매핑해 주세요
                  </span>
                )}
                {!selectedChannelId && (
                  <span className="w-full text-xs text-destructive sm:w-auto">
                    판매채널을 지정해 주세요
                  </span>
                )}
                {fileMissing && (
                  <span className="w-full text-xs text-destructive sm:w-auto">
                    파일을 다시 선택해 주세요
                  </span>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={importing}
                  onClick={() => (reviewing ? setSampleIndex(null) : onOpenChange(false))}
                >
                  {reviewing ? '매핑으로 돌아가기' : '취소'}
                </Button>
                <Button
                  onClick={() => (mobile && !reviewing ? reviewSample() : void handleImport())}
                  disabled={
                    importing ||
                    (checkRequired && currentCheck?.numbers == null) ||
                    (reviewing && !preview.sampleRows.length) ||
                    missingRequired ||
                    fileMissing ||
                    !selectedChannelId ||
                    !!(retry && (!retry.rows.length || !retry.fileId))
                  }
                >
                  {mobile && !reviewing
                    ? '샘플 검토'
                    : importing
                      ? '가져오는 중...'
                      : retry
                        ? `실패한 ${retry.rows.length}행 다시 가져오기`
                        : `${preview.totalRows}건 가져오기`}
                </Button>
              </div>
            </footer>
          )}

          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) handleFileUpload(f)
              e.target.value = ''
            }}
          />
        </DialogContent>
      </Dialog>

      <ImportErrorDialog
        state={errorDialog}
        onClose={() => {
          setSampleIndex(null)
          setErrorDialog((prev) => ({ ...prev, open: false }))
        }}
        onReset={() => {
          if (errorDialog.created > 0)
            toast.info(
              `${errorDialog.created}건은 이미 등록됨 — 같은 주문은 기본적으로 건너뜁니다.`
            )
          setErrorDialog((prev) => ({ ...prev, open: false }))
          clearAll()
        }}
      />

      <Dialog
        open={passwordPrompt !== null}
        onOpenChange={(v) => {
          if (!v) cancelPassword()
        }}
      >
        <DialogContent
          className={cn('flex max-h-[90dvh] min-w-0 flex-col sm:max-w-md', mobileControlsClass)}
        >
          <DialogHeader className="min-h-0 overflow-y-auto pr-4">
            <DialogTitle>비밀번호로 보호된 파일</DialogTitle>
            <DialogDescription>
              선택한 파일이 비밀번호로 보호되어 있습니다. 파일 열기 비밀번호를 입력해 주세요.
              <br />
              <span className="text-xs text-muted-foreground">
                비밀번호는 업로드 처리에만 사용되며 저장되지 않습니다.
              </span>
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (!passwordPrompt || !passwordInput) return
              const target = passwordPrompt.file
              setPasswordPrompt(null)
              if (passwordPrompt.forImport) void handleImport(passwordInput)
              else void handleFileUpload(target, passwordInput)
              setPasswordInput('')
            }}
            className="min-h-0 space-y-3 overflow-y-auto"
          >
            <div className="space-y-1.5">
              <Label htmlFor="xlsx-password">비밀번호</Label>
              <PasswordInput
                className="max-sm:pr-12 max-sm:[&+button]:w-11 max-sm:[&+button]:after:inset-0"
                id="xlsx-password"
                value={passwordInput}
                onChange={(e) => setPasswordInput(e.target.value)}
                autoFocus
                autoComplete="off"
              />
              {passwordPrompt?.error && (
                <p className="text-xs text-destructive">{passwordPrompt.error}</p>
              )}
            </div>
            <DialogFooter className="shrink-0">
              <Button type="button" variant="outline" onClick={cancelPassword}>
                취소
              </Button>
              <Button type="submit" disabled={!passwordInput}>
                확인
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}

// ---------- 업로드 단계 ----------

function UploadView({
  onFile,
  fileRef,
}: {
  onFile: (file: File) => void
  fileRef: React.RefObject<HTMLInputElement | null>
}) {
  return (
    <div className="flex min-h-full items-center justify-center p-4 sm:p-8">
      <div
        className="w-full max-w-2xl rounded-lg border-2 border-dashed p-6 text-center transition-colors hover:border-primary/50 sm:p-12"
        onDragOver={(e) => {
          e.preventDefault()
          e.stopPropagation()
        }}
        onDrop={(e) => {
          e.preventDefault()
          e.stopPropagation()
          const f = e.dataTransfer.files?.[0]
          if (f) onFile(f)
        }}
      >
        <Upload className="mx-auto h-12 w-12 text-muted-foreground/50" />
        <p className="mt-4 text-sm text-muted-foreground">파일을 드래그하여 놓거나</p>
        <Button variant="outline" className="mt-3" onClick={() => fileRef.current?.click()}>
          파일 선택
        </Button>
        <p className="mt-3 text-xs text-muted-foreground">Excel(.xlsx, .xls) 또는 CSV 파일</p>
      </div>
    </div>
  )
}

// ---------- 매핑 단계 ----------

function UploadSample({
  preview,
  mapping,
  orderDateFixed,
  paymentIsOrderTotal,
  index,
  onMove,
}: Pick<MappingViewProps, 'preview' | 'mapping' | 'orderDateFixed' | 'paymentIsOrderTotal'> & {
  index: number
  onMove: (index: number) => void
}) {
  const row = preview.sampleRows[index]
  if (!row) return <p className="p-4 text-sm text-muted-foreground">검토할 샘플이 없습니다</p>
  // 서버 파싱 전의 원본 값이다. 여러 열은 매핑 순서대로 구분하고 합산하지 않는다.
  const read = (field: string) => (mapping[field] ?? []).map((i) => row[i] || '—').join(' / ')
  const details: [string, string][] = FIELDS.filter(
    (f) =>
      !['recipientName', 'phone', 'address', 'productName', 'productQuantity'].includes(f.value)
  ).map(({ value, label }) => [
    value === 'paymentAmount' && paymentIsOrderTotal ? '결제금액 (주문 총액)' : label,
    value === 'orderDate' && orderDateFixed ? orderDateFixed : read(value),
  ])
  const used = new Set(Object.values(mapping).flat())
  preview.headers.forEach((header, i) => {
    const state = preview.emptyColumns.includes(i) ? ' (빈 열)' : used.has(i) ? '' : ' (미사용)'
    details.push(['원본 ' + (i + 1) + ' · ' + (header || '컬럼' + (i + 1)) + state, row[i] ?? ''])
  })
  return (
    <section className="space-y-3 p-4">
      <div className="flex items-center justify-between gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={index === 0}
          onClick={() => onMove(index - 1)}
        >
          이전 주문
        </Button>
        <span aria-live="polite" className="text-sm font-medium tabular-nums">
          샘플 {index + 1} / {preview.sampleRows.length}
        </span>
        <Button
          variant="outline"
          size="sm"
          disabled={index + 1 >= preview.sampleRows.length}
          onClick={() => onMove(index + 1)}
        >
          다음 주문
        </Button>
      </div>
      <PreviewOrderCard
        key={index}
        index={index}
        recipient={read('recipientName')}
        phone={read('phone')}
        address={read('address')}
        product={read('productName')}
        quantity={read('productQuantity')}
        details={details}
      />
      <p className="text-xs text-muted-foreground">
        연결한 열의 원본 값입니다. 가져올 때 주문을 묶고 금액을 처리합니다.
      </p>
    </section>
  )
}

type MappingViewProps = {
  mobile: boolean
  showOptional: boolean
  onToggleOptional: () => void
  dateRow: React.RefObject<HTMLDivElement | null>
  missingDate: boolean
  preview: Preview
  mapping: Record<string, number[]>
  addColumn: (field: string, idx: number) => void
  removeColumn: (field: string, idx: number) => void
  hoveredColumnIdx: number | null
  setHoveredColumnIdx: (v: number | null) => void
  usedColumnSet: Set<number>
  emptyColumnSet: Set<number>
  unusedColumns: { header: string; idx: number }[]
  fileMissing: boolean
  onPickFile: () => void
  presets: Preset[]
  onApplyPreset: (preset: Preset) => void
  onSavePreset: (name: string, channelId: string | null) => Promise<void>
  onDeletePreset: (preset: Preset) => Promise<void>
  presetMismatch: {
    presetName: string
    matched: number
    total: number
    missingHeaders: string[]
  } | null
  onDismissMismatch: () => void
  channels: Channel[]
  selectedChannelId: string | null
  onChangeChannel: (channelId: string | null) => void
  orderDateFixed: string | null
  onOrderDateFixedChange: (v: string | null) => void
  paymentIsOrderTotal: boolean
  onPaymentIsOrderTotalChange: (v: boolean) => void
}

function MappingView(p: MappingViewProps) {
  const {
    preview,
    mapping,
    addColumn,
    removeColumn,
    hoveredColumnIdx,
    setHoveredColumnIdx,
    usedColumnSet,
    emptyColumnSet,
    unusedColumns,
    fileMissing,
    onPickFile,
    presets,
    onApplyPreset,
    onSavePreset,
    onDeletePreset,
    presetMismatch,
    onDismissMismatch,
    channels,
    selectedChannelId,
    onChangeChannel,
    orderDateFixed,
    onOrderDateFixedChange,
    paymentIsOrderTotal,
    onPaymentIsOrderTotalChange,
  } = p

  const [saveDialogOpen, setSaveDialogOpen] = useState(false)
  const [presetName, setPresetName] = useState('')
  const [dialogChannelId, setDialogChannelId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [manageOpen, setManageOpen] = useState(false)

  async function handleSave() {
    if (!presetName.trim()) return
    setSaving(true)
    try {
      await onSavePreset(presetName.trim(), dialogChannelId)
      setSaveDialogOpen(false)
      setPresetName('')
    } finally {
      setSaving(false)
    }
  }

  const NO_CHANNEL = '__none__'
  const selectedChannelName = channels.find((c) => c.id === selectedChannelId)?.name ?? null

  return (
    <div className="mx-auto max-w-[1600px] min-w-0 space-y-6 px-4 py-5 sm:px-6">
      {fileMissing && (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-3 text-xs sm:px-4 sm:text-sm">
          <div className="flex min-w-0 basis-full items-start gap-2 sm:flex-1 sm:basis-auto">
            <Info className="h-4 w-4 shrink-0 text-destructive" />
            <span>
              매핑 상태는 복원되었습니다. 가져오기를 완료하려면 원본 파일을 다시 선택해 주세요.
            </span>
          </div>
          <Button variant="outline" size="sm" onClick={onPickFile}>
            파일 다시 선택
          </Button>
        </div>
      )}

      {presetMismatch && (
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-3 text-xs text-amber-700 sm:px-4 sm:text-sm dark:border-amber-800 dark:bg-amber-950 dark:text-amber-400">
          <div className="flex min-w-0 basis-full items-start gap-2 sm:flex-1 sm:basis-auto">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="min-w-0 break-words">
              <p>
                프리셋 &quot;{presetMismatch.presetName}&quot;이 부분 적용되었습니다 (
                {presetMismatch.matched}/{presetMismatch.total}개 컬럼 일치).
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                파일에 없는 컬럼: {presetMismatch.missingHeaders.join(', ')}
              </p>
            </div>
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto shrink-0"
            aria-label="프리셋 불일치 경고 닫기"
            onClick={onDismissMismatch}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
      )}

      {/* 프리셋 + 채널 영역 */}
      <section className="flex flex-wrap items-center gap-2">
        {presets.length > 0 && (
          <Select
            value=""
            onValueChange={(v) => {
              const preset = presets.find((pr) => pr.id === v)
              if (preset) onApplyPreset(preset)
            }}
          >
            <SelectTrigger className="h-8 w-auto max-w-full min-w-0 text-xs sm:min-w-[12rem]">
              <SelectValue placeholder="저장된 프리셋 적용..." />
            </SelectTrigger>
            <SelectContent className={mobileSelectClass}>
              {presets.map((pr) => (
                <SelectItem key={pr.id} value={pr.id}>
                  <span>{pr.name}</span>
                  {pr.channel?.name ? (
                    <span className="ml-2 text-xs text-muted-foreground">· {pr.channel.name}</span>
                  ) : null}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}

        {/* 프리셋 관리 Popover — 삭제 */}
        {presets.length > 0 && (
          <Popover open={manageOpen} onOpenChange={setManageOpen}>
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                aria-label="프리셋 관리"
                className="h-8 px-2 text-xs text-muted-foreground"
              >
                <Settings2 className="h-3.5 w-3.5" />
              </Button>
            </PopoverTrigger>
            <PopoverContent
              className={cn(
                'max-h-[min(60dvh,var(--radix-popover-content-available-height))] w-64 max-w-[calc(100vw-2rem)] overflow-y-auto p-2',
                mobileControlsClass
              )}
              align="start"
            >
              <p className="mb-2 px-1 text-xs font-medium text-muted-foreground">프리셋 관리</p>
              <div className="space-y-0.5">
                {presets.map((pr) => (
                  <div
                    key={pr.id}
                    className="flex items-center justify-between rounded px-2 py-1.5 hover:bg-muted/50"
                  >
                    <div className="min-w-0 flex-1">
                      <span className="block truncate text-xs" title={pr.name}>
                        {pr.name}
                      </span>
                      {pr.channel?.name && (
                        <span
                          className="block truncate text-[10px] text-muted-foreground"
                          title={pr.channel.name}
                        >
                          {pr.channel.name}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      aria-label={`${pr.name} 삭제`}
                      className="ml-2 shrink-0 rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      onClick={async () => {
                        const wasLast = presets.length === 1
                        await onDeletePreset(pr)
                        if (wasLast) setManageOpen(false)
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </PopoverContent>
          </Popover>
        )}

        <Button
          variant="outline"
          size="sm"
          className="h-8 text-xs"
          onClick={() => {
            setPresetName('')
            setDialogChannelId(selectedChannelId)
            setSaveDialogOpen(true)
          }}
        >
          <BookmarkPlus className="mr-1 h-3.5 w-3.5" />
          현재 매핑 저장
        </Button>

        {/* 판매채널 — 필수(*) 표기 */}
        <div className="flex min-w-0 basis-full flex-wrap items-center gap-1.5 sm:ml-1 sm:basis-auto">
          <Label className="shrink-0 text-xs whitespace-nowrap text-muted-foreground">
            판매채널 <span className="text-destructive">*</span>
          </Label>
          <Select
            value={selectedChannelId ?? NO_CHANNEL}
            onValueChange={(v) => onChangeChannel(v === NO_CHANNEL ? null : v)}
          >
            <SelectTrigger className="h-8 w-0 min-w-0 flex-1 basis-[11rem] text-xs sm:w-auto sm:min-w-[11rem] sm:flex-none sm:basis-auto">
              <SelectValue placeholder="지정 안 함" />
            </SelectTrigger>
            <SelectContent className={mobileSelectClass}>
              <SelectItem value={NO_CHANNEL}>지정 안 함</SelectItem>
              {channels.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {selectedChannelName && (
            <Badge variant="secondary" className="max-w-full text-[10px]">
              가져오기 후 자동 입력
            </Badge>
          )}
        </div>
      </section>

      {/* 프리셋 저장 Dialog */}
      <Dialog open={saveDialogOpen} onOpenChange={setSaveDialogOpen}>
        <DialogContent
          className={cn('flex max-h-[90dvh] min-w-0 flex-col sm:max-w-sm', mobileControlsClass)}
        >
          <DialogHeader className="shrink-0 pr-4">
            <DialogTitle>컬럼 매핑 프리셋 저장</DialogTitle>
            <DialogDescription>
              현재 매핑을 이름을 지정하여 저장합니다. 같은 이름이 있으면 덮어씁니다.
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-0 space-y-3 overflow-y-auto">
            <div className="space-y-2">
              <Label htmlFor="preset-name">프리셋 이름</Label>
              <Input
                id="preset-name"
                placeholder="예: 쿠팡 주문서"
                value={presetName}
                onChange={(e) => setPresetName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && presetName.trim()) handleSave()
                }}
                maxLength={100}
                autoFocus
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="preset-channel">판매채널 (선택)</Label>
              <Select
                value={dialogChannelId ?? NO_CHANNEL}
                onValueChange={(v) => setDialogChannelId(v === NO_CHANNEL ? null : v)}
              >
                <SelectTrigger id="preset-channel" className="w-full min-w-0">
                  <SelectValue placeholder="판매채널 선택" />
                </SelectTrigger>
                <SelectContent className={mobileSelectClass}>
                  <SelectItem value={NO_CHANNEL}>지정 안 함</SelectItem>
                  {channels.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                이 프리셋을 적용하면 가져온 주문의 판매채널로 자동 지정됩니다.
              </p>
            </div>
          </div>
          <DialogFooter className="shrink-0">
            <Button variant="outline" onClick={() => setSaveDialogOpen(false)}>
              취소
            </Button>
            <Button onClick={handleSave} disabled={!presetName.trim() || saving}>
              <Save className="mr-1 h-4 w-4" />
              {saving ? '저장 중...' : '저장'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 컬럼 매핑 */}
      <section className="min-w-0 space-y-3">
        <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
          <div className="flex items-baseline gap-2">
            <Label className="text-sm">컬럼 매핑</Label>
            <span className="text-xs text-muted-foreground">
              매핑 완료 {FIELDS.filter((f) => (mapping[f.value]?.length ?? 0) > 0).length} /{' '}
              {FIELDS.length}
            </span>
          </div>
          <span className="text-xs text-muted-foreground">
            필수 항목(<span className="text-destructive">*</span>): 받는분, 전화, 주소
          </span>
        </div>
        <div className="grid grid-cols-1 gap-px overflow-hidden rounded-md border bg-border md:grid-cols-2">
          {FIELDS.map((field) => {
            if (p.mobile && !field.required && !p.showOptional) return null
            // 주문일자는 고정 날짜 모드 UI를 별도 렌더링
            if (field.value === 'orderDate') {
              return (
                <div key={field.value} ref={p.dateRow} className="bg-background">
                  {p.mobile && p.missingDate && (
                    <p role="alert" className="px-3 pt-2 text-xs text-destructive">
                      주문일자 열을 연결하거나 고정 날짜를 지정해 주세요
                    </p>
                  )}
                  <OrderDateRow
                    preview={preview}
                    columns={mapping['orderDate'] ?? []}
                    usedColumnSet={usedColumnSet}
                    emptyColumnSet={emptyColumnSet}
                    hoveredColumnIdx={hoveredColumnIdx}
                    setHoveredColumnIdx={setHoveredColumnIdx}
                    onAdd={(idx) => addColumn('orderDate', idx)}
                    onRemove={(idx) => removeColumn('orderDate', idx)}
                    orderDateFixed={orderDateFixed}
                    onOrderDateFixedChange={onOrderDateFixedChange}
                  />
                </div>
              )
            }
            return (
              <div key={field.value} className="bg-background">
                <FieldRow
                  field={field}
                  preview={preview}
                  columns={mapping[field.value] ?? []}
                  usedColumnSet={usedColumnSet}
                  emptyColumnSet={emptyColumnSet}
                  hoveredColumnIdx={hoveredColumnIdx}
                  setHoveredColumnIdx={setHoveredColumnIdx}
                  onAdd={(idx) => addColumn(field.value, idx)}
                  onRemove={(idx) => removeColumn(field.value, idx)}
                  paymentIsOrderTotal={
                    field.value === 'paymentAmount' ? paymentIsOrderTotal : undefined
                  }
                  onPaymentIsOrderTotalChange={
                    field.value === 'paymentAmount' ? onPaymentIsOrderTotalChange : undefined
                  }
                />
                {p.mobile && field.value === 'address' && (
                  <Button
                    className="w-full rounded-none border-t"
                    variant="ghost"
                    aria-expanded={p.showOptional}
                    onClick={p.onToggleOptional}
                  >
                    선택 항목 {FIELDS.length - REQUIRED_FIELDS.length}개{' '}
                    {p.showOptional ? '접기' : '펼치기'}
                  </Button>
                )}
              </div>
            )
          })}
        </div>
      </section>

      {/* 샘플 데이터 */}
      {!p.mobile && (
        <section className="min-w-0 space-y-3">
          <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
            <Label className="text-sm">샘플 데이터</Label>
            <span className="text-xs text-muted-foreground">
              총 {preview.totalRows}건 · {preview.sampleRows.length}개 행 미리보기
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 px-3 py-2 text-xs">
            <Info className="h-3.5 w-3.5 text-muted-foreground" />
            <span className="text-muted-foreground">
              사용하지 않은 컬럼 ({unusedColumns.length})
            </span>
            {unusedColumns.length === 0 ? (
              <span className="text-[11px] text-muted-foreground">— 모든 컬럼을 매핑했습니다</span>
            ) : (
              unusedColumns.map(({ header, idx }) => (
                <Badge
                  key={idx}
                  variant="outline"
                  className={cn(
                    'max-w-full text-[11px] font-normal break-all whitespace-normal text-muted-foreground transition-colors',
                    hoveredColumnIdx === idx && 'bg-primary/10 text-foreground'
                  )}
                  onMouseEnter={() => setHoveredColumnIdx(idx)}
                  onMouseLeave={() => setHoveredColumnIdx(null)}
                >
                  {header}
                </Badge>
              ))
            )}
          </div>

          <div className="max-w-full min-w-0 rounded-md border">
            <Table className="w-max min-w-full">
              <TableHeader className="sticky top-0 z-10 bg-background shadow-sm">
                <TableRow>
                  {preview.headers.map((h, i) => {
                    const dimmed = !usedColumnSet.has(i)
                    const empty = emptyColumnSet.has(i)
                    return (
                      <TableHead
                        key={i}
                        className={cn(
                          'text-xs whitespace-nowrap transition-colors',
                          i === 0 && 'sticky left-0 z-20 bg-background',
                          dimmed && 'text-muted-foreground',
                          empty && 'text-muted-foreground italic',
                          hoveredColumnIdx === i &&
                            (i === 0
                              ? 'bg-accent text-foreground'
                              : 'bg-primary/15 text-foreground')
                        )}
                        onMouseEnter={() => setHoveredColumnIdx(i)}
                        onMouseLeave={() => setHoveredColumnIdx(null)}
                      >
                        <span
                          title={h}
                          className={cn(
                            i === 0 && 'max-sm:block max-sm:max-w-24 max-sm:truncate',
                            hoveredColumnIdx !== i &&
                              (empty ? 'opacity-40' : dimmed && 'opacity-60')
                          )}
                        >
                          {h || `컬럼${i + 1}`}
                        </span>
                      </TableHead>
                    )
                  })}
                </TableRow>
              </TableHeader>
              <TableBody>
                {preview.sampleRows.map((row, ri) => (
                  <TableRow key={ri}>
                    {row.map((cell, ci) => {
                      const dimmed = !usedColumnSet.has(ci)
                      const empty = emptyColumnSet.has(ci)
                      return (
                        <TableCell
                          key={ci}
                          title={cell}
                          className={cn(
                            'text-xs transition-colors',
                            ci === 0 && 'sticky left-0 z-10 bg-background',
                            dimmed && 'text-muted-foreground',
                            empty && 'text-muted-foreground italic',
                            hoveredColumnIdx === ci &&
                              (ci === 0
                                ? 'bg-accent text-foreground'
                                : 'bg-primary/10 text-foreground')
                          )}
                          onMouseEnter={() => setHoveredColumnIdx(ci)}
                          onMouseLeave={() => setHoveredColumnIdx(null)}
                        >
                          <div
                            className={cn(
                              'max-w-[240px] truncate',
                              ci === 0 && 'max-sm:max-w-24',
                              hoveredColumnIdx !== ci &&
                                (empty ? 'opacity-40' : dimmed && 'opacity-60')
                            )}
                          >
                            {cell}
                          </div>
                        </TableCell>
                      )
                    })}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </section>
      )}
    </div>
  )
}

// ---------- 주문일자 행 (고정 날짜 모드 포함) ----------

type OrderDateRowProps = {
  preview: Preview
  columns: number[]
  usedColumnSet: Set<number>
  emptyColumnSet: Set<number>
  hoveredColumnIdx: number | null
  setHoveredColumnIdx: (v: number | null) => void
  onAdd: (idx: number) => void
  onRemove: (idx: number) => void
  orderDateFixed: string | null
  onOrderDateFixedChange: (v: string | null) => void
}

function OrderDateRow({
  preview,
  columns,
  usedColumnSet,
  emptyColumnSet,
  hoveredColumnIdx,
  setHoveredColumnIdx,
  onAdd,
  onRemove,
  orderDateFixed,
  onOrderDateFixedChange,
}: OrderDateRowProps) {
  const isFixed = orderDateFixed !== null

  function handleModeChange(mode: 'column' | 'fixed') {
    if (mode === 'fixed') {
      onOrderDateFixedChange(yesterdayLocal())
    } else {
      onOrderDateFixedChange(null)
    }
  }

  return (
    <div className="flex min-w-0 items-start gap-3 px-3 py-2">
      <div className="w-20 shrink-0 pt-1.5 text-sm sm:w-28">
        <span>주문일자</span>
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        {/* 모드 토글 */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => handleModeChange('column')}
            className={cn(
              'rounded px-2 py-0.5 text-xs transition-colors',
              !isFixed
                ? 'bg-primary/10 font-medium text-primary'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            파일 컬럼
          </button>
          <span className="text-xs text-muted-foreground">/</span>
          <button
            type="button"
            onClick={() => handleModeChange('fixed')}
            className={cn(
              'rounded px-2 py-0.5 text-xs transition-colors',
              isFixed
                ? 'bg-primary/10 font-medium text-primary'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            고정 날짜
          </button>
        </div>

        {/* 모드별 입력 */}
        {isFixed ? (
          <Input
            type="date"
            value={orderDateFixed ?? ''}
            onChange={(e) => onOrderDateFixedChange(e.target.value || null)}
            className="h-7 w-40 max-w-full min-w-0 text-xs"
          />
        ) : (
          <div className="flex flex-wrap items-center gap-1.5">
            {columns.map((colIdx) => (
              <Badge
                key={colIdx}
                variant="secondary"
                className={cn(
                  'max-w-full min-w-0 gap-1 py-0.5 pr-1 pl-2 text-xs font-normal whitespace-normal transition-colors',
                  hoveredColumnIdx === colIdx && 'bg-primary/20 ring-1 ring-primary/40'
                )}
                onMouseEnter={() => setHoveredColumnIdx(colIdx)}
                onMouseLeave={() => setHoveredColumnIdx(null)}
              >
                <span className="min-w-0 break-all">
                  {preview.headers[colIdx] || `컬럼 ${colIdx + 1}`}
                </span>
                <button
                  type="button"
                  onClick={() => onRemove(colIdx)}
                  className="flex shrink-0 items-center justify-center rounded-full p-0.5 hover:bg-muted-foreground/20"
                  aria-label={`${preview.headers[colIdx]} 매핑 제거`}
                >
                  <X className="h-3 w-3" />
                </button>
              </Badge>
            ))}
            <Select
              value=""
              onValueChange={(v) => {
                if (v) onAdd(Number(v))
              }}
            >
              <SelectTrigger className="h-7 w-auto max-w-full min-w-0 border-dashed text-xs sm:min-w-[9rem]">
                <SelectValue
                  placeholder={columns.length === 0 ? '+ 파일 컬럼 선택' : '+ 컬럼 추가'}
                />
              </SelectTrigger>
              <SelectContent className={mobileSelectClass}>
                {preview.headers
                  .map((header, idx) => ({ header, idx }))
                  .filter(({ idx }) => !emptyColumnSet.has(idx))
                  .map(({ header, idx }) => {
                    const inThisField = columns.includes(idx)
                    const inOtherField = !inThisField && usedColumnSet.has(idx)
                    return (
                      <SelectItem
                        key={idx}
                        value={String(idx)}
                        disabled={inThisField || inOtherField}
                      >
                        <span className="flex items-center">
                          {header || `컬럼 ${idx + 1}`}
                          {inOtherField && (
                            <span className="ml-2 text-[10px] text-muted-foreground">
                              (이미 사용됨)
                            </span>
                          )}
                          {inThisField && (
                            <span className="ml-2 text-[10px] text-muted-foreground">(매핑됨)</span>
                          )}
                        </span>
                      </SelectItem>
                    )
                  })}
              </SelectContent>
            </Select>
          </div>
        )}
      </div>
    </div>
  )
}

// ---------- 필드 행 ----------

type FieldRowProps = {
  field: FieldDef
  preview: Preview
  columns: number[]
  usedColumnSet: Set<number>
  emptyColumnSet: Set<number>
  hoveredColumnIdx: number | null
  setHoveredColumnIdx: (v: number | null) => void
  onAdd: (idx: number) => void
  onRemove: (idx: number) => void
  /** paymentAmount 필드 전용 — "주문 총액(행 합산 안 함)" 토글 상태/변경 */
  paymentIsOrderTotal?: boolean
  onPaymentIsOrderTotalChange?: (v: boolean) => void
}

function FieldRow({
  field,
  preview,
  columns,
  usedColumnSet,
  emptyColumnSet,
  hoveredColumnIdx,
  setHoveredColumnIdx,
  onAdd,
  onRemove,
  paymentIsOrderTotal,
  onPaymentIsOrderTotalChange,
}: FieldRowProps) {
  const isMissingRequired = field.required && columns.length === 0
  return (
    <div className="flex min-w-0 items-start gap-3 px-3 py-2">
      <div className="w-20 shrink-0 pt-1.5 text-sm sm:w-28">
        <span className={cn(isMissingRequired && 'font-medium text-destructive')}>
          {field.label}
        </span>
        {field.required && <span className="ml-0.5 text-destructive">*</span>}
      </div>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        {columns.map((colIdx) => (
          <Badge
            key={colIdx}
            variant="secondary"
            className={cn(
              'max-w-full min-w-0 gap-1 py-0.5 pr-1 pl-2 text-xs font-normal whitespace-normal transition-colors',
              hoveredColumnIdx === colIdx && 'bg-primary/20 ring-1 ring-primary/40'
            )}
            onMouseEnter={() => setHoveredColumnIdx(colIdx)}
            onMouseLeave={() => setHoveredColumnIdx(null)}
          >
            <span className="min-w-0 break-all">
              {preview.headers[colIdx] || `컬럼 ${colIdx + 1}`}
            </span>
            <button
              type="button"
              onClick={() => onRemove(colIdx)}
              className="flex shrink-0 items-center justify-center rounded-full p-0.5 hover:bg-muted-foreground/20"
              aria-label={`${preview.headers[colIdx]} 매핑 제거`}
            >
              <X className="h-3 w-3" />
            </button>
          </Badge>
        ))}
        <Select
          value=""
          onValueChange={(v) => {
            if (v) onAdd(Number(v))
          }}
        >
          <SelectTrigger
            className={cn(
              'h-7 w-auto max-w-full min-w-0 border-dashed text-xs sm:min-w-[9rem]',
              isMissingRequired && 'border-destructive/50'
            )}
          >
            <SelectValue placeholder={columns.length === 0 ? '+ 파일 컬럼 선택' : '+ 컬럼 추가'} />
          </SelectTrigger>
          <SelectContent className={mobileSelectClass}>
            {preview.headers
              .map((header, idx) => ({ header, idx }))
              .filter(({ idx }) => !emptyColumnSet.has(idx))
              .map(({ header, idx }) => {
                const inThisField = columns.includes(idx)
                const inOtherField = !inThisField && usedColumnSet.has(idx)
                return (
                  <SelectItem key={idx} value={String(idx)} disabled={inThisField || inOtherField}>
                    <span className="flex items-center">
                      {header || `컬럼 ${idx + 1}`}
                      {inOtherField && (
                        <span className="ml-2 text-[10px] text-muted-foreground">
                          (이미 사용됨)
                        </span>
                      )}
                      {inThisField && (
                        <span className="ml-2 text-[10px] text-muted-foreground">(매핑됨)</span>
                      )}
                    </span>
                  </SelectItem>
                )
              })}
          </SelectContent>
        </Select>
        {columns.length > 1 && (
          <span className="ml-1 text-[11px] text-muted-foreground">
            {field.value === 'paymentAmount' ? '숫자 합계로 계산' : '공백으로 결합'}
          </span>
        )}
        {field.value === 'paymentAmount' && onPaymentIsOrderTotalChange && columns.length > 0 && (
          <label className="mt-1 flex w-full cursor-pointer items-start gap-2 text-[11px] text-muted-foreground max-sm:min-h-11">
            <Checkbox
              checked={!!paymentIsOrderTotal}
              onCheckedChange={(v) => onPaymentIsOrderTotalChange(v === true)}
              className="mt-0.5"
            />
            <span>
              주문 총 결제금액 (행마다 같은 금액이 반복되면 켜세요 — 동일 주문의 행끼리 합산하지
              않습니다)
            </span>
          </label>
        )}
      </div>
    </div>
  )
}

// ---------- 오류 Dialog ----------

type ErrorDialogProps = {
  state: { open: boolean } & ImportResult
  onClose: () => void
  onReset: () => void
}

function ImportErrorDialog({ state, onClose, onReset }: ErrorDialogProps) {
  const { open, created, errorCount, errors } = state
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent
        className={cn('flex max-h-[90dvh] min-w-0 flex-col sm:max-w-2xl', mobileControlsClass)}
      >
        <DialogHeader className="shrink-0 pr-4">
          <DialogTitle>{created === 0 ? '가져오기 실패' : '가져오기 결과'}</DialogTitle>
          <DialogDescription>
            {created === 0
              ? `${errorCount}건 오류로 가져오기에 실패했습니다. 오류 내역을 확인하고 매핑을 수정하거나 다른 파일을 업로드해 주세요.`
              : `${created}건 등록, ${errorCount}건 오류가 발생했습니다.`}
            {!!state.skippedCount && ` 이미 등록된 ${state.skippedCount}건은 건너뛰었습니다.`}
          </DialogDescription>
        </DialogHeader>

        {errors.length > 0 && (
          <div className="flex min-h-0 min-w-0 flex-col gap-2">
            <div className="flex shrink-0 items-center justify-between">
              <p className="text-xs font-medium text-muted-foreground">오류 상세</p>
              <Button
                variant="outline"
                size="sm"
                className="h-7 text-xs"
                onClick={() => {
                  const tsv = errors
                    .map((e) => `행 ${e.row}\t${e.recipientName ?? ''}\t${e.message}`)
                    .join('\n')
                  navigator.clipboard
                    .writeText(`행\t받는분\t오류\n${tsv}`)
                    .then(() => toast.success('오류 목록이 클립보드에 복사되었습니다'))
                    .catch(() => toast.error('복사에 실패했습니다'))
                }}
              >
                <Copy className="mr-1 h-3 w-3" />
                복사
              </Button>
            </div>
            <div className="min-h-0 space-y-1 overflow-y-auto rounded-md border bg-muted/30 p-2 break-words">
              {errors.map((e, idx) => (
                <div key={idx} className="font-mono text-xs">
                  <span className="text-muted-foreground">행 {e.row}</span>
                  {e.recipientName && (
                    <span className="ml-2 text-muted-foreground">({e.recipientName})</span>
                  )}
                  <span className="ml-2 text-destructive">{e.message}</span>
                </div>
              ))}
              {errorCount > errors.length && (
                <div className="pt-1 text-xs text-muted-foreground">
                  ...외 {errorCount - errors.length}건 더
                </div>
              )}
            </div>
          </div>
        )}

        <DialogFooter className="shrink-0">
          <Button variant="outline" onClick={onReset}>
            새 파일 업로드
          </Button>
          <Button onClick={onClose}>매핑 수정</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
