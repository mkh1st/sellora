import { expect, test } from '@playwright/test'

test('Chromium can install the app and reload the public shell offline', async ({ page, context }) => {
  await page.goto('http://app.localhost:5175/')
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest')
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller?.state)).toBe('activated')

  const devtools = await context.newCDPSession(page)
  const { installabilityErrors } = await devtools.send('Page.getInstallabilityErrors')
  expect(installabilityErrors).toEqual([])

  const health = await page.evaluate(async () => (await fetch('/api/health')).json())
  expect(health).toEqual({ ok: true })
  const authStatus = await page.evaluate(async () => (await fetch('/api/auth/me')).status)
  expect(authStatus).toBe(401)
  const filesStatus = await page.evaluate(async () => (await fetch('/files/no-such-icon')).status)
  expect(filesStatus).toBe(404)
  const cachedPaths = await page.evaluate(async () => {
    const entries = await Promise.all((await caches.keys()).map(async (key) => (await caches.open(key)).keys()))
    return entries.flat().map((request) => new URL(request.url).pathname)
  })
  expect(cachedPaths).toContain('/')
  expect(cachedPaths.some((path) => path.endsWith('.js'))).toBe(true)
  expect(cachedPaths.some((path) => path.endsWith('.css'))).toBe(true)
  expect(cachedPaths.every((path) => path === '/' || path.startsWith('/assets/'))).toBe(true)

  await context.setOffline(true)
  await page.reload()
  await expect(page).toHaveTitle('Sellora')
  await expect(page.getByRole('heading', { name: 'Sellora' })).toBeVisible()
  await expect(page.getByRole('alert')).toContainText('Check your connection')
  expect(await page.evaluate(() => fetch('/api/auth/me').then(() => 'response', () => 'offline'))).toBe('offline')
})
