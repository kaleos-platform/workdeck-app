import { expect, test } from '@playwright/test'
import { expectScreenFits, expectTouchTargets, openScreen, screens } from './fixtures/mobile/screen'

for (const [width, height] of screens) {
  test('상품 목록의 검색·필터·생성 터치 영역 ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await openScreen(page, 'product-list', {
      '/api/sh/categories': { categories: [] },
      '/api/sh/brands': { brands: [] },
      '/api/sh/products': { data: [], total: 0 },
    })
    await expect(page.getByText('등록된 상품이 없습니다')).toBeVisible()
    await expectTouchTargets(page.getByPlaceholder('상품명·관리명·제품코드·옵션 검색'), 1)
    await expectTouchTargets(page.getByRole('combobox'), 3)
    await expectTouchTargets(page.getByRole('button', { name: '카테고리 관리' }), 1)
    await expectTouchTargets(page.getByRole('link', { name: '상품 생성' }), 1)
    await expectScreenFits(page)
  })
  test(
    '판매채널 상품 검색과 안내가 모바일 채널 선택기 위치에 맞는다 ' + width,
    async ({ page }) => {
      await page.setViewportSize({ width, height })
      const empty = width === 390
      await openScreen(page, 'listings', {
        '/api/channels': { channels: empty ? [] : [{ id: 'test', name: '테스트 채널' }] },
        '/api/channel-types': { types: [] },
        '/api/sh/products/listings': { total: 0 },
        '/api/sh/products/listings/channel-products': { groups: [] },
      })
      await expect(
        page.getByText(empty ? '위에서 채널을 선택하세요' : '등록된 판매채널 상품이 없습니다')
      ).toBeVisible()
      await expectScreenFits(page)
      await expect(page.getByPlaceholder('관리명·검색명·노출명·관리코드')).toBeInViewport({
        ratio: 1,
      })
      await expect(page.getByText('전체 상태').first()).toBeInViewport()
      await expectTouchTargets(page.getByPlaceholder('관리명·검색명·노출명·관리코드'), 1)
      await expectTouchTargets(page.getByRole('combobox'), 2)
      if (!empty) await expectTouchTargets(page.getByRole('link', { name: '새 상품' }), 1)
      const table = page.locator('[data-slot=table-container]')
      await table.evaluate((e) => {
        e.scrollLeft = e.scrollWidth
      })
      if (width === 360) expect(await table.evaluate((e) => e.scrollLeft)).toBeGreaterThan(0)
      await expectScreenFits(page)
    }
  )
  test(
    '새 상품 기본 정보, 옵션 속성과 저장 요약이 본문 너비에 맞는다 ' + width,
    async ({ page }) => {
      await page.setViewportSize({ width, height })
      await openScreen(page, 'new', {
        '/api/sh/option-code-aliases': { data: [] },
        '/api/sh/brands': { brands: [] },
        '/api/sh/categories': { categories: [] },
      })
      await expect(page.getByText('저장 요약')).toBeVisible()
      await expectScreenFits(page)
      await page
        .getByRole('button', { name: /속성 추가/ })
        .first()
        .tap()
      await page.getByPlaceholder('속성명 (예: 사이즈)').fill('사이즈')
      const value = page.getByPlaceholder(/값 입력 후 Enter/)
      await value.fill('S')
      await value.press('Enter')
      await expect(page.getByText('1개', { exact: true }).first()).toBeVisible()
      await expectScreenFits(page)
    }
  )
}
