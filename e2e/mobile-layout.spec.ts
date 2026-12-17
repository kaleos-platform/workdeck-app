import { expectTouchTargets } from './fixtures/mobile/screen'
import { expect, test, type Locator, type Page } from '@playwright/test'

import { dashboard } from './fixtures/mobile/data'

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

async function openDashboard(page: Page, empty = false) {
  const period = '?startDate=' + dashboard.from + '&endDate=' + dashboard.to
  await page.route('/api/dashboard/kpi' + period, (route) => route.fulfill({ json: dashboard.kpi }))
  await page.route('/api/campaigns' + period, (route) =>
    route.fulfill({ json: dashboard.campaigns })
  )
  const responses = [page.waitForResponse('/api/dashboard/kpi' + period)]
  if (!empty) responses.push(page.waitForResponse('/api/campaigns' + period))
  await page.goto('/mobile-fixture?screen=' + (empty ? 'empty' : 'dashboard'))
  for (const response of await Promise.all(responses)) expect(await response.finished()).toBeNull()
}

for (const [width, height] of screens) {
  test('캠페인 지표와 증감이 링크 안에서 한 줄씩 보인다 ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await openDashboard(page)
    await expectTouchTargets(page.getByRole('button', { name: /^(7일|14일|30일)$/ }), 3)
    await expectTouchTargets(page.locator('main input[type=date]'), 2)
    const card = page.locator('[data-slot="card"]').filter({ hasText: '캠페인별 성과' })
    const row = card.getByRole('link', { name: /광고 캠페인/ })
    await expect(row).toHaveAttribute(
      'href',
      '/d/coupang-ads/campaigns/demo?from=2026-12-09&to=2026-12-15'
    )
    await row.scrollIntoViewIfNeeded()
    await row.focus()
    await expect(row).toBeFocused()
    await expectFits(page, card)
    const second = card.getByRole('link', { name: /목표 없음/ })
    await expect(second.getByText('달성율 -')).toBeVisible()
    await expect(second.getByText(/업로드 필요/)).toBeVisible()
    for (const link of [row, second]) {
      await link.scrollIntoViewIfNeeded()
      await expect(link).toBeInViewport({ ratio: 0.99 })
      expect(await link.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0)
      const amounts =
        link === row
          ? ['500%', '달성율 107.0%', '1,477,653원', '536.00%', '-0.9%', '7,921,347원']
          : ['123,456,789원', '987,654,321원']
      for (const text of amounts) {
        const value = link.getByText(text, { exact: true })
        await expect(value).toBeVisible()
        expect(
          await value.evaluate((e) => {
            const range = document.createRange()
            range.selectNodeContents(e)
            const rect = range.getBoundingClientRect()
            const parent = e.closest('a')!.getBoundingClientRect()
            // 같은 줄도 텍스트 노드·글꼴에 따라 사각형이 여러 개일 수 있다.
            const mid = rect.top + rect.height / 2
            const fragments = Array.from(range.getClientRects()).filter((r) => r.width > 0)
            return (
              fragments.length > 0 &&
              fragments.every((r) => r.top < mid && mid < r.bottom) &&
              rect.left >= parent.left &&
              rect.right <= parent.right
            )
          }),
          text
        ).toBe(true)
      }
    }
    expect(await page.locator('main').evaluate((e) => e.scrollLeft)).toBe(0)
  })
}

test('광고 리포트가 없으면 업로드 안내만 표시한다', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  await openDashboard(page, true)
  await expectTouchTargets(page.getByRole('link', { name: /첫 리포트 업로드하기/ }), 1)
  await expect(page.getByText('아직 리포트가 없습니다')).toBeVisible()
  await expect(page.getByText('캠페인별 성과', { exact: true })).toHaveCount(0)
})

async function tapCenter(page: Page, target: Locator) {
  // 시트의 열림 애니메이션이 끝나고 실제 탭을 받을 수 있는 좌표를 사용한다.
  await target.tap({ trial: true })
  const box = await target.boundingBox()
  if (!box) throw new Error('탭할 요소가 보이지 않습니다')
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
}

for (const [width, height, name, path] of [
  [360, 800, '내 워크덱 홈', '/my-deck'],
  [390, 844, '쿠팡 광고 관리', '/d/coupang-ads'],
  [412, 915, '판매분석', '/d/seller-ops/sales-analytics'],
] as const) {
  test('모바일 업무 전환은 시트 안에서 펼쳐지고 ' + name + ' 탭으로 이동한다', async ({ page }) => {
    await page.setViewportSize({ width, height })
    await page.route(path + '*', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<main>이동 완료</main>' })
    )
    await page.goto('/mobile-fixture?screen=navigation')
    await tapCenter(page, page.getByRole('button', { name: '메뉴 열기' }))
    const sheet = page.getByRole('dialog', { name: '메뉴' })
    const trigger = sheet.getByRole('button', { name: '브랜드 운영 — 업무 전환' })
    const space = sheet.getByRole('button', { name: /작업 공간 전환/ })
    await expect(space).toHaveCount(1)
    await space.tap({ trial: true })
    const close = sheet.getByRole('button', { name: 'Close' })
    const spaceBox = await space.boundingBox()
    const closeBox = await close.boundingBox()
    const deckBox = await trigger.boundingBox()
    if (!spaceBox || !closeBox || !deckBox) throw new Error('시트 머리 버튼이 보이지 않습니다')
    expect(spaceBox.height).toBe(44)
    expect(spaceBox.y + spaceBox.height).toBeLessThanOrEqual(deckBox.y)
    // 닫기 버튼의 ::after로 확장한 터치 영역까지 제외한다.
    const inset = await close.evaluate((el) => parseFloat(getComputedStyle(el, '::after').left))
    expect(spaceBox.x + spaceBox.width).toBeLessThanOrEqual(closeBox.x + inset)
    expect(
      await space.evaluate((el) => {
        const rect = el.getBoundingClientRect()
        return el.contains(document.elementFromPoint(rect.right - 1, rect.top + rect.height / 2))
      })
    ).toBe(true)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0)
    expect(await sheet.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0)
    const outside = sheet.getByRole('link', { name: '판매분석' })
    const initialTop = await outside.evaluate((e) => e.getBoundingClientRect().top)
    await tapCenter(page, trigger)
    await expect(sheet).toBeVisible()
    await expect(trigger).toHaveAttribute('aria-expanded', 'true')
    const home = sheet.getByRole('link', { name: '내 워크덱 홈' })
    await expect(home).toBeInViewport({ ratio: 1 })
    const other = sheet.getByRole('link', { name: '쿠팡 광고 관리' })
    await expect(other).toBeInViewport({ ratio: 1 })
    for (const item of [home, sheet.locator('[aria-current="true"]'), other]) {
      expect(await item.evaluate((e) => e.getBoundingClientRect().height)).toBeGreaterThanOrEqual(
        44
      )
    }
    expect(await outside.evaluate((e) => e.getBoundingClientRect().top)).toBeGreaterThan(initialTop)
    expect(await sheet.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0)
    await tapCenter(page, sheet.getByRole('link', { name, exact: true }))
    await expect(page).toHaveURL(path)
    await expect(sheet).toBeHidden()
  })
}

test.describe('데스크톱', () => {
  test.use({ isMobile: false, hasTouch: false, deviceScaleFactor: 1 })
  for (const collapsed of [false, true]) {
    test(
      '업무 전환 열기와 닫기 ' + (collapsed ? '접힘' : '펼침'),
      async ({ page, browserName }) => {
        await page.setViewportSize({ width: 1280, height: 900 })
        await page.goto('/mobile-fixture?screen=navigation')

        if (collapsed) await page.getByRole('button', { name: '사이드바 접기' }).press('Enter')
        const space = page.getByRole('button', { name: /작업 공간 전환/ })
        const deck = page.getByRole('button', {
          name: collapsed ? '업무 전환' : '브랜드 운영 — 업무 전환',
          exact: true,
        })
        await space.press(collapsed ? 'Enter' : 'ArrowDown')
        await expect(page.getByRole('menuitemradio').first()).toBeFocused()
        await page.keyboard.press('Escape')
        await expect(space).toBeFocused()
        // macOS WebKit에서 버튼까지 순회하는 키는 Option+Tab이다.
        const macWebKit = browserName === 'webkit' && process.platform === 'darwin'
        await page.keyboard.press(macWebKit ? 'Alt+Tab' : 'Tab')
        await expect(deck).toBeFocused()
        await deck.press(collapsed ? 'ArrowDown' : 'Enter')
        const home = page.getByRole('menuitem', { name: '내 워크덱 홈' })
        await expect(home).toBeVisible()
        await expect(home).toBeFocused()
        await page.keyboard.press('Escape')
        await expect(home).toBeHidden()
      }
    )
  }
})
