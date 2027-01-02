import { expect, test, type Page } from '@playwright/test'
import { expectScreenFits, expectTouchTargets } from './fixtures/mobile/screen'

const fixture = '/mobile-fixture/pages/company-admin-'

async function setup(page: Page) {
  const puts: unknown[] = []
  await page.route('/api/**', (route) => {
    const request = route.request()
    expect(request.method() + ' ' + new URL(request.url()).pathname).toBe(
      'PUT /api/company-admin/profile'
    )
    puts.push(request.postDataJSON())
    return route.fulfill({ json: { profile: request.postDataJSON() } })
  })
  await page.route(/\/d\/company-admin\/documents(\?|$)/, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<main>Mock documents</main>' })
  )
  return puts
}

async function visit(page: Page, path: string) {
  await page.goto(fixture + path)
  await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' })
  await expectScreenFits(page)
}

// 화면은 안쪽 main 이 스크롤하므로, 캡처할 때만 높이를 늘려 전체를 담는다.
async function capture(page: Page, name: string) {
  const dir = process.env.COMPANY_ADMIN_CAPTURE_DIR
  if (!dir || test.info().project.name !== 'webkit') return
  const size = page.viewportSize()!
  const height = await page.locator('main').evaluate((e) => e.scrollHeight)
  await page.setViewportSize({ width: size.width, height: Math.max(size.height, height) })
  await page.screenshot({ path: dir + '/' + name + '.png', animations: 'disabled', scale: 'css' })
  await page.setViewportSize(size)
}

for (const width of [390, 1280]) {
  const mobile = width === 390

  test.describe('회사 관리 ' + width, () => {
    test.use({
      viewport: { width, height: mobile ? 844 : 800 },
      isMobile: mobile,
      hasTouch: mobile,
    })

    test('온보딩 3단계 → 저장', async ({ page }) => {
      const puts = await setup(page)
      await visit(page, 'onboarding')
      const pick = (group: string, name: string) =>
        page.getByRole('group', { name: group }).getByRole('button', { name, exact: true }).click()
      const next = page.getByRole('button', { name: '다음' })
      const criteria = page
        .getByText('법인등록번호(13자리)가 있으면 법인')
        .filter({ visible: true })
      const folds = page.getByRole('button', { name: '기준 보기' })

      await expect(next).toBeDisabled()
      await expect(page.getByRole('button', { name: /사람과 지급/ })).toBeDisabled()
      await expect(criteria).toBeVisible()
      await pick('사업자 형태', '주식회사')
      await pick('과세 유형', '일반과세')
      await expect(page.getByRole('combobox', { name: '결산월' })).toHaveText('12월')
      await expectScreenFits(page)
      if (mobile) {
        await expect(folds).toHaveCount(3)
        await expectTouchTargets(folds, 3)
        await expectTouchTargets(page.getByRole('group').getByRole('button'), 5)
        await expectTouchTargets(page.getByRole('combobox', { name: '결산월' }), 1)
        await expectTouchTargets(next, 1)
      } else {
        await expect(folds).toHaveCount(0)
      }
      await capture(page, width + '-onboarding-1')
      if (mobile) {
        // 첫 질문은 펼쳐진 상태 — 접었다 편다
        await folds.first().click()
        await expect(criteria).toHaveCount(0)
        await folds.first().click()
        await expect(criteria).toBeVisible()
      }

      await next.click()
      await expect(page.getByRole('navigation', { name: '설문 단계' })).toBeInViewport()
      await pick('직원이 있나요?', '예')
      await pick('직원 외에 원천징수하는 지급이 있나요?', '예')
      await pick('원천세 반기별 납부 승인을 받았나요?', '모름')
      await expectScreenFits(page)
      await capture(page, width + '-onboarding-2')
      await next.click()
      await expect(page.getByRole('navigation', { name: '설문 단계' })).toBeInViewport()

      const save = page.getByRole('button', { name: '저장하고 서류함으로' })
      await expect(save).toBeDisabled()
      await pick('성실신고 확인 대상인가요?', '모름')
      await pick('직전 과세기간(6개월) 공급가액이 1.5억 원 이상인가요?', '예')
      await expect(page.getByText('올려 두면 좋은 서류')).toBeVisible()
      await expect(page.getByText('법인 인감증명')).toBeVisible()
      await expectScreenFits(page)
      if (mobile) await expectTouchTargets(save, 1)
      await capture(page, width + '-onboarding-3')
      await save.click()
      await expect(page).toHaveURL('/d/company-admin/documents')
      expect(puts).toEqual([
        {
          entityType: 'STOCK',
          taxType: 'GENERAL',
          fiscalYearEndMonth: 12,
          hasEmployees: 'YES',
          hasWithholdingPayments: 'YES',
          withholdingSemiAnnual: 'UNKNOWN',
          sincereFilingTarget: 'UNKNOWN',
          prevPeriodSupplyOver150M: 'YES',
          eTaxInvoiceRequired: null,
        },
      ])
    })

    test('설정 — 수정·저장', async ({ page }) => {
      const puts = await setup(page)
      await visit(page, 'settings')
      await expect(page.getByText('확인 필요')).toHaveCount(2)
      const folds = page.getByRole('button', { name: '기준 보기' })
      await expect(folds).toHaveCount(8)
      await expect(page.getByText('확인하는 곳').filter({ visible: true })).toHaveCount(0)
      if (mobile) {
        await expectTouchTargets(folds, 8)
        await expectTouchTargets(page.getByRole('group').getByRole('button'), 20)
        await expectTouchTargets(page.getByRole('button', { name: '저장' }), 1)
      }
      await capture(page, width + '-settings')
      await folds.first().click()
      await expect(page.getByText('확인하는 곳').filter({ visible: true })).toHaveCount(1)
      await expectScreenFits(page)
      await page
        .getByRole('group', { name: '원천세 반기별 납부 승인을 받았나요?' })
        .getByRole('button', { name: '아니오' })
        .click()
      await expect(page.getByText('확인 필요')).toHaveCount(1)
      await page.getByRole('button', { name: '저장' }).click()
      await expect(page.getByRole('status')).toHaveText('저장했습니다')
      expect(puts).toEqual([expect.objectContaining({ withholdingSemiAnnual: 'NO' })])
    })

    test('설정 — MEMBER 읽기 전용', async ({ page }) => {
      await setup(page)
      await visit(page, 'settings?role=member')
      await expect(page.getByText('관리자(OWNER·ADMIN)만 바꿀 수 있습니다.')).toBeVisible()
      await expect(page.getByRole('button', { name: '저장' })).toBeDisabled()
      for (const button of await page.getByRole('group').getByRole('button').all()) {
        await expect(button).toBeDisabled()
      }
      await expect(page.getByRole('combobox', { name: '결산월' })).toBeDisabled()
      await expect(page.getByRole('button', { name: '기준 보기' }).first()).toBeEnabled()
      await capture(page, width + '-settings-member')
    })
  })
}
