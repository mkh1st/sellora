import { useState } from 'preact/hooks'
import type { TargetedSubmitEvent } from 'preact'
import { Button, Field } from '../../components/ui'
import { api } from '../../lib/api'
import { clearSession, subscription } from '../../lib/store'
import { errorLabel, labels } from './shared'
import './users.css'

export default function Password({ path: _path }: { path?: string }) {
  const text = labels()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ReturnType<typeof errorLabel>>()
  const readOnly = subscription.value === 'read-only'

  async function submit(event: TargetedSubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || readOnly) return
    const form = event.currentTarget
    const body = Object.fromEntries(new FormData(form))
    setBusy(true)
    setError(undefined)
    try {
      await api('/users/me/password', { method: 'POST', body })
      form.reset()
      clearSession()
    } catch (error) {
      setError(errorLabel(error))
    } finally {
      setBusy(false)
    }
  }

  return <section class="route-panel">
    <h2>{text.change}</h2>
    <form class="staff-form staff-password" onSubmit={submit}>
      <p class="staff-hint">{text.changeHint}</p>
      {readOnly && <p class="subscription" role="status">{text.expired}</p>}
      <fieldset disabled={busy || readOnly}>
        <Field label={text.currentPassword} name="currentPassword" type="password" autocomplete="current-password" required maxLength={1024} />
        <Field label={text.password} name="password" type="password" autocomplete="new-password"
          required minLength={15} maxLength={1024} aria-describedby="change-password-hint" />
        <p id="change-password-hint" class="staff-hint">{text.passwordHint}</p>
      </fieldset>
      {error && <p class="staff-error" role="alert">{text[error]}</p>}
      <Button class="primary" disabled={busy || readOnly} type="submit">{text.change}</Button>
    </form>
  </section>
}
