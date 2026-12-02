import { useEffect, useState } from 'preact/hooks'
import type { TargetedSubmitEvent } from 'preact'
import { Button, Empty, Field, Sheet } from '../../components/ui'
import { api } from '../../lib/api'
import { copy } from '../../lib/i18n'
import { clearSession, subscription, user } from '../../lib/store'
import { errorLabel, labels, roles, type Staff } from './shared'
import './users.css'

type Result = { user: Staff }

export default function Users({ path: _path }: { path?: string }) {
  const text = labels()
  const [users, setUsers] = useState<Staff[]>()
  const [loadError, setLoadError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [panel, setPanel] = useState<Staff | 'create' | null>(null)
  const [feedback, setFeedback] = useState<'resetDone' | 'saved'>()
  const readOnly = subscription.value === 'read-only'

  useEffect(() => {
    const controller = new AbortController()
    setLoadError(false)
    void api<{ users: Staff[] }>('/users', { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setUsers(result.users) })
      .catch(() => { if (!controller.signal.aborted) setLoadError(true) })
    return () => controller.abort()
  }, [attempt])

  function updated(result: Staff) {
    setUsers(previous => {
      const users = previous ?? []
      return users.some(account => account.id === result.id)
        ? users.map(account => account.id === result.id ? result : account) : [...users, result]
    })
    setPanel(null)
    setFeedback('saved')
    if (result.id === user.value?.id && (!result.isActive || result.role !== user.value.role)) clearSession()
  }

  return <section class="route-panel">
    <div class="staff-heading">
      <h2>{text.staff}</h2>
      <Button class="primary" disabled={readOnly || !users} onClick={() => { setFeedback(undefined); setPanel('create') }}>
        {text.add}
      </Button>
    </div>
    {readOnly && <p class="subscription" role="status">{text.expired}</p>}
    {feedback && <p class="staff-success" role="status">{text[feedback]}</p>}
    {!users && !loadError && <p class="empty" role="status">{copy.value.loading}</p>}
    {loadError && <div class="staff-message"><p role="alert">{text.loadError}</p>
      <Button onClick={() => setAttempt(value => value + 1)}>{copy.value.retry}</Button>
    </div>}
    {users && (users.length ? <ul class="staff-list">
      {users.map(account => <li key={account.id}>
        <button type="button" class="list-row staff-row" onClick={() => { setFeedback(undefined); setPanel(account) }}>
          <span><strong>{account.name}</strong><small>{account.login}</small></span>
          <span class="staff-summary"><span>{text[account.role]}</span>
            <small class={`staff-pill ${account.isActive ? 'active' : 'inactive'}`}>{text[account.isActive ? 'active' : 'inactive']}</small>
          </span>
        </button>
      </li>)}
    </ul> : <Empty>{text.empty}</Empty>)}
    {panel && <StaffPanel key={panel === 'create' ? panel : panel.id} initial={panel}
      close={() => setPanel(null)} updated={updated} reset={() => {
        setPanel(null)
        setFeedback('resetDone')
        if (panel !== 'create' && panel.id === user.value?.id) clearSession()
      }} />}
  </section>
}

function StaffPanel({ initial, close, updated, reset }: {
  initial: Staff | 'create'; close: () => void; updated: (staff: Staff) => void; reset: () => void
}) {
  const text = labels()
  const account = initial === 'create' ? null : initial
  const [resetMode, setResetMode] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ReturnType<typeof errorLabel>>()
  const readOnly = subscription.value === 'read-only'

  async function submit(event: TargetedSubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || readOnly) return
    const data = new FormData(event.currentTarget)
    const password = { password: String(data.get('password') ?? '') }
    setBusy(true)
    setError(undefined)
    try {
      if (account && resetMode) {
        await api(`/users/${account.id}/password`, { method: 'POST', body: password })
        reset()
      } else {
        const profile = {
          name: String(data.get('name')).trim(),
          login: String(data.get('login')).trim().toLowerCase(),
          role: String(data.get('role')),
        }
        const edit = { ...profile, isActive: data.has('isActive') }
        const patch = account && Object.fromEntries(Object.entries(edit)
          .filter(([key, value]) => account[key as keyof typeof edit] !== value))
        if (patch && Object.keys(patch).length === 0) {
          close()
          return
        }
        const result = account
          ? await api<Result>(`/users/${account.id}`, { method: 'PATCH', body: patch ?? undefined })
          : await api<Result>('/users', { method: 'POST', body: { ...profile, ...password } })
        updated(result.user)
      }
    } catch (error) {
      setError(errorLabel(error))
    } finally {
      setBusy(false)
    }
  }

  function showReset(value: boolean) {
    setError(undefined)
    setResetMode(value)
  }

  return <Sheet title={text[resetMode ? 'reset' : account ? 'edit' : 'add']} open onClose={close} busy={busy}>
    <form class="staff-form" key={resetMode ? 'reset' : 'profile'} onSubmit={submit}>
      {resetMode && <p class="staff-hint">{text.resetHint}</p>}
      <fieldset disabled={busy || readOnly}>
        {!resetMode && <>
          <Field label={text.name} name="name" required maxLength={120} defaultValue={account?.name} />
          <Field label={copy.value.login} name="login" required maxLength={254} defaultValue={account?.login} autoCapitalize="none" />
          <label class="field"><span>{text.role}</span>
            <select name="role" defaultValue={account?.role ?? 'salesman'}>
              {roles.map(role => <option key={role} value={role}>{text[role]}</option>)}
            </select>
          </label>
          {account && <label class="staff-check">
            <input type="checkbox" name="isActive" defaultChecked={account.isActive} /> {text.activeAccount}
          </label>}
        </>}
        {(!account || resetMode) && <>
          <Field label={text.password} type="password" name="password" autocomplete="new-password"
            required minLength={15} maxLength={1024} aria-describedby="staff-password-hint" />
          <p id="staff-password-hint" class="staff-hint">{text.passwordHint}</p>
        </>}
      </fieldset>
      {error && <p role="alert" class="staff-error">{text[error]}</p>}
      <div class="sheet-actions staff-actions">
        <Button disabled={busy} onClick={resetMode ? () => showReset(false) : close}>{text[readOnly ? 'close' : 'cancel']}</Button>
        {account && account.id !== user.value?.id && !resetMode && !readOnly && <Button disabled={busy} onClick={() => showReset(true)}>{text.reset}</Button>}
        {!readOnly && <Button disabled={busy} class="primary" type="submit">{text[resetMode ? 'reset' : account ? 'save' : 'add']}</Button>}
      </div>
    </form>
  </Sheet>
}
