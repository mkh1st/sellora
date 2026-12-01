import { Hono } from 'hono'
import type { App } from './env'
import { authenticate, refreshSession } from './middleware/auth'
import { auth } from './routes/auth'
import { resolveHost } from './middleware/host'
import { resolveTenant } from './middleware/tenant'

const app = new Hono<App>()

app.use('*', async (c, next) => {
  c.header('Cache-Control', 'no-store')
  c.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'")
  c.header('Referrer-Policy', 'no-referrer')
  c.header('X-Content-Type-Options', 'nosniff')
  await next()
})

app.use('/api/*', resolveHost, authenticate, resolveTenant, refreshSession)
app.route('/api/auth', auth)
app.get('/api/health', (c) => c.json(c.var.tenant ? { ok: true, tenant: c.var.tenant.subdomain } : { ok: true }))
app.notFound((c) => c.json({ error: 'NOT_FOUND', message: 'Not found' }, 404))
app.onError((_error, c) => c.json({ error: 'INTERNAL_ERROR', message: 'Internal server error' }, 500))

export default app
