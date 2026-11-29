import { z } from 'zod'
import { AdminPermission } from '@/generated/prisma/enums'

const permissionsSchema = z
  .array(z.enum(AdminPermission))
  .max(12)
  .transform((list) => [...new Set(list)])

export const addOperatorSchema = z.object({
  email: z.string().trim().email(),
  permissions: permissionsSchema,
})

export const updateOperatorSchema = z.object({ permissions: permissionsSchema })
