type Bindings = {
  DB: D1Database
  ROOT_DOMAIN: string
}

export type App = { Bindings: Bindings }

declare global {
  namespace Cloudflare {
    interface Env extends Bindings {}
    interface GlobalProps {
      mainModule: typeof import('./index')
    }
  }
}
