import { cloudflare } from '@cloudflare/vite-plugin'
import preact from '@preact/preset-vite'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

export default defineConfig(({ command }) => ({
  plugins: [
    preact(),
    tailwindcss(),
    cloudflare({
      config: command === 'serve' ? config => ({
        vars: { ...config.vars, ROOT_DOMAIN: 'localhost' },
      }) : undefined,
      persistState: process.env.E2E_D1_PATH ? { path: process.env.E2E_D1_PATH } : true,
    }),
  ],
}))
