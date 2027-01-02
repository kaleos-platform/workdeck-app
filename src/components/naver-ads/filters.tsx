'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, type FormEvent, type Ref } from 'react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet'
import { useBelowSm } from '@/hooks/use-below-sm'
import type { BrandOption } from '@/lib/naver-ads/overview-core'
import {
  editPeriod,
  overviewHref,
  samePeriod,
  searchTermsHref,
  type Period,
  type QuickPeriod,
  type SearchTermParams,
  type ViewParams,
} from '@/lib/naver-ads/view-params'

type Option = { id: string; name: string }
// 어제·빠른 기간은 서버가 계산해 내려 준다(브라우저 시계를 쓰지 않는다)
type Common = { quick: QuickPeriod[]; yesterday: string; brands: BrandOption[] }
type Props = Common &
  (
    | { screen: 'overview'; params: ViewParams }
    | {
        screen: 'search-terms'
        params: SearchTermParams
        campaigns: Option[]
        adgroups: (Option & { campaignId: string | null })[]
      }
  )

// Radix SelectItem 은 빈 값을 허용하지 않는다
const ALL = '__all__'

function FilterSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: string | null
  options: Option[]
  onChange: (value: string | null) => void
}) {
  // 접근 가능한 이름에 보이는 값이 들어가야 한다(label-content-name-mismatch)
  const selected = value && options.find((o) => o.id === value)
  const name = selected
    ? `${selected.name} ${label}`
    : value
      ? `목록에 없는 ${label}`
      : `전체 ${label}`

  return (
    <Select value={value ?? ALL} onValueChange={(v) => onChange(v === ALL ? null : v)}>
      <SelectTrigger
        aria-label={name}
        className="w-full data-[size=default]:h-11 sm:w-44 sm:data-[size=default]:h-9"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}>전체 {label}</SelectItem>
        {value && !options.some((o) => o.id === value) && (
          <SelectItem value={value}>목록에 없는 {label}</SelectItem>
        )}
        {options.map((o) => (
          <SelectItem key={o.id} value={o.id}>
            {o.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

// 날짜를 바꾸는 키. 이 키로 치는 동안에는 중간 값도 유효한 날짜라 blur·Enter 에서 확정한다
const TYPING_KEY = /^(\d|Backspace|Delete|ArrowUp|ArrowDown)$/

function DateInput({
  label,
  deferred,
  onCommit,
  ...props
}: {
  label: string
  // 모바일: iOS 선택기는 키 입력 없이 휠·탭마다 change 를 내므로 blur·Enter 에서만 확정
  deferred: boolean
  ref: Ref<HTMLInputElement>
  defaultValue: string
  min?: string
  max: string
  onCommit: (input: HTMLInputElement) => void
}) {
  const typing = useRef(false)
  const finish = (input: HTMLInputElement) => {
    if (!typing.current) return
    typing.current = false
    onCommit(input)
  }

  return (
    <Input
      {...props}
      type="date"
      aria-label={label}
      className="h-11 min-w-0 flex-1 sm:h-9 sm:w-40 sm:flex-none"
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(e.currentTarget)
        else if (!e.altKey && TYPING_KEY.test(e.key)) typing.current = true
      }}
      // 데스크톱에서 키 입력 없는 change 는 달력에서 고른 것
      onChange={(e) => {
        if (deferred) typing.current = true
        else if (!typing.current) onCommit(e.currentTarget)
      }}
      onBlur={(e) => finish(e.currentTarget)}
    />
  )
}

export function NaverAdsFilters(props: Props) {
  const router = useRouter()
  const belowSm = useBelowSm()

  // 필터가 바뀌면 page 는 1로 돌아간다
  const hrefFor = (patch: Partial<SearchTermParams>) =>
    props.screen === 'overview'
      ? overviewHref({ ...props.params, ...patch })
      : searchTermsHref({ ...props.params, ...patch, page: 1 })

  const { period } = props.params
  // 서버 응답 전의 두 번째 편집이 앞 변경을 잃지 않게, 마지막으로 확정한 기간을 둔다
  const pendingRef = useRef<Period | null>(null)
  const fromRef = useRef<HTMLInputElement>(null)
  const toRef = useRef<HTMLInputElement>(null)
  const showPeriod = ({ from, to }: Period, skip?: Element | null) => {
    if (fromRef.current && fromRef.current !== skip) fromRef.current.value = from
    if (toRef.current) {
      if (toRef.current !== skip) toRef.current.value = to
      toRef.current.min = from
    }
  }
  // 입력칸을 다시 만들지 않고 값만 맞춘다(열린 선택기·포커스 유지). 고르는 중인 칸은 덮지 않는다
  useEffect(() => {
    pendingRef.current = null
    showPeriod(period, document.activeElement)
  }, [period])
  const apply = (patch: Partial<SearchTermParams>) =>
    router.replace(hrefFor({ period: pendingRef.current ?? period, ...patch }))
  const applyPeriod = (next: Period) => {
    pendingRef.current = next
    apply({ period: next })
  }
  const commit = (edge: 'from' | 'to', input: HTMLInputElement) => {
    const base = pendingRef.current ?? period
    const next = editPeriod(base, edge, input.value, props.yesterday)
    if (next === null || samePeriod(base, next)) {
      input.value = base[edge]
      return
    }
    showPeriod(next)
    applyPeriod(next)
  }
  const matched = props.quick.find((q) => samePeriod(period, q.period))

  const showBrand = props.brands.length > 1
  let applied = showBrand && props.params.brand ? 1 : 0
  let termControls = null

  if (props.screen === 'search-terms') {
    const { params, campaigns, adgroups } = props
    applied += [params.campaign, params.adgroup, params.q].filter(Boolean).length
    const offered = adgroups.filter((a) =>
      params.campaign
        ? a.campaignId === params.campaign
        : campaigns.some((c) => c.id === a.campaignId)
    )
    const changeCampaign = (campaign: string | null) => {
      const keep =
        !campaign || adgroups.some((a) => a.id === params.adgroup && a.campaignId === campaign)
      apply({ campaign, adgroup: keep ? params.adgroup : null })
    }
    const search = (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault()
      apply({ q: String(new FormData(e.currentTarget).get('q') ?? '').trim() })
    }

    termControls = (
      <>
        <FilterSelect
          label="캠페인"
          value={params.campaign}
          options={campaigns}
          onChange={changeCampaign}
        />
        <FilterSelect
          label="광고그룹"
          value={params.adgroup}
          options={offered}
          onChange={(adgroup) => apply({ adgroup })}
        />
        <form onSubmit={search} className="flex gap-2">
          <Input
            key={params.q}
            type="search"
            name="q"
            aria-label="검색어"
            placeholder="검색어"
            defaultValue={params.q}
            maxLength={100}
            className="h-11 sm:h-9 sm:w-48"
          />
          <Button type="submit" variant="outline" className="h-11 sm:h-9">
            검색
          </Button>
        </form>
      </>
    )
  }

  const controls = (
    <>
      {showBrand && (
        <FilterSelect
          label="브랜드"
          value={props.params.brand}
          options={props.brands.map((b) => ({ id: b.key, name: b.label }))}
          onChange={(brand) => apply({ brand, campaign: null, adgroup: null })}
        />
      )}
      {termControls}
    </>
  )
  const hasControls = showBrand || termControls !== null

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div
        role="group"
        aria-label="기간"
        className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center"
      >
        {belowSm ? (
          <Select
            value={matched?.key ?? 'custom'}
            onValueChange={(key) => {
              const next = props.quick.find((q) => q.key === key)?.period
              if (next) applyPeriod(next)
            }}
          >
            <SelectTrigger
              aria-label={`${matched?.label ?? '직접 선택'} 기간`}
              className="w-full data-[size=default]:h-11"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {!matched && <SelectItem value="custom">직접 선택</SelectItem>}
              {props.quick.map((q) => (
                <SelectItem key={q.key} value={q.key} disabled={!q.period}>
                  {q.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <div className="flex flex-wrap gap-1">
            {props.quick.map(({ key, label, period }) => {
              if (!period) {
                return (
                  <span
                    key={key}
                    aria-disabled="true"
                    className="inline-flex h-11 items-center px-4 text-sm text-muted-foreground opacity-50 sm:h-9"
                  >
                    {label}
                  </span>
                )
              }
              const current = samePeriod(props.params.period, period)
              return (
                <Button
                  key={key}
                  asChild
                  variant={current ? 'default' : 'outline'}
                  className="h-11 sm:h-9"
                >
                  <Link href={hrefFor({ period })} aria-current={current ? 'true' : undefined}>
                    {label}
                  </Link>
                </Button>
              )
            })}
          </div>
        )}
        <div className="flex items-center gap-1">
          <DateInput
            ref={fromRef}
            deferred={belowSm}
            label="시작일"
            defaultValue={period.from}
            max={props.yesterday}
            onCommit={(input) => commit('from', input)}
          />
          <span aria-hidden="true" className="text-sm text-muted-foreground">
            ~
          </span>
          <DateInput
            ref={toRef}
            deferred={belowSm}
            label="종료일"
            defaultValue={period.to}
            min={period.from}
            max={props.yesterday}
            onCommit={(input) => commit('to', input)}
          />
        </div>
      </div>
      {hasControls &&
        (belowSm ? (
          <Sheet>
            <SheetTrigger asChild>
              <Button variant="outline" className="h-11">
                필터
                {applied > 0 && (
                  <Badge variant="secondary" className="tabular-nums">
                    {applied}
                  </Badge>
                )}
              </Button>
            </SheetTrigger>
            <SheetContent side="bottom">
              <SheetHeader>
                <SheetTitle>필터</SheetTitle>
                <SheetDescription>보고 싶은 조건을 고르세요.</SheetDescription>
              </SheetHeader>
              <div className="flex flex-col gap-2 px-4 pb-4">{controls}</div>
            </SheetContent>
          </Sheet>
        ) : (
          controls
        ))}
    </div>
  )
}
