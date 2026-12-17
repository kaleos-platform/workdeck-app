import { expect, test } from '@playwright/test'
import { expectScreenFits, expectTouchTargets, openScreen, screens } from './fixtures/mobile/screen'

for (const [width, height] of screens) {
  test('채널 분류 아래에서 검색과 목록을 볼 수 있다 ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await openScreen(page, 'channels', {
      '/api/channels': {
        channels: [{ id: 'one', name: '테스트 채널', feeRates: [], isActive: true }],
      },
      '/api/channel-types': { types: [] },
    })
    await expect(page.getByText('테스트 채널')).toBeVisible()
    await expectScreenFits(page)
    const input = page.getByPlaceholder('채널명 검색')
    await expectTouchTargets(input, 1)
    await expectTouchTargets(page.getByRole('combobox'), 1)
    await expectTouchTargets(page.getByRole('button', { name: /새 채널|유형 관리/ }), 2)
    await expectTouchTargets(page.locator('aside nav button'), 4)
    await input.fill('없는 채널')
    await expect(page.getByText('조건에 맞는 채널이 없습니다')).toBeVisible()
    await expectScreenFits(page)
  })

  test('재고 조정 파일 내역을 접고 펼쳐도 안내가 읽힌다 ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await openScreen(page, 'reconciliation', {
      '/api/sh/inventory/reconciliation': { data: [] },
      '/api/sh/inventory/locations': { data: [] },
    })
    const history = page.getByText('대조 기록이 없습니다')
    await expect(history).toBeVisible()
    await expectScreenFits(page)
    await expect(page.getByText('위 목록에서 파일을 선택하세요')).toBeVisible()
    await page.getByRole('button', { name: '파일 내역 접기' }).tap()
    await expect(history).toBeHidden()
    await expectScreenFits(page)
    await page.getByRole('button', { name: '파일 내역 펼치기' }).tap()
    await expect(history).toBeVisible()
    await expectScreenFits(page)
  })
}
