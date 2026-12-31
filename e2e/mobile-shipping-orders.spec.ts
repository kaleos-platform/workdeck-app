import { expect, test, type Locator, type Page } from '@playwright/test'
import { expectScreenFits, openScreen } from './fixtures/mobile/screen'

const batch = {
  id: 'manual',
  label: '가상 배송 묶음',
  source: 'MANUAL',
  orderCount: 1,
  status: 'COMPLETED',
  completedAt: '2026-12-31T02:00:00Z',
}
const order = {
  id: 'order',
  batch,
  batchId: batch.id,
  recipientName: '테스트 수령인',
  phone: '010-0000-0000',
  address: '가상시 예시구 테스트로 123',
  orderNumber: 'TEST-1',
  orderDate: batch.completedAt,
  paymentAmount: '39000',
  items: [{ name: '가상 상품', quantity: 2 }],
}
const results = { data: [order], total: 1, batchSource: batch.source, hasMore: false }
const base = '/api/sh/shipping/'
const hint = '옆으로 밀어 더 보기'

async function openOrders(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 })
  await openScreen(page, 'shipping-orders', {
    [base + 'shipping-methods']: { methods: [] },
    '/api/del/channels': { channels: [] },
    [base + 'batches']: { data: [batch] },
    [base + 'batches/manual/orders']: results,
    [base + 'orders']: results,
  })
  // DeckShell이 없는 fixture에 펼친 사이드바 폭만 예약한다.
  await page.addStyleTag({ content: '@media(min-width:768px){main{margin-left:256px}}' })
  await expect(page.getByText(batch.label)).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
}

async function showTable(page: Page, search: boolean) {
  // 측정 직후 안내가 뒤늦게 삽입되는 회귀를 잡기 위해 첫 데이터 행부터 관찰한다.
  await page.evaluate((search) => {
    const observer = new MutationObserver(() => {
      for (const table of document.querySelectorAll('table')) {
        if (table.tHead?.rows[0].cells.length !== (search ? 7 : 10)) continue
        if (!table.querySelector('tbody td:not([colspan])')) continue
        table.dataset.firstY = String(table.getBoundingClientRect().y)
        observer.disconnect()
      }
    })
    observer.observe(document.body, { childList: true, subtree: true })
  }, search)
  if (search) await page.getByLabel('배송 데이터 검색').fill('TEST')
  else await page.getByText(batch.label).click()
  // 전체 검색의 debounce 동안 같은 주문을 보여 주는 기존 상세 표를 구분한다.
  const header = search ? '주문번호 · 주문일' : '주문번호 · 일자'
  const table = page.getByRole('table').filter({
    has: page.getByRole('columnheader', { name: header, exact: true }),
    hasText: order.recipientName,
  })
  await expect(table).toBeVisible()
  return table
}

async function expectEdges(table: Locator, left: boolean, right: boolean) {
  await expect
    .poll(() =>
      table.evaluate((el: HTMLTableElement) => {
        const frame = el.closest('[data-scroll-left]')!
        const sticky = el.tHead!.rows[0].cells.length === 10
        const visible = (node: Element, side: string) => {
          const s = getComputedStyle(node, side)
          return (
            s.content !== 'none' &&
            s.opacity === '1' &&
            s.pointerEvents === 'none' &&
            s.backgroundImage !== 'none' &&
            parseFloat(s.width) > 0
          )
        }
        const edges = (row: HTMLTableRowElement) =>
          sticky
            ? [
                visible(row.cells[0], '::after'),
                visible(row.cells[row.cells.length - 1], '::before'),
              ]
            : [visible(frame, '::before'), visible(frame, '::after')]
        return [edges(el.tHead!.rows[0]), edges(el.tBodies[0].rows[0])]
      })
    )
    .toEqual([
      [left, right],
      [left, right],
    ])
}

for (const width of [360, 390, 414, 639, 640, 768, 1024, 1280]) {
  test('배송 주문 상세와 검색의 가로 스크롤 안내 ' + width, async ({ page }) => {
    await openOrders(page, width)
    for (const search of [false, true]) {
      const table = await showTable(page, search)
      const guide = page.getByText(hint)
      await expectEdges(table, false, true)
      if (width < 640) await expect(guide).toBeVisible()
      else await expect(guide).toHaveCount(0)
      const y = () =>
        table.evaluate((el) => el.getBoundingClientRect().y - Number(el.dataset.firstY))
      expect(await y()).toBe(0)
      await expectScreenFits(page)
      const scroll = (fraction: number) =>
        table.evaluate((el, x) => {
          const box = el.parentElement!
          box.scrollLeft = (box.scrollWidth - box.clientWidth) * x
        }, fraction)
      await scroll(0.5)
      await expectEdges(table, true, true)
      if (!search && width === 360) {
        // 장식이 고정 열 버튼의 기존 클릭 영역을 가로채지 않아야 한다.
        const actions = table.locator('tbody td:last-child button')
        await expect(actions).toHaveCount(3)
        for (const button of await actions.all()) {
          await button.click({ trial: true })
        }
      }
      await scroll(1)
      await expectEdges(table, true, false)
      if (width < 640) await expect(guide).toHaveCSS('visibility', 'hidden')
      expect(await y()).toBe(0)
      await scroll(0)
      await expectEdges(table, false, true)
      if (width < 640) await expect(guide).toBeVisible()
      if (width === 1280) {
        await page.setViewportSize({ width: 1440, height: 900 })
        await expectEdges(table, false, false)
        await page.setViewportSize({ width, height: 900 })
        await expectEdges(table, false, true)
      }
    }
  })
}

test('배송 주문 로딩과 빈 결과에는 가로 안내가 없다', async ({ page }) => {
  await openOrders(page, 360)
  const guide = page.getByText(hint)
  const table = await showTable(page, false)
  await expectEdges(table, false, true)
  for (const search of [false, true]) {
    let release!: () => void
    const wait = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route(base + (search ? 'orders?*' : 'batches/manual/orders?*'), async (route) => {
      await wait
      await route.fulfill({ json: { data: [], total: 0 } })
    })
    const input = search ? page.getByLabel('배송 데이터 검색') : page.getByPlaceholder(/^주문번호/)
    await input.fill('EMPTY')
    const detail = page.locator('table').filter({ has: page.locator('td[colspan="10"]') })
    if (search) await expect(page.getByRole('table')).toHaveCount(0)
    else await expect(detail).toContainText('로딩 중')
    if (!search) await expectEdges(detail, false, false)
    await expect(guide).toHaveCount(0)
    await expect(page.locator('[data-scroll-left=true], [data-scroll-right=true]')).toHaveCount(0)
    release()
    await expect(page.getByText(search ? '검색 결과가 없습니다' : '주문이 없습니다')).toBeVisible()
    if (!search) await expectEdges(detail, false, false)
    await expect(guide).toHaveCount(0)
    await expect(page.locator('[data-scroll-left=true], [data-scroll-right=true]')).toHaveCount(0)
  }
})

test('검색 결과의 오른쪽 흐림 아래에서도 행을 열 수 있다', async ({ page }) => {
  await openOrders(page, 360)
  const table = await showTable(page, true)
  await expectEdges(table, false, true)
  const row = table.locator('tbody tr')
  const width = await table.evaluate((el) => el.parentElement!.clientWidth)
  await row.click({ position: { x: width - 6, y: 16 } })
  await expect(page.getByRole('dialog', { name: '배송 상세' })).toBeVisible()
})
