import { expect, test } from '@playwright/test'
import { expectScreenFits, expectTouchTargets, openScreen, screens } from './fixtures/mobile/screen'

for (const [width, height] of [...screens, [640, 900], [1280, 844]] as const) {
  test(
    '배송 등록 도구와 묶음 선택을 유지하고 모바일에서 주문별 시트를 연다 ' + width,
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
        '/api/sh/inventory/locations': { locations: [] },
        '/api/sh/shipping/batches/draft/orders': { data: orders },
      })
      await expect(page.getByText(orders.length + '건', { exact: true })).toBeVisible()
      const row = page.getByRole('checkbox', { name: '행 선택' })
      await expect(row).toHaveCount(orders.length)
      await expectScreenFits(page)
      for (const name of [/붙여넣기/, /^파일 업로드$/, /우편번호 자동조회/]) {
        await expect(page.getByRole('button', { name })).toBeInViewport({ ratio: 1 })
        if (width < 640) await expectTouchTargets(page.getByRole('button', { name }), 1)
      }
      if (width < 640) await expectTouchTargets(page.getByRole('button', { name: '행 추가' }), 1)
      const table = page.locator('[data-slot=table-container]')
      if (width < 640) {
        if (orders.length) {
          const trigger = page.getByRole('button', { name: /수령인/ })
          await expectTouchTargets(row.locator('..'), 1)
          await expectTouchTargets(trigger, 1)
          await trigger.tap()
          const sheet = page.getByRole('dialog')
          await expect(sheet).toBeVisible()
          await expectScreenFits(page)
          await page.keyboard.press('Escape')
          await expect(sheet).toBeHidden()
          await expect(row).not.toBeChecked()
        }
        await expect(table).toHaveCount(0)
      } else {
        await table.evaluate((e) => {
          e.scrollLeft = e.scrollWidth
        })
        expect(await table.evaluate((e) => e.scrollLeft)).toBeGreaterThan(0)
      }
      if (orders.length) {
        await expect(row).toBeInViewport({ ratio: 1 })
        await row.tap()
        await expect(page.getByText('1건 선택')).toBeVisible()
        await expectScreenFits(page)
        const clear = page.getByRole('button', { name: '선택 해제' })
        if (width < 640) await expectTouchTargets(clear, 1)
        await expect(clear).toBeInViewport({ ratio: 1 })
        await clear.tap()
        await expect(row).not.toBeChecked()
      }
    }
  )
}

for (const [width, height] of screens) {
  test('임시 주문을 시트에서 편집하고 닫아도 입력과 상품을 유지한다 ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await openScreen(page, 'shipping', {
      '/api/sh/shipping/batches': { data: [{ id: 'draft', orderCount: 0 }] },
      '/api/sh/shipping/shipping-methods': { methods: [{ id: 'm', name: '택배' }] },
      '/api/del/channels': { channels: [{ id: 'channel', name: '테스트몰' }] },
      '/api/sh/inventory/locations': { locations: [] },
      '/api/sh/shipping/batches/draft/orders': { data: [] },
    })
    await expect(page.getByRole('button', { name: '파일 업로드' })).toBeEnabled()
    await page.getByRole('button', { name: '행 추가' }).tap()
    const sheet = page.getByRole('dialog')
    await expect(sheet).toBeVisible()
    // 배송방식·판매채널·주문 유형(교환 3단계 추가)
    await expectTouchTargets(sheet.getByRole('combobox'), 3)
    const recipient = sheet.getByRole('textbox', { name: /받는분/ })
    await expectTouchTargets(recipient, 1)
    await recipient.fill('김예시')
    const add = sheet.getByRole('button', { name: /상품 추가/ })
    await expectTouchTargets(add, 1)
    await add.tap()
    const product = sheet.getByRole('textbox', { name: /상품명/ }).first()
    await expectTouchTargets(product, 1)
    await product.fill('천연 펄프 메모지')
    await expectTouchTargets(sheet.getByLabel('수량 1'), 1)
    await expectTouchTargets(sheet.getByRole('button', { name: /미매칭/ }), 1)
    await add.tap()
    const secondDelete = sheet.getByRole('button', { name: '상품 2 삭제' })
    await expectTouchTargets(secondDelete, 1)
    await secondDelete.tap()
    await expect(secondDelete).toHaveCount(0)
    await expectTouchTargets(sheet.getByRole('button', { name: '주문 삭제' }), 1)
    const memo = sheet.getByRole('textbox', { name: /메모/ }).last()
    await expectTouchTargets(memo, 1)
    await memo.fill('가상 주문')
    await expectScreenFits(page)
    expect(await sheet.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0)
    const close = sheet.getByRole('button', { name: /닫기|Close/ }).first()
    await expectTouchTargets(close, 1)
    await close.tap()
    await expect(sheet).toBeHidden()
    const trigger = page.getByRole('button', { name: /김예시/ })
    await expectTouchTargets(trigger, 1)
    await trigger.tap()
    await expect(recipient).toHaveValue('김예시')
    await expect(product).toHaveValue('천연 펄프 메모지')
    await expect(memo).toHaveValue('가상 주문')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('checkbox', { name: '행 선택' })).toHaveCount(1)
  })
}

test('360에서 여러 주문을 선택한 상태로 마지막 주문과 행 추가까지 누를 수 있다', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 })
  const orders = Array.from({ length: 7 }, (_, i) => ({
    id: 'r' + i,
    recipientName: '수령인 ' + i,
    phone: '',
    address: '',
    items: [],
  }))
  await openScreen(page, 'shipping', {
    '/api/sh/shipping/batches': { data: [{ id: 'draft', orderCount: orders.length }] },
    '/api/sh/shipping/shipping-methods': { methods: [{ id: 'm', name: '택배' }] },
    '/api/del/channels': { channels: [{ id: 'channel', name: '테스트몰' }] },
    '/api/sh/inventory/locations': { locations: [] },
    '/api/sh/shipping/batches/draft/orders': { data: orders },
  })
  await page.getByRole('checkbox', { name: '전체 선택' }).tap()
  await expect(page.getByText('7건 선택')).toBeVisible()
  await expectTouchTargets(page.getByRole('button', { name: /수령인 6/ }), 1)
  await expectTouchTargets(page.getByRole('button', { name: '행 추가' }), 1)
})
