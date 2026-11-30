import { expect, test } from '@playwright/test'

for (const host of ['localhost', 'demo.localhost']) {
  test(`serves the SPA and API from ${host}`, async ({ page }) => {
    const origin = `http://${host}:5174`
    await page.goto(`${origin}/`)
    await expect(page.getByRole('heading', { name: 'Shop POS' })).toBeVisible()

    await page.goto(`${origin}/dashboard`)
    await expect(page.getByRole('heading', { name: 'Shop POS' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

    const health = await page.goto(`${origin}/api/health`)
    expect(health?.status()).toBe(200)
    expect(await health?.json()).toEqual({ ok: true })

    const missing = await page.goto(`${origin}/api/missing`)
    expect(missing?.status()).toBe(404)
    expect(await missing?.json()).toMatchObject({ error: 'NOT_FOUND' })
  })
}
