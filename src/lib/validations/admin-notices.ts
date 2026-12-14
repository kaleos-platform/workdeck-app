import { z } from 'zod'
import { ServiceNoticeLevel } from '@/generated/prisma/enums'

const linkUrl = z
  .string()
  .trim()
  .max(500)
  .refine((v) => {
    try {
      return new URL(v).protocol === 'https:'
    } catch {
      return false
    }
  }, 'https 링크만 쓸 수 있습니다')

const base = z.object({
  level: z.enum(ServiceNoticeLevel),
  message: z.string().trim().min(1).max(200),
  linkUrl: linkUrl.nullish(),
  startsAt: z.iso.datetime().optional(),
  endsAt: z.iso.datetime().nullish(),
  active: z.boolean().optional(),
})

const ordered = (v: { startsAt?: string; endsAt?: string | null }) =>
  !v.startsAt || !v.endsAt || new Date(v.endsAt) > new Date(v.startsAt)
const orderedMsg = { message: '종료 시각은 시작 시각보다 늦어야 합니다', path: ['endsAt'] }

export const createNoticeSchema = base.refine(ordered, orderedMsg)
export const updateNoticeSchema = base
  .partial()
  .refine((v) => Object.keys(v).length > 0, '변경할 값이 없습니다')
  .refine(ordered, orderedMsg)
