import { useEffect, useState } from 'preact/hooks'
import type { TargetedSubmitEvent } from 'preact'
import { Button, Field, Sheet } from '../../components/ui'
import { api, ApiError } from '../../lib/api'
import { copy } from '../../lib/i18n'
import type { en } from './en'
import type { Shop } from './shops'
import { SubscriptionPanel } from './subscriptions'

const endpoint = '/admin/tenants'
type Mode = 'create' | 'details' | 'edit' | 'suspend' | 'activate' | 'subscription'
type ErrorMessage = 'badSubdomain' | 'invalid' | 'taken' | 'missing' | 'requestFailed'

function message(error: unknown): ErrorMessage {
  if (!(error instanceof ApiError)) return 'requestFailed'
  if (error.error === 'SUBDOMAIN_TAKEN') return 'taken'
  if (error.error === 'INVALID_SUBDOMAIN' || error.error === 'RESERVED_SUBDOMAIN') return 'badSubdomain'
  if (error.status === 400) return 'invalid'
  if (error.status === 404) return 'missing'
  return 'requestFailed'
}

export function ShopPanel({ initial, text, close, onChange }: {
  initial: Shop | 'create'
  text: typeof en
  close: () => void
  onChange: () => void
}) {
  const [mode, setMode] = useState<Mode>(initial === 'create' ? 'create' : 'details')
  const [shop, setShop] = useState(initial === 'create' ? null : initial)
  const [fetching, setFetching] = useState(initial !== 'create')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ErrorMessage>()
  const title = mode === 'details' ? shop?.shopName ?? copy.value.shops : text[mode]
  const shopUrl = shop && `${location.protocol}//${location.host.replace(/^admin\./, `${shop.subdomain}.`)}`

  useEffect(() => {
    if (initial === 'create') return
    let current = true
    void api<{ tenant: Shop }>(`${endpoint}/${initial.id}`).then(({ tenant }) => {
      if (current) setShop(tenant)
    }).catch(failure => {
      if (current) setError(message(failure))
    }).finally(() => {
      if (current) setFetching(false)
    })
    return () => { current = false }
  }, [initial])

  function changeMode(next: Mode) {
    setError(undefined)
    setMode(next)
  }

  async function save(event: TargetedSubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = event.currentTarget
    const isCreate = mode === 'create'
    const body = Object.fromEntries(new FormData(form))
    if (isCreate) form.querySelector<HTMLInputElement>('input[type="password"]')!.value = ''
    setBusy(true)
    setError(undefined)
    try {
      const { tenant } = await api<{ tenant: Shop }>(isCreate ? endpoint : `${endpoint}/${shop!.id}`, {
        method: isCreate ? 'POST' : 'PATCH',
        body,
      })
      setShop(tenant)
      changeMode('details')
      onChange()
    } catch (failure) {
      setError(message(failure))
    } finally {
      setBusy(false)
    }
  }

  async function changeStatus() {
    if (!shop || busy || (mode !== 'suspend' && mode !== 'activate')) return
    setBusy(true)
    setError(undefined)
    try {
      const { tenant } = await api<{ tenant: Shop }>(`${endpoint}/${shop.id}/${mode}`, { method: 'POST' })
      setShop(tenant)
      changeMode('details')
      onChange()
    } catch (failure) {
      setError(message(failure))
    } finally {
      setBusy(false)
    }
  }

  return <Sheet title={title} open onClose={close} busy={busy}>
    {mode === 'details' && shop && <>
      {fetching && <p class="empty" role="status">{text.loading}</p>}
      <dl class="shop-details">
        <div><dt>{text.status}</dt><dd><span class={`shop-status ${shop.status}`}>{text[shop.status]}</span></dd></div>
        <div><dt>{text.subdomain}</dt><dd><a href={shopUrl ?? undefined} target="_blank" rel="noopener">{shop.subdomain}</a></dd></div>
        <div><dt>{text.plan}</dt><dd>{text[shop.planType]}</dd></div>
        <div><dt>{text.end}</dt><dd><time dateTime={shop.subscriptionEnd}>{shop.subscriptionEnd}</time></dd></div>
      </dl>
      <div class="sheet-actions shop-sheet-actions">
        <Button onClick={close}>{text.close}</Button>
        <Button disabled={fetching || !!error} onClick={() => changeMode('subscription')}>{text.subscription}</Button>
        <Button disabled={fetching || !!error} onClick={() => changeMode('edit')}>{text.edit}</Button>
        <Button disabled={fetching || !!error} onClick={() => changeMode(shop.status === 'active' ? 'suspend' : 'activate')}>
          {text[shop.status === 'active' ? 'suspend' : 'activate']}
        </Button>
      </div>
    </>}
    {(mode === 'create' || mode === 'edit') && <form key={mode} class="shop-form" onSubmit={save}>
      <Field label={text.name} name="shopName" defaultValue={shop?.shopName} required maxLength={120} />
      {mode === 'create' && <Field label={text.subdomain} name="subdomain" autoCapitalize="none"
        required minLength={3} maxLength={32} pattern="[a-zA-Z0-9][a-zA-Z0-9\-]{1,30}[a-zA-Z0-9]" />}
      <label class="field">
        <span>{text.plan}</span>
        <select name="planType" defaultValue={shop?.planType ?? 'monthly'}>
          <option value="monthly">{text.monthly}</option>
          <option value="yearly">{text.yearly}</option>
        </select>
      </label>
      {mode === 'create' && <>
        <Field label={text.end} name="subscriptionEnd" type="date" required />
        <Field label={text.adminName} name="adminName" required maxLength={120} />
        <Field label={text.adminLogin} name="adminLogin" autoCapitalize="none" required maxLength={254} />
        <Field label={text.adminPassword} name="adminPassword" type="password" autocomplete="new-password"
          aria-describedby="first-admin-password-hint" required minLength={15} maxLength={1024} />
        <p id="first-admin-password-hint" class="shop-hint">{text.passwordHint}</p>
      </>}
      <div class="sheet-actions shop-sheet-actions">
        <Button disabled={busy} onClick={mode === 'create' ? close : () => changeMode('details')}>{text.cancel}</Button>
        <Button disabled={busy} type="submit" class="primary">{mode === 'create' ? text.create : text.save}</Button>
      </div>
    </form>}
    {(mode === 'suspend' || mode === 'activate') && <>
      <p class="shop-confirm"><strong>{shop?.shopName}</strong></p>
      <p>{text[mode === 'suspend' ? 'suspendPrompt' : 'activatePrompt']}</p>
      <div class="sheet-actions shop-sheet-actions">
        <Button disabled={busy} onClick={() => changeMode('details')}>{text.cancel}</Button>
        <Button disabled={busy} class={mode === 'suspend' ? 'shop-danger' : 'primary'} onClick={changeStatus}>{text[mode]}</Button>
      </div>
    </>}
    {mode === 'subscription' && shop && <SubscriptionPanel shop={shop} text={text} back={() => changeMode('details')}
      setBusy={setBusy} renewed={payment => {
        setShop(tenant => tenant && tenant.subscriptionEnd < payment.periodEnd
          ? { ...tenant, planType: payment.planType, subscriptionEnd: payment.periodEnd } : tenant)
        onChange()
      }} />}
    {error && <p class="shop-error" role="alert">{text[error]}</p>}
  </Sheet>
}
