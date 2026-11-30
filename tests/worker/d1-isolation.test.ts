import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'

it('starts with a separate local D1 database per file', async () => {
  await env.DB.prepare('CREATE TABLE scaffold_probe (value TEXT)').run()
  expect(await env.DB.prepare('SELECT value FROM scaffold_probe').all()).toMatchObject({ results: [] })
})
