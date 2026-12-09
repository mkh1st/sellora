import { expect, test, type Page } from '@playwright/test'

async function signIn(page: Page, login: string) {
  await page.goto('http://demo.localhost:5174')
  await page.getByLabel('Email or phone').fill(login)
  await page.getByLabel('Password', { exact: true }).fill('inventory-local-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('link', { name: 'Products', exact: true }).click()
}

async function addProduct(page: Page) {
  const suffix = crypto.randomUUID().slice(0, 8)
  const product = { name: 'Pipe ' + suffix, barcode: 'STK-' + suffix }
  await page.evaluate(async ({ name, barcode }) => {
    const response = await fetch('/api/products', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        clientRef: crypto.randomUUID(),
        saleUnitId: 2,
        unitRate: 1000,
        variants: [{ salePrice: 1000, lowStock: 2000, barcode, openingStock: 5000, openingValue: 2500 }],
      }),
    })
    if (!response.ok) throw new Error('Could not create fixture product: ' + await response.text())
  }, product)
  return product
}

test('adjusts stock from product list and product page and views movement history', async ({ page }, testInfo) => {
  await signIn(page, 'owner@example.test')
  const fixture = await addProduct(page)

  await page.getByLabel('Search by name or barcode', { exact: true }).fill(fixture.name)
  const row = page.locator('.product-result', { hasText: fixture.name })
  await expect(row).toBeVisible()
  await expect(row.locator('.product-stock strong')).toHaveText('5')

  await row.getByRole('button', { name: 'Adjust stock ' + fixture.name + ' Default', exact: true }).click()
  const adjustDialog = page.getByRole('dialog', { name: 'Adjust stock' })
  await adjustDialog.getByRole('combobox', { name: 'Adjustment type' }).selectOption('damage')
  await adjustDialog.getByLabel('Quantity', { exact: true }).fill('1')
  await adjustDialog.getByLabel('Reason', { exact: true }).fill('Broken box')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await adjustDialog.getByRole('button', { name: 'Save adjustment', exact: true }).click()

  await expect(adjustDialog).toBeHidden()
  await expect(row.locator('.product-stock strong')).toHaveText('4')

  await row.getByRole('button', { name: 'History ' + fixture.name + ' Default', exact: true }).click()
  const historyDialog = page.getByRole('dialog', { name: 'Stock history' })
  await expect(historyDialog.getByText('Damage', { exact: true })).toBeVisible()
  await expect(historyDialog.getByText('Broken box', { exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('stock-history.png'), fullPage: true })
  await historyDialog.getByRole('button', { name: 'Close', exact: true }).click()

  await row.getByRole('link', { name: fixture.name, exact: true }).click()
  await expect(page.getByText('Current stock 4')).toBeVisible()
  let productPatchRequests = 0
  await page.route('**/api/products/*', route => {
    if (route.request().method() === 'PATCH') productPatchRequests++
    return route.continue()
  })
  await page.getByRole('button', { name: 'Adjust stock', exact: true }).click()
  const formAdjust = page.getByRole('dialog', { name: 'Adjust stock' })
  await formAdjust.getByRole('combobox', { name: 'Adjustment type' }).selectOption('manual_add')
  await formAdjust.getByLabel('Quantity', { exact: true }).fill('2')
  await formAdjust.getByLabel('Total cost value (৳, optional)', { exact: true }).fill('10')
  await formAdjust.getByLabel('Reason', { exact: true }).fill('Found shelf')
  await formAdjust.getByRole('button', { name: 'Save adjustment', exact: true }).click()

  await expect(formAdjust).toBeHidden()
  await expect(page.getByText('Current stock 6')).toBeVisible()
  expect(productPatchRequests).toBe(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

  // Verify adjustment retry ref survives page reload and rejects mismatch without rotating
  let failOnce = true
  await page.route('**/api/stock/adjust', route => {
    if (route.request().method() === 'POST' && failOnce) {
      failOnce = false
      return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'INTERNAL_ERROR', message: 'Timeout' }) })
    }
    return route.continue()
  })
  await page.getByRole('button', { name: 'Adjust stock', exact: true }).click()
  const retryDialog = page.getByRole('dialog', { name: 'Adjust stock' })
  await retryDialog.getByRole('combobox', { name: 'Adjustment type' }).selectOption('loss')
  await retryDialog.getByLabel('Quantity', { exact: true }).fill('1')
  await retryDialog.getByLabel('Reason', { exact: true }).fill('Spill')
  await retryDialog.getByRole('button', { name: 'Save adjustment', exact: true }).click()
  await expect(retryDialog.getByRole('button', { name: 'Check pending adjustment', exact: true })).toBeVisible()

  await page.reload()
  await expect(page.getByText('Current stock 6')).toBeVisible()
  await page.getByRole('button', { name: 'Adjust stock', exact: true }).click()
  const afterReload = page.getByRole('dialog', { name: 'Adjust stock' })
  await expect(afterReload.getByRole('button', { name: 'Check pending adjustment', exact: true })).toBeVisible()
  await afterReload.getByRole('button', { name: 'Check pending adjustment', exact: true }).click()
  await expect(afterReload.getByRole('button', { name: 'Cancel pending adjustment', exact: true })).toBeVisible()

  await afterReload.getByRole('combobox', { name: 'Adjustment type' }).selectOption('loss')
  await afterReload.getByLabel('Quantity', { exact: true }).fill('2')
  await afterReload.getByLabel('Reason', { exact: true }).fill('Different')
  await afterReload.getByRole('button', { name: 'Save adjustment', exact: true }).click()
  await expect(afterReload.getByText('These details differ from the pending adjustment.')).toBeVisible()

  await afterReload.getByLabel('Quantity', { exact: true }).fill('1')
  await afterReload.getByLabel('Reason', { exact: true }).fill('Spill')
  await afterReload.getByRole('button', { name: 'Save adjustment', exact: true }).click()
  await expect(afterReload).toBeHidden()
  await expect(page.getByText('Current stock 5')).toBeVisible()
})

test('salesman can view stock history without cost values and cannot adjust stock', async ({ page }) => {
  await signIn(page, 'sales@example.test')
  const row = page.locator('.product-result').first()
  await expect(row).toBeVisible()
  await expect(row.getByRole('button', { name: /Adjust stock/ })).toHaveCount(0)
  await row.getByRole('button', { name: /History/ }).first().click()
  const historyDialog = page.getByRole('dialog', { name: 'Stock history' })
  await expect(historyDialog).toBeVisible()
  await expect(historyDialog.locator('.money')).toHaveCount(0)
})

test('shows low-stock dashboard badge and prefills a purchase from selected low-stock items', async ({ page }, testInfo) => {
  await signIn(page, 'owner@example.test')
  const suffix = crypto.randomUUID().slice(0, 8)
  const lowProduct = { name: 'LowPipe ' + suffix, barcode: 'LOW-' + suffix }
  await page.evaluate(async ({ name, barcode }) => {
    const response = await fetch('/api/products', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        clientRef: crypto.randomUUID(),
        saleUnitId: 2,
        unitRate: 1000,
        purchasePrice: 850,
        variants: [{ salePrice: 1200, lowStock: 5000, barcode, openingStock: 1000, openingValue: 850 }],
      }),
    })
    if (!response.ok) throw new Error('Could not create low-stock fixture: ' + await response.text())
  }, lowProduct)

  await page.getByRole('link', { name: 'Home', exact: true }).click()
  const badge = page.getByTestId('low-stock-badge')
  await expect(badge).toBeVisible()
  await expect(badge).toContainText('low-stock item')
  await badge.click()

  await expect(page.getByRole('heading', { name: 'Low stock', exact: true })).toBeVisible()
  const checkbox = page.getByRole('checkbox', { name: lowProduct.name, exact: true })
  // Earlier runs share this database, so the new item may be on a later page.
  const more = page.getByRole('button', { name: 'Load more', exact: true })
  await expect(checkbox.or(more).first()).toBeVisible()
  while (!await checkbox.count() && await more.count()) {
    const rows = await page.getByRole('checkbox').count()
    await more.click()
    await expect.poll(() => page.getByRole('checkbox').count()).toBeGreaterThan(rows)
  }
  await expect(checkbox).toBeVisible()
  await checkbox.check()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('low-stock-list.png'), fullPage: true })

  await page.getByRole('button', { name: 'Create purchase (1)', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'New purchase', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: lowProduct.name, exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('paginates low-stock list past 50 items and caps reorder selection at 30', async ({ page }) => {
  await signIn(page, 'owner@example.test')
  const prefix = 'BulkLow-' + crypto.randomUUID().slice(0, 6)
  await page.evaluate(async namePrefix => {
    const createBatch = async (batchIndex: number, count: number) => {
      const variants = Array.from({ length: count }, (_, i) => ({
        name: `V${batchIndex}-${i}`,
        salePrice: 500,
        lowStock: 5000,
        openingStock: 1000,
        openingValue: 300,
      }))
      const res = await fetch('/api/products', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: `${namePrefix}-${batchIndex}`,
          clientRef: crypto.randomUUID(),
          saleUnitId: 2,
          unitRate: 1000,
          purchasePrice: 300,
          variants,
        }),
      })
      if (!res.ok) throw new Error(await res.text())
    }
    await createBatch(1, 24)
    await createBatch(2, 24)
    await createBatch(3, 6)
  }, prefix)

  await page.getByRole('link', { name: 'Home', exact: true }).click()
  await page.getByTestId('low-stock-badge').click()
  await expect(page.getByRole('heading', { name: 'Low stock', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Load more', exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Select all', exact: true }).click()
  await expect(page.getByText('Up to 30 items can be added to one purchase.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Create purchase (30)', exact: true })).toBeVisible()

  const beforeRows = await page.locator('.stock-low-row').count()
  expect(beforeRows).toBe(50)
  await page.getByRole('button', { name: 'Load more', exact: true }).click()
  await expect.poll(() => page.locator('.stock-low-row').count()).toBeGreaterThan(beforeRows)
  await page.getByRole('button', { name: 'Create purchase (30)', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'New purchase', exact: true })).toBeVisible()
  await expect(page.locator('.purchase-line')).toHaveCount(30)
})
