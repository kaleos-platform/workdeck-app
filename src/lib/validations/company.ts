import { z } from 'zod'
import { httpsUrl, toNullIfBlank } from './hiring-posts'

// 설정 → 회사·브랜드 공용 칸 검증. 빈 문자열은 null(= 비움)로 저장한다.
const optionalText = (label: string, max: number) =>
  z.preprocess(
    toNullIfBlank,
    z.string().max(max, `${label}은 ${max}자 이하로 입력하세요`).nullable()
  )

const hexColor = z.preprocess(
  toNullIfBlank,
  z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, '강조색은 #RRGGBB 형식으로 입력하세요')
    .transform((v) => v.toUpperCase())
    .nullable()
)

const email = z.preprocess(
  toNullIfBlank,
  z.string().max(200).email('이메일 형식을 확인하세요').nullable()
)

const businessNumber = z.preprocess(
  toNullIfBlank,
  z
    .string()
    .regex(/^[0-9-]{10,12}$/, '사업자등록번호는 숫자와 하이픈만 입력하세요')
    .nullable()
)

export const companyInfoSchema = z.object({
  companyName: z
    .string()
    .trim()
    .min(1, '회사명을 입력하세요')
    .max(50, '회사명은 50자 이하로 입력하세요'),
  intro: optionalText('회사 소개', 1000),
  homepageUrl: httpsUrl('홈페이지 주소'),
  blogUrl: httpsUrl('블로그 주소'),
  instagramUrl: httpsUrl('인스타그램 주소'),
  youtubeUrl: httpsUrl('유튜브 주소'),
  logoUrl: httpsUrl('로고 주소'),
  accentColor: hexColor,
  contactEmail: email,
  contactPhone: optionalText('대표 연락처', 30),
  address: optionalText('주소', 200),
  businessNumber,
})
export type CompanyInfoInput = z.infer<typeof companyInfoSchema>

export const brandInfoSchema = z.object({
  name: z.string().trim().min(1, '브랜드명을 입력하세요').max(100),
  memo: optionalText('메모', 500),
  logoUrl: httpsUrl('로고 주소'),
  accentColor: hexColor,
  homepageUrl: httpsUrl('홈페이지 주소'),
  contactEmail: email,
  contactPhone: optionalText('브랜드 연락처', 30),
})
export type BrandInfoInput = z.infer<typeof brandInfoSchema>

// 삭제 확인 때 화면이 보여 준 함께 지워지는 건수 — 서버가 트랜잭션에서 다시 세어 대조한다.
export const brandDeleteSchema = z.object({
  expected: z.object({
    knowledge: z.number().int().min(0),
    brandSettings: z.number().int().min(0),
    scProfiles: z.number().int().min(0),
  }),
})
export type BrandDeleteCounts = z.infer<typeof brandDeleteSchema>['expected']
