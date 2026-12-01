import type { RequestHost } from './middleware/host'

type Bindings = {
  DB: D1Database
  ROOT_DOMAIN: string
}

export type TenantRow = {
  id: number
  subdomain: string
  status: 'active' | 'suspended'
  subscription_end: string
  timezone: string
}

export type App = {
  Bindings: Bindings
  Variables: { host: RequestHost; tenant: TenantRow | null; tenantId: number | null }
}

declare global {
  namespace Cloudflare {
    interface Env extends Bindings {}
    interface GlobalProps {
      mainModule: typeof import('./index')
    }
  }
}
