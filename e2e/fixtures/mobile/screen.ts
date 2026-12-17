import { expect, type Locator, type Page } from '@playwright/test'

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
  // 개발 서버 배지가 좌측 하단의 실제 터치 영역을 덮지 않게 한다.
  await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' })
}

export async function expectScreenFits(page: Page) {
  await page.evaluate(() => document.fonts.ready)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0)
  expect(await page.locator('main').evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0)
}

// 아이콘, label, 가상 요소를 포함한 실제 터치 영역의 중심과 네 방향 경계를 검사한다.
export async function expectTouchTargets(targets: Locator, count: number) {
  await expect(targets).toHaveCount(count)
  for (const target of await targets.all()) {
    await expect(target).toBeVisible()
    await expect(async () => {
      const result = await target.evaluate((el) => {
        el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
        const { x, y, width, height } = el.getBoundingClientRect()
        const points = [
          [0, 0],
          [0, -21],
          [0, 21],
          [-21, 0],
          [21, 0],
        ]
        const misses = points.filter(([dx, dy]) => {
          const hit = document.elementFromPoint(x + width / 2 + dx, y + height / 2 + dy)
          return !el.contains(hit) && hit?.closest('label')?.control !== el
        })
        return { misses, width, height, name: el.getAttribute('aria-label') || el.textContent }
      })
      expect(Math.min(result.width, result.height), JSON.stringify(result)).toBeGreaterThanOrEqual(
        44
      )
      expect(result.misses, JSON.stringify(result)).toEqual([])
    }).toPass({ timeout: 3000 })
  }
}
