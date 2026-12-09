/** @jest-environment node */
// 답장 메일 설정 — 칸 단위 대체(브랜드 빈칸 → 공통, show null → 공통 → 기본)와 서명 대체.
const p = { inquiryBrandSetting: { findMany: jest.fn() } }
jest.mock('@/lib/prisma', () => ({
  get prisma() {
    return p
  },
}))
jest.mock('@/lib/company/profile', () => ({ getSenderIdentity: jest.fn() }))

import {
  loadBrandSetting,
  loadReplyMailSettings,
  parseMailShow,
  replyMailContextHash,
  resolveReplyMailSettings,
} from '../brand-setting'

const row = (over: Record<string, unknown> = {}) => ({
  brandId: null,
  signatureMd: '',
  mailFooterNote: '',
  mailFooterShow: null,
  ...over,
})
const OFF = { logo: false, contact: false, links: false }

describe('resolveReplyMailSettings', () => {
  it('브랜드 값이 비어 있으면 공통 값을 쓴다(칸 단위)', () => {
    const r = resolveReplyMailSettings(
      row({ brandId: 'b1', signatureMd: '  ', mailFooterNote: '브랜드 문구' }),
      row({ signatureMd: '공통 서명', mailFooterNote: '공통 문구' })
    )
    expect(r.signatureMd).toBe('공통 서명')
    expect(r.footerNote).toBe('브랜드 문구')
  })
  it('show: 브랜드 null → 공통 → 기본값(모두 true)', () => {
    expect(
      resolveReplyMailSettings(row({ brandId: 'b1' }), row({ mailFooterShow: OFF })).show
    ).toEqual(OFF)
    expect(
      resolveReplyMailSettings(
        row({ brandId: 'b1', mailFooterShow: { logo: true, contact: false, links: true } }),
        row({ mailFooterShow: OFF })
      ).show
    ).toEqual({ logo: true, contact: false, links: true })
    expect(resolveReplyMailSettings(row({ brandId: 'b1' }), row()).show).toEqual({
      logo: true,
      contact: true,
      links: true,
    })
    expect(resolveReplyMailSettings(undefined, undefined).show.logo).toBe(true)
  })
  it('깨진 show 값은 null 로 보고 상위 값을 쓴다', () => {
    expect(parseMailShow({ logo: 'yes' })).toBeNull()
    expect(parseMailShow(null)).toBeNull()
  })
})

describe('DB 조회', () => {
  it('loadReplyMailSettings — 브랜드 행 + 공통 행을 합쳐 대체한다', async () => {
    p.inquiryBrandSetting.findMany.mockResolvedValue([
      row({ brandId: 'b1' }),
      row({ signatureMd: '공통 서명', mailFooterNote: '공통 문구', mailFooterShow: OFF }),
    ])
    await expect(loadReplyMailSettings('sp1', 'b1')).resolves.toEqual({
      signatureMd: '공통 서명',
      footerNote: '공통 문구',
      show: OFF,
    })
  })

  it('loadBrandSetting — 서명만 칸 단위로 대체하고 나머지는 브랜드 행 그대로', async () => {
    p.inquiryBrandSetting.findMany.mockResolvedValue([
      row({ brandId: 'b1', replyTemplateMd: '브랜드 템플릿', requiredInfo: [] }),
      row({ signatureMd: '공통 서명', replyTemplateMd: '공통 템플릿', requiredInfo: [] }),
    ])
    await expect(loadBrandSetting('sp1', 'b1')).resolves.toMatchObject({
      brandId: 'b1',
      replyTemplateMd: '브랜드 템플릿',
      signatureMd: '공통 서명',
    })
    // 브랜드 서명이 있으면 그대로
    p.inquiryBrandSetting.findMany.mockResolvedValue([
      row({ brandId: 'b1', signatureMd: '브랜드 서명' }),
      row({ signatureMd: '공통 서명' }),
    ])
    await expect(loadBrandSetting('sp1', 'b1')).resolves.toMatchObject({
      signatureMd: '브랜드 서명',
    })
  })
})

describe('replyMailContextHash — 메일에 보이는 값만', () => {
  const ctx = (
    links: { label: string; url: string }[],
    show = { logo: true, contact: true, links: false }
  ) => ({
    identity: {
      name: '워크덱',
      logoUrl: null,
      accentColor: null,
      contactEmail: 'cs@workdeck.work',
      contactPhone: null,
      homepageUrl: null,
      address: null,
      businessNumber: null,
      links,
    },
    footerNote: '',
    show,
  })
  it('꺼진 칸(링크)이 바뀌어도 해시가 같다', () => {
    expect(replyMailContextHash(ctx([]))).toBe(
      replyMailContextHash(ctx([{ label: '블로그', url: 'https://b.example' }]))
    )
  })
  it('보이는 칸이 바뀌면 해시가 다르다', () => {
    const on = { logo: true, contact: true, links: true }
    expect(replyMailContextHash(ctx([], on))).not.toBe(
      replyMailContextHash(ctx([{ label: '블로그', url: 'https://b.example' }], on))
    )
  })
})
