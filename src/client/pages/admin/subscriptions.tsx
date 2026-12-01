import { useEffect, useRef, useState } from 'preact/hooks'
import type { TargetedSubmitEvent } from 'preact'
import { Button, Field, Money } from '../../components/ui'
import { api, ApiError } from '../../lib/api'
import { copy } from '../../lib/i18n'
import { user } from '../../lib/store'
import type { en } from './en'
import type { Shop } from './shops'

export type Payment = {
  id: number
  planType: Shop['planType']
  amount: number
  periodStart: string
  periodEnd: string
  note: string | null
  createdAt: number
}

type Intent = { clientRef: string; fingerprint: string }
type History = { payments: Payment[]; next: number | null }
type RenewalError = 'invalidAmount' | 'invalid' | 'unknown' | 'retryMismatch' | 'renewalStorage'

function readIntent(key: string): Intent | null {
  const item = localStorage.getItem(key)
  if (!item) return null
  const intent = JSON.parse(item) as Intent
  if (!/^[a-f0-9-]{36}$/i.test(intent.clientRef) || !/^[a-f0-9]{64}$/.test(intent.fingerprint)) {
    throw new Error('Invalid renewal intent')
  }
  return intent
}

async function renewalIntent(storageKey: string, payload: object, pendingIntent: Intent | null) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(payload)))
  const fingerprint = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
  return navigator.locks.request(storageKey, () => {
    const current = pendingIntent ?? readIntent(storageKey)
    if (current) return current.fingerprint === fingerprint ? current : null
    const intent = { clientRef: crypto.randomUUID(), fingerprint }
    localStorage.setItem(storageKey, JSON.stringify(intent))
    return intent
  })
}

function clearIntent(key: string, clientRef: string) {
  return navigator.locks.request(key, () => {
    if (readIntent(key)?.clientRef === clientRef) localStorage.removeItem(key)
  })
}

export function SubscriptionPanel({ shop, text, back, setBusy, renewed }: {
  shop: Shop
  text: typeof en
  back: () => void
  setBusy: (busy: boolean) => void
  renewed: (payment: Payment) => void
}) {
  const endpoint = `/admin/tenants/${shop.id}/subscription`
  const storageKey = `sellora-renewal:${user.value?.id}:${shop.id}`
  // Another tab can clear the shared record while this tab still has an unresolved submission.
  const observedIntent = useRef<Intent | null>(null)
  const [history, setHistory] = useState<History>({ payments: [], next: null })
  const [cursor, setCursor] = useState<number | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [loading, setLoading] = useState(true)
  const [historyFailed, setHistoryFailed] = useState(false)
  const [working, setWorking] = useState(true)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<RenewalError>()
  const [recorded, setRecorded] = useState(false)

  function reloadHistory() {
    setCursor(null)
    setRefresh(value => value + 1)
  }

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setHistoryFailed(false)
    const url = cursor === null ? endpoint : `${endpoint}?before=${cursor}`
    void api<History>(url, { signal: controller.signal }).then(result => {
      setHistory(previous => ({
        payments: cursor === null ? result.payments : [...previous.payments, ...result.payments],
        next: result.next,
      }))
    }).catch(() => {
      if (!controller.signal.aborted) setHistoryFailed(true)
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => controller.abort()
  }, [cursor, endpoint, refresh])

  async function paymentConfirmed(payment: Payment, clientRef: string) {
    try {
      await clearIntent(storageKey, clientRef)
      observedIntent.current = null
      setPending(false)
    } catch {
      setError('renewalStorage')
    }
    setRecorded(true)
    renewed(payment)
    reloadHistory()
  }

  async function checkPayment(signal?: AbortSignal) {
    setWorking(true)
    setError(undefined)
    try {
      const intent = observedIntent.current ?? readIntent(storageKey)
      observedIntent.current = intent
      setPending(intent !== null)
      if (!intent) return
      const { payment } = await api<{ payment: Payment | null }>(`${endpoint}?clientRef=${intent.clientRef}`, {
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(12_000)]) : AbortSignal.timeout(12_000),
      })
      if (payment) await paymentConfirmed(payment, intent.clientRef)
      else setError('unknown')
    } catch {
      if (!signal?.aborted) setError('unknown')
    } finally {
      if (!signal?.aborted) setWorking(false)
    }
  }

  useEffect(() => {
    const controller = new AbortController()
    void checkPayment(controller.signal)
    return () => controller.abort()
  }, [endpoint, storageKey])

  async function submit(event: TargetedSubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (working) return
    const form = event.currentTarget
    const data = new FormData(form)
    const decimal = /^(\d{1,11})(?:\.(\d{1,2}))?$/.exec(String(data.get('amount')).trim())
    const amount = decimal ? Number(decimal[1]) * 100 + Number((decimal[2] ?? '').padEnd(2, '0')) : NaN
    if (!Number.isSafeInteger(amount) || amount > 1_000_000_000_000) {
      setError('invalidAmount')
      return
    }
    const note = String(data.get('note')).trim()
    const payload = { planType: data.get('planType'), amount, ...(note && { note }) }
    setRecorded(false)
    setError(undefined)
    setWorking(true)
    setBusy(true)
    let intent: Intent | null
    try {
      try {
        intent = await renewalIntent(storageKey, payload, observedIntent.current)
      } catch {
        setError('renewalStorage')
        return
      }
      if (!intent) {
        setError('retryMismatch')
        setPending(true)
        return
      }
      observedIntent.current = intent
      setPending(true)
      try {
        const { payment } = await api<{ payment: Payment }>(endpoint, {
          method: 'POST', body: { ...payload, clientRef: intent.clientRef }, signal: AbortSignal.timeout(12_000),
        })
        form.reset()
        await paymentConfirmed(payment, intent.clientRef)
      } catch (failure) {
        if (failure instanceof ApiError && failure.status === 400) {
          await clearIntent(storageKey, intent.clientRef)
          observedIntent.current = null
          setPending(false)
          setError('invalid')
        } else {
          setError('unknown')
        }
      }
    } catch {
      setError('renewalStorage')
    } finally {
      setWorking(false)
      setBusy(false)
    }
  }

  return <div class="subscription-panel">
    <p class="shop-confirm"><strong>{shop.shopName}</strong> · {text.end} <time dateTime={shop.subscriptionEnd}>{shop.subscriptionEnd}</time></p>
    <p class="shop-hint">{text.recordHint}</p>
    <form class="shop-form" autocomplete="off" onSubmit={submit}>
      <label class="field">
        <span>{text.plan}</span>
        <select name="planType" defaultValue={shop.planType}>
          <option value="monthly">{text.monthly}</option>
          <option value="yearly">{text.yearly}</option>
        </select>
      </label>
      <Field label={text.amount} name="amount" inputMode="decimal" maxLength={14} required />
      <Field label={text.note} name="note" maxLength={240} />
      {error && <p class="shop-error" role="alert">{text[error]}</p>}
      {pending && <p class="shop-hint">{text.exactRetry}</p>}
      {recorded && <p class="renewal-recorded" role="status">{text.paymentRecorded}</p>}
      <div class="sheet-actions shop-sheet-actions">
        <Button disabled={working} onClick={back}>{text.close}</Button>
        {pending && <Button disabled={working} onClick={() => { void checkPayment() }}>{text.checkPayment}</Button>}
        <Button disabled={working} type="submit" class="primary">{text.record}</Button>
      </div>
    </form>
    <h3 class="subscription-heading">{text.paymentHistory}</h3>
    {history.payments.length > 0 && <ul class="shop-list">
      {history.payments.map(payment => <li key={payment.id} class="list-row payment-row">
        <strong>{text[payment.planType]}</strong>
        <Money paisa={payment.amount} />
        <span><time dateTime={payment.periodStart}>{payment.periodStart}</time> – <time dateTime={payment.periodEnd}>{payment.periodEnd}</time></span>
        {payment.note && <small>{payment.note}</small>}
      </li>)}
    </ul>}
    {loading && <p class="empty" role="status">{text.loading}</p>}
    {!loading && !historyFailed && !history.payments.length && <p class="empty">{text.noPayments}</p>}
    {historyFailed && <div class="shop-list-error"><p role="alert">{text.requestFailed}</p><Button onClick={reloadHistory}>{copy.value.retry}</Button></div>}
    {history.next !== null && !historyFailed && <Button class="shop-page-next" disabled={loading} onClick={() => {
      setLoading(true)
      setCursor(history.next)
    }}>{text.loadMore}</Button>}
  </div>
}
