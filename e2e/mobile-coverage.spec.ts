import { expect, test, type Locator } from '@playwright/test'
import { expectScreenFits, expectTouchTargets, openScreen, screens } from './fixtures/mobile/screen'

const months = Array.from({ length: 12 }, (_, i) => '2026-' + String(i + 1).padStart(2, '0'))
const accounts = [
  {
    id: 'bank',
    name: '기업은행',
    institution: '기업은행',
    accountNumber: '123-456-789012',
    kind: 'BANK',
    cells: {},
  },
  {
    id: 'a',
    name: '운영자금과 온라인몰 정산용 계좌 (도약사업 전용)',
    institution: '테스트은행',
    accountNumber: '1234-5678-9012',
    kind: 'BANK',
    cells: { '2026-01': { confirmed: 12345, staged: 1 }, '2026-02': { confirmed: 0, staged: 10 } },
  },
]

async function expectFullText(label: Locator) {
  await expect(label).toBeVisible()
  expect(
    await label.evaluate(
      (el) => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1
    )
  ).toBe(true)
}

for (const [width, height] of screens) {
  for (const view of ['imports', 'finance-upload']) {
    test(view + ' 월 조작과 고정 계좌 열이 겹치지 않는다 ' + width, async ({ page }) => {
      await page.setViewportSize({ width, height })
      const range = view === 'imports' ? months : months.slice(0, 6)
      await openScreen(page, view, {
        '/api/finance/accounts': { accounts: [] },
        '/api/finance/imports': { imports: [], total: 0 },
        '/api/finance/coverage': { accounts, months: range },
      })
      const table = page.getByRole('table').filter({ hasText: '계좌/카드' })
      const row = table.getByRole('row').filter({ hasText: accounts[1].name })
      const actions = row.locator(view === 'imports' ? 'td a' : 'td:not(:first-child) button')
      await expect(actions).toHaveCount(range.length)
      await expectScreenFits(page)
      const first = row.getByRole('cell').first()
      // 페이지에 스크롤이 없어도 식별 열만 눌려 여러 줄로 깨질 수 있다.
      for (const account of accounts) {
        const cell = table
          .getByRole('row')
          .filter({ hasText: account.accountNumber })
          .getByRole('cell')
          .first()
        const name = cell
          .getByText(account.institution + ' ' + account.name, { exact: true })
          .filter({ visible: true })
        const number = cell
          .getByText(account.accountNumber, { exact: true })
          .filter({ visible: true })
        for (const line of [name, number]) {
          await expect(line).toBeVisible()
          const lines = await line.evaluate(
            (el) => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)
          )
          expect(Math.round(lines)).toBe(1)
        }
        await expectFullText(number)
        if (account.id === 'bank') await expectFullText(name)
        else {
          expect(await name.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
          await expect(name).toHaveCSS('text-overflow', 'ellipsis')
        }
      }
      // 변경 전 dev QA의 179px 이상을 확보하고 360px에서는 두 달, 390px부터 세 달의 조작이 온전히 보여야 한다.
      const widths = await first.evaluate((el) => [
        el.clientWidth,
        el.closest('table')!.parentElement!.clientWidth,
      ])
      expect(widths[0]).toBeGreaterThanOrEqual(179)
      expect(widths[1] - widths[0]).toBeGreaterThanOrEqual(104)
      await expect(actions.nth(width >= 390 ? 2 : 1)).toBeInViewport({ ratio: 1 })
      const start = await first.evaluate((el) => el.getBoundingClientRect().left)
      for (const action of await actions.all()) {
        await action.evaluate((el) => el.scrollIntoView({ inline: 'end', block: 'center' }))
        await expectTouchTargets(action, 1)
        const bounds = await first.evaluate((el) => el.getBoundingClientRect().toJSON())
        expect(Math.abs(bounds.left - start)).toBeLessThanOrEqual(1)
        expect(
          await action.evaluate((el) => el.getBoundingClientRect().left)
        ).toBeGreaterThanOrEqual(bounds.right)
      }
      const detail = first.getByRole('button')
      await expectTouchTargets(detail, 1)
      await detail.tap()
      const popover = page.getByRole('dialog')
      await expectFullText(
        popover.getByText(accounts[1].institution + ' ' + accounts[1].name, { exact: true })
      )
      await expectFullText(popover.getByText(accounts[1].accountNumber, { exact: true }))
      await expect(popover).toBeInViewport({ ratio: 1 })
      await page.keyboard.press('Escape')
      await expect(popover).toBeHidden()
      if (view === 'finance-upload') {
        await expectTouchTargets(
          page.getByRole('link', { name: /매핑 규칙 관리|전체 이력 보기/ }),
          2
        )
        await expectTouchTargets(page.getByRole('button', { name: '파일 선택' }), 1)
        await actions.last().tap()
        await expect(page.getByText(/6월 데이터가 없습니다/)).toBeVisible()
      } else await expect(actions.last()).toHaveAttribute('href', /imports\?accountId=a$/)
      await expectScreenFits(page)
    })
  }
  test('연동 경로와 공고 템플릿 이름의 전문을 읽을 수 있다 ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await openScreen(page, 'readability', { '/api/hiring-posts/templates/long': { contents: [] } })
    await expectTouchTargets(page.getByRole('tab'), 2)
    await expectTouchTargets(page.getByRole('listitem').getByRole('button'), 4)
    await expectFullText(page.getByText('쿠팡 로켓그로스 재고 (쿠팡 광고)', { exact: true }))
    await expectFullText(page.getByText('재고 대조', { exact: true }))
    const name = /서울특별시.*마감일확인/
    await expectFullText(page.getByRole('listitem').getByText(name))
    await expectScreenFits(page)
    await page.getByRole('button', { name: /마감일확인$/ }).tap()
    const dialog = page.getByRole('dialog')
    await expectFullText(dialog.getByRole('heading'))
    await expectTouchTargets(dialog.getByRole('group').getByRole('button'), 2)
    await expectFullText(dialog.locator('div').getByText(name).last())
    await expectScreenFits(page)
  })
}
