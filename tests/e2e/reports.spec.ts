import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'

async function signIn(page: Page, login: string) {
  await page.goto('http://demo.localhost:5174/')
  await page.getByLabel('Email or phone').fill(login)
  await page.getByLabel('Password', { exact: true }).fill('inventory-local-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('navigation')).toBeVisible({ timeout: 15000 })
}

test('owner views summary, SVG chart, dues, stock value, top products, CSV exports, Bangla, and dark mode', async ({ page }, testInfo) => {
  await signIn(page, 'owner@example.test')

  const suffix = crypto.randomUUID().slice(0, 6)
  const customName = '=CustomRep-' + suffix
  const partyName = '=RepCust-' + suffix

  await page.evaluate(async ({ customName, partyName, suffix }) => {
    const prodRes = await fetch('/api/products', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'RepItem-' + suffix,
        clientRef: crypto.randomUUID(),
        saleUnitId: 2,
        unitRate: 1000,
        variants: [{ salePrice: 40000, lowStock: 2000, openingStock: 5000, openingValue: 20000 }],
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
        name: partyName,
        mobile: null,
        address: null,
        openingDue: 0,
        clientRef: crypto.randomUUID(),
      }),
    })
    if (!custRes.ok) throw new Error(await custRes.text())
    const cust = await custRes.json() as { party: { id: number } }

    // Discounted mixed sale (catalog + custom item with unknown cost) + due
    const saleRes = await fetch('/api/sales', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRef: crypto.randomUUID(),
        customerId: cust.party.id,
        lines: [
          { variantId, quantity: 1000, unitPrice: 40000 },
          { variantId: null, name: customName, unitName: 'Piece', quantity: 1000, unitPrice: 20000 },
        ],
        discount: 5000,
        paid: 35000,
        paymentMethod: 'cash',
        subtotal: 60000,
        total: 55000,
        due: 20000,
      }),
    })
    if (!saleRes.ok) throw new Error(await saleRes.text())

    // Voided sale (must not appear in reports)
    const voidSaleRes = await fetch('/api/sales', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRef: crypto.randomUUID(),
        customerId: cust.party.id,
        lines: [{ variantId, quantity: 1000, unitPrice: 40000 }],
        discount: 0,
        paid: 0,
        paymentMethod: null,
        subtotal: 40000,
        total: 40000,
        due: 40000,
      }),
    })
    if (!voidSaleRes.ok) throw new Error(await voidSaleRes.text())
    const voidSale = await voidSaleRes.json() as { sale: { id: number } }
    const doVoid = await fetch(`/api/sales/${voidSale.sale.id}/void`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientRef: crypto.randomUUID(), reason: 'E2E void' }),
    })
    if (!doVoid.ok) throw new Error(await doVoid.text())

    const expRes = await fetch('/api/expenses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'RepExp-' + suffix, category: 'Power', amount: 3000, paymentMethod: 'digital', clientRef: crypto.randomUUID() }),
    })
    if (!expRes.ok) throw new Error(await expRes.text())
  }, { customName, partyName, suffix })

  await page.getByRole('link', { name: 'Reports', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Reports', exact: true })).toBeVisible({ timeout: 15000 })
  await expect(page.getByTestId('rep-sales')).toBeVisible()
  await expect(page.getByTestId('rep-gross-profit')).toContainText('Incomplete cost')
  await expect(page.locator('svg[role="img"]')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

  // Switch grouping day -> month -> year -> day
  await page.getByLabel('Group').selectOption('month')
  await expect(page.locator('.rep-table tbody tr').first()).toBeVisible()
  await page.getByLabel('Group').selectOption('year')
  await expect(page.locator('.rep-table tbody tr').first()).toBeVisible()
  await page.getByLabel('Group').selectOption('day')

  // Invalid date range disables Export CSV and shows validation error
  const fromInput = page.getByLabel('From')
  const prevFrom = await fromInput.inputValue()
  await fromInput.fill('2099-12-31')
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Export CSV', exact: true })).toBeDisabled()
  await fromInput.fill(prevFrom)
  await expect(page.getByRole('link', { name: 'Export CSV', exact: true })).toBeVisible()

  await page.screenshot({ path: testInfo.outputPath('reports-summary.png'), fullPage: true })

  // Dues tab + formula-safe CSV download
  await page.getByRole('tab', { name: 'Dues', exact: true }).click()
  await expect(page.getByText(partyName)).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  const dueDownload = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Export CSV', exact: true }).click()
  const dueFile = await (await dueDownload).path()
  expect(dueFile).toBeTruthy()
  const dueCsvText = readFileSync(dueFile!, 'utf8')
  expect(dueCsvText).toContain(`"'${partyName}"`)

  // Stock value tab
  await page.getByRole('tab', { name: 'Stock value', exact: true }).click()
  await expect(page.getByText('RepItem-' + suffix)).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

  // Top products tab + formula-safe CSV
  await page.getByRole('tab', { name: 'Top products', exact: true }).click()
  await expect(page.getByText(customName)).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  const topDownload = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Export CSV', exact: true }).click()
  const topFile = await (await topDownload).path()
  expect(readFileSync(topFile!, 'utf8')).toContain(`"'${customName}"`)

  // Bangla + dark mode
  await page.getByRole('button', { name: 'Dark mode' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.getByRole('button', { name: 'বাংলা' }).click()
  await expect(page.getByRole('heading', { name: 'প্রতিবেদন', exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.getByRole('button', { name: 'English' }).click()
  await page.getByRole('button', { name: 'Light mode' }).click()
})

test('salesman cannot view reports UI or call reports API', async ({ page }) => {
  await signIn(page, 'sales@example.test')
  await expect(page.getByRole('link', { name: 'Reports' })).toHaveCount(0)
  await page.goto('http://demo.localhost:5174/reports')
  await expect(page.getByText('This workspace could not be found.')).toBeVisible()
  const status = await page.evaluate(async () => (await fetch('/api/reports/summary')).status)
  expect(status).toBe(403)
})
