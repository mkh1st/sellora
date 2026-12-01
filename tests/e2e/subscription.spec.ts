import { expect, test } from '@playwright/test'

for (const host of ['expired-shop', 'app']) {
  test(`${host} permits read-only sessions and rejects business writes`, async ({ page }) => {
    await page.goto(`http://${host}.localhost:5174/`)
    const result = await page.evaluate(async () => {
      const login = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          login: 'owner@example.test', password: 'inventory-local-only', shopCode: 'expired-shop',
        }),
      })
      const me = await fetch('/api/auth/me')
      const health = await fetch('/api/health')
      const write = await fetch('/api/health', { method: 'POST' })
      const { error } = await write.json() as { error: string }
      const logout = await fetch('/api/auth/logout', { method: 'POST' })
      const afterLogout = await fetch('/api/auth/me')
      return {
        login: login.status, me: me.status, subscription: me.headers.get('X-Subscription'),
        health: health.status, write: write.status, error,
        logout: logout.status, afterLogout: afterLogout.status,
      }
    })
    expect(result).toEqual({
      login: 200, me: 200, subscription: 'read-only', health: 200,
      write: 402, error: 'SUBSCRIPTION_EXPIRED', logout: 204, afterLogout: 401,
    })
  })
}
