import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { cloudflare } from '@cloudflare/vite-plugin'
import preact from '@preact/preset-vite'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, type Plugin } from 'vite'

function pwaAssets(): Plugin {
  return {
    name: 'sellora-pwa-assets',
    apply: 'build',
    applyToEnvironment: (environment) => environment.name === 'client',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const html = bundle['index.html']
        if (html?.type !== 'asset') this.error('The PWA requires the generated index.html')

        const assets = Object.keys(bundle).filter((file) =>
          /^assets\/[^/]+\.(?:js|css|woff2?)$/.test(file),
        ).sort().map((file) => `/${file}`)
        const serviceWorker = readFileSync(new URL('./public/sw.js', import.meta.url))
        const version = createHash('sha256')
          .update(serviceWorker)
          .update(html.source)
          .update(JSON.stringify(assets))
          .digest('hex')
        this.emitFile({
          type: 'asset',
          fileName: 'sw-assets.js',
          source: `self.SELLORA_SHELL = ${JSON.stringify({ version, assets })}\n`,
        })
      },
    },
  }
}

export default defineConfig(({ command }) => ({
  plugins: [
    preact(),
    tailwindcss(),
    pwaAssets(),
    cloudflare({
      config: command === 'serve' ? config => ({
        vars: { ...config.vars, ROOT_DOMAIN: 'localhost' },
      }) : undefined,
      persistState: process.env.E2E_D1_PATH ? { path: process.env.E2E_D1_PATH } : true,
    }),
  ],
}))
