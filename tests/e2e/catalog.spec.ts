import { expect, test, type Page } from '@playwright/test'

async function openCatalog(page: Page) {
  await page.goto('http://demo.localhost:5174')
  await page.getByLabel('Email or phone').fill('owner@example.test')
  await page.getByLabel('Password', { exact: true }).fill('inventory-local-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  if (await page.getByRole('button', { name: 'More', exact: true }).isVisible()) {
    await page.getByRole('button', { name: 'More', exact: true }).click()
  }
  await page.getByRole('link', { name: 'Catalog' }).click()
}

test('manages catalog items and attribute values through More', async ({ page }) => {
  await openCatalog(page)
  const tag = crypto.randomUUID().slice(0, 8)
  const brand = 'Harbor ' + tag
  const renamed = 'River ' + tag
  await page.getByRole('button', { name: 'Brands' }).click()
  await page.getByLabel('Name', { exact: true }).fill(brand)
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  const row = page.getByRole('listitem').filter({ hasText: brand })
  await expect(row).toBeVisible()

  await page.getByLabel('Name', { exact: true }).fill(brand.toLowerCase())
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveText('This name already exists.')
  await row.getByRole('button', { name: 'Rename' }).click()
  const rename = page.getByRole('form', { name: 'Rename' })
  await rename.getByLabel('Name', { exact: true }).fill(renamed)
  await rename.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText(renamed, { exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Categories' }).click()
  await page.getByRole('listitem').filter({ hasText: 'Groceries' }).getByRole('button', { name: 'Delete' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
  await expect(page.getByRole('alert')).toHaveText('This item is in use and cannot be deleted.')
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()

  await page.getByRole('button', { name: 'Attributes' }).click()
  const attribute = 'Finish ' + tag
  await page.getByLabel('Name', { exact: true }).fill(attribute)
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await page.getByRole('listitem').filter({ hasText: attribute }).getByRole('button', { name: 'Values' }).click()
  await page.getByLabel('Value name', { exact: true }).fill('Matte')
  await page.getByRole('button', { name: 'Add value' }).click()
  await expect(page.getByText('Matte', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

  await page.reload()
  const result = await page.evaluate(async () => (await fetch('/api/catalog?type=brand')).json())
  expect(result).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ name: renamed })]) })
})

test('recovers a catalog add after a lost response, temporary denial and reload', async ({ page }) => {
  await openCatalog(page)
  const original = 'Pending ' + crypto.randomUUID().slice(0, 8)
  const renamed = original + ' renamed'
  await page.evaluate(() => {
    const realFetch = window.fetch
    let dropped = false
    window.fetch = async (input, init) => {
      if (input !== '/api/catalog' || init?.method !== 'POST') return realFetch(input, init)
      if (dropped) return Response.json({ error: 'FORBIDDEN' }, { status: 403 })
      const response = await realFetch(input, init)
      if (!response.ok) return response
      await response.clone().arrayBuffer()
      dropped = true
      throw new TypeError('Simulated lost response')
    }
  })
  const brands = page.getByRole('button', { name: 'Brands' })
  const add = page.getByRole('button', { name: 'Add', exact: true })
  await brands.click()
  await page.getByLabel('Name', { exact: true }).fill(original)
  const saved = page.waitForResponse(response => response.url().endsWith('/api/catalog') && response.request().method() === 'POST')
  await add.click()
  const first = await saved
  expect(first.status()).toBe(201)
  const { item } = await first.json()
  const { clientRef } = first.request().postDataJSON()
  await expect(page.getByRole('alert')).toHaveText('Could not save the change. Try again.')
  await add.click()
  await expect(add).toBeEnabled()

  await page.reload()
  await brands.click()
  await page.getByRole('listitem').filter({ hasText: original }).getByRole('button', { name: 'Rename' }).click()
  const rename = page.getByRole('form', { name: 'Rename' })
  await rename.getByLabel('Name', { exact: true }).fill(renamed)
  await rename.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText(renamed, { exact: true })).toBeVisible()
  await page.getByLabel('Name', { exact: true }).fill(original)
  const replay = page.waitForResponse(response => response.url().endsWith('/api/catalog') && response.request().method() === 'POST')
  await add.click()
  const result = await replay
  expect(result.status()).toBe(200)
  expect(result.request().postDataJSON().clientRef).toBe(clientRef)
  expect(await result.json()).toMatchObject({ item: { id: item.id, name: renamed } })
  await expect(page.getByText(original, { exact: true })).toHaveCount(0)
})
