import { render } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { ErrorBoundary, lazy, LocationProvider } from 'preact-iso'
import { Moon, Store, Sun } from 'lucide-preact'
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
  const [state, setState] = useState<'loading' | 'ready' | 'root' | 'missing' | 'suspended' | 'error'>('loading')
  const [online, setOnline] = useState(navigator.onLine)
  const [signingOut, setSigningOut] = useState(false)
  const [logoutError, setLogoutError] = useState(false)
  const hostPrefix = location.hostname.split('.')[0]
  const variant = hostPrefix === 'app' || hostPrefix === 'admin' ? hostPrefix : 'tenant'

  async function restore() {
    setState('loading')
    try {
      const result = await api<{ user: SessionUser }>('/auth/me')
      user.value = result.user
      tenant.value = variant === 'tenant' ? hostPrefix : null
      setState('ready')
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401 && variant !== 'tenant') {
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
        setState(health.tenant ? 'ready' : 'root')
      } catch (error) {
        if (error instanceof ApiError && error.error === 'TENANT_SUSPENDED') setState('suspended')
        else setState(error instanceof ApiError && error.status === 404 ? 'missing' : 'error')
      }
    }
  }

  useEffect(() => {
    const updateConnection = () => setOnline(navigator.onLine)
    addEventListener('online', updateConnection)
    addEventListener('offline', updateConnection)
    void restore()
    return () => {
      removeEventListener('online', updateConnection)
      removeEventListener('offline', updateConnection)
    }
  }, [])

  async function signOut() {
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
        <span class="brand-mark"><Store size={20} aria-hidden="true" /></span>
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
