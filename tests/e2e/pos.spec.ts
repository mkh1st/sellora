import { request as httpRequest } from 'node:http'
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

async function paymentControls(page: Page) {
  if (await page.locator('.pos-sticky-bar').isVisible()) {
    await page.getByRole('button', { name: 'Pay', exact: true }).click()
    return page.getByRole('dialog', { name: 'Payment' })
  }
  const cart = page.getByRole('complementary', { name: 'Cart' })
  await expect(cart.getByRole('button', { name: 'Complete sale', exact: true })).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Payment' })).toHaveCount(0)
  return cart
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

  // Mobile opens Payment from the sticky bar. Desktop pays directly in the cart.
  const payDialog = await paymentControls(page)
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

  const payDialog = await paymentControls(page)
  await payDialog.getByLabel('Amount received (৳)', { exact: true }).fill('1')
  await expect(payDialog.getByText('Due', { exact: true })).toBeVisible()

  await payDialog.getByRole('button', { name: 'Complete sale', exact: true }).click()
  await expect(payDialog.getByRole('alert')).toContainText('Choose a customer when an amount is due.')

  await payDialog.getByRole('button', { name: 'New customer', exact: true }).click()
  const custName = 'WalkCust-' + suffix
  const mobileNumber = '017' + String(parseInt(suffix, 16)).padStart(8, '0')
  await payDialog.getByLabel('Name', { exact: true }).fill(custName)
  await payDialog.getByLabel('Mobile (optional)').fill(mobileNumber)
  await payDialog.getByRole('button', { name: 'Save customer', exact: true }).click()
  await expect(payDialog.getByLabel('Select customer')).toHaveValue(custName)
  await payDialog.getByRole('button', { name: 'Walk-in customer', exact: true }).click()
  await payDialog.getByLabel('Select customer').fill(custName)
  await expect(payDialog.getByRole('option', { name: custName + ' ' + mobileNumber })).toBeVisible()
  await payDialog.getByLabel('Select customer').fill(mobileNumber.slice(-7))
  await payDialog.getByRole('option', { name: custName + ' ' + mobileNumber }).click()
  await expect(payDialog.getByLabel('Select customer')).toHaveValue(custName)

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

test('adds a custom item and sells it, and quick-add product is owner-only and adds to catalog and cart', async ({ page }) => {
  // Salesman sees Custom item, does NOT see Quick add product
  await openPos(page, 'sales@example.test')
  await expect(page.getByRole('button', { name: 'Custom item', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Quick add product', exact: true })).toHaveCount(0)

  // Salesman adds a custom item and completes sale
  await page.getByRole('button', { name: 'Custom item', exact: true }).click()
  const customDialog = page.getByRole('dialog', { name: 'Add custom item' })
  await expect(customDialog).toBeVisible()
  await customDialog.getByLabel('Item name', { exact: true }).fill('Gift Wrap')
  await customDialog.getByLabel('Unit price (৳)', { exact: true }).fill('25')
  await customDialog.getByLabel('Quantity', { exact: true }).fill('2')
  await customDialog.getByLabel('Unit (optional)', { exact: true }).fill('Sheet')
  await customDialog.getByRole('button', { name: 'Add to cart', exact: true }).click()
  await expect(customDialog).toHaveCount(0)

  const payDialog = await paymentControls(page)
  await payDialog.getByRole('button', { name: 'Complete sale', exact: true }).click()
  const doneDialog = page.getByRole('dialog', { name: 'Sale completed' })
  await expect(doneDialog).toBeVisible()
  await expect(doneDialog).toContainText('৳50.00')

  const href = await doneDialog.getByRole('link', { name: 'Print receipt', exact: true }).getAttribute('href')
  const customSaleId = href!.split('/').pop()!
  const persisted = await page.evaluate(async id => {
    const res = await fetch('/api/sales/' + id)
    return res.json() as Promise<{ sale: { total: number; lines: { variantId: number | null; name: string; unitName: string }[] } }>
  }, customSaleId)
  expect(persisted.sale.total).toBe(5000)
  expect(persisted.sale.lines[0]).toMatchObject({ variantId: null, name: 'Gift Wrap', unitName: 'Sheet' })

  // Sign out and log in as owner to verify Quick add product
  await page.getByRole('button', { name: 'New sale', exact: true }).click()
  await page.evaluate(() => fetch('/api/auth/logout', { method: 'POST' }))
  await openPos(page, 'owner@example.test')

  await expect(page.getByRole('button', { name: 'Quick add product', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Quick add product', exact: true }).click()

  const quickDialog = page.getByRole('dialog', { name: 'Quick add product' })
  await expect(quickDialog).toBeVisible()
  const productName = 'QuickDrink-' + crypto.randomUUID().slice(0, 6)
  await quickDialog.getByLabel('Product name', { exact: true }).fill(productName)
  await quickDialog.getByLabel('Sale price (৳)', { exact: true }).fill('35')
  await quickDialog.getByLabel('Purchase price (৳, optional)', { exact: true }).fill('25')
  await quickDialog.getByLabel('Opening stock (optional)', { exact: true }).fill('10')
  await quickDialog.getByRole('button', { name: 'Save & add to cart', exact: true }).click()
  await expect(quickDialog).toHaveCount(0)

  // Newly created product appears in POS catalog tiles AND in cart
  await expect(page.getByRole('button', { name: new RegExp(productName) })).toBeVisible()
  const mobile = await page.locator('.pos-sticky-bar').isVisible()
  if (mobile) {
    await expect(page.locator('.pos-sticky-bar')).toContainText('৳35.00')
    await page.locator('.pos-sticky-bar button').first().click()
    await expect(page.getByRole('dialog', { name: 'Cart' })).toContainText(productName)
    await page.getByRole('dialog', { name: 'Cart' }).getByRole('button', { name: 'Close', exact: true }).click()
  } else {
    await expect(page.locator('.pos-desktop-cart')).toContainText(productName)
    await expect(page.locator('.pos-desktop-cart')).toContainText('৳35.00')
  }

  // Simulate lost response on Quick-add product creation -> edit/reload keeps clientRef -> recovery adds original without duplicate
  const recoveryName = 'Recovered-' + crypto.randomUUID().slice(0, 6)
  let failOnce = true
  await page.route('**/api/products', async route => {
    if (failOnce && route.request().method() === 'POST') {
      failOnce = false
      const url = new URL(route.request().url())
      const headers = await route.request().allHeaders()
      const body = route.request().postDataBuffer() ?? Buffer.alloc(0)
      const status = await new Promise<number>((resolve, reject) => {
        const req = httpRequest({
          host: '127.0.0.1',
          port: Number(url.port || 80),
          path: url.pathname + url.search,
          method: 'POST',
          headers: { ...headers, host: url.host, 'content-length': String(body.length) },
        }, res => {
          res.resume()
          res.on('end', () => resolve(res.statusCode ?? 0))
        })
        req.on('error', reject)
        req.end(body)
      })
      expect(status).toBe(201)
      await route.abort('failed')
      return
    }
    await route.continue()
  })

  await page.getByRole('button', { name: 'Quick add product', exact: true }).click()
  const quickDialog2 = page.getByRole('dialog', { name: 'Quick add product' })
  await quickDialog2.getByLabel('Product name', { exact: true }).fill(recoveryName)
  await quickDialog2.getByLabel('Sale price (৳)', { exact: true }).fill('42')
  await quickDialog2.getByRole('button', { name: 'Save & add to cart', exact: true }).click()

  await expect(quickDialog2.getByRole('button', { name: 'Check pending product', exact: true })).toBeVisible()
  // Editing after failure must NOT rotate clientRef or unlock a second product creation
  await quickDialog2.getByLabel('Product name', { exact: true }).fill(recoveryName + '-edited')
  await expect(quickDialog2.getByRole('button', { name: 'Save & add to cart', exact: true })).toBeDisabled()
  await expect(quickDialog2.getByRole('button', { name: 'Check pending product', exact: true })).toBeVisible()

  // Reload POS: pending quick-add persists across reload and recovers via /api/products/creation without duplicate
  await page.reload()
  await expect(page.getByRole('button', { name: 'Check pending product', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Check pending product', exact: true }).click()
  await expect(page.locator('.pos-tile', { hasText: recoveryName })).toBeVisible()

  const listAfterRecover = await page.evaluate(async name => {
    const res = await fetch('/api/products?q=' + encodeURIComponent(name))
    return res.json() as Promise<{ products: { id: number; name: string }[] }>
  }, recoveryName)
  expect(listAfterRecover.products.filter(p => p.name === recoveryName)).toHaveLength(1)
})
