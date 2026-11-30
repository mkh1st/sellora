import { Hono } from 'hono'
import type { App } from './env'

const app = new Hono<App>()

app.use('*', async (c, next) => {
  c.header('Cache-Control', 'no-store')
  c.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'")
  c.header('Referrer-Policy', 'no-referrer')
  c.header('X-Content-Type-Options', 'nosniff')
  await next()
})

app.get('/api/health', (c) => c.json({ ok: true }))
app.notFound((c) => c.json({ error: 'NOT_FOUND', message: 'Not found' }, 404))
app.onError((_error, c) => c.json({ error: 'INTERNAL_ERROR', message: 'Internal server error' }, 500))

export default app
