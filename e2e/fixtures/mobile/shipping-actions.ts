import { expect, test, type Page } from '@playwright/test'
import { openScreen } from './screen'

const api = '/api/sh/shipping'
const channel = { id: 'store', name: '테스트몰' }
const options = [1, 2, 3].map((n) => ({ id: `option-${n}`, name: `옵션 ${n}`, sku: null }))
const mapping = [
  { headerName: '받는분', field: 'recipientName' },
  { headerName: '전화', field: 'phone' },
  { headerName: '주소', field: 'address' },
]
const preset = {
  id: 'preset-one',
  name: '테스트 프리셋',
  mapping,
  channelId: channel.id,
  paymentIsOrderTotal: false,
  updatedAt: '2026-12-31T00:00:00Z',
}

async function openActions(page: Page, withPreset = false) {
  await page.setViewportSize({ width: 390, height: 844 })
  const orders = {
    data: [
      {
        id: 'one',
        recipientName: '수령인',
        phone: '01012345678',
        address: '서울시 테스트로 1',
        postalCode: '01234',
        orderDate: '2026-12-31',
        shippingMethod: { id: 'delivery', name: '택배' },
        channel,
        items: [
          {
            id: 'item-one',
            name: '원본 상품',
            quantity: 2,
            optionId: null,
            listingId: null,
            fulfillments: [] as {
              optionId: string
              productName: string
              optionName: string
              quantity: number
            }[],
          },
        ],
      },
    ],
  }
  const presets = { presets: withPreset ? [preset] : [] }
  await openScreen(page, 'shipping', {
    [`${api}/batches`]: { data: [{ id: 'draft', orderCount: 1 }] },
    [`${api}/shipping-methods`]: { methods: [{ id: 'delivery', name: '택배' }] },
    '/api/del/channels': { channels: [channel] },
    '/api/channels': { channels: [channel] },
    '/api/sh/inventory/locations': { locations: [] },
    [`${api}/batches/draft/orders`]: orders,
    [`${api}/column-mapping-presets`]: presets,
    '/api/sh/products': { data: [{ id: 'product-one', name: '관리 상품', options }] },
    '/api/sh/products/listings/channel-products': { groups: [] },
  })
  await expect(page.getByRole('checkbox', { name: '행 선택' })).toHaveCount(1)
  return { orders, presets }
}

// openScreen 뒤에 등록한다. 메서드가 다르면 기존 GET mock/차단 규칙으로만 돌려보낸다.
async function mockAction(
  page: Page,
  path: string,
  method: 'PATCH' | 'POST' | 'DELETE',
  success: boolean,
  onSuccess: () => void = () => {}
) {
  const bodies: unknown[] = []
  await page.route(
    (url) => url.pathname === path,
    async (route) => {
      const request = route.request()
      if (request.method() !== method) return route.fallback()
      bodies.push(request.postData() === null ? null : request.postDataJSON())
      if (success) onSuccess()
      await route.fulfill({
        status: success ? 200 : 500,
        json: success ? { success: true } : { message: 'fixture 작업 실패' },
      })
    }
  )
  return bodies
}

async function openUpload(page: Page) {
  // POST /api/sh/shipping/import/preview만 허용한다. 파일 해석도 fixture 응답으로 끝낸다.
  await page.route(
    (url) => url.pathname === `${api}/import/preview`,
    async (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      await route.fulfill({
        json: {
          headers: mapping.map((entry) => entry.headerName),
          sampleRows: [['수령인', '01012345678', '서울시 테스트로 1']],
          totalRows: 1,
          emptyColumns: [],
        },
      })
    }
  )
  await page.getByRole('button', { name: '파일 업로드', exact: true }).click()
  const upload = page.getByRole('dialog', { name: '채널 파일 업로드', exact: true })
  await upload.locator('input[type=file]').setInputFiles({
    name: 'orders.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('받는분,전화,주소\n수령인,01012345678,서울시 테스트로 1'),
  })
  await expect(upload.getByRole('button', { name: '현재 매핑 저장' })).toBeVisible()
  return upload
}

export function registerShippingActionTests() {
  for (const success of [true, false]) {
    const result = success ? '성공' : '실패'

    test(`390 수동 옵션 3종 PATCH ${result} payload와 매칭 상태`, async ({ page }) => {
      const { orders } = await openActions(page)
      // PATCH /api/sh/shipping/orders/one/items/item-one/match
      const bodies = await mockAction(
        page,
        `${api}/orders/one/items/item-one/match`,
        'PATCH',
        success,
        () => {
          orders.data[0].items[0].fulfillments = options.map((option, i) => ({
            optionId: option.id,
            productName: '관리 상품',
            optionName: option.name,
            quantity: (i + 1) * 2,
          }))
        }
      )
      await page.getByRole('button', { name: /수령인.*편집/ }).click()
      await page.getByRole('dialog').getByRole('button', { name: '상품 옵션 매칭' }).click()
      const match = page.getByRole('dialog', { name: '상품 매칭', exact: true })
      await match.getByRole('tab', { name: '수동 입력' }).click()
      for (const option of options) {
        await match
          .getByRole('button', { name: `관리 상품 — ${option.name} 관리코드 없음` })
          .click()
      }
      const quantities = match.getByRole('spinbutton', { name: '1 주문당 수량' })
      for (let i = 0; i < 3; i++) await quantities.nth(i).fill(String(i + 1))
      await expect(match.getByText('3종 · 총 12개', { exact: true })).toBeVisible()
      await match.getByRole('button', { name: '수동 매칭 저장', exact: true }).click()
      if (success) {
        await expect(match).toBeHidden()
        const sheet = page.getByRole('dialog', { name: '수령인 · 주문 1', exact: true })
        await expect(sheet).toBeVisible()
        const summary = sheet.getByRole('button').filter({ hasText: '관리 상품 옵션 1' })
        for (let i = 0; i < 3; i++) {
          await expect(summary).toContainText(`관리 상품 옵션 ${i + 1}`)
          await expect(summary).toContainText(`/ ${(i + 1) * 2}개`)
        }
        await sheet.getByRole('button', { name: '닫기', exact: true }).click()
        await expect(page.getByRole('button', { name: /수령인.*편집/ })).not.toContainText('미매칭')
      } else {
        await expect(page.getByText('fixture 작업 실패', { exact: true })).toBeVisible()
        await expect(match).toBeVisible()
        await expect(match.getByRole('button', { name: '수동 매칭 저장' })).toBeEnabled()
        for (let i = 0; i < 3; i++) await expect(quantities.nth(i)).toHaveValue(String(i + 1))
        await match.getByRole('button', { name: '취소', exact: true }).click()
        await expect(
          page.getByRole('dialog').getByRole('button', { name: '상품 옵션 매칭' })
        ).toBeVisible()
        await page.getByRole('dialog').getByRole('button', { name: '닫기', exact: true }).click()
        await expect(page.getByRole('button', { name: /수령인.*편집/ })).toContainText('미매칭 1개')
      }
      expect(bodies).toEqual([
        {
          mode: 'manual',
          fulfillments: options.map((option, i) => ({ optionId: option.id, quantity: i + 1 })),
          saveAlias: true,
        },
      ])
      await expect(page.getByRole('checkbox', { name: '행 선택' })).toHaveCount(1)
      await expect(page.getByRole('checkbox', { name: '행 선택' })).not.toBeChecked()
    })

    test(`390 프리셋 저장 POST ${result} payload와 목록 상태`, async ({ page }) => {
      const { presets } = await openActions(page)
      // POST /api/sh/shipping/column-mapping-presets
      const bodies = await mockAction(
        page,
        `${api}/column-mapping-presets`,
        'POST',
        success,
        () => {
          presets.presets = [preset]
        }
      )
      const upload = await openUpload(page)
      await upload.getByRole('button', { name: '현재 매핑 저장' }).click()
      const save = page.getByRole('dialog', { name: '컬럼 매핑 프리셋 저장', exact: true })
      await save.getByRole('textbox', { name: '프리셋 이름' }).fill(preset.name)
      await save.getByRole('combobox', { name: '판매채널 (선택)' }).click()
      await page.getByRole('option', { name: channel.name, exact: true }).click()
      await save.getByRole('button', { name: '저장', exact: true }).click()
      await expect(
        page.getByText(success ? `프리셋 "${preset.name}" 저장 완료` : 'fixture 작업 실패', {
          exact: true,
        })
      ).toBeVisible()
      // 현재 오류 처리도 저장창은 닫는다. 업로드와 기존 매핑은 유지한다.
      await expect(save).toBeHidden()
      await expect(upload).toBeVisible()
      await expect(
        upload.locator('footer').getByText('매핑 완료 3 / 11', { exact: true })
      ).toBeVisible()
      await expect(upload.getByRole('button', { name: '현재 매핑 저장' })).toBeEnabled()
      if (success) {
        await upload.getByRole('button', { name: '프리셋 관리', exact: true }).click()
        await expect(page.getByRole('button', { name: `${preset.name} 삭제` })).toBeVisible()
      } else {
        await expect(upload.getByRole('button', { name: '프리셋 관리', exact: true })).toHaveCount(
          0
        )
      }
      expect(bodies).toEqual([
        { name: preset.name, mapping, channelId: channel.id, paymentIsOrderTotal: false },
      ])
    })

    test(`390 프리셋 삭제 DELETE ${result} 빈 payload와 목록 상태`, async ({ page }) => {
      const { presets } = await openActions(page, true)
      // DELETE /api/sh/shipping/column-mapping-presets/preset-one
      const bodies = await mockAction(
        page,
        `${api}/column-mapping-presets/${preset.id}`,
        'DELETE',
        success,
        () => {
          presets.presets = []
        }
      )
      const upload = await openUpload(page)
      await upload.getByRole('button', { name: '프리셋 관리', exact: true }).click()
      page.once('dialog', async (dialog) => {
        expect(dialog.type()).toBe('confirm')
        expect(dialog.message()).toBe(`프리셋 "${preset.name}"을 삭제하시겠습니까?`)
        await dialog.accept()
      })
      await page.getByRole('button', { name: `${preset.name} 삭제` }).click()
      await expect(
        page.getByText(success ? `프리셋 "${preset.name}" 삭제 완료` : 'fixture 작업 실패', {
          exact: true,
        })
      ).toBeVisible()
      await expect(upload).toBeVisible()
      await expect(
        upload.locator('footer').getByText('매핑 완료 3 / 11', { exact: true })
      ).toBeVisible()
      // 마지막 프리셋의 관리 Popover는 실패해도 닫힌다.
      await expect(page.getByRole('button', { name: `${preset.name} 삭제` })).toBeHidden()
      if (success) {
        await expect(upload.getByRole('button', { name: '프리셋 관리', exact: true })).toHaveCount(
          0
        )
        await expect(
          upload.getByRole('combobox').filter({ hasText: '저장된 프리셋 적용...' })
        ).toHaveCount(0)
      } else {
        await upload.getByRole('button', { name: '프리셋 관리', exact: true }).click()
        await expect(page.getByRole('button', { name: `${preset.name} 삭제` })).toBeVisible()
      }
      expect(bodies).toEqual([null])
    })

    test(`390 주문 선택 삭제 DELETE ${result} 빈 payload와 선택 상태`, async ({ page }) => {
      const { orders } = await openActions(page)
      // DELETE /api/sh/shipping/orders/one
      const bodies = await mockAction(page, `${api}/orders/one`, 'DELETE', success, () => {
        orders.data = []
      })
      const row = page.getByRole('checkbox', { name: '행 선택' })
      await row.click()
      await expect(page.getByText('1건 선택', { exact: true })).toBeVisible()
      await page.getByRole('button', { name: '선택 삭제', exact: true }).click()
      const confirm = page.getByRole('dialog', { name: '선택 삭제', exact: true })
      await expect(confirm).toBeVisible()
      expect(bodies).toEqual([])
      await confirm.getByRole('button', { name: '삭제', exact: true }).click()
      await expect(
        page.getByText(success ? '1건 삭제 완료' : '1건 삭제 실패', { exact: true })
      ).toBeVisible()
      await expect(confirm).toBeHidden()
      await expect(page.getByText('1건 선택', { exact: true })).toBeHidden()
      await expect(page.getByRole('button', { name: '선택 삭제', exact: true })).toBeHidden()
      await expect(row).toHaveCount(success ? 0 : 1)
      await expect(page.getByRole('button', { name: /수령인.*편집/ })).toHaveCount(success ? 0 : 1)
      if (!success) await expect(row).not.toBeChecked()
      expect(bodies).toEqual([null])
    })
  }
}
