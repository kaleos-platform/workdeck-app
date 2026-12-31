import { expect, test, type Locator, type Page, type Request } from '@playwright/test'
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
const preview = {
  headers: mapping.map((entry) => entry.headerName),
  sampleRows: [['수령인', '01012345678', '서울시 테스트로 1']],
  totalRows: 1,
  emptyColumns: [],
}
const encryptedFile = {
  name: 'protected.xlsx',
  mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  buffer: Buffer.from('암호화 파일 fixture — 파일 해석은 preview mock에서 처리'),
}
const draftKey = 'del:upload:draft'

async function openActions(page: Page, withPreset = false, width = 390) {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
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
  // 개발 전용 오버레이가 하단의 매핑 복귀 버튼을 가리지 않게 한다.
  await page.addStyleTag({ content: '[data-react-grab]{display:none!important}' })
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

async function openUpload(page: Page, totalRows = 1) {
  // POST /api/sh/shipping/import/preview만 허용한다. 파일 해석도 fixture 응답으로 끝낸다.
  await page.route(
    (url) => url.pathname === `${api}/import/preview`,
    async (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      await route.fulfill({
        json: { ...preview, totalRows },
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

async function selectChannel(page: Page, upload: Locator) {
  await upload.getByRole('combobox').filter({ hasText: '지정 안 함' }).click()
  await page.getByRole('option', { name: channel.name, exact: true }).click()
}

async function readForm(request: Request) {
  const form = await new Response(request.postData(), {
    headers: { 'Content-Type': request.headers()['content-type'] },
  }).formData()
  return Object.fromEntries(
    [...form].filter((entry): entry is [string, string] => typeof entry[1] === 'string')
  )
}

export function registerShippingActionTests() {
  for (const width of [390, 1280]) {
    test(`${width} 복원한 다중 열·고정 날짜·주문 총액은 최종 확정 때만 그대로 보낸다`, async ({
      page,
    }) => {
      await openActions(page, false, width)
      const columns = { recipientName: [0], phone: [1], address: [2], paymentAmount: [4, 3] }
      const orderDateFixed = '2026-12-31'
      const imported: Record<string, string>[] = []
      await page.route(
        (url) => url.pathname === api + '/import',
        async (route) => {
          const request = route.request()
          if (request.method() !== 'POST') return route.fallback()
          expect(request.postDataBuffer()?.includes('multi.csv')).toBe(true)
          imported.push(await readForm(request))
          await route.fulfill({ json: { created: 1, errorCount: 0, errors: [] } })
        }
      )
      const headers = [...preview.headers, '금액 A', '금액 B']
      const sample = [...preview.sampleRows[0], '10', '20']
      await page.evaluate(({ key, draft }) => sessionStorage.setItem(key, JSON.stringify(draft)), {
        key: draftKey,
        draft: {
          fileName: 'multi.csv',
          fileBase64:
            'data:text/csv;base64,' + Buffer.from([headers, sample].join('\n')).toString('base64'),
          encrypted: false,
          preview: { ...preview, headers, sampleRows: [sample] },
          mapping: columns,
          orderDateFixed,
          paymentIsOrderTotal: true,
        },
      })
      await page.getByRole('button', { name: '파일 업로드', exact: true }).click()
      const upload = page.getByRole('dialog', { name: '채널 파일 업로드' })
      await selectChannel(page, upload)
      if (width < 640) {
        const review = upload.getByRole('button', { name: '샘플 검토', exact: true })
        await review.click()
        await upload.getByRole('button', { name: '상세 보기' }).click()
        await expect(upload.getByText('20 / 10', { exact: true })).toBeVisible()
        await upload.getByRole('button', { name: '매핑으로 돌아가기' }).click()
        await review.click()
      }
      expect(imported).toHaveLength(0)
      await upload.getByRole('button', { name: '1건 가져오기', exact: true }).click()
      await expect(upload).toBeHidden()
      expect(imported).toHaveLength(1)
      expect(imported[0]).toMatchObject({ batchId: 'draft', channelId: channel.id })
      expect(JSON.parse(imported[0].columnMapping)).toEqual({
        ...columns,
        orderDate: { fixed: orderDateFixed },
        paymentIsOrderTotal: true,
      })
      expect(await page.evaluate((key) => sessionStorage.getItem(key), draftKey)).toBeNull()
    })

    test(`${width} 부분 성공 후 실패한 원본 행만 수정하여 재시도`, async ({ page }) => {
      await openActions(page, false, width)
      const forms: Record<string, string>[] = []
      await page.route(
        (url) => url.pathname === `${api}/import`,
        async (route) => {
          if (route.request().method() !== 'POST') return route.fallback()
          forms.push(await readForm(route.request()))
          expect(forms.length).toBeLessThanOrEqual(2)
          await route.fulfill({
            json:
              forms.length === 1
                ? {
                    created: 1,
                    errorCount: 1,
                    errors: [{ row: 3, message: '주문일자를 확인해 주세요' }],
                    retryRows: [3, 4],
                    retryFileId: 'a'.repeat(64),
                  }
                : { created: 2, errorCount: 0, errors: [] },
          })
        }
      )
      const upload = await openUpload(page, 3)
      if (width < 640) {
        await selectChannel(page, upload)
        await upload.getByRole('button', { name: '샘플 검토', exact: true }).click()
        await expect(
          upload.getByText('주문일자 열을 연결하거나 고정 날짜를 지정해 주세요')
        ).toBeInViewport()
        expect(forms).toHaveLength(0)
      }
      await upload.getByRole('button', { name: '고정 날짜', exact: true }).click()
      await upload.locator('input[type=date]').fill('2026-12-30')
      if (width >= 640) await selectChannel(page, upload)
      if (width < 640) await upload.getByRole('button', { name: '샘플 검토', exact: true }).click()
      await upload.getByRole('button', { name: '3건 가져오기', exact: true }).click()
      await page.getByRole('button', { name: '매핑 수정', exact: true }).click()
      await expect(upload.getByText('1건은 이미 등록됨', { exact: true })).toBeVisible()
      await upload.locator('input[type=date]').fill('2026-12-31')
      if (width < 640) await upload.getByRole('button', { name: '샘플 검토', exact: true }).click()
      await upload.getByRole('button', { name: '실패한 2행 다시 가져오기', exact: true }).click()
      await expect(upload).toBeHidden()
      await expect(page.getByText('3건 가져오기 완료', { exact: true })).toBeVisible()
      expect(forms).toHaveLength(2)
      expect(forms[0]).not.toHaveProperty('retryRows')
      expect(forms[1]).toMatchObject({
        batchId: 'draft',
        channelId: channel.id,
        retryRows: '[3,4]',
        retryFileId: 'a'.repeat(64),
      })
      expect(JSON.parse(forms[0].columnMapping).orderDate).toEqual({ fixed: '2026-12-30' })
      expect(JSON.parse(forms[1].columnMapping)).toEqual({
        recipientName: [0],
        phone: [1],
        address: [2],
        orderDate: { fixed: '2026-12-31' },
      })
    })

    test(`${width} 암호화 draft 복원 후 비밀번호 재검증과 자동 가져오기`, async ({ page }) => {
      await openActions(page, false, width)
      const previewForms: Record<string, string>[] = []
      const importForms: Record<string, string>[] = []
      const password = 'fixture-correct-password'
      const wrongPassword = 'fixture-wrong-password'
      await page.route(
        (url) => url.pathname === `${api}/import/preview`,
        async (route) => {
          if (route.request().method() !== 'POST') return route.fallback()
          const form = await readForm(route.request())
          previewForms.push(form)
          await route.fulfill(
            form.password === password
              ? { json: preview }
              : {
                  status: 422,
                  json: {
                    code: form.password ? 'WRONG_PASSWORD' : 'ENCRYPTED_FILE_PASSWORD_REQUIRED',
                  },
                }
          )
        }
      )
      await page.route(
        (url) => url.pathname === `${api}/import`,
        async (route) => {
          if (route.request().method() !== 'POST') return route.fallback()
          importForms.push(await readForm(route.request()))
          expect(importForms).toHaveLength(1)
          await route.fulfill({ json: { created: 1, errorCount: 0, errors: [] } })
        }
      )
      await page.getByRole('button', { name: '파일 업로드', exact: true }).click()
      const upload = page.getByRole('dialog', { name: '채널 파일 업로드', exact: true })
      const prompt = page.getByRole('dialog', { name: '비밀번호로 보호된 파일', exact: true })
      await upload.locator('input[type=file]').setInputFiles(encryptedFile)
      await prompt.getByLabel('비밀번호', { exact: true }).fill(password)
      await prompt.getByRole('button', { name: '확인', exact: true }).click()
      await expect(upload.getByRole('button', { name: '현재 매핑 저장' })).toBeVisible()
      if (width < 640) await upload.getByRole('button', { name: /선택 항목/ }).click()
      await upload.getByRole('button', { name: '고정 날짜', exact: true }).click()
      await upload.locator('input[type=date]').fill('2026-12-25')
      await expect
        .poll(() =>
          page.evaluate((key) => {
            const draft = JSON.parse(sessionStorage.getItem(key) ?? 'null')
            return draft?.encrypted === true && draft?.orderDateFixed === '2026-12-25'
          }, draftKey)
        )
        .toBe(true)
      const draft = await page.evaluate((key) => sessionStorage.getItem(key), draftKey)
      expect(draft).not.toMatch(/password/i)
      expect(draft).not.toContain(password)
      await page.reload()
      await page.getByRole('button', { name: '파일 업로드', exact: true }).click()
      if (width < 640) await upload.getByRole('button', { name: /선택 항목/ }).click()
      await expect(upload.locator('input[type=date]')).toHaveValue('2026-12-25')
      await selectChannel(page, upload)
      if (width < 640) await upload.getByRole('button', { name: '샘플 검토', exact: true }).click()
      await upload.getByRole('button', { name: '1건 가져오기', exact: true }).click()
      await expect(prompt).toBeVisible()
      expect(importForms).toHaveLength(0)
      expect(previewForms).toHaveLength(2)
      await prompt.getByLabel('비밀번호', { exact: true }).fill(wrongPassword)
      await prompt.getByRole('button', { name: '확인', exact: true }).click()
      await expect(prompt.getByText('비밀번호가 올바르지 않습니다', { exact: true })).toBeVisible()
      expect(importForms).toHaveLength(0)
      await expect(prompt.getByLabel('비밀번호', { exact: true })).toHaveValue('')
      const failedDraft = await page.evaluate((key) => sessionStorage.getItem(key), draftKey)
      expect(failedDraft).not.toMatch(/password/i)
      expect(failedDraft).not.toContain(wrongPassword)
      await prompt.getByLabel('비밀번호', { exact: true }).fill(password)
      await prompt.getByRole('button', { name: '확인', exact: true }).click()
      await expect(upload).toBeHidden()
      await expect(page.getByText('1건 가져오기 완료', { exact: true })).toBeVisible()
      expect(previewForms.map((form) => form.password)).toEqual([
        undefined,
        password,
        wrongPassword,
        password,
      ])
      expect(importForms).toHaveLength(1)
      expect(importForms[0]).toMatchObject({ password, channelId: channel.id })
      expect(JSON.parse(importForms[0].columnMapping)).toEqual({
        recipientName: [0],
        phone: [1],
        address: [2],
        orderDate: { fixed: '2026-12-25' },
      })
      expect(await page.evaluate((key) => sessionStorage.getItem(key), draftKey)).toBeNull()
    })

    test(`${width} 복원된 암호화 파일의 비밀번호 취소 후 파일 재선택`, async ({ page }) => {
      await openActions(page, false, width)
      await page.evaluate(({ key, draft }) => sessionStorage.setItem(key, JSON.stringify(draft)), {
        key: draftKey,
        draft: {
          encrypted: true,
          fileName: encryptedFile.name,
          fileBase64: `data:${encryptedFile.mimeType};base64,${encryptedFile.buffer.toString('base64')}`,
          preview,
          mapping: { recipientName: [0], phone: [1], address: [2] },
          orderDateFixed: '2026-12-25',
        },
      })
      // preview/import mock 없이 진행하여 취소 전 서버 요청도 차단한다.
      await page.getByRole('button', { name: '파일 업로드', exact: true }).click()
      const upload = page.getByRole('dialog', { name: '채널 파일 업로드', exact: true })
      await selectChannel(page, upload)
      if (width < 640) await upload.getByRole('button', { name: '샘플 검토', exact: true }).click()
      await upload.getByRole('button', { name: '1건 가져오기', exact: true }).click()
      const prompt = page.getByRole('dialog', { name: '비밀번호로 보호된 파일', exact: true })
      await prompt.getByRole('button', { name: '취소', exact: true }).click()
      await expect(prompt).toBeHidden()
      await expect(
        upload.getByRole('button', { name: '파일 다시 선택', exact: true })
      ).toBeVisible()
      await expect(
        upload.getByRole('button', {
          name: width < 640 ? '샘플 검토' : '1건 가져오기',
          exact: true,
        })
      ).toBeDisabled()
      if (width < 640) await upload.getByRole('button', { name: /선택 항목/ }).click()
      await expect(upload.locator('input[type=date]')).toHaveValue('2026-12-25')
    })
  }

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
