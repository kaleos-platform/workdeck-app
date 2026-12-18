import { test, expect } from '@playwright/test'
import { expectScreenFits, expectTouchTargets, openScreen, screens } from './fixtures/mobile/screen'

for (const [width, height] of screens) {
  test('셀러 홈 시작하기와 카드 이동 터치 영역 ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await openScreen(page, 'seller', {
      '/api/sh/onboarding-status': {
        counts: { brand: 0, product: 1, channel: 0, location: 1, shippingMethod: 0 },
        completed: false,
        dismissed: false,
      },
      '/api/sh/dashboard/shipping-today': {
        draftBatchCount: 1,
        draftOrderCount: 3,
        completedTodayCount: 2,
      },
      '/api/sh/inventory/reorder': { data: [] },
    })
    await expectTouchTargets(page.locator('main button, main a'), 9)
    await expectScreenFits(page)
  })
  test('로켓그로스 업로드와 조회 터치 영역 ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await openScreen(page, 'inventory', { '/api/inventory': { records: [], total: 0 } })
    await expect(page.getByText('데이터가 없습니다')).toBeVisible()
    await expectTouchTargets(page.getByRole('button', { name: /^(데이터 업로드|검색)$/ }), 2)
    await expectTouchTargets(page.getByPlaceholder('상품명 검색...'), 1)
    await expectTouchTargets(page.getByRole('combobox'), 4)
    await expectScreenFits(page)
  })
  test('데이터 수집과 설정 터치 영역 ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await openScreen(page, 'upload', { '/api/collection/runs': { runs: [] } })
    await expectTouchTargets(
      page.getByRole('button', { name: /파일 업로드|자동 수집 설정|수동 수집/ }),
      3
    )
    await expectScreenFits(page)
  })
}
