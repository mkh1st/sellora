import { exports } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import expected from '../../public/.well-known/assetlinks.json'

it.each(['app.localhost', 'localhost'])(
  'serves Digital Asset Links JSON on %s with matching release fingerprint',
  async (host) => {
    const response = await exports.default.fetch(`http://${host}/.well-known/assetlinks.json`)
  expect(response.status).toBe(200)
  expect(response.headers.get('Content-Type')).toBe('application/json; charset=utf-8')
  expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
  expect(response.headers.get('Cache-Control')).toBe('public, max-age=300')

  const body = await response.json<typeof expected>()
  expect(body).toEqual(expected)
  expect(body).toHaveLength(1)
  expect(body[0].relation).toEqual(['delegate_permission/common.handle_all_urls'])
  expect(body[0].target.namespace).toBe('android_app')
  expect(body[0].target.package_name).toBe('com.sellora.app')
  expect(body[0].target.sha256_cert_fingerprints).toHaveLength(1)
  expect(body[0].target.sha256_cert_fingerprints[0]).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/)
  },
)

it.each(['demo.localhost', 'admin.localhost'])(
  'refuses assetlinks on non-app host %s',
  async (host) => {
    const response = await exports.default.fetch(`http://${host}/.well-known/assetlinks.json`)
    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({ error: 'NOT_FOUND' })
  },
)
