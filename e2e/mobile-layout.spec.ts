import { expect, test, type Locator, type Page } from '@playwright/test'

const screens = [
  [360, 800],
  [390, 844],
  [412, 915],
  [639, 900],
] as const

async function expectFits(page: Page, card: Locator) {
  await page.evaluate(() => document.fonts.ready)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0)
  for (const element of [page.locator('main'), card]) {
    expect(await element.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0)
  }
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-16T02:00:00Z'))
  await page.route('/api/**', (route) => {
    throw new Error('예상하지 못한 API 호출 ' + route.request().url())
  })
})

for (const [width, height] of screens) {
  test('재고 수량과 소진일이 카드에 들어간다 ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height })
    const data = [40, -57, 462].map((currentStock, i) => ({
      productId: String(i),
      productName: '긴 한글 상품명으로 모바일 재고 경고 카드의 수량과 소진일을 확인하는 테스트',
      productCode: 'PRODUCT-CODE-LONG-NUMBER-001-ABCDE',
      currentStock,
      estimatedDepletionDays: i === 2 ? null : 17 + i,
    }))
    await page.route('**/api/sh/inventory/reorder?reorderNeededOnly=true', (route) =>
      route.fulfill({ json: { data } })
    )
    await page.goto('/mobile-fixture')
    const list = page.getByRole('list', { name: '재고 경고 목록' })
    for (const text of ['40개', '-57개', '462개', '1월 2일 소진 예상', '소진일 미산출']) {
      await expect(list.getByText(text, { exact: true })).toBeInViewport()
    }
    await expectFits(page, page.locator('[data-slot="card"]').filter({ has: list }))
  })
}

test('재고가 비어 있으면 발주 예측 링크를 유지한다', async ({ page }) => {
  await page.route('**/api/sh/inventory/reorder?reorderNeededOnly=true', (route) =>
    route.fulfill({ json: { data: [] } })
  )
  await page.goto('/mobile-fixture')
  await expect(page.getByText('재고 경고 항목이 없습니다.')).toBeVisible()
  await expect(
    page.getByRole('link', { name: '재고 관리 발주 예측 페이지로 이동' })
  ).toHaveAttribute('href', '/d/seller-ops/inventory/reorder')
})
