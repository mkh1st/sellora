import { expect, test } from '@playwright/test'

test('Chromium keeps the session host-only and removes it on logout', async ({ page, context }) => {
  const origin = 'http://demo.localhost:5174'
  await page.goto(origin)
  const login = await page.evaluate(async () => {
    const response = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ login: 'owner@example.test', password: 'inventory-local-only' }),
    })
    return response.status
  })
  expect(login).toBe(200)
  const [cookie] = await context.cookies(origin)
  expect(cookie).toMatchObject({ name: 'sid', domain: 'demo.localhost', httpOnly: true, sameSite: 'Lax' })
  expect(await context.cookies('http://app.localhost:5174')).toEqual([])
  expect(await page.evaluate(() => document.cookie)).toBe('')
  await page.reload()
  expect(await page.evaluate(async () => (await fetch('/api/auth/me')).json())).toEqual({
    user: { id: 2, name: 'Demo Owner', role: 'shop_admin', tenantId: 1 },
  })
  expect(await page.evaluate(async () => (await fetch('/api/auth/logout', { method: 'POST' })).status)).toBe(204)
  expect(await context.cookies(origin)).toEqual([])
  expect(await page.evaluate(async () => (await fetch('/api/auth/me')).status)).toBe(401)
})
