import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test } from '@playwright/test'

const oldChunk = '/assets/legacy-generation.js'
const oldChunkBody = '// Lazy chunk from the original build'

test('an update waits for approval and keeps the previous tab working', async ({ page, context }) => {
  let updateAvailable = false
  const server = createServer(async (request, response) => {
    try {
      const path = request.url ?? '/'
      if (path === oldChunk) {
        response.writeHead(updateAvailable ? 404 : 200, { 'Content-Type': 'text/javascript' })
          .end(updateAvailable ? 'Missing' : oldChunkBody)
        return
      }
      const upstream = await fetch(`http://127.0.0.1:5175${path}`, { redirect: 'manual' })
      response.statusCode = upstream.status
      for (const [name, value] of upstream.headers) {
        if (!['connection', 'content-encoding', 'content-length', 'transfer-encoding'].includes(name)) {
          response.setHeader(name, value)
        }
      }
      const body = Buffer.from(await upstream.arrayBuffer())
      const release = updateAvailable
        ? "self.SELLORA_SHELL.version += '-next'"
        : `self.SELLORA_SHELL.assets.push('${oldChunk}')`
      response.end(path === '/sw-assets.js' ? `${body}\n${release}\n` : body)
    } catch {
      response.writeHead(502).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')

  try {
    const { port } = server.address() as AddressInfo
    await page.goto(`http://127.0.0.1:${port}/`)
    await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller?.state)).toBe('activated')
    const originalCache = await page.evaluate(async () => (await caches.keys())[0])
    expect(originalCache).toMatch(/^sellora-shell-/)
    const reload = page.getByRole('button', { name: 'Reload Sellora' })
    await expect(reload).toHaveCount(0)
    const otherTab = await context.newPage()
    await otherTab.goto(page.url())

    updateAvailable = true
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready
      await registration.update()
    })
    await expect(reload).toBeVisible()
    expect(await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready
      return registration.waiting?.state
    })).toBe('installed')
    expect(await page.evaluate(() => caches.keys())).toContain(originalCache)

    await Promise.all([page.waitForEvent('load'), reload.click()])
    await expect(reload).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => caches.keys())).toEqual([originalCache, `${originalCache}-next`])
    await expect.poll(() => otherTab.evaluate((path) => fetch(path).then((result) => result.text()), oldChunk))
      .toBe(oldChunkBody)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
