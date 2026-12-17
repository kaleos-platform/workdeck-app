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
