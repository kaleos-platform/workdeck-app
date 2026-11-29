import { z } from 'zod'
import { ALL_ADMIN_PERMISSIONS } from '@/lib/admin/permissions'

const permissionsSchema = z
  .array(z.enum(ALL_ADMIN_PERMISSIONS as [string, ...string[]]))
  .max(12)
  .transform((list) => [...new Set(list)])

export const addOperatorSchema = z.object({
  email: z.string().trim().email(),
  permissions: permissionsSchema,
})

export const updateOperatorSchema = z.object({ permissions: permissionsSchema })
