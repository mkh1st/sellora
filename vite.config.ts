import { cloudflare } from '@cloudflare/vite-plugin'
import preact from '@preact/preset-vite'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [
    preact(),
    tailwindcss(),
    cloudflare({ persistState: process.env.E2E_D1_PATH ? { path: process.env.E2E_D1_PATH } : true }),
  ],
})
