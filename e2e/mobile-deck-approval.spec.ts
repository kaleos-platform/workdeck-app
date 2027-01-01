import { expect, test, type Page } from '@playwright/test'
import { expectScreenFits, expectTouchTargets } from './fixtures/mobile/screen'

const fixture = '/mobile-fixture/pages/deck-approval'
const pending = {
  total: 5,
  items: [
    ['seller-hub', '발주 계획 생성', 3],
    ['finance', '거래 재분류', 12],
    ['inquiry', '문의 답장 발송', 25],
    ['seller-hub', '재고 조정(실물 수량으로 맞춤)', 41],
  ].map(([deckKey, safeSummary, minutes], i) => ({
    id: 'action-' + i,
    deckKey,
    safeSummary,
    createdAt: new Date(Date.now() - Number(minutes) * 60000).toISOString(),
    reviewOnlyPath: i === 2 ? '/d/inquiry/c/conv1' : null,
  })),
}

async function setup(page: Page, hub = false) {
  const server = { status: 200, body: pending, calls: 0 }
  await page.route('/api/**', (route) => {
    const req = route.request()
    const url = new URL(req.url())
    expect(req.method()).toBe('GET')
    expect(url.pathname + url.search).toBe(
      '/api/agent/actions?status=PENDING&view=indicator&limit=' + (hub ? '0' : '4')
    )
    server.calls++
    return route.fulfill({
      status: server.status,
      json: hub ? { total: 5, items: [] } : server.body,
    })
  })
  // 실제 승인·문의 화면의 서버 코드를 실행하지 않고 링크의 목적지를 확인한다.
  await page.route(/\/(approvals|d\/inquiry\/c\/conv1)(\?|$)/, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<main>Mock review</main>' })
  )
  return server
}

async function capture(page: Page, name: string) {
  const dir = process.env.APPROVAL_CAPTURE_DIR
  if (dir && test.info().project.name === 'webkit') {
    await page.screenshot({ path: dir + '/' + name + '.png', animations: 'disabled', scale: 'css' })
  }
}
async function visit(page: Page, hub = false) {
  await page.goto(fixture + (hub ? '?hub=1' : ''))
  await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' })
  await expectScreenFits(page)
}

for (const width of [390, 1280]) {
  test.describe('승인 표시 ' + width, () => {
    test.use({
      viewport: { width, height: width === 390 ? 844 : 800 },
      isMobile: width === 390,
      hasTouch: width === 390,
    })
    test('전체 수·최근 4건과 검토 링크', async ({ page }) => {
      const server = await setup(page)
      await visit(page)
      const button = page.getByRole('button', { name: 'AI 요청 승인, 대기 5건' })
      await expect(button).toHaveText('5')
      if (width === 390) await expectTouchTargets(button, 1)
      await capture(page, width + '-header')
      const before = server.calls
      await button.focus()
      await page.keyboard.press('Enter')
      const pop = page.getByRole('dialog', { name: 'AI 요청 승인' })
      await expect(pop.getByText('전체 대기 5건')).toBeVisible()
      await expect.poll(() => server.calls).toBeGreaterThan(before)
      const links = pop.getByRole('link')
      await expect(links).toHaveCount(5)
      await expect(links.first()).toContainText('브랜드 운영')
      await expect(links.first()).toContainText('분 전')
      await expect(links.last()).toBeInViewport({ ratio: 1 })
      if (width === 390) await expectTouchTargets(links, 5)
      await expect(pop).toBeInViewport({ ratio: 1 })
      expect(await pop.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
      await capture(page, width + '-recent')
      await page.keyboard.press('Escape')
      await expect(button).toBeFocused()
      await button.click()
      await pop.getByRole('link', { name: /발주 계획 생성/ }).click()
      await expect(page).toHaveURL('/approvals?actionId=action-0')
      await visit(page)
      await button.click()
      await pop.getByRole('link', { name: /문의 답장 발송/ }).click()
      await expect(page).toHaveURL('/d/inquiry/c/conv1')
      await visit(page)
      await button.click()
      await pop.getByRole('link', { name: '전체 보기' }).click()
      await expect(page).toHaveURL('/approvals')
    })
    test('조회 오류·재시도·0건·권한 해제', async ({ page }) => {
      const server = await setup(page)
      server.status = 500
      await visit(page)
      await page.getByRole('button', { name: /조회 실패/ }).click()
      await expect(page.getByRole('alert').filter({ hasText: '불러오지 못했습니다' })).toBeVisible()
      await capture(page, width + '-error')
      server.status = 200
      server.body = { total: 0, items: [] }
      await page.getByRole('button', { name: '다시 시도' }).click()
      await expect(page.getByText('대기 중인 승인 요청이 없습니다')).toBeVisible()
      await expect(page.getByRole('button', { name: /대기 0건/ })).toHaveText('')
      await capture(page, width + '-empty')
      server.status = 403
      await page.evaluate(() => window.dispatchEvent(new Event('workdeck:approvals-changed')))
      await expect(page.getByRole('button', { name: /AI 요청 승인/ })).toHaveCount(0)
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await capture(page, width + '-denied')
    })
    test('허브에는 헤더 배지가 없다', async ({ page }) => {
      const server = await setup(page, true)
      await visit(page, true)
      await expect.poll(() => server.calls).toBeGreaterThan(0)
      await expect(page.getByRole('button', { name: /AI 요청 승인/ })).toHaveCount(0)
    })
    test('다크 모드', async ({ page }) => {
      await setup(page)
      await visit(page)
      await page.getByRole('button', { name: /대기 5건/ }).click()
      await page.evaluate(() => document.documentElement.classList.add('dark'))
      await expect(page.getByRole('link', { name: '전체 보기' })).toBeInViewport()
      await capture(page, width + '-dark')
    })
  })
}
