import { expect, test } from '@playwright/test'

for (const recovery of ['reload', 'other-tab'] as const) {
test(`admin recovers a lost renewal response via ${recovery} and restores shop access`, async ({ page }, testInfo) => {
  const slug = `renew-${testInfo.project.name}-${crypto.randomUUID().slice(0, 8)}`
  const shopName = `Renewal ${slug}`
  const owner = `owner-${slug}@example.test`
  const password = 'local-ui-fixture-only'
  await page.goto('http://admin.localhost:5174/')
  await page.getByLabel('Email or phone').fill('admin@example.test')
  await page.getByLabel('Password').fill('inventory-local-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Subscription overview' })).toBeVisible()

  const created = await page.evaluate(async fixture => {
    const response = await fetch('/api/admin/tenants', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(fixture),
    })
    return response.status
  }, { shopName, subdomain: slug, planType: 'monthly', subscriptionEnd: '2000-01-01',
    adminName: 'Shop Owner', adminLogin: owner, adminPassword: password })
  expect(created).toBe(201)

  const shop = await page.context().newPage()
  await shop.goto(`http://${slug}.localhost:5174/`)
  await shop.getByLabel('Email or phone').fill(owner)
  await shop.getByLabel('Password').fill(password)
  await shop.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(shop.getByText('Your subscription has expired. This shop is read-only.')).toBeVisible()

  const subscription = async () => {
    await page.getByRole('link', { name: 'Shops', exact: true }).click()
    await page.getByLabel('Search shops').fill(slug)
    await page.getByRole('button', { name: 'Apply filters' }).click()
    await page.getByRole('button', { name: new RegExp(shopName) }).click()
    const sheet = page.getByRole('dialog')
    await sheet.getByRole('button', { name: 'Subscription' }).click()
    return sheet
  }
  const sheet = await subscription()
  await expect(sheet.getByText('No recorded payments.')).toBeVisible()

  await page.evaluate(() => {
    const fetchNormally = window.fetch.bind(window)
    let dropped = false
    window.fetch = async (input, init) => {
      const response = await fetchNormally(input, init)
      if (!dropped && init?.method === 'POST' && response.url.endsWith('/subscription')) {
        dropped = true
        document.documentElement.dataset.testRenewalStatus = String(response.status)
        throw new TypeError('Simulated failure after the server committed')
      }
      return response
    }
  })
  await sheet.getByLabel('Amount received (৳)').fill('125.50')
  await sheet.getByLabel('Payment note').fill('Local browser renewal')
  await sheet.getByRole('button', { name: 'Record renewal' }).click()
  await expect(sheet.getByText('The renewal result is unknown. Check for the payment before recording another renewal.')).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-test-renewal-status', '201')
  const savedRetry = await page.evaluate(() => Object.entries(localStorage).find(([key]) => key.startsWith('sellora-renewal:')))
  expect(savedRetry?.[1]).toMatch(/clientRef/)
  expect(savedRetry?.[1]).not.toContain('Local browser renewal')
  expect(savedRetry?.[1]).not.toContain('12550')

  let restored = sheet
  if (recovery === 'reload') {
    await page.goto('http://admin.localhost:5174/')
    restored = await subscription()
  } else {
    // A different tab has already reconciled the payment and removed its shared intent.
    await page.evaluate(key => localStorage.removeItem(key), savedRetry![0])
    const received = page.waitForResponse(response => response.url().endsWith('/subscription') && response.request().method() === 'POST')
    await sheet.getByRole('button', { name: 'Record renewal' }).click()
    expect((await received).status()).toBe(200)
  }
  await expect(restored.getByText('Local browser renewal', { exact: true })).toBeVisible()
  await expect(restored.getByText('৳125.50', { exact: true })).toHaveCount(1)
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).some(key => key.startsWith('sellora-renewal:')))).toBe(false)
  await shop.reload()
  await expect(shop.getByRole('link', { name: 'Sell', exact: true })).toBeVisible()
  await expect(shop.getByText('Your subscription has expired. This shop is read-only.')).toHaveCount(0)
})
}
