import { expect, test, type Page } from '@playwright/test'

async function openSales(page: Page) {
  await page.goto('http://demo.localhost:5174')
  await page.getByLabel('Email or phone').fill('owner@example.test')
  await page.getByLabel('Password', { exact: true }).fill('inventory-local-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  if (await page.getByRole('button', { name: 'More', exact: true }).isVisible()) {
    await page.getByRole('button', { name: 'More', exact: true }).click()
  }
  await page.getByRole('link', { name: 'Sales', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Sales', exact: true })).toBeVisible()
}

test('lists sales, filters by search and date, checks reprint link, and voids an unpaid credit sale', async ({ page }, testInfo) => {
  await openSales(page)
  const suffix = crypto.randomUUID().slice(0, 8)
  const seeded = await page.evaluate(async tag => {
    const prodRes = await fetch('/api/products', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'VoidItem-' + tag,
        clientRef: crypto.randomUUID(),
        saleUnitId: 2,
        unitRate: 1000,
        variants: [{ salePrice: 10000, barcode: 'VOID-' + tag, openingStock: 5000, openingValue: 25000 }],
      }),
    })
    if (!prodRes.ok) throw new Error(await prodRes.text())
    const prod = await prodRes.json() as { product: { id: number; variants: { id: number }[] } }
    const variantId = prod.product.variants[0].id

    const custRes = await fetch('/api/parties', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRef: crypto.randomUUID(),
        type: 'customer',
        customerCategory: 'b2c',
        name: 'CreditCust-' + tag,
        mobile: null,
        address: null,
        openingDue: 0,
      }),
    })
    if (!custRes.ok) throw new Error(await custRes.text())
    const cust = await custRes.json() as { party: { id: number; name: string } }

    // Paid walk-in sale first (so variant's latest movement belongs to credit sale!)
    const cashRes = await fetch('/api/sales', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRef: crypto.randomUUID(),
        customerId: null,
        lines: [{ variantId, quantity: 1000, unitPrice: 10000 }],
        discount: 0,
        paid: 10000,
        paymentMethod: 'cash',
        subtotal: 10000,
        total: 10000,
        due: 0,
      }),
    })
    if (!cashRes.ok) throw new Error(await cashRes.text())
    const cash = await cashRes.json() as { sale: { id: number; invoiceNo: number; bizDate: string } }

    // Unpaid credit sale
    const creditRes = await fetch('/api/sales', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRef: crypto.randomUUID(),
        customerId: cust.party.id,
        lines: [{ variantId, quantity: 2000, unitPrice: 10000 }],
        discount: 0,
        paid: 0,
        paymentMethod: null,
        subtotal: 20000,
        total: 20000,
        due: 20000,
      }),
    })
    if (!creditRes.ok) throw new Error(await creditRes.text())
    const credit = await creditRes.json() as { sale: { id: number; invoiceNo: number; bizDate: string } }

    return {
      productId: prod.product.id,
      customerId: cust.party.id,
      customerName: cust.party.name,
      cashSale: cash.sale,
      creditSale: credit.sale,
    }
  }, suffix)

  const cashInv = 'INV-' + String(seeded.cashSale.invoiceNo).padStart(6, '0')
  const creditInv = 'INV-' + String(seeded.creditSale.invoiceNo).padStart(6, '0')

  await page.reload()
  await expect(page.getByRole('button', { name: new RegExp(creditInv) })).toBeVisible()
  await expect(page.getByRole('button', { name: new RegExp(cashInv) })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

  // Search filter
  const searchBox = page.getByLabel('Search invoice or customer', { exact: true })
  await searchBox.fill(seeded.customerName)
  await expect(page.getByRole('button', { name: new RegExp(creditInv) })).toBeVisible()
  await expect(page.getByRole('button', { name: new RegExp(cashInv) })).toHaveCount(0)

  // Date filter: non-matching date shows empty state
  await searchBox.fill('')
  await page.getByLabel('Date', { exact: true }).fill('2020-01-01')
  await expect(page.getByText('No sales found.', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'All dates', exact: true }).click()
  await expect(page.getByRole('button', { name: new RegExp(cashInv) })).toBeVisible()

  // Paid sale detail: Reprint link present, Void sale button absent
  await page.getByRole('button', { name: new RegExp(cashInv) }).click()
  await expect(page.getByRole('heading', { name: cashInv, exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Reprint', exact: true })).toHaveAttribute('href', `/print/${seeded.cashSale.id}`)
  await expect(page.getByRole('button', { name: 'Void sale', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Back to sales', exact: true }).click()

  // Credit sale detail: Reprint link present, Void sale button present, void it
  await page.getByRole('button', { name: new RegExp(creditInv) }).click()
  await expect(page.getByRole('heading', { name: creditInv, exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Reprint', exact: true })).toHaveAttribute('href', `/print/${seeded.creditSale.id}`)
  await expect(page.getByTestId('sale-due')).toHaveText('৳200.00')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('sale-detail.png'), fullPage: true })

  await page.getByRole('button', { name: 'Void sale', exact: true }).click()
  const voidDialog = page.getByRole('dialog', { name: 'Void sale' })
  await voidDialog.getByLabel('Reason', { exact: true }).fill('Returned at counter ' + suffix)
  await voidDialog.getByRole('button', { name: 'Confirm void', exact: true }).click()

  await expect(page.getByTestId('sale-status')).toHaveText('Voided')
  await expect(page.getByTestId('sale-void-reason')).toContainText('Returned at counter ' + suffix)
  await expect(page.getByRole('button', { name: 'Void sale', exact: true })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('sale-voided.png'), fullPage: true })

  await page.getByRole('button', { name: 'Back to sales', exact: true }).click()
  await expect(page.getByRole('button', { name: new RegExp(`${creditInv}.*Voided`) })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

  // Verify stock & customer due restored via API
  const verified = await page.evaluate(async ({ productId, customerId }) => {
    const [prodRes, custRes] = await Promise.all([
      fetch('/api/products/' + productId),
      fetch('/api/parties/' + customerId),
    ])
    const prod = await prodRes.json() as { product: { variants: { stock: number }[] } }
    const cust = await custRes.json() as { party: { due: number } }
    return { stock: prod.product.variants[0].stock, due: cust.party.due }
  }, { productId: seeded.productId, customerId: seeded.customerId })

  expect(verified.stock).toBe(4000) // 5000 opening - 1000 cash sale, 2000 credit sale restored
  expect(verified.due).toBe(0)
})
