import { expect, test, type Page } from '@playwright/test'

async function signIn(page: Page, login: string) {
  await page.goto('http://demo.localhost:5174/')
  await page.getByLabel('Email or phone').fill(login)
  await page.getByLabel('Password', { exact: true }).fill('inventory-local-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('navigation')).toBeVisible({ timeout: 15000 })
  await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible({ timeout: 15000 })
}

const fmtTaka = (paisa: number) =>
  '৳' + new Intl.NumberFormat('en-BD', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(paisa / 100)

test('owner sees accurate live dashboard totals, quick actions, Bangla toggle, and dark mode', async ({ page }, testInfo) => {
  await signIn(page, 'owner@example.test')

  const baseline = await page.evaluate(async () => {
    const res = await fetch('/api/dashboard')
    if (!res.ok) throw new Error(await res.text())
    return res.json() as Promise<{
      today: { salesTotal: number; expensesTotal: number; dueCollected: number; cashIn: number; digitalIn: number; grossProfit: number }
      totals: { receivable: number; payable: number }
    }>
  })

  const suffix = crypto.randomUUID().slice(0, 6)
  const created = await page.evaluate(async tag => {
    const prodRes = await fetch('/api/products', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'DashItem-' + tag,
        clientRef: crypto.randomUUID(),
        saleUnitId: 2,
        unitRate: 1000,
        variants: [{ salePrice: 50000, lowStock: 5000, openingStock: 3000, openingValue: 30000 }],
      }),
    })
    if (!prodRes.ok) throw new Error(await prodRes.text())
    const prod = await prodRes.json() as { product: { variants: { id: number }[] } }
    const variantId = prod.product.variants[0].id

    const custRes = await fetch('/api/parties', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'customer',
        customerCategory: 'b2c',
        name: 'DashCust-' + tag,
        mobile: null,
        address: null,
        openingDue: 0,
        clientRef: crypto.randomUUID(),
      }),
    })
    if (!custRes.ok) throw new Error(await custRes.text())
    const cust = await custRes.json() as { party: { id: number } }

    // Sale 1: 1 unit @ 500.00 (50000 paisa, COGS 10000), paid 30000 cash, due 20000
    const saleRes = await fetch('/api/sales', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRef: crypto.randomUUID(),
        customerId: cust.party.id,
        lines: [{ variantId, quantity: 1000, unitPrice: 50000 }],
        discount: 0,
        paid: 30000,
        paymentMethod: 'cash',
        subtotal: 50000,
        total: 50000,
        due: 20000,
      }),
    })
    if (!saleRes.ok) throw new Error(await saleRes.text())
    const sale = await saleRes.json() as { sale: { id: number; invoiceNo: number } }

    // Due collection: 5000 digital
    const payRes = await fetch(`/api/parties/${cust.party.id}/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 5000, method: 'digital', clientRef: crypto.randomUUID() }),
    })
    if (!payRes.ok) throw new Error(await payRes.text())

    // Expense: 2500 cash
    const expRes = await fetch('/api/expenses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'DashExp-' + tag, category: 'Tea', amount: 2500, paymentMethod: 'cash', clientRef: crypto.randomUUID() }),
    })
    if (!expRes.ok) throw new Error(await expRes.text())

    return { custName: 'DashCust-' + tag, invoiceNo: sale.sale.invoiceNo }
  }, suffix)

  const dashPromise = page.waitForResponse(r => r.url().endsWith('/api/dashboard') && r.status() === 200)
  await page.reload()
  const renderedData = await (await dashPromise).json() as {
    today: { salesTotal: number; expensesTotal: number; dueCollected: number; grossProfit: number }
    totals: { receivable: number }
  }
  expect(renderedData.today.salesTotal).toBeGreaterThanOrEqual(baseline.today.salesTotal + 50000)
  expect(renderedData.today.expensesTotal).toBeGreaterThanOrEqual(baseline.today.expensesTotal + 2500)
  expect(renderedData.today.dueCollected).toBeGreaterThanOrEqual(baseline.today.dueCollected + 5000)
  expect(renderedData.totals.receivable).toBeGreaterThanOrEqual(15000)

  await expect(page.getByTestId('kpi-sales')).toContainText(fmtTaka(renderedData.today.salesTotal))
  await expect(page.getByTestId('kpi-profit')).toContainText(fmtTaka(renderedData.today.grossProfit))
  await expect(page.getByTestId('kpi-expenses')).toContainText(fmtTaka(renderedData.today.expensesTotal))
  await expect(page.getByTestId('kpi-due-collected')).toContainText(fmtTaka(renderedData.today.dueCollected))
  await expect(page.getByTestId('kpi-receivable')).toContainText(fmtTaka(renderedData.totals.receivable))
  await expect(page.getByTestId('low-stock-badge')).toBeVisible()
  await expect(page.getByText(created.custName)).toBeVisible()

  await expect(page.getByRole('link', { name: 'New sale', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'New purchase', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Add expense', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Collect due', exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

  await page.screenshot({ path: testInfo.outputPath('dashboard-owner.png'), fullPage: true })

  // Verify dark mode and Bangla rendering without horizontal overflow
  await page.getByRole('button', { name: 'Dark mode' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.getByRole('button', { name: 'বাংলা' }).click()
  await expect(page.getByRole('link', { name: 'নতুন বিক্রি', exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.getByRole('button', { name: 'English' }).click()
  await page.getByRole('button', { name: 'Light mode' }).click()
})

test('salesman sees only own today sales without profit, expenses, or due balances', async ({ page }, testInfo) => {
  await signIn(page, 'sales@example.test')

  // Create one salesman sale (10000 cash)
  await page.evaluate(async () => {
    const res = await fetch('/api/sales', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRef: crypto.randomUUID(),
        lines: [{ variantId: null, name: 'Salesman Custom', unitName: 'Piece', quantity: 1000, unitPrice: 10000 }],
        discount: 0,
        paid: 10000,
        paymentMethod: 'cash',
        subtotal: 10000,
        total: 10000,
        due: 0,
      }),
    })
    if (!res.ok) throw new Error(await res.text())
  })

  await page.reload()
  await expect(page.getByTestId('kpi-sales')).toBeVisible()
  await expect(page.getByTestId('kpi-cash-digital')).toBeVisible()
  await expect(page.getByTestId('low-stock-badge')).toBeVisible()

  await expect(page.getByTestId('kpi-profit')).toHaveCount(0)
  await expect(page.getByTestId('kpi-expenses')).toHaveCount(0)
  await expect(page.getByTestId('kpi-due-collected')).toHaveCount(0)
  await expect(page.getByTestId('kpi-receivable')).toHaveCount(0)
  await expect(page.getByTestId('kpi-payable')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'New purchase' })).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('dashboard-salesman.png'), fullPage: true })
})
