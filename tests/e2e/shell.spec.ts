import { expect, test } from '@playwright/test'

for (const host of ['demo', 'app', 'admin']) {
  test(`signs in and out through the ${host} shell`, async ({ page }, testInfo) => {
    const pageErrors: Error[] = []
    page.on('pageerror', error => pageErrors.push(error))
    await page.addInitScript(() => {
      let total = 0
      new PerformanceObserver(list => {
        for (const entry of list.getEntries() as (PerformanceEntry & { hadRecentInput: boolean; value: number })[]) {
          if (!entry.hadRecentInput) total += entry.value
        }
        document.documentElement.dataset.layoutShift = String(total)
      }).observe({ type: 'layout-shift', buffered: true })
    })
    await page.goto(`http://${host}.localhost:5174/dashboard`)
    await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible({ timeout: 3000 })
    if (host === 'demo') await testInfo.attach('login', { body: await page.screenshot(), contentType: 'image/png' })
    const initialLayoutShift = await page.evaluate(() => Number(document.documentElement.dataset.layoutShift ?? 0))
    expect(initialLayoutShift).toBe(0)
    const shopCode = page.getByLabel('Shop code')
    await expect(shopCode).toHaveCount(host === 'app' ? 1 : 0)
    if (host === 'app') await shopCode.fill('demo')
    await page.getByLabel('Email or phone').fill(host === 'admin' ? 'admin@example.test' : 'sales@example.test')
    await page.getByLabel('Password').fill('inventory-local-only')
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(page.getByRole('navigation')).toBeVisible()
    await expect(page.getByRole('link', { name: host === 'admin' ? 'Shops' : 'Sell' })).toBeVisible()
    await expect(page.getByRole('link', { name: host === 'admin' ? 'Sell' : 'Reports' })).toHaveCount(0)
    if (host === 'demo') await testInfo.attach('shell', { body: await page.screenshot(), contentType: 'image/png' })
    await page.reload()
    await expect(page.getByRole('navigation')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    if (host === 'demo') {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await expect(page.locator('.nav-pill')).toHaveCSS('transition-duration', '0s')
      await page.getByRole('button', { name: 'Dark mode' }).click()
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
      await page.getByRole('button', { name: 'বাংলা' }).click()
      await expect(page.locator('html')).toHaveAttribute('lang', 'bn')
      await page.getByRole('button', { name: 'English' }).click()
    }
    await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0)
    if (await page.getByRole('button', { name: 'More', exact: true }).isVisible()) {
      await page.getByRole('button', { name: 'More', exact: true }).click()
    } else {
      await page.locator('.desktop-account summary').click()
    }
    await page.getByRole('button', { name: 'Sign out' }).click()
    await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
    expect(pageErrors).toEqual([])
  })
}

test('shows the read-only banner and keeps browsing and sign-out available', async ({ page }) => {
  await page.goto('http://expired-shop.localhost:5174/')
  await page.getByLabel('Email or phone').fill('owner@example.test')
  await page.getByLabel('Password').fill('inventory-local-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByText('Your subscription has expired. This shop is read-only.')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Sell' })).toHaveCount(0)
  await page.getByRole('link', { name: 'Products' }).click()
  await expect(page.getByRole('heading', { name: 'Products' })).toBeVisible()
  if (await page.getByRole('button', { name: 'More', exact: true }).isVisible()) {
    await page.getByRole('button', { name: 'More', exact: true }).click()
  } else {
    await page.locator('.desktop-account summary').click()
  }
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
})

test('offers a retry when the session service is unavailable', async ({ page }) => {
  await page.route('**/api/auth/me', route => route.fulfill({ status: 500 }), { times: 1 })
  await page.goto('http://app.localhost:5174/')
  await expect(page.getByRole('alert')).toHaveText('Sellora is unavailable. Check your connection and try again.')
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
})

for (const host of ['demo', 'app']) {
  test('expired session opens sign-in when returning or reloading on ' + host, async ({ page }) => {
    let expired = false
    await page.route('**/api/auth/me', route => route.fulfill(expired
      ? { status: 401, json: { error: 'UNAUTHORIZED' } }
      : { json: { user: { id: 2, tenantId: 1, name: 'Demo Owner', role: 'shop_admin' } } }))
    await page.route('**/api/health', route => route.fulfill({ status: 500 }))
    await page.goto('http://' + host + '.localhost:5174/khata')
    await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible()
    expired = true
    await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
    await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0)
    await expect(page.getByLabel('Shop code')).toHaveCount(host === 'app' ? 1 : 0)
  })
}
