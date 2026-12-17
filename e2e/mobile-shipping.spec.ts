import { expect, test } from '@playwright/test'
import { expectScreenFits, expectTouchTargets, openScreen, screens } from './fixtures/mobile/screen'

for (const [width, height] of screens) {
  test(
    '배송 등록 도구와 묶음 선택은 화면에 남고 표만 가로로 이동한다 ' + width,
    async ({ page }) => {
      await page.setViewportSize({ width, height })
      const method = { id: 'delivery', name: '긴 이름의 배송 방식 테스트 일반 택배' }
      const orders =
        width === 390
          ? []
          : [
              {
                id: 'one',
                shippingMethod: method,
                recipientName: '수령인',
                phone: '',
                address: '',
                items: [],
              },
            ]
      await openScreen(page, 'shipping', {
        '/api/sh/shipping/batches': { data: [{ id: 'draft', orderCount: orders.length }] },
        '/api/sh/shipping/shipping-methods': { methods: [method] },
        '/api/del/channels': { channels: [{ id: 'store', name: '판매점' }] },
        '/api/sh/shipping/batches/draft/orders': { data: orders },
      })
      await expect(page.getByText(orders.length + '건', { exact: true })).toBeVisible()
      const row = page.getByRole('checkbox', { name: '행 선택' })
      await expect(row).toHaveCount(orders.length)
      await expectScreenFits(page)
      for (const name of [/붙여넣기/, /^파일 업로드$/, /우편번호 자동조회/]) {
        await expect(page.getByRole('button', { name })).toBeInViewport({ ratio: 1 })
        await expectTouchTargets(page.getByRole('button', { name }), 1)
      }
      await expectTouchTargets(page.getByRole('button', { name: '행 추가' }), 1)
      const table = page.locator('[data-slot=table-container]')
      await table.evaluate((e) => {
        e.scrollLeft = e.scrollWidth
      })
      expect(await table.evaluate((e) => e.scrollLeft)).toBeGreaterThan(0)
      if (orders.length) {
        await expect(row).toBeInViewport({ ratio: 1 })
        await row.tap()
        await expect(page.getByText('1건 선택')).toBeVisible()
        await expectScreenFits(page)
        const clear = page.getByRole('button', { name: '선택 해제' })
        await expect(clear).toBeInViewport({ ratio: 1 })
        await clear.tap()
        await expect(row).not.toBeChecked()
      }
    }
  )
}
