import { expect, test, type Page } from '@playwright/test'

async function openStatement(page: Page, type: 'customer' | 'supplier', openingDue: string) {
  await page.goto('http://demo.localhost:5174')
  await page.getByLabel('Email or phone').fill('owner@example.test')
  await page.getByLabel('Password', { exact: true }).fill('inventory-local-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  if (await page.getByRole('button', { name: 'More', exact: true }).isVisible()) {
    await page.getByRole('button', { name: 'More', exact: true }).click()
  }
  await page.getByRole('link', { name: 'Customers & suppliers' }).click()
  if (type === 'supplier') await page.getByRole('button', { name: 'Suppliers', exact: true }).click()
  const name = `Statement ${crypto.randomUUID().slice(0, 8)}`
  await page.getByRole('button', { name: `Add ${type}`, exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Name', { exact: true }).fill(name)
  await dialog.getByLabel('Opening due (৳)').fill(openingDue)
  await dialog.getByRole('button', { name: `Add ${type}`, exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await page.getByLabel('Search by name or mobile').fill(name)
  await page.getByRole('button', { name: new RegExp(name) }).click()
  await dialog.getByRole('button', { name: 'Statement', exact: true }).click()
  return { name, dialog }
}

test('customer statement collects, reverses, prints and shares the reconciled balance', async ({ page }) => {
  const { name, dialog } = await openStatement(page, 'customer', '10.01')
  const collect = dialog.getByRole('button', { name: 'Collect payment', exact: true })
  await collect.click()
  await dialog.getByLabel('Amount (৳)').fill('4.03')
  await dialog.getByLabel('Payment method').selectOption('digital')
  await dialog.getByLabel('Note', { exact: true }).fill('Counter transfer')
  await collect.click()
  await expect(dialog.getByText('Payment recorded.', { exact: true })).toBeVisible()
  await expect(dialog.getByText('Closing balance')).toContainText('৳5.98')
  await expect(dialog.getByText('Counter transfer')).toBeVisible()
  const reverse = dialog.getByRole('button', { name: 'Reverse payment', exact: true })
  await reverse.click()
  await dialog.getByLabel('Reason', { exact: true }).fill('Incorrect account')
  await reverse.click()
  await expect(dialog.getByText('Payment reversed.', { exact: true })).toBeVisible()
  await expect(dialog.getByText('Closing balance')).toContainText('৳10.01')
  await expect(dialog.getByText('Incorrect account')).toBeVisible()
  await expect(reverse).toHaveCount(0)
  await page.evaluate(() => {
    window.print = () => { document.documentElement.dataset.printed = 'true' }
    Object.defineProperty(navigator, 'share', { configurable: true, value: async (details: ShareData) => {
      document.documentElement.dataset.shared = details.text
    } })
  })
  await dialog.getByRole('button', { name: 'Print statement' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-printed', 'true')
  await dialog.getByRole('button', { name: 'Share statement' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-shared', new RegExp(`${name}.*Closing balance ৳10.01`, 's'))
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('supplier payment recovers after the initial response is lost', async ({ page }) => {
  const { name, dialog } = await openStatement(page, 'supplier', '7.11')
  await page.route('**/api/parties/*/payments', route => route.abort('failed'), { times: 1 })
  const pay = dialog.getByRole('button', { name: 'Pay supplier', exact: true })
  await pay.click()
  await dialog.getByLabel('Amount (৳)').fill('3.02')
  const original = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/payments'))
  await pay.click()
  await expect(dialog.getByRole('button', { name: 'Check pending save' })).toBeVisible()
  const request = await original
  const path = new URL(request.url()).pathname
  expect(await page.evaluate(async ({ path, body }) => (await fetch(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
  })).status, { path, body: request.postData()! })).toBe(201)
  await page.reload()
  await page.getByRole('button', { name: 'Suppliers', exact: true }).click()
  await page.getByLabel('Search by name or mobile').fill(name)
  await page.getByRole('button', { name: new RegExp(name) }).click()
  await dialog.getByRole('button', { name: 'Statement', exact: true }).click()
  await dialog.getByRole('button', { name: 'Check pending save' }).click()
  await expect(dialog.getByText('Closing balance')).toContainText('৳4.09')
  await expect(dialog.getByText('Payment', { exact: true })).toHaveCount(1)
})

test('cancelling a missing payment result rejects its delayed request', async ({ page }) => {
  const { dialog } = await openStatement(page, 'customer', '12.40')
  await page.route('**/api/parties/*/payments', route => route.abort('failed'), { times: 1 })
  const collect = dialog.getByRole('button', { name: 'Collect payment', exact: true })
  await collect.click()
  await dialog.getByLabel('Amount (৳)').fill('3.01')
  const original = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/payments'))
  await collect.click()
  await dialog.getByRole('button', { name: 'Check pending save' }).click()
  await dialog.getByRole('button', { name: 'Cancel pending action' }).click()
  await expect(dialog.getByText('The pending action was cancelled.')).toBeVisible()
  const request = await original
  const path = new URL(request.url()).pathname
  expect(await page.evaluate(async ({ path, body }) => (await fetch(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
  })).status, { path, body: request.postData()! })).toBe(409)
  await expect(dialog.getByText('Closing balance')).toContainText('৳12.40')
  await collect.click()
  await dialog.getByLabel('Amount (৳)').fill('1.05')
  await collect.click()
  await expect(dialog.getByText('Closing balance')).toContainText('৳11.35')
})
