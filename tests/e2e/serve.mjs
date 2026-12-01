import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { createServer } from 'vite'

mkdirSync('.wrangler', { recursive: true })
const path = mkdtempSync('.wrangler/e2e-')
for (const args of [
  ['migrations', 'apply', 'DB'],
  ['execute', 'DB', '--file', 'scripts/seed.sql'],
]) {
  execFileSync(process.execPath, [
    'node_modules/wrangler/bin/wrangler.js', 'd1', ...args, '--local', '--persist-to', path,
  ], { stdio: ['ignore', 'inherit', 'inherit'] })
}

process.env.E2E_D1_PATH = path
const server = await createServer({ server: { host: '127.0.0.1', port: 5174, strictPort: true } })
await server.listen()
