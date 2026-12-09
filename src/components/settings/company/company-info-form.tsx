'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { LogoColorField } from './logo-color-field'

export type CompanyValues = {
  companyName: string
  intro: string | null
  homepageUrl: string | null
  blogUrl: string | null
  instagramUrl: string | null
  youtubeUrl: string | null
  logoUrl: string | null
  accentColor: string | null
  contactEmail: string | null
  contactPhone: string | null
  address: string | null
  businessNumber: string | null
}

type Form = { [K in keyof CompanyValues]: string }

const URL_FIELDS = [
  { name: 'homepageUrl', label: '홈페이지' },
  { name: 'blogUrl', label: '블로그' },
  { name: 'instagramUrl', label: '인스타그램' },
  { name: 'youtubeUrl', label: '유튜브' },
] as const

const toForm = (v: CompanyValues | null, defaultName: string): Form => ({
  companyName: v?.companyName ?? defaultName,
  intro: v?.intro ?? '',
  homepageUrl: v?.homepageUrl ?? '',
  blogUrl: v?.blogUrl ?? '',
  instagramUrl: v?.instagramUrl ?? '',
  youtubeUrl: v?.youtubeUrl ?? '',
  logoUrl: v?.logoUrl ?? '',
  accentColor: v?.accentColor ?? '',
  contactEmail: v?.contactEmail ?? '',
  contactPhone: v?.contactPhone ?? '',
  address: v?.address ?? '',
  businessNumber: v?.businessNumber ?? '',
})

const READ_ROWS: [keyof CompanyValues, string][] = [
  ['companyName', '회사명'],
  ['contactEmail', '대표 이메일'],
  ['contactPhone', '대표 연락처'],
  ['businessNumber', '사업자등록번호'],
  ['address', '주소'],
  ['intro', '회사 소개'],
  ['homepageUrl', '홈페이지'],
  ['blogUrl', '블로그'],
  ['instagramUrl', '인스타그램'],
  ['youtubeUrl', '유튜브'],
]

// 설정 → 회사·브랜드 → 회사 정보. ADMIN 이상만 수정, 구성원은 값만 본다.
export function CompanyInfoForm({
  spaceId,
  canEdit,
  initial,
  defaultCompanyName,
}: {
  spaceId: string
  canEdit: boolean
  initial: CompanyValues | null
  defaultCompanyName: string
}) {
  const [saved, setSaved] = useState(initial)
  const [form, setForm] = useState(() => toForm(initial, defaultCompanyName))
  const [saving, setSaving] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const set = (name: keyof Form) => (value: string) => setForm((f) => ({ ...f, [name]: value }))

  if (!canEdit) {
    return (
      <div className="max-w-2xl space-y-4">
        <p className="text-sm text-muted-foreground">관리자만 수정할 수 있습니다.</p>
        <dl className="grid gap-3 sm:grid-cols-2">
          {saved?.logoUrl && (
            // eslint-disable-next-line @next/next/no-img-element -- 공개 URL 로고 미리보기
            <img
              src={saved.logoUrl}
              alt="회사 로고"
              className="size-16 rounded-lg object-contain"
            />
          )}
          {READ_ROWS.map(([key, label]) => (
            <div key={key} className={key === 'intro' || key === 'address' ? 'sm:col-span-2' : ''}>
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="text-sm whitespace-pre-wrap">
                {(key === 'companyName'
                  ? (saved?.companyName ?? defaultCompanyName)
                  : saved?.[key]) || '-'}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    )
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    setErrors({})
    try {
      const res = await fetch(`/api/spaces/${spaceId}/company-profile`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        const fieldErrors = data?.errors?.fieldErrors as Record<string, string[]> | undefined
        if (fieldErrors) {
          setErrors(Object.fromEntries(Object.entries(fieldErrors).map(([k, v]) => [k, v[0]])))
        }
        toast.error(data?.message ?? '저장하지 못했습니다. 입력값을 확인하고 다시 시도해 주세요.')
        return
      }
      setSaved(data.profile)
      toast.success('회사 정보를 저장했습니다')
    } catch {
      toast.error('네트워크 오류로 저장하지 못했습니다')
    } finally {
      setSaving(false)
    }
  }

  const text = (
    name: keyof Form,
    label: string,
    extra: React.ComponentProps<typeof Input> = {}
  ) => (
    <div className="space-y-2">
      <Label htmlFor={name}>{label}</Label>
      <Input id={name} value={form[name]} onChange={(e) => set(name)(e.target.value)} {...extra} />
      {errors[name] && <p className="text-xs text-destructive">{errors[name]}</p>}
    </div>
  )

  return (
    <form onSubmit={onSubmit} className="max-w-3xl space-y-6" noValidate>
      <LogoColorField
        spaceId={spaceId}
        logoUrl={form.logoUrl}
        accentColor={form.accentColor}
        onLogoChange={set('logoUrl')}
        onColorChange={set('accentColor')}
        hint="브랜드가 따로 없을 때 메일·문의 창에 씁니다. PNG·JPG, 1MB 이하."
        emptyColorHint="비워 두면 기본 색을 씁니다."
      />
      {errors.accentColor && <p className="text-xs text-destructive">{errors.accentColor}</p>}

      <div className="grid gap-4 sm:grid-cols-2">
        {text('companyName', '회사명 *', { maxLength: 50 })}
        <div className="space-y-2">
          {text('contactEmail', '대표 이메일', { type: 'email', inputMode: 'email' })}
          <p className="text-xs text-muted-foreground">
            고객이 답장 메일에 회신하면 이 주소로 갑니다.
          </p>
        </div>
        {text('contactPhone', '대표 연락처', { inputMode: 'tel', maxLength: 30 })}
        {text('businessNumber', '사업자등록번호 (선택)', { maxLength: 12 })}
        <div className="sm:col-span-2">{text('address', '주소 (선택)', { maxLength: 200 })}</div>
        <div className="space-y-2 sm:col-span-2">
          <Label htmlFor="intro">회사 소개</Label>
          <Textarea
            id="intro"
            rows={4}
            value={form.intro}
            onChange={(e) => set('intro')(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            모집 공고 상단 소개에 쓰입니다. {form.intro.length.toLocaleString()} / 1,000자
          </p>
          {errors.intro && <p className="text-xs text-destructive">{errors.intro}</p>}
        </div>
      </div>

      <section className="space-y-3 border-t pt-4">
        <h2 className="text-sm font-semibold">홈페이지·SNS</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          {URL_FIELDS.map(({ name, label }) => (
            <div key={name}>{text(name, label, { placeholder: 'https://', inputMode: 'url' })}</div>
          ))}
        </div>
      </section>

      <Button type="submit" disabled={saving}>
        {saving ? '저장 중…' : '저장'}
      </Button>
    </form>
  )
}
