import { expect, test } from '@playwright/test'
import { expectScreenFits, expectTouchTargets, openScreen, screens } from './fixtures/mobile/screen'

const date = '2026-12-16T02:00:00Z'
const reports = [1, 2].map((n) => ({
  id: String(n),
  status: 'COMPLETED',
  triggeredBy: 'MANUAL',
  periodStart: date,
  periodEnd: date,
  createdAt: date,
  metadata: { campaignCount: n },
  summary: '광고 분석 요약 ' + n + 'A'.repeat(80),
  suggestions: [],
}))

for (const [width, height] of screens) {
  test(
    '광고 분석 설정과 기간, 실행 버튼, 리포트가 본문 안에 표시된다 ' + width,
    async ({ page }) => {
      await page.setViewportSize({ width, height })
      const empty = width === 390
      await openScreen(page, 'analysis', {
        '/api/analysis/reports': empty ? [] : reports,
        '/api/campaigns': [],
        '/api/analysis/schedule': { enabled: false },
        '/api/analysis/rules': [],
      })
      await expect(
        page.getByText(empty ? '아직 분석 리포트가 없습니다' : reports[0].summary)
      ).toBeVisible()
      await expectScreenFits(page)
      const label = page.getByText('자동 분석 미설정')
      expect(
        await label.evaluate((e) => {
          const range = document.createRange()
          range.selectNodeContents(e)
          return range.getClientRects().length
        })
      ).toBe(1)
      await expect(page.getByRole('button', { name: '분석 실행' })).toBeInViewport({ ratio: 1 })
      await expect(page.locator('input[type=date]')).toHaveCount(2)
      await expectTouchTargets(page.locator('input[type=date]'), 2)
      await expectTouchTargets(
        page.getByRole('button', { name: /^(설정|관리|7일|14일|30일|분석 실행)$/ }),
        6
      )
      if (!empty) {
        await page.getByRole('button', { name: /2개 캠페인/ }).tap()
        await expect(page.getByText(reports[1].summary)).toBeVisible()
        await expectScreenFits(page)
      }
    }
  )
}
