import { expect, test, type Locator, type Page } from '@playwright/test'
import { expectScreenFits, expectTouchTargets, openScreen } from './fixtures/mobile/screen'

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

async function openOrders(page: Page, width: number, payload = results) {
  await page.setViewportSize({ width, height: 900 })
  await openScreen(page, 'shipping-orders', {
    [base + 'shipping-methods']: { methods: [] },
    '/api/del/channels': { channels: [] },
    [base + 'batches']: { data: [batch] },
    [base + 'batches/manual/orders']: payload,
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
  })
  await expect(table).toContainText(order.recipientName)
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
      const actions = table.locator('tbody td:last-child button')
      const checkGap = async () => {
        if (search || width >= 640) return
        const gaps = await table.evaluate((el: HTMLTableElement) =>
          Array.from(
            el.rows,
            (row) =>
              row.cells[9].getBoundingClientRect().left - row.cells[0].getBoundingClientRect().right
          )
        )
        expect(Math.min(...gaps)).toBeGreaterThanOrEqual(width - 185)
        await expectTouchTargets(actions, 1)
      }
      if (!search && width >= 640) {
        await expect(actions).toHaveCount(3)
        for (const title of ['개인정보 보기', '수정', '배송 등록에 재등록'])
          await expect(table.getByTitle(title)).toBeVisible()
        await expect(table.getByRole('button', { name: /작업$/ })).toHaveCount(0)
      }
      if (search && width < 640) await expectTouchTargets(table.getByTitle('개인정보 보기'), 1)
      await checkGap()
      await scroll(0.5)
      await expectEdges(table, true, true)
      await checkGap()
      await scroll(1)
      await expectEdges(table, true, false)
      await checkGap()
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

const pii = { recipientName: '보기 테스트', phone: '010-0000-1111', address: '테스트로 11' }

async function mockDecrypt(page: Page) {
  let calls = 0
  await page.route(base + 'orders/order/decrypt', async (route) => {
    expect(route.request().method()).toBe('POST')
    expect(route.request().postData()).toBeNull()
    calls++
    await route.fulfill({ json: pii })
  })
  return () => calls
}

for (const naver of [false, true]) {
  test('행 메뉴 터치와 보기 전환 · ' + (naver ? 'N배송' : '일반'), async ({ page }) => {
    await openOrders(page, 390, naver ? { ...results, batchSource: 'NAVER_API' } : results)
    const calls = await mockDecrypt(page)
    const table = await showTable(page, false)
    const trigger = table.getByRole('button', { name: /작업$/ })
    const menu = page.getByRole('menu')
    for (const width of [390, 360, 414, 639]) {
      await page.setViewportSize({ width, height: 900 })
      await expectTouchTargets(trigger, 1)
      await trigger.tap()
      await expectTouchTargets(menu.getByRole('menuitem'), naver ? 1 : 3)
      await expect(menu).toBeInViewport({ ratio: 0.99 })
      await page.touchscreen.tap(8, 8)
      await expect(menu).toBeHidden()
      await expect(trigger).toBeFocused()
    }
    expect(calls()).toBe(0)
    await trigger.tap()
    await menu.getByRole('menuitem', { name: '개인정보 보기' }).tap()
    await expect(page.getByText(pii.recipientName, { exact: true })).toBeVisible()
    await expect(trigger).toBeFocused()
    await trigger.tap()
    await menu.getByRole('menuitem', { name: '개인정보 숨기기' }).tap()
    await expect(table).toContainText(order.recipientName)
    expect(calls()).toBe(1)
    await trigger.tap()
    await page.keyboard.press('Escape')
    await expect(trigger).toBeFocused()
    await trigger.tap()
    for (const width of [640, 768, 1024, 1280]) {
      await page.setViewportSize({ width, height: 900 })
      await expect(menu).toHaveCount(0)
      await expect(table.locator('tbody td:last-child button')).toHaveCount(naver ? 1 : 3)
      await expect(table.getByTitle('개인정보 보기')).toBeVisible()
    }
    await page.setViewportSize({ width: 639, height: 900 })
    await expect(trigger).toBeVisible()
    await expect(menu).toHaveCount(0)
  })
}

test('검색 개인정보 버튼은 행 상세를 열지 않는다', async ({ page }) => {
  await openOrders(page, 360)
  const calls = await mockDecrypt(page)
  const table = await showTable(page, true)
  await table.getByTitle('개인정보 보기').tap()
  await expect(table).toContainText(pii.recipientName)
  await table.getByTitle('개인정보 숨기기').tap()
  await expect(table).toContainText(order.recipientName)
  expect(calls()).toBe(1)
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

for (const outcome of ['취소', '저장', '행 소실', '조회 실패']) {
  test('수정 메뉴 포커스 · ' + outcome, async ({ page }) => {
    const other = { ...order, id: 'other', recipientName: '다른 수령인', orderNumber: 'TEST-2' }
    await openOrders(page, 360, { ...results, total: 2, data: [order, other] })
    await mockDecrypt(page)
    const table = await showTable(page, false)
    const trigger = page.getByRole('button', { name: /TEST-1.*작업$/ })
    await trigger.tap()
    await page.getByRole('menuitem', { name: '수정' }).tap()
    const dialog = page.getByRole('dialog', { name: '주문 수정' })
    await expect(dialog.locator('input').first()).toHaveValue(pii.recipientName)
    if (outcome === '취소') {
      await dialog.getByRole('button', { name: '취소' }).click()
      await expect(trigger).toBeFocused()
      return
    }
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route(base + 'orders/order', async (route) => {
      expect(route.request().method()).toBe('PATCH')
      expect(route.request().postDataJSON()).toMatchObject({
        ...pii,
        orderNumber: order.orderNumber,
      })
      await route.fulfill({ json: {} })
    })
    await page.route(base + 'batches/manual/orders?*', async (route) => {
      expect(route.request().method()).toBe('GET')
      await gate
      if (outcome === '조회 실패') return route.fulfill({ status: 500, json: {} })
      const data = outcome === '행 소실' ? [other] : [other, order]
      await route.fulfill({ json: { ...results, data, total: data.length } })
    })
    await dialog.getByRole('button', { name: '저장', exact: true }).click()
    await expect(page.getByText('로딩 중...', { exact: true })).toBeVisible()
    await expect(trigger).toHaveCount(0)
    const search = page.getByPlaceholder(/^주문번호/)
    await expect(search).not.toBeFocused()
    const outside = page.getByRole('button', { name: '7일', exact: true })
    await outside.focus()
    release()
    await expect(page.getByText(other.recipientName, { exact: true })).toBeVisible()
    if (outcome === '저장') {
      await expect(trigger).toBeFocused()
      await expect(table.locator('tbody tr').last()).toContainText(order.recipientName)
    } else {
      if (outcome === '조회 실패') await expect(page.getByText('주문 목록 조회 실패')).toBeVisible()
      else await expect(trigger).toHaveCount(0)
      await expect(outside).toBeFocused()
      await expect(search).not.toBeFocused()
    }
  })
}

test('같은 번호의 두 주문을 재등록해도 처리 중인 행은 다시 선택할 수 없다', async ({ page }) => {
  const data = ['a', 'b'].map((id) => ({ ...order, id, orderNumber: 'TEST-'.repeat(18) }))
  await openOrders(page, 360, { ...results, data, total: 2 })
  const table = await showTable(page, false)
  const calls: string[] = []
  const finish = new Map<string, () => void>()
  for (const id of ['a', 'b']) {
    await page.route(base + 'orders/' + id + '/clone', async (route) => {
      expect(route.request().method()).toBe('POST')
      expect(route.request().postData()).toBeNull()
      calls.push(id)
      await new Promise<void>((resolve) => finish.set(id, resolve))
      await route.fulfill({ status: 500, json: {} })
    })
  }
  const triggers = table.getByRole('button', { name: /작업$/ })
  const clone = page.getByRole('menuitem', { name: '배송 등록에 재등록' })
  for (const index of [0, 1]) {
    await triggers.nth(index).tap()
    await expect(page.getByRole('menu')).toBeInViewport({ ratio: 0.99 })
    await clone.tap()
    await expect(triggers.nth(index)).toBeFocused()
    await expect.poll(() => calls.length).toBe(index + 1)
  }
  await triggers.first().tap()
  await expect(clone).toBeDisabled()
  await expect(clone).toHaveCSS('height', '44px')
  finish.get('b')!()
  await expect(page.getByText('재등록 실패')).toBeVisible()
  await expect(clone).toBeDisabled()
  const box = (await clone.boundingBox())!
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
  await expect(clone).toBeDisabled()
  finish.get('a')!()
  await expect(clone).toBeEnabled()
  expect(calls).toEqual(['a', 'b'])
})
