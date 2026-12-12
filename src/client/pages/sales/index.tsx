import { useEffect, useRef, useState } from 'preact/hooks'
import { useLocation } from 'preact-iso'
import { safeParse } from 'valibot'
import { hasPermission } from '../../../shared/roles'
import type { SalePhoto } from '../../../shared/sale-photos'
import { SalePhotoStrip } from '../../components/sale-photos'
import { recoverSale, type Sale, type SaleReceiptShop, type SaleSummary } from '../../../shared/sales'
import { Button, Empty, Field, Money, Sheet } from '../../components/ui'
import { api, ApiError } from '../../lib/api'
import { copy } from '../../lib/i18n'
import { subscription, user, type SessionUser } from '../../lib/store'
import { salesCopy } from './copy'
import './sales.css'

type Intent = { action: 'void'; clientRef: string; saleId: number; hash: string }
type History = { sales: SaleSummary[]; next: number | null }
type SaleDetail = { sale: Sale; receipt: SaleReceiptShop; attachments?: SalePhoto[] }
const emptyPhotos: SalePhoto[] = []
type Recovery = { sale: Sale | null; receipt?: SaleReceiptShop; cancelled?: boolean }
type NoticeKey = keyof ReturnType<typeof salesCopy>

function readIntent(key: string): Intent | null {
  const stored = localStorage.getItem(key)
  if (stored === null) return null
  const { hash, ...record } = JSON.parse(stored)
  const parsed = safeParse(recoverSale, record)
  if (!parsed.success || parsed.output.action !== 'void' || parsed.output.saleId === undefined ||
    typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) {
    throw new Error('Invalid sale void retry record')
  }
  return { action: 'void', clientRef: parsed.output.clientRef, saleId: parsed.output.saleId, hash }
}

function formatInvoiceNo(prefix: string, no: number) {
  return `${prefix}-${String(no).padStart(6, '0')}`
}

export default function Sales({ path: _path }: { path?: string }) {
  const actor = user.value
  const { path } = useLocation()
  const id = /^\/sales\/(\d+)$/.exec(path)?.[1]
  return actor ? <SalesPage key={actor.tenantId + ':' + actor.id + ':' + path} actor={actor} id={id} /> : null
}

function SalesPage({ actor, id }: { actor: SessionUser; id?: string }) {
  const text = salesCopy()
  const key = 'sellora:sale-void:' + actor.tenantId + ':' + actor.id
  const sameActor = () => user.value?.id === actor.id && user.value?.tenantId === actor.tenantId
  const writable = subscription.value !== 'read-only' && subscription.value !== 'suspended'
  const canVoid = hasPermission(actor.role, 'pos.void') && writable

  const [date, setDate] = useState('')
  const [search, setSearch] = useState('')
  const [history, setHistory] = useState<History>()
  const [detail, setDetail] = useState<SaleDetail>()
  const [voiding, setVoiding] = useState(false)
  const [reason, setReason] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [notice, setNotice] = useState<NoticeKey>()
  const [pending, setPending] = useState<Intent | null>(null)
  const [checked, setChecked] = useState(false)
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)

  useEffect(() => {
    function sync() {
      try { setPending(readIntent(key)); setChecked(false) }
      catch { setNotice('storage') }
    }
    function onStorage(event: StorageEvent) {
      if (event.key === key) sync()
    }
    sync()
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [key])

  useEffect(() => {
    const controller = new AbortController()
    if (id) {
      void api<SaleDetail>('/sales/' + id, { signal: controller.signal }).then(result => {
        if (!controller.signal.aborted) setDetail(result)
      }, () => {
        if (!controller.signal.aborted) setNotice('loadError')
      })
      return () => controller.abort()
    }
    const params = new URLSearchParams()
    if (date) params.set('date', date)
    if (search.trim()) params.set('q', search.trim())
    const qs = params.toString()
    void api<History>('/sales' + (qs ? '?' + qs : ''), { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) {
        setHistory(result)
        setNotice(prev => prev === 'loadError' ? undefined : prev)
      }
    }, () => {
      if (!controller.signal.aborted) setNotice('loadError')
    })
    return () => controller.abort()
  }, [date, search, refresh, id])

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
    setVoiding(false)
    if (outcome.sale && outcome.receipt) {
      setDetail(current => ({
        sale: outcome.sale!, receipt: outcome.receipt!,
        attachments: current?.sale.id === outcome.sale!.id ? current.attachments : undefined,
      }))
      setRefresh(value => value + 1)
    } else {
      setNotice('discarded')
    }
  }

  async function recover(discard: boolean) {
    if (!pending || (discard && (!checked || !canVoid))) return
    const { action, clientRef, saleId } = pending
    const query = new URLSearchParams({ action, clientRef, saleId: String(saleId) })
    await run(async () => {
      const outcome = await api<Recovery>(
        discard ? '/sales/recovery' : '/sales/recovery?' + query,
        discard ? { method: 'POST', body: { action, clientRef, saleId } } : undefined,
      )
      if (!sameActor()) return
      if ((outcome.sale && outcome.receipt) || outcome.cancelled) {
        await resolve(pending, outcome)
      } else {
        setChecked(true)
        setNotice('retry')
      }
    })
  }

  async function submitVoid(saleId: number, textReason: string) {
    if (!canVoid) return
    await run(async () => {
      let intent: Intent | null
      try {
        const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([key, 'void', saleId, textReason])))
        const hash = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('')
        intent = await navigator.locks.request(key, () => {
          if (!sameActor()) return null
          const existing = readIntent(key)
          setPending(existing)
          if (existing) return checked && existing.hash === hash && existing.saleId === saleId ? existing : null
          const next: Intent = { action: 'void', clientRef: crypto.randomUUID(), saleId, hash }
          localStorage.setItem(key, JSON.stringify(next))
          setPending(next)
          return next
        })
      } catch {
        setNotice('storage')
        return
      }
      if (!sameActor()) return
      if (!intent) {
        setNotice(checked ? 'mismatch' : 'pending')
        return
      }
      try {
        const outcome = await api<Recovery>('/sales/' + saleId + '/void', {
          method: 'POST',
          body: { clientRef: intent.clientRef, reason: textReason },
        })
        await resolve(intent, outcome)
      } catch (error) {
        if (!sameActor()) return
        setVoiding(false)
        if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
          const closed = await api<Recovery>('/sales/recovery', {
            method: 'POST',
            body: { action: 'void', clientRef: intent.clientRef, saleId: intent.saleId },
          }).catch(() => null)
          if (closed?.sale && closed.receipt) {
            await resolve(intent, closed)
            return
          }
          if (closed?.cancelled) {
            await resolve(intent, closed)
            setNotice(error.error === 'SALE_NOT_VOIDABLE' ? 'ineligible' : error.status === 409 ? 'changed' : 'invalid')
            return
          }
        }
        setChecked(false)
        setNotice('pending')
      }
    })
  }

  async function loadMore() {
    if (!history?.next) return
    const params = new URLSearchParams()
    if (date) params.set('date', date)
    if (search.trim()) params.set('q', search.trim())
    params.set('after', String(history.next))
    await run(async () => {
      const next = await api<History>('/sales?' + params.toString())
      if (sameActor()) {
        setHistory(prev => prev ? { sales: [...prev.sales, ...next.sales], next: next.next } : next)
      }
    })
  }

  const formDisabled = busy || !canVoid || Boolean(pending && !checked)
  const sale = detail?.sale
  const receipt = detail?.receipt

  return <section class="route-panel sales-page">
    <div class="sales-toolbar">
      <h2>{detail ? text.details : text.title}</h2>
      {id ? <a class="button" href="/khata">{text.back}</a> :
        detail && <Button disabled={busy} onClick={() => { setDetail(undefined); setNotice(undefined) }}>{text.back}</Button>}
    </div>

    {notice && <p role="alert" class="sales-notice">{text[notice]}</p>}

    {pending && canVoid && <div class="sales-toolbar">
      <Button disabled={busy} onClick={() => void recover(false)}>{text.check}</Button>
      {checked && <Button disabled={busy} onClick={() => void recover(true)}>{text.discard}</Button>}
    </div>}

    {sale && receipt ? <>
      <section class="sales-panel">
        <h3>{formatInvoiceNo(receipt.invoicePrefix, sale.invoiceNo)}</h3>
        <p>
          {sale.bizDate} · {sale.customerName ?? text.walkIn} ·{' '}
          <span data-testid="sale-status">{sale.status === 'void' ? text.voided : text.done}</span>
        </p>
        <p class="sales-subtle">{text.cashier}: {sale.actorName}</p>
        {sale.note && <p>{text.note}: {sale.note}</p>}
        {sale.voidReason && <p data-testid="sale-void-reason">{text.voidReason}: {sale.voidReason}</p>}
        <dl class="sales-balance">
          <div><dt>{text.subtotal}</dt><dd><Money paisa={sale.subtotal} /></dd></div>
          {sale.discount > 0 && <div><dt>{text.discount}</dt><dd><Money paisa={sale.discount} /></dd></div>}
          <div><dt><strong>{text.total}</strong></dt><dd><strong><Money paisa={sale.total} /></strong></dd></div>
          <div>
            <dt>{text.paid}{sale.paymentMethod ? ` (${sale.paymentMethod === 'cash' ? text.cash : text.digital})` : ''}</dt>
            <dd><Money paisa={sale.paid} /></dd>
          </div>
          <div><dt>{text.due}</dt><dd data-testid="sale-due"><Money due paisa={sale.due} /></dd></div>
        </dl>
      </section>

      <ul class="sales-history" aria-label={text.items}>
        {sale.lines.map((line, index) => <li class="sales-line" key={line.id ?? index}>
          <div class="sales-row-top">
            <strong>{line.name}</strong>
            <Money paisa={line.total} />
          </div>
          <div class="sales-row-meta">
            <span>{line.quantity / 1000} {line.unitName} × <Money paisa={line.unitPrice} /></span>
            {line.discount > 0 && <span>{text.discount}: <Money paisa={line.discount} /></span>}
          </div>
        </li>)}
      </ul>

      <SalePhotoStrip key={sale.id} saleId={sale.id} initial={detail!.attachments ?? emptyPhotos}
        editable={writable && sale.status === 'done'} />
      <div class="sales-actions-row">
        <a class="button" href={`/print/${sale.id}`}>{text.reprint}</a>
        {canVoid && sale.status === 'done' && sale.paid === 0 &&
          <Button disabled={formDisabled} onClick={() => { setReason(''); setVoiding(true) }}>{text.void}</Button>}
      </div>
    </> : !id && <>
      <div class="sales-filters">
        <div class="sales-date-field">
          <Field label={text.dateFilter} type="date" value={date} onInput={e => setDate(e.currentTarget.value)} />
          {date && <Button disabled={busy} onClick={() => setDate('')}>{text.clearDate}</Button>}
        </div>
        <Field label={text.search} type="search" value={search} onInput={e => setSearch(e.currentTarget.value)} />
      </div>

      {history ? <>
        {!history.sales.length && <Empty>{text.empty}</Empty>}
        <ul class="sales-history">
          {history.sales.map(row => <li key={row.id}>
            <Button class="sales-row" disabled={busy} onClick={() => void run(async () => {
              const found = await api<SaleDetail>('/sales/' + row.id)
              if (sameActor()) setDetail(found)
            })}>
              <span class="sales-row-top">
                <strong>{formatInvoiceNo('INV', row.invoiceNo)}</strong>
                {row.status === 'void' && <span class="sales-void-badge">{text.voided}</span>}
              </span>
              <span class="sales-row-meta">
                <span>{row.bizDate} · {row.customerName ?? text.walkIn}</span>
                <span>
                  <Money paisa={row.total} />
                  {row.due > 0 && <> · {text.due} <Money due paisa={row.due} /></>}
                </span>
              </span>
            </Button>
          </li>)}
        </ul>
        {history.next && <Button disabled={busy} onClick={() => void loadMore()}>{text.more}</Button>}
      </> : notice !== 'loadError' ? <p role="status">{copy.value.loading}</p> :
        <Button onClick={() => { setNotice(undefined); setRefresh(value => value + 1) }}>{copy.value.retry}</Button>}
    </>}

    <Sheet title={text.void} open={voiding} busy={busy} onClose={() => setVoiding(false)}>
      <form class="sales-stack" onSubmit={event => {
        event.preventDefault()
        if (sale && reason.trim()) void submitVoid(sale.id, reason.trim())
      }}>
        <p>{text.voidHelp}</p>
        <Field label={text.reason} value={reason} maxLength={500} required disabled={busy}
          onInput={event => setReason(event.currentTarget.value)} />
        <div class="sheet-actions">
          <Button disabled={busy} onClick={() => setVoiding(false)}>{text.cancel}</Button>
          <Button type="submit" class="primary" disabled={busy || !reason.trim()}>{text.voidConfirm}</Button>
        </div>
      </form>
    </Sheet>
  </section>
}
