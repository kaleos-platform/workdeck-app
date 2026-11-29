import { NextResponse } from 'next/server'
import type { OperatorResult } from '@/lib/admin/operators'

const STATUS = { NOT_FOUND: 404, ESCALATION: 403 } as const

export function operatorResultResponse(result: OperatorResult) {
  if (result.ok) return NextResponse.json({ ok: true })
  const status = STATUS[result.code as keyof typeof STATUS] ?? 409
  return NextResponse.json({ message: result.message, code: result.code }, { status })
}
