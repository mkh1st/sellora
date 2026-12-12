import './tests/local-workerd.mjs'
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [cloudflareTest(async () => ({
    wrangler: { configPath: './wrangler.jsonc' },
    miniflare: {
      bindings: {
        ROOT_DOMAIN: 'localhost',
        TEST_MIGRATIONS: await readD1Migrations('./migrations'),
        TEST_SEED: await readD1Migrations({ migrationsDir: './scripts', migrationsPattern: 'scripts/seed.sql' }),
      },
    },
  }))],
  test: {
    include: ['tests/worker/**/*.test.ts'],
    setupFiles: ['./tests/setup.ts'],
  },
})
