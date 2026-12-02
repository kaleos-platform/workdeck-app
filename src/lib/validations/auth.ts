import { z } from 'zod'

export const loginSchema = z.object({
  email: z.string().email('올바른 이메일 주소를 입력하세요'),
  password: z.string().min(6, '비밀번호는 최소 6자 이상이어야 합니다'),
})

// 가입 폼(클라이언트)과 바로 가입 API(서버)가 같은 규칙을 쓴다.
// bcrypt 는 72바이트 이후를 무시한다 — 한글은 글자당 3바이트라 글자 수가 아니라 바이트로 센다.
const passwordRule = z
  .string()
  .min(8, '비밀번호는 최소 8자 이상이어야 합니다')
  .refine((v) => new TextEncoder().encode(v).length <= 72, {
    message: '비밀번호는 72바이트(영문 72자) 이하여야 합니다',
  })
// 선택 입력 — 비우면 통과, 입력하면 공백 제거 후 2자 이상
const nameRule = z
  .string()
  .trim()
  .max(100)
  .refine((v) => v === '' || v.length >= 2, { message: '이름은 최소 2자 이상이어야 합니다' })
  .optional()

export const signupSchema = z
  .object({
    email: z.string().email('올바른 이메일 주소를 입력하세요'),
    password: passwordRule,
    confirmPassword: z.string(),
    name: nameRule,
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: '비밀번호가 일치하지 않습니다',
    path: ['confirmPassword'],
  })

// 가입 링크 바로 가입 API 용 — 이메일은 받지 않는다(리드 이메일 고정)
export const leadSignupSchema = z
  .object({
    token: z.string().min(1).max(400),
    password: passwordRule,
    confirmPassword: z.string(),
    name: nameRule,
  })
  .refine((data) => data.password === data.confirmPassword)

export const forgotPasswordSchema = z.object({
  email: z.string().email('올바른 이메일 주소를 입력하세요'),
})

export const resetPasswordSchema = z
  .object({
    password: z.string().min(8, '비밀번호는 최소 8자 이상이어야 합니다'),
    confirmPassword: z.string(),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: '비밀번호가 일치하지 않습니다',
    path: ['confirmPassword'],
  })

export type LoginInput = z.infer<typeof loginSchema>
export type SignupInput = z.infer<typeof signupSchema>
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>
