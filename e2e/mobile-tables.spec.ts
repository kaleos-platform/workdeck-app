import { expect, test, type Locator } from '@playwright/test'
import { expectScreenFits, expectTouchTargets, openScreen, screens } from './fixtures/mobile/screen'

async function checkTable(table: Locator, index: number) {
  const wrapper = table.locator('..')
  await expect(wrapper).toHaveAttribute('data-slot', 'table-container')
  await expect(wrapper.locator('..')).not.toHaveCSS('overflow-x', /auto|scroll/)
  for (const end of [false, true]) {
    const geometry = await table.evaluate(
      (element, { end, index }) => {
        const scroller = element.parentElement!
        scroller.scrollLeft = end ? scroller.scrollWidth : 0
        const rect = scroller.getBoundingClientRect()
        return Array.from((element as HTMLTableElement).rows, (row) => {
          const cell = row.cells[index],
            style = getComputedStyle(cell),
            id = cell.getBoundingClientRect()
          const last = row.cells[row.cells.length - 1].getBoundingClientRect()
          return {
            bg: style.backgroundColor,
            z: Number(style.zIndex),
            position: style.position,
            start: id.left - rect.left,
            right: rect.right - last.right,
            space: last.left - id.right,
            scroll: scroller.scrollLeft,
          }
        })
      },
      { end, index }
    )
    for (const row of geometry) {
      expect(row.position).toBe('sticky')
      expect(row.z).toBeGreaterThan(0)
      expect(row.bg).not.toMatch(/transparent|rgba\(|\//)
      expect(row.start).toBeGreaterThanOrEqual(-1)
      if (end) {
        if (row.scroll > 0) expect(row.start).toBeLessThanOrEqual(1)
        expect(Math.abs(row.right)).toBeLessThanOrEqual(1)
        expect(row.space).toBeGreaterThanOrEqual(0)
      }
    }
  }
}

for (const [width, height] of screens) {
  test(
    '재고 표는 상품명을 고정하고 선택과 마지막 열을 가리지 않는다 ' + width,
    async ({ page }) => {
      await page.setViewportSize({ width, height })
      const productName = '안심배송 대용량 리필용 상품 1+1 세트 2종'
      await openScreen(page, 'inventory', {
        '/api/inventory': {
          records: [
            {
              id: '1',
              optionId: '1',
              productName,
              optionName: '라벤더500ml-빅사이즈-추가구성',
              availableStock: 231,
            },
          ],
          total: 1,
        },
      })
      await expect(page.getByText(productName)).toBeVisible()
      const table = page.getByRole('table')
      await checkTable(table, 1)
      await expectTouchTargets(table.getByRole('button', { name: '제외하기' }), 1)
      await table.locator('..').evaluate((el) => {
        el.scrollLeft = 0
      })
      const checks = table.getByRole('checkbox')
      await expectTouchTargets(table.locator('label'), 2)
      await expect(checks.first()).toHaveCSS('height', '16px')
      await expect(table.locator('thead button:not([role=checkbox])')).toHaveCount(7)
      for (const sort of await table.locator('thead button:not([role=checkbox])').all()) {
        await sort.evaluate((el) => el.scrollIntoView({ inline: 'end', block: 'nearest' }))
        await expectTouchTargets(sort, 1)
      }
      await table.locator('..').evaluate((el) => {
        el.scrollLeft = 0
      })
      await expectTouchTargets(table.getByRole('button', { name: '상품명' }), 1)
      await table.locator('tbody label').tap({ position: { x: 2, y: 22 } })
      await expect(page.getByText('1개 선택')).toBeVisible()
      const clear = page.getByRole('button', { name: '선택 해제' })
      await expectTouchTargets(clear, 1)
      await clear.tap()
      await expect(checks.last()).not.toBeChecked()
      await expectScreenFits(page)
    }
  )
  test('수집 이력은 날짜와 긴 결과를 동시에 읽을 수 있다 ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await openScreen(page, 'upload', {
      '/api/collection/runs': {
        runs: [
          {
            id: 'c',
            status: 'COMPLETED',
            triggeredBy: 'MANUAL',
            createdAt: '2026-12-16T01:00:00Z',
            upload: {
              periodStart: '2026-11-10',
              periodEnd: '2026-12-10',
              insertedRows: 12345,
              duplicateRows: 321,
            },
          },
        ],
      },
    })
    const result = page.getByText(/12,345건/)
    await expect(result).toBeVisible()
    await checkTable(page.getByRole('table'), 0)
    // 결과 열이 한두 글자씩 세로로 쌓이지 않아야 한다.
    expect(await result.evaluate((el) => el.closest('td')!.clientWidth)).toBeGreaterThanOrEqual(140)
    await expectScreenFits(page)
  })
}
