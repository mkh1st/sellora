import { expect, test, type Page } from '@playwright/test'

async function openDirectory(page: Page) {
  await page.goto('http://demo.localhost:5174')
  await page.getByLabel('Email or phone').fill('owner@example.test')
  await page.getByLabel('Password', { exact: true }).fill('inventory-local-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  if (await page.getByRole('button', { name: 'More', exact: true }).isVisible()) {
    await page.getByRole('button', { name: 'More', exact: true }).click()
  }
  await page.getByRole('link', { name: 'Customers & suppliers' }).click()
}

test('customer opening due, shared mobile, filters, archive and supplier creation', async ({ page }) => {
  await openDirectory(page)
  const suffix = crypto.randomUUID().slice(0, 8)
  const mobile = '017' + String(crypto.getRandomValues(new Uint32Array(1))[0] % 100_000_000).padStart(8, '0')
  const addCustomer = page.getByRole('button', { name: 'Add customer' })
  const form = page.getByRole('dialog')
  await addCustomer.click()
  await form.getByLabel('Name', { exact: true }).fill(`Bridge Stores ${suffix}`)
  await form.getByLabel('Mobile', { exact: true }).fill(mobile)
  await form.getByLabel('Customer category').selectOption('b2b')
  await form.getByLabel('Opening due (৳)').fill('120.05')
  await form.getByRole('button', { name: 'Add customer' }).click()
  await expect(page.getByText('Contact saved.')).toBeVisible()
  const search = page.getByLabel('Search by name or mobile')
  await search.fill(mobile)
  const row = page.getByRole('button', { name: new RegExp(`Bridge Stores ${suffix}`) })
  await expect(row).toContainText('৳120.05')
  await expect(row).toContainText('Business (B2B)')

  await addCustomer.click()
  await form.getByLabel('Name', { exact: true }).fill(`Bridge Family ${suffix}`)
  await form.getByLabel('Mobile', { exact: true }).fill(mobile)
  await form.getByRole('button', { name: 'Add customer' }).click()
  await expect(page.getByText('Another active contact shares this mobile number.')).toBeVisible()
  await page.getByLabel('Has due', { exact: true }).check()
  await expect(page.getByRole('button', { name: new RegExp(`Bridge Family ${suffix}`) })).toHaveCount(0)

  await row.click()
  await form.getByLabel('Address', { exact: true }).fill('Pier 8')
  await form.getByRole('button', { name: 'Save changes' }).click()
  await expect(form).toHaveCount(0)
  await row.click()
  await expect(form.getByLabel('Address', { exact: true })).toHaveValue('Pier 8')
  await form.getByRole('button', { name: 'Archive', exact: true }).click()
  await form.getByRole('button', { name: 'Archive', exact: true }).click()
  await expect(page.getByText('Contact archived.')).toBeVisible()
  await expect(row).toHaveCount(0)
  await page.getByLabel('Archived', { exact: true }).check()
  await expect(row).toContainText('৳120.05')

  await page.getByLabel('Archived', { exact: true }).uncheck()
  await search.fill(suffix)
  await page.getByRole('button', { name: 'Suppliers', exact: true }).click()
  await page.getByRole('button', { name: 'Add supplier' }).click()
  await form.getByLabel('Name', { exact: true }).fill(`Pier Supplies ${suffix}`)
  await form.getByLabel('Opening due (৳)').fill('6.99')
  await form.getByRole('button', { name: 'Add supplier' }).click()
  await expect(page.getByRole('button', { name: new RegExp(`Pier Supplies ${suffix}`) })).toContainText('৳6.99')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('reload recovers a committed opening due after the create response is lost', async ({ page }) => {
  await openDirectory(page)
  const name = `Pending Customer ${crypto.randomUUID().slice(0, 8)}`
  await page.route('**/api/parties', route => route.abort('failed'), { times: 1 })
  await page.getByRole('button', { name: 'Add customer' }).click()
  const sheet = page.getByRole('dialog')
  await sheet.getByLabel('Name', { exact: true }).fill(name)
  await sheet.getByLabel('Opening due (৳)').fill('7.11')
  const original = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/api/parties'))
  await sheet.getByRole('button', { name: 'Add customer' }).click()
  await expect(sheet.getByRole('button', { name: 'Check pending save' })).toBeVisible()
  // Complete the original request on the same browser origin after its response was lost.
  const body = (await original).postData()!
  expect(await page.evaluate(async body => (await fetch('/api/parties', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
  })).status, body)).toBe(201)
  const stored = await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('sellora-party-create:')))
  expect(stored).toHaveLength(1)
  expect(JSON.parse(stored[0][1])).toEqual({ ref: expect.stringMatching(/^[0-9a-f-]{36}$/),
    fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/) })
  await page.reload()
  await page.getByRole('button', { name: 'Add customer' }).click()
  await sheet.getByRole('button', { name: 'Check pending save' }).click()
  await expect(sheet).toHaveCount(0)
  await page.getByLabel('Search by name or mobile').fill(name)
  const rows = page.getByRole('button', { name: new RegExp(name) })
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('৳7.11')
})

test('a missing result permits a retry only with the original opening details', async ({ page }) => {
  await openDirectory(page)
  const name = `Retry Customer ${crypto.randomUUID().slice(0, 8)}`
  await page.route('**/api/parties', route => route.abort('failed'), { times: 1 })
  await page.getByRole('button', { name: 'Add customer' }).click()
  const sheet = page.getByRole('dialog')
  await sheet.getByLabel('Name', { exact: true }).fill(name)
  await sheet.getByLabel('Opening due (৳)').fill('25')
  await sheet.getByRole('button', { name: 'Add customer' }).click()
  await expect(sheet.getByRole('button', { name: 'Check pending save' })).toBeVisible()
  await page.reload()
  await page.getByRole('button', { name: 'Add customer' }).click()
  await sheet.getByRole('button', { name: 'Check pending save' }).click()
  await sheet.getByLabel('Name', { exact: true }).fill('Changed name')
  await sheet.getByLabel('Opening due (৳)').fill('25.00')
  const posts: unknown[] = []
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/api/parties')) posts.push(request.postDataJSON())
  })
  await sheet.getByRole('button', { name: 'Add customer' }).click()
  await expect(sheet.getByRole('alert')).toContainText('These details differ from the pending save.')
  expect(posts).toHaveLength(0)
  await sheet.getByLabel('Name', { exact: true }).fill(name)
  await sheet.getByRole('button', { name: 'Add customer' }).click()
  await expect(sheet).toHaveCount(0)
  expect(posts).toMatchObject([{ name, openingDue: 2500 }])
})
