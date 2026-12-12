import '../local-workerd.mjs'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { createServer } from 'vite'

mkdirSync('.wrangler', { recursive: true })
const path = mkdtempSync('.wrangler/e2e-')
for (const args of [
  ['migrations', 'apply', 'DB'],
  ['execute', 'DB', '--file', 'scripts/seed.sql'],
  ['execute', 'DB', '--command', `
    INSERT INTO tenants (shop_name, subdomain, subscription_end)
    VALUES ('Expired Shop', 'expired-shop', '2000-01-01');
    INSERT INTO users (tenant_id, name, login, password_hash, role)
    SELECT (SELECT id FROM tenants WHERE subdomain = 'expired-shop'), name, login, password_hash, role
    FROM users WHERE id = 2;
  `],
]) {
  execFileSync(process.execPath, [
    'node_modules/wrangler/bin/wrangler.js', 'd1', ...args, '--local', '--persist-to', path,
  ], { stdio: ['ignore', 'inherit', 'inherit'] })
}

process.env.E2E_D1_PATH = path
const server = await createServer({ server: { host: '127.0.0.1', port: 5174, strictPort: true } })
await server.listen()
