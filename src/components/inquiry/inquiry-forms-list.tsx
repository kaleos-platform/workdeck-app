'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Plus } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { INQUIRY_FORM_NEW_PATH, getInquiryFormPath } from '@/lib/deck-routes'
import { EmbedSnippetPicker } from './inquiry-embed-code'

type FormRow = {
  id: string
  uuid: string
  name: string
  isActive: boolean
  brand: { id: string; name: string } | null
  recent30: number
  chat30?: {
    faqAnswered: number
    resolved: number
    intakeStarted: number
    submitted: number
  } | null
}

export function InquiryFormsList({ canAdmin }: { canAdmin: boolean }) {
  const [forms, setForms] = useState<FormRow[] | null>(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    fetch('/api/d/inquiry/forms')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error())))
      .then((d: { forms: FormRow[] }) => setForms(d.forms))
      .catch(() => setError(true))
  }, [])

  return (
    <div className="space-y-3">
      {canAdmin && (
        <div className="flex justify-end">
          <Button asChild size="sm">
            <Link href={INQUIRY_FORM_NEW_PATH}>
              <Plus aria-hidden /> 새 폼
            </Link>
          </Button>
        </div>
      )}
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>폼 이름</TableHead>
              <TableHead className="w-36">브랜드</TableHead>
              <TableHead className="w-24">상태</TableHead>
              <TableHead className="w-32 text-right">최근 30일 접수</TableHead>
              <TableHead className="w-40" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {error ? (
              <TableRow>
                <TableCell colSpan={5} className="py-10 text-center text-muted-foreground">
                  폼 목록을 불러오지 못했습니다.
                </TableCell>
              </TableRow>
            ) : !forms ? (
              <TableRow>
                <TableCell colSpan={5} className="py-10 text-center text-muted-foreground">
                  불러오는 중…
                </TableCell>
              </TableRow>
            ) : forms.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="py-10 text-center text-muted-foreground">
                  <p>아직 폼이 없습니다.</p>
                  {canAdmin && (
                    <Button asChild size="sm" className="mt-3">
                      <Link href={INQUIRY_FORM_NEW_PATH}>
                        <Plus aria-hidden /> 새 폼
                      </Link>
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ) : (
              forms.map((f) => (
                <TableRow key={f.id}>
                  <TableCell className="font-medium">
                    {canAdmin ? (
                      <Link href={getInquiryFormPath(f.id)} className="hover:underline">
                        {f.name}
                      </Link>
                    ) : (
                      f.name
                    )}
                    {f.chat30 && (
                      <p className="text-xs font-normal text-muted-foreground">
                        FAQ 해결 {f.chat30.resolved} · 접수 전환 {f.chat30.intakeStarted}
                        <span className="ml-2 text-[11px]">익명 집계 — 조작될 수 있음</span>
                      </p>
                    )}
                  </TableCell>
                  <TableCell className="truncate">{f.brand?.name ?? '-'}</TableCell>
                  <TableCell>
                    {f.isActive ? (
                      <Badge
                        variant="outline"
                        className="border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-400"
                      >
                        사용
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="bg-muted text-muted-foreground">
                        중지
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{f.recent30}</TableCell>
                  <TableCell className="text-right">
                    <EmbedSnippetPicker origin={window.location.origin} uuid={f.uuid} />
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
