import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'

it('writes to the local D1 binding', async () => {
  await env.DB.prepare('CREATE TABLE scaffold_probe (value TEXT)').run()
  await env.DB.prepare('INSERT INTO scaffold_probe VALUES (?)').bind('local').run()
  expect(await env.DB.prepare('SELECT value FROM scaffold_probe').first('value')).toBe('local')
})
