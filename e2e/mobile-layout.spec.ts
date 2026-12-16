import { expect, test, type Locator, type Page } from '@playwright/test'

const screens = [
  [360, 800],
  [390, 844],
  [412, 915],
  [639, 900],
] as const

async function expectFits(page: Page, card: Locator) {
  await expect(page).toHaveURL(/\/mobile-fixture(?:\?|$)/)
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

const account = 'long-account-number-1234567890-long-account-number@example.test'

async function openSettings(page: Page, state: 'connected' | 'empty' | 'error') {
  await page.route('/api/**', (route) => {
    const req = route.request()
    expect(req.method()).toBe('GET')
    const path = new URL(req.url()).pathname
    if (path === '/api/collection/credentials') {
      if (state === 'error') return route.fulfill({ status: 500 })
      return route.fulfill({
        json:
          state === 'connected'
            ? { isConnected: true, credential: { loginId: account } }
            : { isConnected: false },
      })
    }
    if (path === '/api/spaces/current') {
      return route.fulfill({
        json: { current: { id: 'demo', name: 'LONG-SPACE-NAME-12345678901234567890' } },
      })
    }
    if (path === '/api/decks/notification-setting') {
      return route.fulfill({ json: { enabled: false, channelRegistered: false, events: [] } })
    }
    if (
      [
        '/api/deck-agents',
        '/api/deck-agents/logs',
        '/api/collection/schedule',
        '/api/analysis/schedule',
        '/api/collection/source-setting',
        '/api/collection/api-credentials',
      ].includes(path)
    )
      return route.fulfill({ json: {} })
    return route.fallback()
  })
  await page.goto('/mobile-fixture?screen=settings&tab=integration')
}

for (const [width, height] of screens) {
  test('연동 탭과 계정 동작을 겹침 없이 표시한다 ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await openSettings(page, 'connected')
    const id = page.getByText(account, { exact: true })
    const card = page.locator('[data-slot="card"]').filter({ has: id })
    const edit = page.getByRole('button', { name: '수정', exact: true })
    const check = page.getByRole('button', { name: '연결 테스트' })
    const tabs = page.getByRole('tab')
    await expect(id).toBeVisible()
    await expect(page.getByRole('tab', { name: '쿠팡 연동' })).toHaveAttribute(
      'aria-selected',
      'true'
    )
    await expectFits(page, card)
    await expect(tabs).toHaveCount(4)
    for (const item of [...(await tabs.all()), check, edit]) {
      expect(
        await item.evaluate((e) =>
          Math.min(e.getBoundingClientRect().height, e.getBoundingClientRect().width)
        )
      ).toBeGreaterThanOrEqual(44)
    }
    const bottom = (locator: Locator) => locator.evaluate((e) => e.getBoundingClientRect().bottom)
    const top = (locator: Locator) => locator.evaluate((e) => e.getBoundingClientRect().top)
    expect(
      (await top(card.getByText('연결됨'))) -
        (await bottom(card.locator('[data-slot="card-description"]')))
    ).toBeGreaterThanOrEqual(8)
    expect((await top(check)) - (await bottom(id))).toBeGreaterThanOrEqual(8)
    await edit.tap()
    await expect(page.getByLabel('쿠팡 로그인 ID')).toHaveValue(account)
    await expectFits(page, page.locator('form'))
    await page.getByRole('button', { name: '취소' }).tap()
    await expect(id).toBeVisible()
    await expect(edit).toBeFocused()
    for (const tab of await tabs.all()) {
      await tab.tap()
      await expect(tab).toHaveAttribute('aria-selected', 'true')
    }
    await expect(id).toBeVisible()
    expect(await page.locator('main').evaluate((e) => e.scrollLeft)).toBe(0)
  })
}

for (const state of ['empty', 'error'] as const) {
  test('연동 정보가 없어도 입력 폼을 표시한다 ' + state, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 })
    await openSettings(page, state)
    await expect(page.getByLabel('쿠팡 로그인 ID')).toHaveValue('')
    await expect(
      page.getByText(state === 'empty' ? '미연결' : '상태 확인 중', { exact: true }).first()
    ).toBeVisible()
    await expectFits(page, page.locator('form'))
  })
}
