import { render } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { ErrorBoundary, lazy, LocationProvider, useLocation } from 'preact-iso'
import { Moon, Sun } from 'lucide-preact'
import { Button, StatusMessage } from './components/ui'
import { PwaUpdate } from './components/pwa-update'
import { api, ApiError } from './lib/api'
import { copy, dark, toggleLanguage, toggleTheme } from './lib/i18n'
import { clearSession, tenant, user } from './lib/store'
import type { SessionUser } from './lib/store'
import './styles.css'

const Login = lazy(() => import('./pages/login'))
const Workspace = lazy(() => import('./pages/workspace'))

function App() {
  const text = copy.value
  const [state, setState] = useState<'loading' | 'ready' | 'missing' | 'suspended' | 'error'>('loading')
  const [isRootHost, setIsRootHost] = useState(false)
  const [online, setOnline] = useState(navigator.onLine)
  const [signingOut, setSigningOut] = useState(false)
  const [logoutError, setLogoutError] = useState(false)
  const { path } = useLocation()
  const foregroundCheck = useRef<AbortController | null>(null)
  const hostPrefix = location.hostname.split('.')[0]
  const isSubdomainVariant = hostPrefix === 'app' || hostPrefix === 'admin'
  const isAdminPath = path === '/admin' || path.startsWith('/admin/')
  const variant = isSubdomainVariant ? hostPrefix : isRootHost ? (isAdminPath ? 'admin' : 'app') : 'tenant'

  async function restore() {
    setState('loading')
    try {
      const result = await api<{ user: SessionUser }>('/auth/me')
      user.value = result.user
      tenant.value = variant === 'tenant' ? hostPrefix : null
      setState('ready')
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401 && isSubdomainVariant) {
        setState('ready')
        return
      }
      if (!(failure instanceof ApiError) || ![401, 404].includes(failure.status)) {
        setState('error')
        return
      }
      try {
        const health = await api<{ tenant?: string }>('/health')
        tenant.value = health.tenant ?? null
        setIsRootHost(!health.tenant)
        setState('ready')
      } catch (error) {
        if (error instanceof ApiError && error.error === 'TENANT_SUSPENDED') setState('suspended')
        else if (error instanceof ApiError && error.status === 404) setState('missing')
        else setState(failure.status === 401 ? 'ready' : 'error')
      }
    }
  }

  useEffect(() => {
    const updateConnection = () => setOnline(navigator.onLine)
    function checkSession() {
      if (!user.value || document.visibilityState !== 'visible' || !navigator.onLine || foregroundCheck.current) return
      const controller = new AbortController()
      foregroundCheck.current = controller
      // The API client clears the session on 401. A transient connection failure keeps the workspace open.
      void api('/auth/me', { signal: controller.signal }).catch(() => {}).finally(() => {
        if (foregroundCheck.current === controller) foregroundCheck.current = null
      })
    }
    addEventListener('online', updateConnection)
    addEventListener('online', checkSession)
    addEventListener('pageshow', checkSession)
    addEventListener('popstate', checkSession)
    document.addEventListener('visibilitychange', checkSession)
    addEventListener('offline', updateConnection)
    void restore()
    return () => {
      foregroundCheck.current?.abort()
      foregroundCheck.current = null
      removeEventListener('online', updateConnection)
      removeEventListener('online', checkSession)
      removeEventListener('pageshow', checkSession)
      removeEventListener('popstate', checkSession)
      document.removeEventListener('visibilitychange', checkSession)
      removeEventListener('offline', updateConnection)
    }
  }, [])

  async function signOut() {
    foregroundCheck.current?.abort()
    foregroundCheck.current = null
    setSigningOut(true)
    setLogoutError(false)
    try {
      await api('/auth/logout', { method: 'POST' })
      clearSession()
    } catch {
      setLogoutError(true)
    } finally {
      setSigningOut(false)
    }
  }

  const currentUser = user.value
  const ThemeIcon = dark.value ? Sun : Moon
  return <div class="app-frame">
    <header class="top-bar">
      <div class="brand">
        <span class="brand-mark"><img src="/favicon.svg" alt="" width="30" height="30" /></span>
        <div><h1>Sellora</h1>{currentUser && <p>{tenant.value ?? currentUser.name}</p>}</div>
      </div>
      <div class="top-actions">
        {currentUser && <span class={`sync-dot ${online ? 'is-online' : ''}`} role="img" aria-label={online ? text.online : text.offline} />}
        <Button class="quiet language" onClick={toggleLanguage}>{text.language}</Button>
        <Button class="quiet theme" onClick={toggleTheme} aria-label={dark.value ? text.light : text.dark}><ThemeIcon size={18} aria-hidden="true" /></Button>
      </div>
    </header>
    <PwaUpdate message={text.updateAvailable} reload={text.reloadApp} />
    {currentUser ? <Workspace user={currentUser} signOut={signOut} busy={signingOut} error={logoutError} /> :
      <main class="access">
        {state === 'loading' && <div class="loading"><StatusMessage /></div>}
        {state === 'ready' && <Login variant={variant} signedIn={restore} />}
        {state === 'missing' && <p>{text.missing}</p>}
        {state === 'suspended' && <p class="subscription" role="status">{text.suspended}</p>}
        {state === 'error' && <section class="login-card"><p role="alert">{text.unavailable}</p><Button onClick={restore}>{text.retry}</Button></section>}
      </main>}
  </div>
}

render(<LocationProvider><ErrorBoundary><App /></ErrorBoundary></LocationProvider>, document.getElementById('app')!)
