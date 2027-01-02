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

// 대화상자·시트는 화면 그대로 담는다. 캡처 폴더가 없거나 webkit 이 아니면 파일을 남기지 않는다.
function captureOptions(name: string) {
  const dir = process.env.COMPANY_ADMIN_CAPTURE_DIR
  const save = dir && test.info().project.name === 'webkit'
  return { path: save ? dir + '/' + name + '.png' : undefined, scale: 'css' as const }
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

const day = (offset: number) =>
  new Date(Date.now() + 9 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10)

function sampleDocuments(role: string) {
  const member = role === 'MEMBER'
  const doc = (
    id: string,
    kind: string,
    title: string,
    over: { sensitive?: boolean; memo?: string; version?: number; expiresAt?: string } = {}
  ) => {
    const locked = member && !!over.sensitive
    return {
      id,
      kind,
      title,
      issuedAt: '2026-12-15',
      expiresAt: over.expiresAt ?? null,
      sensitive: !!over.sensitive,
      version: over.version ?? 1,
      createdAt: '2026-12-15T00:00:00.000Z',
      locked,
      ...(!locked && {
        memo: over.memo ?? null,
        fileName: id + '.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 1000,
      }),
    }
  }
  return [
    doc('biz', 'BUSINESS_REGISTRATION', '사업자등록증'),
    doc('articles', 'ARTICLES', '정관 (2024 개정)', {
      memo: '2024 임시주총 개정본, 목적사업 추가',
      version: 3,
    }),
    doc('registry', 'CORP_REGISTRY', '법인등기부등본', {
      sensitive: true,
      memo: '임원 변경 반영본, 은행 갱신 심사에 제출',
    }),
    doc('venture', 'CERTIFICATION', '벤처기업확인서', {
      memo: '갱신 신청 1월 예정',
      expiresAt: day(20),
    }),
    doc('old', 'CERTIFICATION', '지난 인증서', { expiresAt: day(-3) }),
  ]
}

async function openDocuments(page: Page, role: 'ADMIN' | 'MEMBER') {
  const all = sampleDocuments(role)
  await page.route('/api/company-admin/documents**', (route) => {
    const request = route.request()
    const url = new URL(request.url())
    expect(request.method()).toBe('GET')
    const id = url.pathname.split('/')[4]
    if (id) {
      const document = all.find((d) => d.id === id)!
      return route.fulfill({
        json: { document, versions: [document], allowedKinds: ['ARTICLES', 'CONTRACT'], role },
      })
    }
    const q = url.searchParams.get('q') ?? ''
    const kind = url.searchParams.get('kind')
    const searched = all.filter((d) => d.title.includes(q))
    const counts: Record<string, number> = {}
    for (const d of searched) counts[d.kind] = (counts[d.kind] ?? 0) + 1
    return route.fulfill({
      json: {
        documents: searched.filter((d) => !kind || d.kind === kind),
        total: all.length,
        matched: searched.length,
        counts,
        allowedKinds: ['BUSINESS_REGISTRATION', 'ARTICLES', 'BANK_ACCOUNT_COPY', 'CONTRACT'],
        recommended: [{ kind: 'BANK_ACCOUNT_COPY', optional: false, has: false }],
        role,
      },
    })
  })
  await visit(page, 'documents')
  await expect(page.getByText('추천 서류 1개가 아직 없습니다: 통장 사본')).toBeVisible()
}

for (const width of [390, 1280]) {
  const mobile = width === 390

  test.describe('서류함 ' + width, () => {
    test.use({
      viewport: { width, height: mobile ? 844 : 800 },
      isMobile: mobile,
      hasTouch: mobile,
    })
    const visibleText = (page: Page, text: string) => page.getByText(text).filter({ visible: true })
    const upload = (page: Page) => page.getByRole('button', { name: '서류 올리기' })

    test('목록 — ADMIN, 유형 필터', async ({ page }) => {
      await openDocuments(page, 'ADMIN')
      await expect(page.getByText('5건 · 주식회사 온결')).toBeVisible()
      await expect(page.getByRole('button', { name: '전체 내보내기' })).toBeEnabled()
      await expect(visibleText(page, '만료 D-20')).toHaveCount(1)
      await expect(visibleText(page, '만료됨')).toHaveCount(1)
      await expect(visibleText(page, '관리자만 열람')).toHaveCount(0)
      await expectScreenFits(page)
      const search = page.getByRole('textbox', { name: '서류 검색' })
      if (mobile) {
        await expectTouchTargets(upload(page), 1)
        await expectTouchTargets(search, 1)
        await expectTouchTargets(page.getByRole('button', { name: '열기' }), 5)
        await expectTouchTargets(page.getByRole('combobox', { name: '문서 유형' }), 1)
      }
      await capture(page, width + '-documents-admin')

      if (mobile) {
        await page.getByRole('combobox', { name: '문서 유형' }).click()
        await page.getByRole('option', { name: '문서 유형: 정관 (1)' }).click()
      } else {
        await page.getByRole('button', { name: '정관 1' }).click()
      }
      await expect(page).toHaveURL(/kind=ARTICLES/)
      await expect(visibleText(page, '벤처기업확인서')).toHaveCount(0)
      await expect(visibleText(page, '정관 (2024 개정)')).toHaveCount(1)
    })

    test('목록 — MEMBER 민감 서류 잠금', async ({ page }) => {
      await openDocuments(page, 'MEMBER')
      await expect(visibleText(page, '관리자만 열람')).toHaveCount(1)
      await expect(page.getByRole('button', { name: '전체 내보내기' })).toHaveCount(0)
      await expect(page.getByText('임원 변경 반영본')).toHaveCount(0)
      await capture(page, width + '-documents-member')
      await visibleText(page, '관리자만 열람').click()
      const sheet = page.getByRole('dialog')
      await expect(sheet.getByText('민감 서류입니다. OWNER·ADMIN만 열 수 있습니다.')).toBeVisible()
      await expect(sheet.getByRole('button', { name: '내려받기' })).toHaveCount(0)
    })

    test('검색과 결과 없음', async ({ page }) => {
      await openDocuments(page, 'ADMIN')
      const search = page.getByRole('textbox', { name: '서류 검색' })
      await search.fill('정관')
      await expect(page).toHaveURL(/q=/)
      await expect(visibleText(page, '벤처기업확인서')).toHaveCount(0)
      await search.fill('없는서류')
      await search.press('Enter')
      await expect(page.getByText('「없는서류」에 맞는 서류가 없습니다')).toBeVisible()
      await expectScreenFits(page)
      await capture(page, width + '-documents-search')
      await page.getByRole('button', { name: '검색 지우기' }).click()
      await expect(search).toHaveValue('')
      await expect(visibleText(page, '벤처기업확인서')).toHaveCount(1)
    })

    test('업로드 대화상자 — 20MB 초과 안내', async ({ page }) => {
      await openDocuments(page, 'ADMIN')
      await upload(page).click()
      const dialog = page.getByRole('dialog')
      await expect(dialog.getByText('주민등록번호 뒷자리는 가린 사본')).toBeVisible()
      await dialog.getByLabel('파일 (PDF·이미지, 20MB 이하)').setInputFiles({
        name: 'big.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.alloc(20 * 1024 * 1024 + 1),
      })
      await dialog.getByLabel('제목').fill('큰 파일')
      await expect(dialog.getByRole('alert')).toHaveText('파일은 20MB 이하만 올릴 수 있습니다')
      await expect(dialog.getByRole('button', { name: '올리기' })).toBeDisabled()
      await expectScreenFits(page)
      if (mobile) await expectTouchTargets(dialog.getByRole('button', { name: '취소' }), 1)
      await page.screenshot(captureOptions(width + '-upload'))
    })

    test('내보내기 — zip 받기, 실패 파일 다시 받기', async ({ page }) => {
      await openDocuments(page, 'ADMIN')
      const documents = sampleDocuments('ADMIN').map((d) => ({
        ...d,
        fileName: d.id + '.pdf',
        sizeBytes: 3 * 1024 * 1024,
        latest: true,
      }))
      let failing = true
      const requested: string[] = []
      await page.route('/api/company-admin/export', (route) => {
        expect(route.request().postDataJSON()).toEqual({ spaceId: 'fixture-space' })
        return route.fulfill({
          json: {
            exportId: 'export-1',
            documents,
            bundles: [documents.slice(0, 3).map((d) => d.id), documents.slice(3).map((d) => d.id)],
          },
        })
      })
      await page.route('/api/company-admin/export/file', (route) => {
        const { documentId } = route.request().postDataJSON()
        requested.push(documentId)
        return route.fulfill({ json: { url: '/api/mock-file/' + documentId } })
      })
      await page.route('/api/mock-file/**', (route) =>
        failing && route.request().url().endsWith('/articles')
          ? route.fulfill({ status: 400, body: 'expired' })
          : // 받은 크기가 sizeBytes 와 같아야 성공으로 센다.
            route.fulfill({ contentType: 'application/pdf', body: Buffer.alloc(3 * 1024 * 1024) })
      )

      await page.getByRole('button', { name: '전체 내보내기' }).click()
      const dialog = page.getByRole('dialog', { name: '서류 내보내기' })
      await expect(dialog.getByText('서류 5개 · 15.0MB · zip 2개')).toBeVisible()
      await expectScreenFits(page)
      const zip = dialog.getByRole('button', { name: 'zip 1/2 받기' })
      if (mobile) await expectTouchTargets(zip, 1)
      await page.screenshot(captureOptions(width + '-export'))

      const download = page.waitForEvent('download')
      await zip.click()
      // macOS WebKit 은 파일 이름을 NFD 로 돌려준다.
      expect((await download).suggestedFilename().normalize('NFC')).toBe('서류_1of2.zip')
      await expect(dialog.getByRole('status')).toHaveText('2/3 받음 · 1개 실패')
      const failed = dialog.getByRole('region', { name: '받지 못한 파일' })
      await expect(failed.getByText('정관/articles.pdf')).toBeVisible()
      expect([...requested].sort()).toEqual(['articles', 'biz', 'registry'])
      await expectScreenFits(page)
      const retry = failed.getByRole('button', { name: '정관 (2024 개정) 다시 받기' })
      if (mobile) await expectTouchTargets(retry, 1)
      await failed.scrollIntoViewIfNeeded()
      await page.screenshot(captureOptions(width + '-export-failed'))

      failing = false
      const again = page.waitForEvent('download')
      await failed.getByRole('button', { name: '실패한 파일만 zip 받기' }).click()
      expect((await again).suggestedFilename().normalize('NFC')).toBe('서류_다시받기.zip')
      await expect(failed).toHaveCount(0)

      const list = dialog.getByText('파일별 개별 다운로드 목록 (5개)')
      await list.click()
      await expect(dialog.getByRole('button', { name: '사업자등록증 받기' })).toBeVisible()
      await expectScreenFits(page)
      await list.scrollIntoViewIfNeeded()
      await page.screenshot(captureOptions(width + '-export-list'))
    })

    test('상세 시트', async ({ page }) => {
      await openDocuments(page, 'ADMIN')
      await page.getByRole('button', { name: '열기' }).filter({ visible: true }).nth(1).click()
      await expect(page).toHaveURL(/doc=articles/)
      const sheet = page.getByRole('dialog')
      await expect(sheet.getByText('누를 때마다 권한을 확인하고')).toBeVisible()
      await expect(sheet.getByLabel('메모')).toHaveValue('2024 임시주총 개정본, 목적사업 추가')
      await expect(sheet.getByLabel('만료일')).toHaveValue('')
      // 빈 날짜 칸은 오늘 날짜가 아니라 「없음」으로 보인다(WebKit 기본 표시 가림).
      await expect(sheet.getByText('없음', { exact: true })).toBeVisible()
      await expect(sheet.getByLabel('만료일')).toHaveCSS('color', 'rgba(0, 0, 0, 0)')
      if (mobile) {
        await expectTouchTargets(sheet.getByRole('button', { name: '열기' }), 1)
        await expectTouchTargets(sheet.getByRole('button', { name: '새 버전 올리기' }), 1)
        await sheet.evaluate((e) => e.scrollTo(0, 0))
      }
      await page.screenshot(captureOptions(width + '-doc-sheet'))
    })
  })
}
