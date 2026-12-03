import { useEffect, useRef, useState } from 'preact/hooks'
import { safeParse } from 'valibot'
import { recoverPurchase, type Purchase, type PurchaseSummary } from '../../../shared/purchases'
import type { LowStockItem } from '../../../shared/stock'
import { Button, Empty, Field, Money, Sheet } from '../../components/ui'
import { api, ApiError } from '../../lib/api'
import { copy } from '../../lib/i18n'
import { pendingReorder, subscription, user, type SessionUser } from '../../lib/store'
import { purchaseCopy } from './copy'
import { Entry, PurchaseTotals, type PurchaseDraft } from './entry'
import './purchases.css'

type Intent = { action: 'create' | 'void'; clientRef: string; purchaseId?: number; hash: string }
type History = { purchases: PurchaseSummary[]; next: number | null }
type Recovery = { purchase: Purchase | null; cancelled?: boolean }

function readIntent(key: string): Intent | null {
  const stored = localStorage.getItem(key)
  if (stored === null) return null
  const { hash, ...record } = JSON.parse(stored)
  const parsed = safeParse(recoverPurchase, record)
  if (!parsed.success || typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid purchase retry record')
  return { ...parsed.output, hash }
}

export default function Purchases({ path: _path }: { path?: string }) {
  const actor = user.value
  return actor && <PurchasePage key={actor.tenantId + ':' + actor.id} actor={actor} />
}

function PurchasePage({ actor }: { actor: SessionUser }) {
  const text = purchaseCopy()
  const key = 'sellora:purchase:' + actor.tenantId + ':' + actor.id
  const sameActor = () => user.value?.id === actor.id && user.value?.tenantId === actor.tenantId
  const writable = subscription.value !== 'read-only' && subscription.value !== 'suspended'
  const [history, setHistory] = useState<History>()
  const [purchase, setPurchase] = useState<Purchase>()
  const [reorderItems, setReorderItems] = useState<LowStockItem[] | undefined>(() => {
    const items = pendingReorder.value
    if (items?.length && writable) {
      pendingReorder.value = null
      return items
    }
    return undefined
  })
  const [entry, setEntry] = useState(() => Boolean(reorderItems?.length))
  const [voiding, setVoiding] = useState(false)
  const [reason, setReason] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [notice, setNotice] = useState<keyof ReturnType<typeof purchaseCopy>>()
  const [pending, setPending] = useState<Intent | null>(null)
  const [checked, setChecked] = useState(false)
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)

  useEffect(() => {
    function sync() {
      try { setPending(readIntent(key)); setChecked(false) }
      catch { setNotice('storage') }
    }
    function storage(event: StorageEvent) {
      if (event.key === key) sync()
    }
    sync()
    window.addEventListener('storage', storage)
    return () => window.removeEventListener('storage', storage)
  }, [key])

  useEffect(() => {
    const controller = new AbortController()
    void api<History>('/purchases', { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setHistory(result)
    }, () => {
      if (!controller.signal.aborted) setNotice('loadError')
    })
    return () => controller.abort()
  }, [refresh])

  async function run(action: () => Promise<void>) {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setNotice(undefined)
    try { await action() }
    catch { if (sameActor()) setNotice('error') }
    finally { inFlight.current = false; setBusy(false) }
  }

  async function resolve(intent: Intent, outcome: Recovery) {
    if (!sameActor()) return
    await navigator.locks.request(key, () => {
      if (!sameActor()) return
      if (readIntent(key)?.clientRef === intent.clientRef) localStorage.removeItem(key)
      setPending(readIntent(key))
    })
    setChecked(false)
    setEntry(false)
    setVoiding(false)
    if (outcome.purchase) {
      setPurchase(outcome.purchase)
      setRefresh(value => value + 1)
    } else setNotice('discarded')
  }

  async function recover(discard: boolean) {
    if (!pending || (discard && (!checked || !writable))) return
    const { action, clientRef, purchaseId } = pending
    const target = { action, clientRef, purchaseId }
    const query = new URLSearchParams({ action, clientRef })
    if (purchaseId !== undefined) query.set('purchaseId', String(purchaseId))
    await run(async () => {
      const outcome = await api<Recovery>(discard ? '/purchases/recovery' : '/purchases/recovery?' + query,
        discard ? { method: 'POST', body: target } : undefined)
      if (!sameActor()) return
      if (outcome.purchase || outcome.cancelled) await resolve(pending, outcome)
      else { setChecked(true); setNotice('retry') }
    })
  }

  async function write(details: PurchaseDraft | { reason: string }, purchaseId?: number) {
    if (!writable) return
    await run(async () => {
      let intent: Intent | null
      try {
        const action = purchaseId === undefined ? 'create' : 'void'
        const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([key, action, purchaseId, details])))
        const hash = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
        intent = await navigator.locks.request(key, () => {
          if (!sameActor()) return null
          const existing = readIntent(key)
          setPending(existing)
          if (existing) return checked && existing.hash === hash ? existing : null
          const next = { action, clientRef: crypto.randomUUID(), purchaseId, hash } satisfies Intent
          localStorage.setItem(key, JSON.stringify(next))
          setPending(next)
          return next
        })
      } catch { setNotice('storage'); return }
      if (!sameActor()) return
      if (!intent) { setNotice(checked ? 'mismatch' : 'pending'); return }
      try {
        const outcome = await api<Recovery>(purchaseId === undefined ? '/purchases' : '/purchases/' + purchaseId + '/void',
          { method: 'POST', body: { ...details, clientRef: intent.clientRef } })
        await resolve(intent, outcome)
      } catch (error) {
        if (!sameActor()) return
        setVoiding(false)
        if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
          const closed = await api<Recovery>('/purchases/recovery', {
            method: 'POST', body: { action: intent.action, clientRef: intent.clientRef, purchaseId: intent.purchaseId },
          }).catch(() => null)
          if (closed?.purchase || closed?.cancelled) {
            await resolve(intent, closed)
            if (!closed.purchase) {
              setEntry(purchaseId === undefined)
              setNotice(error.error === 'PURCHASE_NOT_VOIDABLE' ? 'ineligible' : error.status === 409 ? 'changed' : 'invalid')
            }
            return
          }
        }
        setChecked(false)
        setNotice('pending')
      }
    })
  }

  const formDisabled = busy || !writable || Boolean(pending && !checked)
  return <section class="route-panel purchase-page">
    <div class="purchase-toolbar">
      <h2>{entry ? text.new : purchase ? text.details : text.title}</h2>
      {entry || purchase ? <Button disabled={busy} onClick={() => { setEntry(false); setReorderItems(undefined); setPurchase(undefined); setNotice(undefined) }}>{text.back}</Button> :
        writable && <Button class="primary" disabled={busy || Boolean(pending && !checked)} onClick={() => { setReorderItems(undefined); setEntry(true) }}>{text.new}</Button>}
    </div>
    {notice && <p role="alert" class="purchase-notice">{String(text[notice])}</p>}
    {pending && <div class="purchase-toolbar">
      <Button disabled={busy} onClick={() => void recover(false)}>{text.check}</Button>
      {checked && writable && <Button disabled={busy} onClick={() => void recover(true)}>{text.discard}</Button>}
    </div>}
    {entry ? <Entry disabled={formDisabled} initialItems={reorderItems} save={details => void write(details)} /> : purchase ? <>
      <section class="purchase-panel">
        <h3>{text.invoice} #{purchase.invoiceNo}</h3>
        <p>{purchase.bizDate} · {purchase.supplierName ?? text.noSupplier} · <span>{purchase.status === 'void' ? text.voided : text.done}</span></p>
        {purchase.note && <p>{purchase.note}</p>}
        {purchase.voidReason && <p>{purchase.voidReason}</p>}
        <PurchaseTotals {...purchase} />
      </section>
      <ul class="purchase-history">{purchase.lines.map((line, index) => <li class="purchase-line" key={index}>
        <strong>{line.name}</strong><span>{line.quantity / 1000} {line.unitName} · <Money paisa={line.unitPrice} /></span>
        <span>{line.baseQuantity / 1000} {line.baseUnitName}</span>
      </li>)}</ul>
      {writable && purchase.status === 'done' && purchase.paid === 0 &&
        <Button disabled={formDisabled} onClick={() => { setReason(''); setVoiding(true) }}>{text.void}</Button>}
    </> : history ? <>
      {!history.purchases.length && <Empty>{text.empty}</Empty>}
      <ul class="purchase-history">{history.purchases.map(row => <li key={row.id}>
        <Button disabled={busy} onClick={() => void run(async () => {
          const result = await api<Recovery>('/purchases/' + row.id)
          if (sameActor() && result.purchase) setPurchase(result.purchase)
        })}>
          {text.invoice} #{row.invoiceNo} · {row.bizDate} · {row.supplierName ?? text.noSupplier} · <Money paisa={row.total} />
          {row.status === 'void' && ' · ' + text.voided}
        </Button>
      </li>)}</ul>
      {history.next && <Button disabled={busy} onClick={() => void run(async () => {
        const next = await api<History>('/purchases?after=' + history.next)
        if (sameActor()) setHistory({ ...next, purchases: [...history.purchases, ...next.purchases] })
      })}>{text.more}</Button>}
    </> : notice !== 'loadError' ? <p role="status">{copy.value.loading}</p> :
      <Button onClick={() => { setNotice(undefined); setRefresh(value => value + 1) }}>{copy.value.retry}</Button>}
    <Sheet title={text.void} open={voiding} busy={busy} onClose={() => setVoiding(false)}>
      <form class="purchase-stack" onSubmit={event => {
        event.preventDefault()
        if (purchase && reason.trim()) void write({ reason: reason.trim() }, purchase.id)
      }}>
        <p>{text.voidHelp}</p>
        <Field label={text.reason} value={reason} maxLength={500} required disabled={busy}
          onInput={event => setReason(event.currentTarget.value)} />
        <Button type="submit" disabled={busy || !reason.trim()}>{text.voidConfirm}</Button>
      </form>
    </Sheet>
  </section>
}
