import { expect, test, type Page } from '@playwright/test'

async function openPos(page: Page, login = 'owner@example.test') {
  await page.goto('http://demo.localhost:5174')
  await page.getByLabel('Email or phone').fill(login)
  await page.getByLabel('Password', { exact: true }).fill('inventory-local-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('link', { name: 'Sell', exact: true }).click()
  await expect(page.getByLabel('Search product or scan barcode', { exact: true })).toBeVisible()
}

async function seedPosProducts(page: Page) {
  const suffix = crypto.randomUUID().slice(0, 8)
  const items = [1, 2, 3].map(n => ({
    name: `POSItem${n}-${suffix}`,
    barcode: `POS-${n}-${suffix}`,
    salePrice: n * 10000,
  }))
  await page.evaluate(async list => {
    for (const item of list) {
      const res = await fetch('/api/products', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: item.name,
          clientRef: crypto.randomUUID(),
          saleUnitId: 2,
          unitRate: 1000,
          variants: [{ salePrice: item.salePrice, barcode: item.barcode, openingStock: 5000, openingValue: 25000 }],
        }),
      })
      if (!res.ok) throw new Error(await res.text())
    }
  }, items)
  await page.reload()
  await expect(page.getByRole('button', { name: new RegExp(items[0].name) })).toBeVisible()
  return items
}

test('completes a 3-item cash sale in <= 6 taps and persists cart across reload', async ({ page }, testInfo) => {
  await openPos(page)
  const items = await seedPosProducts(page)

  // Tap 1, 2, 3: add 3 items
  await page.getByRole('button', { name: new RegExp(items[0].name) }).click()
  await page.getByRole('button', { name: new RegExp(items[1].name) }).click()

  // Reload and confirm cart persisted
  await page.reload()
  await expect(page.getByRole('button', { name: new RegExp(items[2].name) })).toBeVisible()
  await page.getByRole('button', { name: new RegExp(items[2].name) }).click()

  // Tap 4: open Pay sheet (sticky Pay on mobile, cart Pay on desktop)
  await page.getByRole('button', { name: 'Pay', exact: true }).first().click()
  const payDialog = page.getByRole('dialog', { name: 'Payment' })
  await expect(payDialog).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

  // Tap 5: Complete sale (exact default)
  await payDialog.getByRole('button', { name: 'Complete sale', exact: true }).click()
  const doneDialog = page.getByRole('dialog', { name: 'Sale completed' })
  await expect(doneDialog).toBeVisible()
  await expect(doneDialog).toContainText('৳600.00')
  await page.screenshot({ path: testInfo.outputPath('pos-sale-done.png'), fullPage: true })

  // Verify persisted invoice via API
  const href = await doneDialog.getByRole('link', { name: 'Print receipt', exact: true }).getAttribute('href')
  const saleId = href!.split('/').pop()!
  const persisted = await page.evaluate(async id => {
    const res = await fetch('/api/sales/' + id)
    return res.json() as Promise<{ sale: { total: number; paid: number; due: number } }>
  }, saleId)
  expect(persisted.sale.total).toBe(60000)
  expect(persisted.sale.paid).toBe(60000)
  expect(persisted.sale.due).toBe(0)
})

test('handles partial payment with customer due, undo remove and retry recovery', async ({ page }) => {
  await openPos(page, 'sales@example.test')
  const suffix = crypto.randomUUID().slice(0, 6)
  // Add first available tile twice then undo remove once
  const firstTile = page.locator('.pos-tile').first()
  await expect(firstTile).toBeVisible()
  await firstTile.click()

  const mobile = await page.locator('.pos-sticky-bar').isVisible()
  if (mobile) {
    await page.locator('.pos-sticky-bar button').first().click()
    await page.getByRole('dialog', { name: 'Cart' }).getByRole('button', { name: 'Remove', exact: true }).first().click()
    await page.getByRole('dialog', { name: 'Cart' }).getByRole('button', { name: 'Close', exact: true }).click()
  } else {
    await page.locator('.pos-desktop-cart').getByRole('button', { name: 'Remove', exact: true }).first().click()
  }
  await expect(page.getByText('Removed from cart.')).toBeVisible()
  await page.getByRole('button', { name: 'Undo', exact: true }).click()

  await page.getByRole('button', { name: 'Pay', exact: true }).first().click()
  const payDialog = page.getByRole('dialog', { name: 'Payment' })
  await payDialog.getByLabel('Amount received (৳)', { exact: true }).fill('1')
  await expect(payDialog.getByText('Due', { exact: true })).toBeVisible()

  await payDialog.getByRole('button', { name: 'Complete sale', exact: true }).click()
  await expect(payDialog.getByRole('alert')).toContainText('Choose a customer when an amount is due.')

  await payDialog.getByRole('button', { name: 'New customer', exact: true }).click()
  const custName = 'WalkCust-' + suffix
  await payDialog.getByLabel('Name', { exact: true }).fill(custName)
  await payDialog.getByRole('button', { name: 'Save customer', exact: true }).click()
  await expect(payDialog.locator('strong', { hasText: custName })).toBeVisible()

  // Simulate lost response once, then recover
  let dropOnce = true
  await page.route('**/api/sales', route => {
    if (route.request().method() === 'POST' && dropOnce) {
      dropOnce = false
      return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'INTERNAL_ERROR' }) })
    }
    return route.continue()
  })
  await payDialog.getByRole('button', { name: 'Complete sale', exact: true }).click()
  await expect(payDialog.getByRole('button', { name: 'Check pending sale', exact: true })).toBeVisible()
  await payDialog.getByRole('button', { name: 'Check pending sale', exact: true }).click()
  await payDialog.getByRole('button', { name: 'Complete sale', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Sale completed' })).toBeVisible()
})
