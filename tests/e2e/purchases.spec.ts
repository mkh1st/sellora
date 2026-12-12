import { expect, test, type Page } from '@playwright/test'

async function openPurchases(page: Page) {
  await page.goto('http://demo.localhost:5174')
  await page.getByLabel('Email or phone').fill('owner@example.test')
  await page.getByLabel('Password', { exact: true }).fill('inventory-local-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  if (await page.getByRole('button', { name: 'More', exact: true }).isVisible()) {
    await page.getByRole('button', { name: 'More', exact: true }).click()
  }
  await page.getByRole('link', { name: 'Purchases', exact: true }).click()
}

async function addFixture(page: Page) {
  const suffix = crypto.randomUUID().slice(0, 8)
  const fixture = { name: 'Carton ' + suffix, barcode: 'BUY-' + suffix }
  await page.evaluate(async ({ name, barcode }) => {
    const result = await fetch('/api/products', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name, clientRef: crypto.randomUUID(), saleUnitId: 2, purchaseUnitId: 3, unitRate: 3000,
        variants: [{ salePrice: 100, barcode, openingStock: 3000, openingValue: 100 }],
      }),
    })
    if (!result.ok) throw new Error('Could not create test product: ' + await result.text())
  }, fixture)
  return fixture
}

test('scans a purchase line, adds a supplier, reconciles due, and voids the purchase', async ({ page }, testInfo) => {
  await openPurchases(page)
  const fixture = await addFixture(page)
  await page.getByRole('button', { name: 'New purchase', exact: true }).click()
  await page.getByRole('button', { name: 'Scan barcode', exact: true }).click()
  const scanner = page.getByRole('dialog')
  await scanner.getByRole('textbox').fill(fixture.barcode)
  await scanner.getByRole('textbox').press('Enter')
  await expect(page.getByRole('heading', { name: fixture.name, exact: true })).toBeVisible()
  await page.getByLabel('Quantity (Box)', { exact: true }).fill('2')
  await page.getByLabel('Price per Box (৳)', { exact: true }).fill('1.25')
  await page.getByLabel('Discount (৳)', { exact: true }).fill('0.25')
  await page.getByRole('button', { name: 'Save purchase', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('Choose a supplier when an amount is due.')
  await page.getByRole('button', { name: 'Add supplier', exact: true }).click()
  const supplier = page.getByRole('dialog')
  const supplierName = 'Wholesale ' + fixture.barcode
  await supplier.getByLabel('Name', { exact: true }).fill(supplierName)
  await supplier.getByRole('button', { name: 'Add supplier', exact: true }).click()
  await expect(page.getByText(supplierName, { exact: true })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('purchase-entry.png'), fullPage: true })
  await page.getByRole('button', { name: 'Save purchase', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Purchase details' })).toBeVisible()
  await expect(page.getByText('6 Piece', { exact: true })).toBeVisible()
  await expect(page.getByTestId('purchase-due')).toHaveText('৳2.25')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('purchase-details.png'), fullPage: true })
  await page.getByRole('button', { name: 'Void purchase', exact: true }).click()
  await page.getByRole('dialog').getByLabel('Reason', { exact: true }).fill('Duplicate delivery')
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm void', exact: true }).click()
  await expect(page.getByText('Voided', { exact: true })).toBeVisible()
  await expect(page.getByText('Duplicate delivery', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('recovers a paid purchase after a lost response and keeps one stock receipt', async ({ page }) => {
  await openPurchases(page)
  const fixture = await addFixture(page)
  await page.getByRole('button', { name: 'New purchase', exact: true }).click()
  await page.getByLabel('Search products or barcode', { exact: true }).fill(fixture.name)
  await page.getByRole('button', { name: fixture.name, exact: true }).click()
  await page.getByLabel('Price per Box (৳)', { exact: true }).fill('1.50')
  await page.getByLabel('Paid (৳)', { exact: true }).fill('1.50')
  await page.evaluate(() => {
    const fetch = window.fetch.bind(window)
    window.fetch = async (input, options) => {
      const response = await fetch(input, options)
      if (input === '/api/purchases' && options?.method === 'POST' && response.ok) {
        await response.clone().arrayBuffer()
        throw new TypeError('Purchase response lost')
      }
      return response
    }
  })
  await page.getByRole('button', { name: 'Save purchase', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Check pending purchase', exact: true })).toBeVisible()
  await page.reload()
  await page.getByRole('button', { name: 'Check pending purchase', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Purchase details' })).toBeVisible()
  await expect(page.getByTestId('purchase-due')).toHaveText('৳0.00')
  await expect(page.getByRole('button', { name: 'Void purchase', exact: true })).toHaveCount(0)
  const stock = await page.evaluate(async name => {
    const list = await (await fetch('/api/products?q=' + encodeURIComponent(name))).json() as { products: { id: number }[] }
    const data = await (await fetch('/api/products/' + list.products[0].id)).json() as {
      product: { variants: { stock: number }[] }
    }
    return data.product.variants[0].stock
  }, fixture.name)
  expect(stock).toBe(6000)
})
