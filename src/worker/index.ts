import { Hono } from 'hono'
import type { App } from './env'
import { authenticate, refreshSession } from './middleware/auth'
import { auth } from './routes/auth'
import { tenants } from './routes/admin/tenants'
import { resolveHost } from './middleware/host'
import { resolveTenant } from './middleware/tenant'
import { settings } from './routes/settings'
import { users } from './routes/users'
import { catalog } from './routes/catalog'
import { parties } from './routes/parties'
import { products } from './routes/products'
import { expenses } from './routes/expenses'
import { purchases } from './routes/purchases'
import { stock } from './routes/stock'
import { pos } from './routes/pos'
import { sales } from './routes/sales'
import { dashboard, reports } from './routes/reports'
import assetlinks from '../../public/.well-known/assetlinks.json'

const app = new Hono<App>()

app.use('*', async (c, next) => {
  c.header('Cache-Control', 'no-store')
  c.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'")
  c.header('Referrer-Policy', 'no-referrer')
  c.header('X-Content-Type-Options', 'nosniff')
  await next()
})

app.use('/api/*', resolveHost, authenticate, resolveTenant, refreshSession)
app.use('/files/*', resolveHost, resolveTenant)
app.route('/api/auth', auth)
app.route('/api/settings', settings)
app.route('/api/users', users)
app.route('/api/catalog', catalog)
app.route('/api/parties', parties)
app.route('/api/products', products)
app.route('/api/expenses', expenses)
app.route('/api/purchases', purchases)
app.route('/api/stock', stock)
app.route('/api/pos', pos)
app.route('/api/sales', sales)
app.route('/api/dashboard', dashboard)
app.route('/api/reports', reports)
app.route('/api/admin/tenants', tenants)
app.get('/api/health', (c) => c.json(c.var.tenant ? { ok: true, tenant: c.var.tenant.subdomain } : { ok: true }))
app.get('/files/:key', async (c) => {
  const tenantId = c.var.tenantId
  const key = c.req.param('key')
  if (tenantId === null || key === '.' || key === '..' || !/^[a-zA-Z0-9._-]{1,128}$/.test(key)) {
    return c.json({ error: 'NOT_FOUND', message: 'Not found' }, 404)
  }
  const obj = await c.env.BUCKET.get(`tenants/${tenantId}/${key}`)
  if (!obj) return c.json({ error: 'NOT_FOUND', message: 'Not found' }, 404)
  c.header('Content-Type', obj.httpMetadata?.contentType ?? 'application/octet-stream')
  c.header('ETag', obj.httpEtag)
  return c.body(obj.body, 200)
})
app.get('/.well-known/assetlinks.json', resolveHost, (c) => {
  if (c.var.host.kind !== 'app' && c.var.host.kind !== 'root') return c.json({ error: 'NOT_FOUND', message: 'Not found' }, 404)
  c.header('Content-Type', 'application/json; charset=utf-8')
  c.header('Cache-Control', 'public, max-age=300')
  return c.body(JSON.stringify(assetlinks, null, 2), 200)
})
app.notFound((c) => c.json({ error: 'NOT_FOUND', message: 'Not found' }, 404))
app.onError((_error, c) => c.json({ error: 'INTERNAL_ERROR', message: 'Internal server error' }, 500))

export default app
