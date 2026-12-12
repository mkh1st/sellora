import { expect, test } from '@playwright/test'

test('shop admin edits all settings and previews a resized logo and receipt', async ({ page }, testInfo) => {
  const slug = `prefs-${testInfo.project.name}-${crypto.randomUUID().slice(0, 8)}`
  const owner = `owner-${slug}@example.test`
  const password = 'local-ui-fixture-only'
  await page.goto('http://admin.localhost:5174/')
  await page.getByLabel('Email or phone').fill('admin@example.test')
  await page.getByLabel('Password').fill('inventory-local-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Subscription overview' })).toBeVisible()
  const created = await page.evaluate(async fixture => (await fetch('/api/admin/tenants', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(fixture),
  })).status, { shopName: 'Harbor Corner', subdomain: slug, planType: 'monthly', subscriptionEnd: '2099-12-01',
    adminName: 'Shop Owner', adminLogin: owner, adminPassword: password })
  expect(created).toBe(201)

  await page.goto(`http://${slug}.localhost:5174/`)
  await page.getByLabel('Email or phone').fill(owner)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  if (await page.getByRole('button', { name: 'More', exact: true }).isVisible()) {
    await page.getByRole('button', { name: 'More', exact: true }).click()
  }
  await page.getByRole('link', { name: 'Shop settings' }).click()
  await page.getByLabel('Shop name').fill('Harbor Corner Market')
  await page.getByLabel('Address').fill('1 Harbor Road')
  await page.getByLabel('Mobile number').fill('+8801712345678')
  await page.getByLabel('Receipt size').selectOption('58mm')
  await page.getByLabel('Invoice template').selectOption('detailed')
  await page.getByLabel('Invoice prefix').fill('HARBOR')
  await page.getByLabel('Receipt footer').fill('Please come again')
  await page.getByLabel('Timezone').fill('Asia/Kolkata')
  await page.getByLabel('Shop language').selectOption('bn')
  await page.getByLabel('Allow negative stock').uncheck()
  const logo = page.getByLabel('Shop logo', { exact: true })
  await logo.setInputFiles({ name: 'logo.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg/>') })
  await expect(page.getByText('Choose a valid PNG, JPEG or WebP image.')).toBeVisible()
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 640
    canvas.height = 320
    const context = canvas.getContext('2d')!
    context.fillStyle = '#176745'
    context.fillRect(0, 0, 640, 320)
    return canvas.toDataURL().split(',')[1]
  })
  await logo.setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
  const preview = page.getByRole('region', { name: 'Receipt preview' })
  const image = preview.getByRole('img', { name: 'Shop logo' })
  await expect(image).toBeVisible()
  expect(await image.evaluate((element: HTMLImageElement) => ({ width: element.naturalWidth, height: element.naturalHeight })))
    .toEqual({ width: 256, height: 128 })
  await expect(image).toHaveAttribute('src', /^data:image\/webp;base64,/)
  await page.getByLabel('Invoice template').selectOption('compact')
  await expect(image).toHaveCount(0)
  await page.getByLabel('Invoice template').selectOption('detailed')
  await expect(image).toBeVisible()
  await expect(preview.locator('.receipt-paper')).toHaveAttribute('data-size', '58mm')
  await expect(preview.locator('.receipt-paper')).toHaveAttribute('data-template', 'detailed')
  await expect(preview.getByText('HARBOR-000123')).toBeVisible()
  await expect(preview.getByText('Please come again')).toBeVisible()
  await page.getByRole('button', { name: 'Save settings' }).click()
  await expect(page.getByText('Shop settings saved.')).toBeVisible()

  await page.reload()
  await expect(page.getByLabel('Shop name')).toHaveValue('Harbor Corner Market')
  await expect(page.getByLabel('Address')).toHaveValue('1 Harbor Road')
  await expect(page.getByLabel('Mobile number')).toHaveValue('+8801712345678')
  await expect(page.getByLabel('Receipt size')).toHaveValue('58mm')
  await expect(page.getByLabel('Invoice template')).toHaveValue('detailed')
  await expect(page.getByLabel('Invoice prefix')).toHaveValue('HARBOR')
  await expect(page.getByLabel('Receipt footer')).toHaveValue('Please come again')
  await expect(page.getByLabel('Timezone')).toHaveValue('Asia/Kolkata')
  await expect(page.getByLabel('Shop language')).toHaveValue('bn')
  await expect(page.getByLabel('Allow negative stock')).not.toBeChecked()
  await expect(image).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
