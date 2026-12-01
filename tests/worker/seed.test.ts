import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'

it('creates a disposable demo shop with usable dev-only credentials and reconciled opening stock', async () => {
  const db = env.DB
  expect(env.TEST_SEED.map(file => file.name)).toEqual(['seed.sql'])
  await applyD1Migrations(db, env.TEST_SEED, 'test_seed_migrations')

  expect(await db.prepare(`SELECT subdomain, status, timezone,
    subscription_end = date('now', '+6 hours', '+30 days') AS new_subscription FROM tenants`).first())
    .toEqual({ subdomain: 'demo', status: 'active', timezone: 'Asia/Dhaka', new_subscription: 1 })

  const { results: accounts } = await db.prepare(
    'SELECT tenant_id,login,role,password_hash FROM users ORDER BY id',
  ).all<{ tenant_id: number | null; login: string; role: string; password_hash: string }>()
  expect(accounts.map(({ tenant_id, login, role }) => [tenant_id, login, role])).toEqual([
    [null, 'admin@example.test', 'super_admin'],
    [1, 'owner@example.test', 'shop_admin'],
    [1, 'manager@example.test', 'manager'],
    [1, 'sales@example.test', 'salesman'],
  ])
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode('inventory-local-only'), 'PBKDF2', false, ['deriveBits'])
  const salts = await Promise.all(accounts.map(async ({ password_hash }) => {
    const [name, algorithm, count, encodedSalt, expected] = password_hash.split('$')
    expect([name, algorithm, count]).toEqual(['pbkdf2', 'sha256', '100000'])
    const salt = Uint8Array.from(atob(encodedSalt), character => character.charCodeAt(0))
    expect(salt).toHaveLength(16)
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100_000 }, key, 256)
    expect(btoa(String.fromCharCode(...new Uint8Array(bits)))).toBe(expected)
    return encodedSalt
  }))
  expect(new Set(salts).size).toBe(4)

  expect(await db.prepare(`SELECT p.name, p.unit_rate, v.stock, v.stock_value,
      SUM(m.qty) AS movement_qty, SUM(m.value_delta) AS movement_value
    FROM products p JOIN product_variants v ON (p.tenant_id,p.id)=(v.tenant_id,v.product_id)
    JOIN stock_movements m ON (v.tenant_id,v.id)=(m.tenant_id,m.variant_id)
    WHERE p.tenant_id=1 GROUP BY p.id,v.id`).first())
    .toEqual({ name: 'Tea', unit_rate: 3000, stock: 3000, stock_value: 100, movement_qty: 3000, movement_value: 100 })
  expect((await db.prepare('PRAGMA foreign_key_check').all()).results).toEqual([])
})
