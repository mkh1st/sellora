import { defineConfig } from '@playwright/test'
import { mkdirSync, mkdtempSync } from 'node:fs'
import base from './playwright.config'

mkdirSync('.wrangler', { recursive: true })
const persist = mkdtempSync('.wrangler/e2e-pwa-')

export default defineConfig({
  testDir: './tests/pwa',
  projects: base.projects,
  webServer: {
    command: 'npm run build && node node_modules/wrangler/bin/wrangler.js dev ' +
      '--config dist/sellora/wrangler.json --local --ip 127.0.0.1 --port 5175 ' +
      `--persist-to ${persist} --var ROOT_DOMAIN:localhost`,
    url: 'http://127.0.0.1:5175/',
    timeout: 120_000,
  },
})
