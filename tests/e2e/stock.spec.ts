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
  await page.getByRole('button', { name: 'Adjust stock', exact: true }).click()
  const formAdjust = page.getByRole('dialog', { name: 'Adjust stock' })
  await formAdjust.getByRole('combobox', { name: 'Adjustment type' }).selectOption('manual_add')
  await formAdjust.getByLabel('Quantity', { exact: true }).fill('2')
  await formAdjust.getByLabel('Total cost value (৳, optional)', { exact: true }).fill('10')
  await formAdjust.getByLabel('Reason', { exact: true }).fill('Found shelf')
  await formAdjust.getByRole('button', { name: 'Save adjustment', exact: true }).click()

  await expect(formAdjust).toBeHidden()
  await expect(page.getByText('Current stock 6')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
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
  await expect(checkbox).toBeVisible()
  await checkbox.check()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('low-stock-list.png'), fullPage: true })

  await page.getByRole('button', { name: 'Create purchase (1)', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'New purchase', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: lowProduct.name, exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
