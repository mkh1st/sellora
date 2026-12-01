import { exports } from 'cloudflare:workers'
import { expect, it } from 'vitest'

it.each(['localhost', 'app.localhost', 'admin.localhost'])('serves health on %s', async (host) => {
  const response = await exports.default.fetch(`http://${host}/api/health`)
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ ok: true })
  expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
  expect(response.headers.get('Referrer-Policy')).toBe('no-referrer')
  expect(response.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'")
  expect(response.headers.get('Cache-Control')).toBe('no-store')
})

it('returns a JSON 404 without falling back to the SPA', async () => {
  const response = await exports.default.fetch('http://localhost/api/missing')
  expect(response.status).toBe(404)
  expect(await response.json()).toEqual({ error: 'NOT_FOUND', message: 'Not found' })
})
