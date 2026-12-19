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

const account = { id: 'bank', name: '운영통장', kind: 'BANK' }
const example = {
  id: 'transaction',
  account,
  accountId: account.id,
  txnDate: '2026-12-16T00:00:00Z',
  direction: 'OUT',
  amount: 32500,
  balanceAfter: 235000,
  description: '예시택배',
  memo: '12월 배송비',
  classStatus: 'UNCLASSIFIED',
  resolution: 'DUP_CHANGED',
  excludeFromAnalysis: false,
}
for (const [width, height] of [...screens, [640, 900], [1280, 844]]) {
  test('거래의 식별 정보와 편집 동작을 두 탭에서 보존한다 ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await openScreen(page, 'transactions', {
      '/api/finance/accounts': { accounts: [account] },
      '/api/finance/categories': {
        tree: [{ ...expense, id: 'root', name: '지출', children: [group] }],
      },
      '/api/finance/staging': {
        rows: [example],
        counts: { total: 1, unclassified: 1, review: 0, dup: 1, dupTotal: 1, classified: 0 },
      },
      '/api/finance/transactions': { rows: [{ ...example, description: '확정택배' }], total: 1 },
      '/api/finance/liabilities': { liabilities: [] },
    })
    for (const label of ['예시택배', '확정택배']) {
      const staged = label === '예시택배'
      if (!staged) await page.getByRole('tab', { name: '전체 거래' }).tap()
      await expect(page.getByText(label, { exact: true })).toBeVisible()
      await expectScreenFits(page)
      const memo = page.getByRole('textbox', { name: '메모', exact: true })
      await expect(memo).toHaveCount(1)
      if (width >= 640) {
        await expect(page.getByRole('table')).toBeVisible()
        await expect(memo).toHaveCSS('height', '28px')
        continue
      }
      await expect(page.getByRole('table')).toHaveCount(0)
      await expectTouchTargets(memo, 1)
      if (!staged) {
        // 전체 거래 필터 — WebKit 은 date 입력의 min-height 를 무시하고, Select 는 data-size 높이가 우선한다.
        await expectTouchTargets(page.getByLabel(/^(시작일|종료일)$/), 2)
        await expectTouchTargets(
          page.getByRole('combobox').filter({ hasText: /^(전체 계좌|전체|분석 대상|분석 제외)$/ }),
          3
        )
        await expectTouchTargets(page.getByRole('button', { name: '전체 계정과목' }), 1)
        await expectTouchTargets(page.getByRole('button', { name: '검색', exact: true }), 1)
        await expectTouchTargets(page.locator('label').filter({ hasText: '이체 제외' }), 1)
      }
      const card = page.getByRole('article').filter({ hasText: label })
      await expect(card.getByText(/32,500/)).toBeVisible()
      expect(await card.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
      await expectTouchTargets(card.locator('label').filter({ has: page.getByRole('checkbox') }), 2)
      await expectTouchTargets(card.getByRole('button', { name: '계정과목 선택' }), 1)
      if (staged) {
        await expectTouchTargets(card.getByRole('button', { name: 'AI 추천' }), 1)
        await expectTouchTargets(card.getByRole('button', { name: /^(유지|제외)$/ }), 2)
      }
      await card.getByRole('checkbox', { name: '행 선택' }).tap()
      await expect(page.getByText('1개 선택됨')).toBeVisible()
      await expectScreenFits(page)
      await page.getByRole('button', { name: '선택 해제' }).tap()
      await expect(card.getByRole('checkbox', { name: '행 선택' })).not.toBeChecked()
      const more = card.getByRole('button', { name: /더보기|작업/ })
      await expectTouchTargets(more, 1)
      await more.tap()
      await expectTouchTargets(page.getByRole('menuitem', { name: /삭제/ }), 1)
      await page.touchscreen.tap(6, 6)
      await expect(page.getByRole('menu')).toBeHidden()
    }
  })
}

test('모바일 메모·중복·분석 제외와 분류 확정은 별개의 요청을 보낸다', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const staging = { ...example, classStatus: 'CLASSIFIED' }
  await openScreen(page, 'transactions', {
    '/api/finance/accounts': { accounts: [account] },
    '/api/finance/categories': {
      tree: [{ ...expense, id: 'root', name: '지출', children: [group] }],
    },
    '/api/finance/staging': {
      rows: [staging],
      counts: { total: 1, classified: 1, dup: 1, dupTotal: 1, unclassified: 0, review: 0 },
    },
    '/api/finance/transactions': { rows: [], total: 0 },
  })
  const writes: unknown[] = []
  for (const [url, method] of [
    ['transaction', 'PATCH'],
    ['bulk', 'POST'],
    ['commit', 'POST'],
  ]) {
    await page.route('/api/finance/staging/' + url, async (route) => {
      expect(route.request().method()).toBe(method)
      const body = route.request().postDataJSON()
      writes.push([url, body])
      if (url === 'transaction') Object.assign(staging, body)
      await route.fulfill({ json: { committed: 1 } })
    })
  }
  const card = page.getByRole('article', { name: example.description })
  const memo = card.getByRole('textbox', { name: '메모' })
  await memo.fill('   교정된 메모   ')
  await memo.press('Enter')
  await expect.poll(() => writes.length).toBe(1)
  await card.getByRole('button', { name: '제외', exact: true }).tap()
  await expect(card.getByRole('button', { name: '제외', exact: true })).toHaveCount(0)
  await card.getByRole('button', { name: '유지' }).tap()
  await expect(card.getByRole('button', { name: '제외', exact: true })).toBeVisible()
  const excluded = card.getByRole('checkbox', { name: '분석 제외' })
  await excluded.tap()
  await expect(excluded).toBeChecked()
  await page.getByRole('button', { name: '저장 처리' }).tap()
  await page
    .getByRole('dialog', { name: '저장 처리 확인' })
    .getByRole('button', { name: '저장 처리' })
    .tap()
  await expect(page.getByRole('tab', { name: '전체 거래' })).toHaveAttribute(
    'aria-selected',
    'true'
  )
  expect(writes).toEqual([
    ['transaction', { memo: '교정된 메모' }],
    ['transaction', { resolution: 'DUP_SAME' }],
    ['transaction', { resolution: 'DUP_OVERWRITE' }],
    ['bulk', { ids: [example.id], excludeFromAnalysis: true }],
    ['commit', {}],
  ])
})
