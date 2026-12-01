import { expect, test } from '@playwright/test'

test('admin creates, edits, suspends and activates a shop that can sign in on both hosts', async ({ page }, testInfo) => {
  const slug = `ui-${testInfo.project.name}-${crypto.randomUUID().slice(0, 8)}`
  const name = `Harbor ${slug}`
  const owner = `owner-${slug}@example.test`
  const password = 'local-ui-fixture-only'
  await page.goto('http://admin.localhost:5174/shops')
  await page.getByLabel('Email or phone').fill('admin@example.test')
  await page.getByLabel('Password').fill('inventory-local-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('button', { name: 'Create shop' }).click()

  const sheet = page.getByRole('dialog')
  await sheet.getByLabel('Shop name').fill(name)
  await sheet.getByLabel('Subdomain').fill(slug)
  await sheet.getByLabel('Plan').selectOption('yearly')
  await sheet.getByLabel('Subscription end').fill('2099-12-01')
  await sheet.getByLabel('First admin name').fill('Harbor Owner')
  await sheet.getByLabel('First admin email or phone').fill(owner)
  await sheet.getByLabel('First admin password').fill(password)
  await sheet.getByRole('button', { name: 'Create shop' }).click()
  await expect(sheet.getByRole('heading', { name, exact: true })).toBeVisible()

  await sheet.getByRole('button', { name: 'Edit shop' }).click()
  const renamed = `${name} Market`
  await sheet.getByLabel('Shop name').fill(renamed)
  await sheet.getByRole('button', { name: 'Save changes' }).click()
  await expect(sheet.getByRole('heading', { name: renamed, exact: true })).toBeVisible()

  await sheet.getByRole('button', { name: 'Suspend shop' }).click()
  await sheet.getByRole('button', { name: 'Suspend shop' }).click()
  await expect(sheet.getByText('Suspended', { exact: true })).toBeVisible()

  const shop = await page.context().newPage()
  await shop.goto(`http://${slug}.localhost:5174/`)
  await expect(shop.getByText('This shop is suspended. Contact your administrator.')).toBeVisible()

  await sheet.getByRole('button', { name: 'Activate shop' }).click()
  await sheet.getByRole('button', { name: 'Activate shop' }).click()
  await expect(sheet.getByText('Active', { exact: true })).toBeVisible()
  await sheet.getByRole('button', { name: 'Close' }).click()
  await page.getByLabel('Search shops').fill(slug)
  await page.getByLabel('Status').selectOption('active')
  await page.getByRole('button', { name: 'Apply filters' }).click()
  const row = page.getByRole('button', { name: new RegExp(renamed) })
  await expect(row).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await testInfo.attach('shop list', { body: await page.screenshot(), contentType: 'image/png' })

  for (const host of [slug, 'app']) {
    await shop.goto(`http://${host}.localhost:5174/`)
    if (host === 'app') await shop.getByLabel('Shop code').fill(slug)
    await shop.getByLabel('Email or phone').fill(owner)
    await shop.getByLabel('Password').fill(password)
    await shop.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(shop.getByRole('link', { name: 'Sell', exact: true })).toBeVisible()
  }
})
