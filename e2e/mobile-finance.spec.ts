import { expect, test } from '@playwright/test'
import { expectScreenFits, expectTouchTargets, openScreen, screens } from './fixtures/mobile/screen'

const expense = { type: 'EXPENSE', isActive: true, children: [] }
const leaf = {
  ...expense,
  id: 'sub',
  name: '택배 수수료',
  groupLabel: '변동',
  _count: { transactions: 3 },
}
const group = { ...expense, id: 'group', name: '판매·결제 수수료', children: [leaf] }
const accounts = { accounts: [] }

for (const [width, height] of screens) {
  test('운영 계정 트리와 내보내기 버튼이 본문 안에 들어간다 ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await openScreen(page, 'accounts', {
      '/api/finance/categories': {
        tree: [{ ...expense, id: 'root', name: '지출', children: [group] }],
      },
      '/api/finance/rules': { rules: Array(103).fill({}) },
    })
    const label = page.getByText(group.name, { exact: true })
    await expect(label).toBeVisible()
    await expectScreenFits(page)
    await expectTouchTargets(page.getByRole('tab'), 2)
    await expectTouchTargets(page.getByRole('button', { name: /회계용 내보내기/ }), 1)
    await expect(page.getByRole('button', { name: /회계용 내보내기/ })).toBeInViewport({ ratio: 1 })
    expect(
      await label.evaluate((e) => e.clientHeight <= parseFloat(getComputedStyle(e).lineHeight) + 1)
    ).toBe(true)
    await page.getByRole('button', { name: '펼치기' }).tap()
    await expect(page.getByText(leaf.name, { exact: true })).toBeVisible()
    await expectScreenFits(page)
  })
  test('등록 이력의 저장 완료 필터와 계좌 선택기가 잘리지 않는다 ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await openScreen(page, 'imports', {
      '/api/finance/accounts': accounts,
      '/api/finance/coverage': { accounts: [], months: [] },
      '/api/finance/imports': { imports: [], total: 0 },
    })
    await expect(page.getByText(/등록 이력이 없습니다/)).toBeVisible()
    await expectScreenFits(page)
    await expectTouchTargets(page.locator('main a, main button'), 4)
    const filter = page.getByRole('combobox')
    await expect(filter).toBeInViewport({ ratio: 1 })
    await page.getByRole('button', { name: '저장 완료 포함' }).tap()
    await expect(page.getByRole('button', { name: /저장 완료 포함 ✓/ })).toBeVisible()
    await expectScreenFits(page)
  })
  test('거래 상태와 파일 관리, 검색이 겹치지 않는다 ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await openScreen(page, 'transactions', {
      '/api/finance/accounts': accounts,
      '/api/finance/categories': { tree: [] },
      '/api/finance/staging': {
        rows: [],
        counts: { total: 123, unclassified: 100, review: 20, classified: 2, dup: 1 },
      },
    })
    await expect(page.getByText('해당 탭에 내역이 없습니다')).toBeVisible()
    await expectScreenFits(page)
    await expectTouchTargets(page.locator('main a, main button, main input'), 11)
    const search = page.getByPlaceholder('적요 · 상대 · 메모 검색')
    const files = page.getByRole('button', { name: '업로드 파일 관리' })
    await expect(files).toBeInViewport({ ratio: 1 })
    expect(await search.evaluate((e) => e.clientWidth)).toBeGreaterThan(120)
    expect(await files.evaluate((e) => e.getBoundingClientRect().bottom)).toBeLessThanOrEqual(
      await page
        .getByText('해당 탭에 내역이 없습니다')
        .evaluate((e) => e.getBoundingClientRect().top)
    )
  })
}

for (const [width, height] of [...screens, [640, 900], [1280, 844]]) {
  test('계정 행 작업과 펼치기를 구분한다 ' + width, async ({ page }) => {
    const longName = '배송대행업체별도서산간추가운임정산수수료'
    await page.setViewportSize({ width, height })
    await openScreen(page, 'accounts', {
      '/api/finance/categories': {
        tree: [
          {
            ...expense,
            id: 'root',
            name: '지출',
            children: [{ ...group, flowRole: 'OPEX', children: [{ ...leaf, name: longName }] }],
          },
        ],
      },
      '/api/finance/rules': { rules: [] },
    })
    const expand = page.getByRole('button', { name: '펼치기' })
    if (width < 640) await expectTouchTargets(expand, 1)
    await expand.tap()
    const actions = page.getByRole('button', { name: longName + ' 작업' })
    await expect(page.getByText(longName, { exact: true })).toBeVisible()
    if (width >= 640) {
      await expect(actions).toBeHidden()
      await expect(page.getByRole('button', { name: '편집', exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: '삭제', exact: true })).toHaveCount(2)
      return
    }
    await expectTouchTargets(page.getByRole('button', { name: /영업비용/ }), 1)
    await expectTouchTargets(actions, 1)
    const labelBox = await page.getByText(longName, { exact: true }).boundingBox()
    expect(labelBox!.x + labelBox!.width).toBeLessThanOrEqual((await actions.boundingBox())!.x)
    await actions.tap()
    const menu = page.getByRole('menu')
    await expectTouchTargets(menu.getByRole('menuitem'), 3)
    const bounds = await menu.boundingBox()
    expect(bounds!.x).toBeGreaterThanOrEqual(0)
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width)
    await page.touchscreen.tap(8, 8)
    await expect(menu).toBeHidden()
    await expect(actions).toBeVisible()
    await actions.tap()
    await menu.getByRole('menuitem', { name: '편집' }).tap()
    await expect(page.getByRole('dialog', { name: '항목 편집' })).toBeVisible()
    await page.getByRole('button', { name: '취소' }).tap()
    await expect(page.getByRole('dialog')).toBeHidden()
    await expect(actions).toBeFocused()
    await expectScreenFits(page)
  })
}
