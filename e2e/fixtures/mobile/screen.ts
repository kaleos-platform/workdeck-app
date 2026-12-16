import { expect, type Page } from '@playwright/test'

export const screens = [
  [360, 800],
  [390, 844],
  [412, 915],
  [639, 900],
] as const

export async function openScreen(page: Page, name: string, responses: Record<string, unknown>) {
  await page.route('/api/**', (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (request.method() !== 'GET' || !(path in responses)) {
      throw new Error('예상하지 못한 API 호출 ' + request.method() + ' ' + path)
    }
    return route.fulfill({ json: responses[path] })
  })
  await page.goto('/mobile-fixture/pages/' + name)
  await expect(page).toHaveURL('/mobile-fixture/pages/' + name)
}

export async function expectScreenFits(page: Page) {
  await page.evaluate(() => document.fonts.ready)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0)
  expect(await page.locator('main').evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0)
}
