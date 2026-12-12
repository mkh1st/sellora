import { useState } from 'preact/hooks'
import type { TargetedSubmitEvent } from 'preact'
import { Button, Field } from '../components/ui'
import { copy, dark } from '../lib/i18n'
import { api, ApiError } from '../lib/api'

export default function Login({ variant, signedIn }: {
  variant: 'tenant' | 'app' | 'admin'
  signedIn: () => Promise<void>
}) {
  const text = copy.value
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<'rateLimit' | 'invalid' | 'unavailable' | 'suspended'>()

  async function submit(event: TargetedSubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const data = new FormData(event.currentTarget)
    setError(undefined)
    setBusy(true)
    try {
      const payload = Object.fromEntries(data) as Record<string, unknown>
      if (variant === 'admin') payload.admin = true
      await api('/auth/login', { method: 'POST', body: payload })
      await signedIn()
    } catch (failure) {
      if (failure instanceof ApiError && failure.error === 'TENANT_SUSPENDED') setError('suspended')
      else if (failure instanceof ApiError && failure.status === 429) setError('rateLimit')
      else if (failure instanceof ApiError && [400, 401].includes(failure.status)) setError('invalid')
      else setError('unavailable')
    } finally {
      setBusy(false)
    }
  }

  return <section class="login-card" aria-labelledby="login-heading">
    <img class="login-logo" src={dark.value ? '/logo-dark.svg' : '/logo.svg'} alt="" width="164" height="50" />
    <h2 id="login-heading">{text.signIn}</h2>
    <p class="login-context">{text[variant === 'app' ? 'appAccount' : variant === 'admin' ? 'adminAccount' : 'tenantAccount']}</p>
    <form onSubmit={submit}>
      {variant === 'app' && <Field label={text.shopCode} name="shopCode" autoCapitalize="none" required maxLength={32} />}
      <Field label={text.login} name="login" autocomplete="username" autoCapitalize="none" required maxLength={254} />
      <Field label={text.password} name="password" type="password" autocomplete="current-password" required maxLength={1024} />
      <p class="form-error" role="alert">{error && text[error]}</p>
      <Button class="primary" type="submit" disabled={busy}>{text.signIn}</Button>
    </form>
  </section>
}
