import { expect, test, type Locator, type Page } from '@playwright/test'
import { registerShippingActionTests } from './fixtures/mobile/shipping-actions'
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
        await expect(page.getByRole('button', { name })).toBeInViewport({ ratio: 0.999 })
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
        await expect(row).toBeInViewport({ ratio: 0.999 })
        await row.tap()
        await expect(page.getByText('1건 선택')).toBeVisible()
        await expectScreenFits(page)
        const clear = page.getByRole('button', { name: '선택 해제' })
        if (width < 640) await expectTouchTargets(clear, 1)
        await expect(clear).toBeInViewport({ ratio: 0.999 })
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
  await expect(page.getByRole('checkbox', { name: '행 선택' })).toHaveCount(7)
  await page.getByRole('checkbox', { name: '전체 선택' }).tap()
  await expect(page.getByText('7건 선택')).toBeVisible()
  await expectTouchTargets(page.getByRole('button', { name: /수령인 6/ }), 1)
  await expectTouchTargets(page.getByRole('button', { name: '행 추가' }), 1)
})

const headers =
  '받는분 전화 주소 우편번호 배송메시지 주문일자 주문번호 결제금액 상품명 수량 메모'.split(' ')
const row = [
  '김예시',
  '010-0000-0000',
  '가상시 예시구 테스트로 123번길 45 가상아파트 101동 1001호',
  '00000',
  '부재 시 문 앞에 놓아주세요',
  '2026-12-31',
  'TEST-20261231-0001',
  '39000',
  '프리미엄 오버핏 코튼 셔츠 아이보리 XL 두 장 세트',
  '2',
  '검수용',
]
const shipping = '/api/sh/shipping'

async function startRegistration(page: Page, matched = true) {
  const method = { id: 'm', name: '일반 택배' }
  const channel = { id: 'c', name: matched ? '예시몰' : '아주 긴 판매채널 이름 '.repeat(8) }
  const item = {
    id: 'i',
    name: matched ? row[8] : row[8].repeat(7),
    quantity: 2,
    optionId: matched ? 'o' : null,
  }
  const order = {
    id: 'one',
    recipientName: row[0],
    phone: row[1],
    address: row[2],
    shippingMethod: method,
    channel,
    items: [item],
  }
  await openScreen(page, 'shipping', {
    [shipping + '/batches']: { data: [{ id: 'draft', orderCount: 1 }] },
    [shipping + '/shipping-methods']: { methods: [method] },
    '/api/del/channels': { channels: [channel] },
    '/api/channels': { channels: [channel] },
    '/api/sh/inventory/locations': { locations: [] },
    [shipping + '/batches/draft/orders']: { data: [order] },
    [shipping + '/column-mapping-presets']: { presets: [] },
    '/api/sh/products/listings/channel-products': { groups: [] },
    '/api/sh/products': {
      data: [
        {
          id: 'product',
          name: '가상 코튼 셔츠',
          options: [1, 2, 3].map((i) => ({
            id: String(i),
            name: '아이보리 XL ' + i,
            sku: 'TEST' + i,
          })),
        },
      ],
    },
  })
  await page.addStyleTag({ content: '[data-react-grab]{display:none!important}' })
  await expect(page.getByRole('checkbox', { name: '행 선택' })).toHaveCount(1)
}

async function expectFrame(dialog: Locator) {
  // WebKit의 부분 픽셀 반올림을 허용하고 버튼 경계는 아래에서 직접 비교한다.
  await expect(dialog).toBeInViewport({ ratio: 0.999 })
  await expect
    .poll(() =>
      dialog.evaluate((e) => {
        const regions = [
          e,
          ...e.querySelectorAll('[data-slot=dialog-header], [data-slot=dialog-footer], footer'),
        ]
        return Math.max(...regions.map((region) => region.scrollWidth - region.clientWidth))
      })
    )
    .toBe(0)
  await expect(
    dialog.locator('[data-slot=dialog-footer] button, footer button').first()
  ).toBeVisible()
  for (const button of await dialog
    .locator('[data-slot=dialog-footer] button, footer button')
    .all()) {
    await expect(button).toBeInViewport({ ratio: 0.999 })
    await expect
      .poll(() =>
        button.evaluate((el) => {
          const b = el.getBoundingClientRect()
          const d = el.closest('[role=dialog]')!.getBoundingClientRect()
          return (
            b.top >= d.top &&
            b.bottom <= d.bottom &&
            b.left >= d.left &&
            b.right <= d.right &&
            el.scrollWidth <= el.clientWidth &&
            (el.matches(':disabled') ||
              [0.1, 0.5, 0.9].every((x) =>
                [0.2, 0.8].every((y) =>
                  el.contains(document.elementFromPoint(b.x + b.width * x, b.y + b.height * y))
                )
              ))
          )
        })
      )
      .toBe(true)
  }
  // 공용 닫기는 16px 아이콘 밖의 가상 영역까지 실제로 눌리는지만 확인한다.
  const close = dialog.locator('[data-slot=dialog-close]')
  if (await close.count())
    await expect
      .poll(() =>
        close.evaluate((el) => {
          const b = el.getBoundingClientRect()
          return [
            [0, 0],
            [0, -21],
            [0, 21],
            [-21, 0],
            [21, 0],
          ].every(([dx, dy]) =>
            el.contains(document.elementFromPoint(b.x + b.width / 2 + dx, b.y + b.height / 2 + dy))
          )
        })
      )
      .toBe(true)
}

async function expectPreview(table: Locator, numbered = false) {
  const widths = await table.evaluate((el, numbered) => {
    const cells = [...el.querySelectorAll('thead th')]
    const first = cells[0].getBoundingClientRect().left
    const viewport = el.getBoundingClientRect()
    const frame = el.closest('[role=dialog]')!
    const bounds = frame.getBoundingClientRect()
    const footer = frame.querySelector('[data-slot=dialog-footer], footer')!
    const start = footer.getBoundingClientRect()
    const phone = cells[Number(numbered) + 1].getBoundingClientRect()
    const end = el.scrollWidth - el.clientWidth
    el.scrollLeft = el.scrollWidth
    const last = cells[cells.length - 1].getBoundingClientRect()
    const result = {
      end,
      moved: el.scrollLeft,
      inside: viewport.left >= bounds.left && viewport.right <= bounds.right,
      phoneVisible: phone.right <= viewport.right + 1,
      last: Math.max(
        last.right - viewport.right,
        cells[0].getBoundingClientRect().right - last.left
      ),
      footerDrift: Math.max(
        Math.abs(footer.getBoundingClientRect().left - start.left),
        Math.abs(footer.getBoundingClientRect().top - start.top)
      ),
      drift: Math.abs(first - cells[0].getBoundingClientRect().left),
      columns: cells.map((c) => c.getBoundingClientRect().width),
    }
    el.scrollLeft = 0
    return result
  }, numbered)
  expect(widths.inside).toBe(true)
  expect(widths.phoneVisible).toBe(true)
  expect(widths.footerDrift).toBe(0)
  expect(widths.columns).toHaveLength(headers.length + Number(numbered))
  expect(Math.abs(widths.moved - widths.end)).toBeLessThanOrEqual(1)
  expect(widths.last).toBeLessThanOrEqual(1)
  expect(widths.drift).toBeLessThanOrEqual(1)
  const cols = widths.columns.slice(Number(numbered))
  // 대표값이 들어갈 최소 폭을 지켜 한글 세로 쌓임과 열 압축을 잡는다.
  for (const [index, min] of [
    [0, 40],
    [1, 86],
    [2, 180],
    [8, 160],
    [9, 32],
  ])
    expect(cols[index]).toBeGreaterThanOrEqual(min)
  if ((table.page().viewportSize()?.width ?? 0) < 640) expect(widths.end).toBeGreaterThan(0)
}

for (const [width, height] of [
  [360, 800],
  [390, 844],
  [414, 896],
  [1280, 844],
]) {
  test('배송 파일 창과 다운로드 전체 노출 ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await startRegistration(page)
    const dialog = page.getByRole('dialog')
    for (const count of [1, 3]) {
      const methods = Array.from({ length: count }, (_, i) => ({
        shippingMethodId: 'm' + i,
        methodName: '가상 택배 ' + i,
        splitMode: 'order',
        totalOrders: 5,
        totalRows: 5,
        headers,
        columnFields: headers.map((column, i) => ({
          column,
          field: [
            'recipientName',
            'phone',
            'fullAddress',
            'postalCode',
            'deliveryMessage',
            'orderDate',
            'orderNumber',
            null,
            'productName',
            'productQuantity',
            null,
          ][i],
        })),
        sampleRows: Array(5).fill(Object.fromEntries(headers.map((key, j) => [key, row[j]]))),
      }))
      await page.route(
        shipping + '/generate-file/bundle',
        (route) => {
          expect(route.request().method()).toBe('POST')
          expect(route.request().postDataJSON()).toEqual({ batchId: 'draft', preview: true })
          return route.fulfill({ json: { methods, totalOrders: 5 * count, methodCount: count } })
        },
        { times: 1 }
      )
      await page.getByRole('button', { name: '배송 파일 생성' }).click()
      const tables = dialog.locator('[data-slot=table-container]')
      if (width < 640) {
        await expect(tables).toHaveCount(0)
        const triggers = dialog.getByRole('button', { name: /가상 택배/ })
        await expect(triggers).toHaveCount(count)
        await expect(triggers.first()).toHaveAttribute('aria-expanded', 'true')
        await expectTouchTargets(triggers, count)
        const cards = dialog.getByRole('article')
        await expect(cards).toHaveCount(5)
        for (const value of [row[0], row[1], row[2], row[8], '× 2'])
          await expect(cards.first()).toContainText(value)
        const details = cards.first().getByRole('button', { name: '출력 열 전체 보기' })
        await expectTouchTargets(details, 1)
        await details.click()
        await expect(cards.first().locator('dd')).toHaveText(row)
        await expectFrame(dialog)
        if (count === 3) {
          await triggers.nth(1).click()
          await expect(triggers.first()).toHaveAttribute('aria-expanded', 'false')
          await expect(triggers.nth(1)).toHaveAttribute('aria-expanded', 'true')
          await expect(cards).toHaveCount(5)
          await expect(triggers.nth(1)).toBeInViewport({ ratio: 0.999 })
          await expect(cards.first()).toBeInViewport({ ratio: 0.999 })
        }
        if (width === 390 && count === 1) {
          await page.setViewportSize({ width: 639, height: 480 })
          await expectFrame(dialog)
          await page.setViewportSize({ width: 640, height })
          await expectPreview(tables.first(), true)
          await page.setViewportSize({ width, height })
          await expect(cards).toHaveCount(5)
        }
      } else {
        await expect(tables).toHaveCount(count)
        for (const table of await tables.all()) await expectPreview(table, true)
      }
      await expectFrame(dialog)
      const download = dialog.getByRole('button', { name: count === 1 ? /xlsx/ : /zip/ })
      await expect(download).toBeEnabled()
      if (width < 640) await expectTouchTargets(download, 1)
      if (count === 3 || width === 390) {
        await page.route(
          shipping + '/generate-file/bundle',
          (route) => {
            expect(route.request().method()).toBe('POST')
            expect(route.request().postDataJSON()).toEqual({ batchId: 'draft' })
            return route.fulfill({
              body: 'fixture',
              headers: {
                'Content-Disposition':
                  count === 3
                    ? 'attachment; filename="orders.zip"'
                    : 'attachment; filename="orders.xlsx"',
              },
            })
          },
          { times: 1 }
        )
        const [file] = await Promise.all([page.waitForEvent('download'), download.click()])
        expect(file.suggestedFilename()).toBe(count === 3 ? 'orders.zip' : 'orders.xlsx')
        await expect(page.getByRole('dialog', { name: '처리 완료' })).toBeVisible()
      }
      await dialog.getByRole('button', { name: '취소' }).click()
      await expect(dialog).toBeHidden()
    }
  })
  test('붙여넣기·업로드 표와 매핑 조작부 ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await startRegistration(page)
    const dialog = page.getByRole('dialog')
    await page.getByRole('button', { name: /붙여넣기/ }).click()
    await dialog.locator('textarea').fill(row.join('\t'))
    if (width < 640) {
      await page.setViewportSize({ width, height: height - 320 })
      await dialog.locator('textarea').scrollIntoViewIfNeeded()
      await expect(dialog.locator('textarea')).toBeInViewport({ ratio: 0.999 })
      await expectFrame(dialog)
      await page.setViewportSize({ width, height })
    }
    await dialog.getByRole('button', { name: '미리보기' }).click()
    await expectFrame(dialog)
    if (width < 640) {
      await expect(dialog.getByRole('table')).toHaveCount(0)
      const card = dialog.getByRole('article', { name: '미리보기 1행' })
      for (const value of [row[0], row[1], row[2], row[8]]) await expect(card).toContainText(value)
      await expectTouchTargets(dialog.locator('button:not([data-slot=dialog-close])'), 4)
      await card.getByRole('button', { name: '상세 보기' }).click()
      await expect(card.getByText(row[6])).toBeVisible()
      await expectFrame(dialog)
      await dialog.getByRole('button', { name: '붙여넣은 데이터 수정' }).click()
      await expect(dialog.locator('textarea')).toHaveValue(row.join('\t'))
      await expect(dialog.getByRole('button', { name: '1건 추가' })).toBeDisabled()
    } else await expectPreview(dialog.locator('[data-slot=table-container]'))
    await dialog.getByRole('button', { name: '취소' }).click()
    await page.route(shipping + '/import/preview', (route) => {
      expect(route.request().method()).toBe('POST')
      expect(route.request().postDataBuffer()?.includes('test.csv')).toBe(true)
      return route.fulfill({
        json: {
          headers,
          sampleRows: [row],
          totalRows: 1,
          emptyColumns: [],
          duplicateCount: 1,
          duplicateOrderNumbers: [row[6]],
        },
      })
    })
    await page.evaluate(
      ({ headers, row }) =>
        sessionStorage.setItem(
          'del:upload:draft',
          JSON.stringify({
            fileName: 'demo.csv',
            preview: { headers, sampleRows: [row], totalRows: 1, emptyColumns: [] },
            mapping: {},
          })
        ),
      { headers, row }
    )
    await page.getByRole('button', { name: '파일 업로드' }).click()
    const warnings = dialog.locator('footer .text-destructive')
    await expect(warnings).toHaveCount(3)
    await expectFrame(dialog)
    for (const warning of await warnings.all()) {
      expect(
        await warning.evaluate(
          (el) => el.clientHeight / parseFloat(getComputedStyle(el).lineHeight)
        )
      ).toBeLessThanOrEqual(2)
    }
    await dialog.getByRole('button', { name: '다른 파일 업로드' }).click()
    await dialog
      .locator('input[type=file]')
      .setInputFiles({ name: 'test.csv', mimeType: 'text/csv', buffer: Buffer.from(row.join(',')) })
    await expect(dialog.getByText('컬럼 매핑', { exact: true })).toBeVisible()
    await expectFrame(dialog)
    if (width < 640) {
      await expect(dialog.getByRole('table')).toHaveCount(0)
      await expect(dialog.getByRole('button', { name: '샘플 검토' })).toBeDisabled()
      await expectTouchTargets(dialog.getByRole('button', { name: /매핑 제거/ }), 3)
      await dialog.getByRole('button', { name: /선택 항목/ }).click()
    } else await expectPreview(dialog.locator('[data-slot=table-container]'))
    const back = dialog.getByRole('button', { name: '배송 등록' })
    const remove = dialog.getByRole('button', { name: '임시저장 삭제' })
    await expect
      .poll(async () => {
        const a = (await back.boundingBox())!,
          b = (await remove.boundingBox())!
        return a.x + a.width <= b.x || a.y + a.height <= b.y
      })
      .toBe(true)
    await dialog.getByRole('combobox').filter({ hasText: '지정 안 함' }).first().click()
    await page.getByRole('option', { name: '예시몰' }).click()
    const label = dialog.locator('label').filter({ hasText: '판매채널' }).first()
    await expect
      .poll(() =>
        label.evaluate((e) => e.clientHeight / parseFloat(getComputedStyle(e).lineHeight))
      )
      .toBeLessThanOrEqual(1.1)
    if (width < 640) {
      await expectTouchTargets(dialog.getByRole('button', { name: /매핑 제거/ }), 11)
      await dialog.getByRole('button', { name: '샘플 검토', exact: true }).click()
    }
    await expect(dialog.getByText('이미 등록된 주문번호 1건')).toBeVisible()
    const policy = dialog.getByRole('group', { name: '중복 주문 처리' })
    await expect(policy.getByRole('button', { name: '건너뛰기' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    await expectFrame(dialog)
    if (width < 640) await expectTouchTargets(policy.getByRole('button'), 2)
    await policy.getByRole('button', { name: '그래도 등록' }).click()
    await expect(policy.getByRole('button', { name: '그래도 등록' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    if (width < 640) {
      await expect(dialog.getByRole('article')).toContainText(row[8])
      await expect(dialog.getByRole('button', { name: '다음 주문' })).toBeDisabled()
      await expect(dialog.getByRole('button', { name: '이전 주문' })).toBeDisabled()
      await dialog.getByRole('button', { name: '상세 보기' }).click()
      await expect(dialog.getByRole('article')).toContainText(row[10])
      await expectFrame(dialog)
      await dialog.getByRole('button', { name: '매핑으로 돌아가기' }).click()
      await expect(dialog.getByText('필수 3 / 3')).toBeVisible()
      await expect(dialog.getByRole('button', { name: /매핑 제거/ })).toHaveCount(11)
      await dialog.getByRole('button', { name: '샘플 검토', exact: true }).click()
      await expect(policy.getByRole('button', { name: '건너뛰기' })).toHaveAttribute(
        'aria-pressed',
        'true'
      )
    }
    await page.route(
      shipping + '/import',
      (route) => {
        expect(route.request().method()).toBe('POST')
        const body = route.request().postDataBuffer()?.toString() ?? ''
        expect(body).toContain('name="duplicatePolicy"\r\n\r\n' + (width < 640 ? 'skip' : 'allow'))
        return route.fulfill({
          json: {
            created: width < 640 ? 0 : 1,
            skippedCount: width < 640 ? 1 : 0,
            errorCount: 0,
            errors: [],
          },
        })
      },
      { times: 1 }
    )
    await dialog.getByRole('button', { name: '1건 가져오기' }).click()
    await expect(page.getByRole('dialog', { name: '가져오기 완료' })).toBeVisible()
  })
  test('긴 상품명과 채널·옵션 3종·키보드 축소 ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await startRegistration(page, false)
    if (width < 640) await page.getByRole('button', { name: /김예시/ }).click()
    await page.getByRole('button', { name: '상품 옵션 매칭' }).click()
    const dialog = page.getByRole('dialog', { name: '상품 매칭' })
    await dialog.getByRole('tab', { name: '수동 입력' }).click()
    for (const id of [1, 2, 3])
      await dialog.getByRole('button', { name: new RegExp('TEST' + id) }).click()
    await expectFrame(dialog)
    const save = dialog.getByRole('button', { name: '수동 매칭 저장' })
    await expect(save).toBeEnabled()
    if (width < 640) {
      const name = dialog.locator('li').first().getByText('가상 코튼 셔츠', { exact: true })
      await expect(name).toBeVisible()
      expect(await name.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0)
      const quantities = dialog.getByRole('spinbutton', { name: '1 주문당 수량' })
      expect((await name.boundingBox())!.width).toBeGreaterThanOrEqual(93)
      expect((await name.boundingBox())!.y).toBeLessThan(
        (await quantities.first().boundingBox())!.y
      )
      await expectTouchTargets(quantities, 3)
      await expectTouchTargets(dialog.getByRole('button', { name: '수량 증가' }), 3)
      await expectTouchTargets(dialog.getByRole('button', { name: '삭제', exact: true }), 3)
      // 버튼 탭 시 포커스가 이동하지 않는 엔진에서도 검색으로 돌아오는 동작을 재현한다.
      await save.focus()
      await page.setViewportSize({ width, height: height - 320 })
      const search = dialog.getByRole('textbox').first()
      // 강제 중앙 정렬 없이 포커스 이동만으로 입력과 3px 포커스 링이 보여야 한다.
      await search.focus()
      await expect(search).toBeFocused()
      await expect(search).toBeInViewport({ ratio: 0.999 })
      await expect
        .poll(() =>
          search.evaluate((input) => {
            const box = input.getBoundingClientRect()
            const body = input.closest('.overflow-y-auto')!.getBoundingClientRect()
            return Math.min(box.top - body.top, body.bottom - box.bottom)
          })
        )
        .toBeGreaterThanOrEqual(3)
      await expectFrame(dialog)
      await expect(save).toBeInViewport({ ratio: 0.999 })
      await page.setViewportSize({ width, height: 320 })
      // 최종 90dvh 높이에서도 직접 스크롤하지 않고 검색과 하단 조작부가 보이는지 확인한다.
      await expect.poll(async () => (await dialog.boundingBox())!.height).toBeLessThanOrEqual(288)
      await expect(search).toBeFocused()
      await expectFrame(dialog)
      await expect(search).toBeInViewport({ ratio: 0.999 })
      await dialog.getByRole('button', { name: '취소' }).click()
      await expect(dialog).toBeHidden()
    }
  })
}

test('선택 배송파일 알림은 작업 바 위에 표시한다', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  await startRegistration(page)
  await page.route(shipping + '/generate-file/bundle', (route) => {
    expect(route.request().method()).toBe('POST')
    expect(route.request().postDataJSON()).toEqual({ batchId: 'draft', selectedOrderIds: ['one'] })
    return route.fulfill({ body: 'test' })
  })
  await page.getByRole('checkbox', { name: '전체 선택' }).click()
  await page.getByRole('button', { name: '선택 배송파일' }).click()
  const toast = page.locator('[data-sonner-toast]').filter({ hasText: '다운로드되었습니다' })
  await expect(toast).toBeVisible()
  const bar = page.getByText('1건 선택')
  await expect
    .poll(async () => {
      const t = (await toast.boundingBox())!
      return (await bar.boundingBox())!.y - t.y - t.height
    })
    .toBeGreaterThanOrEqual(8)
})

registerShippingActionTests()

test('붙여넣기 639↔640은 동일한 10행 미리보기에서 전체 11건을 한 번 추가한다', async ({ page }) => {
  await page.setViewportSize({ width: 639, height: 850 })
  await startRegistration(page)
  await page.getByRole('button', { name: /붙여넣기/ }).click()
  const dialog = page.getByRole('dialog')
  await dialog.locator('textarea').fill(Array(11).fill(row.join('\t')).join('\n'))
  await dialog.getByRole('button', { name: '미리보기' }).click()
  await expect(dialog.getByRole('article')).toHaveCount(10)
  await page.setViewportSize({ width: 640, height: 850 })
  await expect(dialog.getByRole('article')).toHaveCount(0)
  await expect(dialog.locator('tbody tr')).toHaveCount(10)
  await expectPreview(dialog.locator('[data-slot=table-container]'))
  await page.setViewportSize({ width: 639, height: 850 })
  await expect(dialog.getByRole('article')).toHaveCount(10)
  await dialog.getByRole('button', { name: '11건 추가' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('checkbox', { name: '행 선택' })).toHaveCount(12)
})

test('파일 업로드 639↔640에서 원본 샘플 5행만 이동하고 가져오기 10건은 확정 전 전송하지 않는다', async ({
  page,
}) => {
  await page.setViewportSize({ width: 639, height: 800 })
  await startRegistration(page)
  let previews = 0
  let imports = 0
  await page.route(shipping + '/import/preview', (route) => {
    expect(route.request().method()).toBe('POST')
    previews++
    if (previews > 1) expect(route.request().postDataBuffer()?.includes('columnMapping')).toBe(true)
    return route.fulfill({
      json: {
        headers,
        sampleRows: Array.from({ length: 5 }, (_, i) => ['가상' + (i + 1), ...row.slice(1)]),
        totalRows: 10,
        duplicateCount: 0,
        duplicateOrderNumbers: [],
        emptyColumns: [],
      },
    })
  })
  await page.route(shipping + '/import', (route) => {
    imports++
    return route.abort()
  })
  await page.getByRole('button', { name: '파일 업로드' }).click()
  const dialog = page.getByRole('dialog')
  await dialog
    .locator('input[type=file]')
    .setInputFiles({ name: 'orders.csv', mimeType: 'text/csv', buffer: Buffer.from(row.join(',')) })
  await dialog.getByRole('combobox').filter({ hasText: '지정 안 함' }).first().click()
  await page.getByRole('option', { name: '예시몰' }).click()
  await dialog.getByRole('button', { name: '샘플 검토', exact: true }).click()
  await expect(dialog.getByText('샘플 1 / 5')).toBeVisible()
  const next = dialog.getByRole('button', { name: '다음 주문' })
  await next.click()
  await expect(dialog.getByRole('article')).toContainText('가상2')
  await page.setViewportSize({ width: 640, height: 800 })
  await expectPreview(dialog.locator('[data-slot=table-container]'))
  await page.setViewportSize({ width: 639, height: 480 })
  await expect(dialog.getByText('샘플 2 / 5')).toBeVisible()
  await expectFrame(dialog)
  for (let i = 0; i < 3; i++) await next.click()
  await expect(next).toBeDisabled()
  await dialog.getByRole('button', { name: '이전 주문' }).click()
  await expect(dialog.getByRole('article')).toContainText('가상4')
  await expect(dialog.getByRole('button', { name: '10건 가져오기' })).toBeEnabled()
  await dialog.getByRole('button', { name: '매핑으로 돌아가기' }).click()
  await expect(dialog.getByRole('combobox').filter({ hasText: '예시몰' })).toBeVisible()
  expect(previews).toBe(2)
  expect(imports).toBe(0)
})
