import { expect, test } from '@playwright/test'

test('records an instant sale, calculates cash change, and opens the saved invoice', async ({ page }, info) => {
  await page.goto('http://demo.localhost:5174')
  await page.getByLabel('Email or phone').fill('owner@example.test')
  await page.getByLabel('Password', { exact: true }).fill('inventory-local-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('link', { name: 'Khata', exact: true }).click()
  const name = 'Repair ' + crypto.randomUUID().slice(0, 8)
  await page.getByLabel('Name or note').fill(name)
  await page.getByLabel('Amount', { exact: true }).fill('12.50')
  await page.getByLabel('Received', { exact: true }).fill('20')
  await expect(page.getByText('৳7.50')).toBeVisible()
  await page.getByRole('button', { name: 'Save sale' }).click()
  const row = page.getByRole('link', { name: new RegExp(name) })
  await expect(row).toBeVisible()
  await page.getByRole('button', { name: 'This month' }).click()
  await expect(row).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: info.outputPath('khata.png'), fullPage: true })
  await row.click()
  await expect(page).toHaveURL(/\/sales\/\d+$/)
  await expect(page.locator('.sales-page')).toContainText(name)
})

for (const recovery of ['reload', 'reopening the tab']) {
  test('recovers a committed sale after a lost response and ' + recovery, async ({ page, context }) => {
    await page.goto('http://demo.localhost:5174')
    await page.getByLabel('Email or phone').fill('owner@example.test')
    await page.getByLabel('Password', { exact: true }).fill('inventory-local-only')
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.getByRole('link', { name: 'Khata', exact: true }).click()
    const name = 'Recovered ' + crypto.randomUUID().slice(0, 8)
    await page.evaluate(() => {
      const original = window.fetch.bind(window)
      window.fetch = async (input, options) => {
        const result = await original(input, options)
        if (input === '/api/sales' && options?.method === 'POST' && result.status === 201) {
          throw new TypeError('Connection dropped after checkout')
        }
        return result
      }
    })
    await page.getByLabel('Name or note').fill(name)
    await page.getByLabel('Amount', { exact: true }).fill('17')
    await page.getByRole('button', { name: 'Save sale' }).click()
    await expect(page.getByRole('button', { name: 'Check sale' })).toBeVisible()
    if (recovery === 'reload') await page.reload()
    else {
      await page.close()
      page = await context.newPage()
      await page.goto('http://demo.localhost:5174/khata')
    }
    await expect(page.getByText('Sale saved.', { exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: new RegExp(name) })).toHaveCount(1)
  })
}
