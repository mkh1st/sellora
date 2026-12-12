import { useEffect, useRef, useState } from 'preact/hooks'
import { safeParse } from 'valibot'
import { hasPermission } from '../../../shared/roles'
import type { ExpensesPage } from '../../../shared/expenses'
import type { Party } from '../../../shared/parties'
import { instantSaleName, newSale, recoverSale, saleRanges, type KhataHistory, type PaymentMethod, type Sale, type SaleRange } from '../../../shared/sales'
import { Button, Empty, Field, Money } from '../../components/ui'
import { PhotoRetry, SalePhotoPicker, uploadSalePhoto } from '../../components/sale-photos'
import type { PhotoDraft } from '../../lib/image'
import { api } from '../../lib/api'
import { copy } from '../../lib/i18n'
import { subscription, user, type SessionUser } from '../../lib/store'
import { parseDecimal } from '../products/draft'
import { khataCopy } from './copy'
import { ExpenseList, ExpenseQuickAdd } from './expenses'
import './khata.css'

export default function Khata({ actor }: { actor: SessionUser; path?: string }) {
  const common = copy.value
  const text = khataCopy()
  const key = 'sellora:khata-sale:' + actor.tenantId + ':' + actor.id
  const writable = subscription.value !== 'read-only' && subscription.value !== 'suspended'
  const stillSignedIn = () => user.value?.id === actor.id && user.value?.tenantId === actor.tenantId
  const [name, setName] = useState('')
  const [amount, setAmount] = useState('')
  const [received, setReceived] = useState('')
  const [customerId, setCustomerId] = useState<number | null>(null)
  const [customerSearch, setCustomerSearch] = useState('')
  const [customers, setCustomers] = useState<Party[]>([])
  const [customerError, setCustomerError] = useState(false)
  const [method, setMethod] = useState<PaymentMethod>('cash')
  const [photos, setPhotos] = useState<PhotoDraft[]>([])
  const [processingPhoto, setProcessingPhoto] = useState(false)
  const [photoSaleId, setPhotoSaleId] = useState<number>()
  const [uploadingPhotos, setUploadingPhotos] = useState(false)
  const photoWrite = useRef(false)
  const photoIntent = useRef<string | null>(null)
  const [online, setOnline] = useState(navigator.onLine)
  const [pending, setPending] = useState<string | null>(null)
  const [storageError, setStorageError] = useState(false)
  const [notice, setNotice] = useState<'pending' | 'invalid' | 'saved'>()
  const [busy, setBusy] = useState(false)
  const activeWrite = useRef(false)
  const [tab, setTab] = useState<'sales' | 'expenses'>('sales')
  const [spend, setSpend] = useState<ExpensesPage>()
  const [spendError, setSpendError] = useState(false)
  const [range, setRange] = useState<SaleRange>('today')
  const [refresh, setRefresh] = useState(0)
  const [history, setHistory] = useState<KhataHistory>()
  const [loadError, setLoadError] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const sentinel = useRef<HTMLButtonElement>(null)
  const listSession = useRef<AbortController | null>(null)
  const activePage = useRef<AbortController | null>(null)

  const paisa = parseDecimal(amount, 2)
  const cashReceived = method === 'cash' && received.trim() ? parseDecimal(received, 2) : null
  const paid = cashReceived === null ? paisa : Math.min(cashReceived, paisa)
  const due = paisa - paid
  const change = cashReceived === null ? NaN : cashReceived - paisa
  const needsCustomer = due > 0
  const dueReady = !needsCustomer || Boolean(customerId)

  useEffect(() => {
    if (!needsCustomer) return
    const controller = new AbortController()
    setCustomerError(false)
    const params = new URLSearchParams({ type: 'customer', q: customerSearch.trim() })
    void api<{ parties: Party[] }>('/parties?' + params, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setCustomers(result.parties.filter(party => party.isActive))
    }, () => {
      if (!controller.signal.aborted) setCustomerError(true)
    })
    return () => controller.abort()
  }, [needsCustomer, customerSearch, online])

  async function savePhotos(id: number, drafts: PhotoDraft[]) {
    if (photoWrite.current || !drafts.length || !stillSignedIn()) return
    photoWrite.current = true
    setUploadingPhotos(true)
    setPhotoSaleId(id)
    try {
      const remaining: PhotoDraft[] = []
      for (const draft of drafts) {
        if (!stillSignedIn()) return
        try { await uploadSalePhoto(id, draft) }
        catch { remaining.push(draft) }
      }
      setPhotos(remaining)
      if (!remaining.length) setPhotoSaleId(undefined)
    } finally {
      photoWrite.current = false
      setUploadingPhotos(false)
    }
  }

  function readIntent() {
    const ref = localStorage.getItem(key)
    if (ref !== null && !safeParse(recoverSale, { action: 'create', clientRef: ref }).success) {
      throw new Error('Invalid reference')
    }
    return ref
  }

  async function finish(ref: string, sale?: Sale | null) {
    if (!stillSignedIn()) return
    await navigator.locks.request(key, () => {
      if (!stillSignedIn()) return
      if (readIntent() === ref) localStorage.removeItem(key)
      setPending(readIntent())
    })
    setNotice(sale ? 'saved' : undefined)
    const ownsDraft = photoIntent.current === ref
    if (ownsDraft) photoIntent.current = null
    if (sale) {
      if (ownsDraft) {
        setName('')
        setAmount('')
        setReceived('')
        setMethod('cash')
        setCustomerId(null)
        setCustomerSearch('')
        setCustomers([])
      }
      listSession.current?.abort()
      setHistory(undefined)
      setRefresh(value => value + 1)
      if (ownsDraft) await savePhotos(sale.id, photos)
    }
  }

  async function recover(ref: string, close = false) {
    if (activeWrite.current || !navigator.onLine || !stillSignedIn()) return
    activeWrite.current = true
    setBusy(true)
    try {
      const intent = { action: 'create', clientRef: ref }
      const query = new URLSearchParams(intent)
      const result = await api<{ sale: Sale | null; cancelled?: boolean }>(
        close ? '/sales/recovery' : '/sales/recovery?' + query,
        close ? { method: 'POST', body: intent } : undefined,
      )
      if (result.sale || result.cancelled) await finish(ref, result.sale)
      else setNotice('pending')
    } catch {
      setNotice('pending')
    } finally {
      activeWrite.current = false
      setBusy(false)
    }
  }

  useEffect(() => {
    const connection = () => setOnline(navigator.onLine)
    function sync(event: StorageEvent) {
      if (event.key !== key && event.key !== null) return
      try {
        const ref = readIntent()
        setPending(ref)
        setNotice(ref ? 'pending' : undefined)
        if (!ref) setRefresh(value => value + 1)
      } catch {
        setStorageError(true)
      }
    }
    addEventListener('online', connection)
    addEventListener('offline', connection)
    addEventListener('storage', sync)
    try {
      if (!navigator.locks) throw new Error('Operation locks unavailable')
      const ref = readIntent()
      if (ref) {
        setPending(ref)
        setNotice('pending')
        void recover(ref)
      }
    } catch {
      setStorageError(true)
    }
    return () => {
      removeEventListener('online', connection)
      removeEventListener('offline', connection)
      removeEventListener('storage', sync)
    }
  }, [key])

  useEffect(() => {
    const controller = new AbortController()
    listSession.current = controller
    setLoadingMore(false)
    setLoadError(false)
    void api<KhataHistory>('/sales?range=' + range, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setHistory(result)
    }, () => {
      if (!controller.signal.aborted) setLoadError(true)
    })
    return () => controller.abort()
  }, [range, refresh, online])

  useEffect(() => {
    const controller = new AbortController()
    setSpendError(false)
    void api<ExpensesPage>('/expenses?range=' + range, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setSpend(result)
    }, () => {
      if (!controller.signal.aborted) setSpendError(true)
    })
    return () => controller.abort()
  }, [range, refresh, online])

  function selectRange(next: SaleRange) {
    if (next === range) return
    listSession.current?.abort()
    setHistory(undefined)
    setSpend(undefined)
    setRange(next)
  }

  async function more() {
    const controller = listSession.current
    if (!history?.next || !controller || controller.signal.aborted || activePage.current === controller) return
    activePage.current = controller
    setLoadingMore(true)
    try {
      const next = await api<KhataHistory>('/sales?range=' + range + '&after=' + history.next, { signal: controller.signal })
      if (controller.signal.aborted) return
      if (next.through !== history.through || next.range !== history.range) {
        controller.abort()
        setHistory(undefined)
        setRefresh(value => value + 1)
      } else setHistory({ ...next, sales: [...history.sales, ...next.sales] })
    } catch {
      if (!controller.signal.aborted) setLoadError(true)
    } finally {
      if (activePage.current === controller) activePage.current = null
      if (!controller.signal.aborted) setLoadingMore(false)
    }
  }

  useEffect(() => {
    if (!sentinel.current || loadingMore || loadError) return
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) void more()
    })
    observer.observe(sentinel.current)
    return () => observer.disconnect()
  }, [history, loadingMore, loadError, tab])

  async function save() {
    if (activeWrite.current || !writable || !navigator.onLine || pending || storageError ||
      processingPhoto || photoSaleId || !dueReady || !stillSignedIn()) return
    const clientRef = crypto.randomUUID()
    const parsed = safeParse(newSale, {
      clientRef, lines: [{ variantId: null, name: name.trim() || instantSaleName, quantity: 1000, unitPrice: paisa }],
      customerId: needsCustomer ? customerId : null,
      discount: 0, subtotal: paisa, total: paisa, due, paid, paymentMethod: paid > 0 ? method : null,
    })
    if (!parsed.success) {
      setNotice('invalid')
      return
    }
    activeWrite.current = true
    setBusy(true)
    try {
      const ref = await navigator.locks.request(key, () => {
        if (!stillSignedIn()) return null
        const existing = readIntent()
        if (existing) return existing
        localStorage.setItem(key, clientRef)
        return clientRef
      })
      if (ref !== clientRef) {
        setPending(ref)
        if (ref) setNotice('pending')
        setBusy(false)
        activeWrite.current = false
        return
      }
    } catch {
      setStorageError(true)
      setBusy(false)
      activeWrite.current = false
      return
    }
    setPending(clientRef)
    photoIntent.current = clientRef
    setNotice(undefined)
    try {
      const { sale } = await api<{ sale: Sale }>('/sales', { method: 'POST', body: parsed.output })
      await finish(clientRef, sale)
    } catch {
      setNotice('pending')
    } finally {
      activeWrite.current = false
      setBusy(false)
    }
  }

  const ranges = hasPermission(actor.role, 'reports.view') ? saleRanges : ['today'] as const
  // Both halves must describe the same period before they are subtracted.
  const totals = hasPermission(actor.role, 'reports.view') && history && spend &&
    history.range === spend.range && history.through === spend.through &&
    typeof spend.total === 'number' && typeof spend.cash === 'number'
    ? { sales: history.totals.total, spent: spend.total, net: history.totals.total - spend.total, cash: history.totals.cash - spend.cash }
    : null
  const signed = (paisa: number) => <>{paisa < 0 && '−'}<Money paisa={Math.abs(paisa)} /></>
  return <section class="route-panel khata">
    <h2>{text.title}</h2>
    <div class="khata-controls khata-tabs" role="group" aria-label={text.section}>
      <Button aria-pressed={tab === 'sales'} onClick={() => setTab('sales')}>{text.salesTab}</Button>
      <Button aria-pressed={tab === 'expenses'} onClick={() => setTab('expenses')}>{text.expensesTab}</Button>
    </div>
    {/* Both forms stay mounted so switching tabs never loses a half-typed entry. */}
    <div hidden={tab !== 'expenses'}>
      {writable && <ExpenseQuickAdd actor={actor} categories={spend?.categories ?? []} online={online}
        onSaved={() => { listSession.current?.abort(); setHistory(undefined); setSpend(undefined); setRefresh(value => value + 1) }} />}
    </div>
    <div hidden={tab !== 'sales'}>
    {writable && <form class="khata-card" onSubmit={event => { event.preventDefault(); void save() }}>
      <h3>{text.instant}</h3>
      <fieldset disabled={busy || Boolean(pending) || storageError}>
        <Field label={text.name} value={name} maxLength={120} onInput={event => setName(event.currentTarget.value)} />
        <div class="khata-fields">
          <Field label={text.amount} value={amount} inputMode="decimal" required onInput={event => setAmount(event.currentTarget.value)} />
          {method === 'cash' && <Field label={text.received} value={received} inputMode="decimal" onInput={event => setReceived(event.currentTarget.value)} />}
        </div>
        <div class="khata-payment">
          <div role="group" aria-label={text.payment}>
            <Button aria-pressed={method === 'cash'} onClick={() => setMethod('cash')}>{text.cash}</Button>
            <Button aria-pressed={method === 'digital'} onClick={() => setMethod('digital')}>{text.digital}</Button>
          </div>
          {!photoSaleId && <SalePhotoPicker drafts={photos} onChange={setPhotos} onProcessing={setProcessingPhoto}
            disabled={busy || Boolean(pending) || !online} />}
          {method === 'cash' && Number.isFinite(change) && <output class={change < 0 ? 'khata-short' : undefined}>
            {change < 0 ? text.due : text.change} <Money paisa={Math.abs(change)} />
          </output>}
        </div>
        {needsCustomer && <>
          <Field label={text.customerSearch} type="search" value={customerSearch} onInput={event => {
            setCustomerSearch(event.currentTarget.value)
            setCustomerId(null)
            setCustomers([])
          }} />
          <label class="field"><span>{text.customer}</span>
            <select required value={customerId ?? ''} onChange={event => setCustomerId(Number(event.currentTarget.value) || null)}>
              <option value="">{text.chooseCustomer}</option>
              {customers.map(customer => <option key={customer.id} value={customer.id}>{customer.name}</option>)}
            </select>
          </label>
          {customerError && <p role="alert">{text.customerError}</p>}
        </>}
      </fieldset>
      {photoSaleId && !uploadingPhotos && <PhotoRetry busy={!online || busy}
        onRetry={() => void savePhotos(photoSaleId, photos)}
        onDiscard={() => { setPhotos([]); setPhotoSaleId(undefined) }} />}
      {!online && <p role="status">{common.offline}</p>}
      {notice && <p role={notice === 'saved' ? 'status' : 'alert'}>{text[notice]}</p>}
      {storageError && <p role="alert">{text.storage}</p>}
      {pending ? <div class="khata-controls">
        <Button disabled={busy || !online} onClick={() => void recover(pending)}>{text.check}</Button>
        <Button disabled={busy || !online} onClick={() => void recover(pending, true)}>{text.discard}</Button>
      </div> : <Button class="primary" type="submit"
        disabled={busy || !online || storageError || processingPhoto || Boolean(photoSaleId) || !dueReady}>{text.save}</Button>}
    </form>}
    </div>
    <section class="khata-card" aria-label={text.summary}>
      <div class="khata-controls" role="group" aria-label={text.period}>
        {ranges.map(item => <Button key={item} aria-pressed={range === item} onClick={() => selectRange(item)}>{text[item]}</Button>)}
      </div>
      {totals && <>
        <dl class="khata-totals">
          <div><dt>{text.soldTotal}</dt><dd><Money paisa={totals.sales} /></dd></div>
          <div><dt>{text.spent}</dt><dd><Money paisa={totals.spent} /></dd></div>
          <div><dt>{text.net}</dt><dd class={totals.net < 0 ? 'khata-short' : undefined}>{signed(totals.net)}</dd></div>
        </dl>
        <p class="khata-hint">{text.cashNet}: {signed(totals.cash)}<br />{text.notProfit}</p>
      </>}
    </section>
    {tab === 'expenses' ? <section class="khata-card">
      <h3>{text.allExpenses}</h3>
      {spend && !spendError && <ExpenseList actor={actor} page={spend} />}
      {spendError && <Button onClick={() => setRefresh(value => value + 1)}>{common.retry}</Button>}
      {!spendError && !spend && <p role="status">{common.loading}</p>}
    </section> : <section class="khata-card">
      <h3>{text.sales}</h3>
      {history && <>
        <dl class="khata-totals">
          <div><dt>{text.total}</dt><dd><Money paisa={history.totals.total} /></dd></div>
          <div><dt>{text.paid}</dt><dd><Money paisa={history.totals.paid} /></dd></div>
          <div><dt>{text.due}</dt><dd><Money due paisa={history.totals.due} /></dd></div>
        </dl>
        {!history.sales.length && <Empty>{text.empty}</Empty>}
        <ul class="khata-list">
          {history.sales.map(row => <li key={row.id}>
            <a href={'/sales/' + row.id} class={row.status === 'void' ? 'khata-void' : undefined}>
              <span>#{row.invoiceNo}</span>
              <span class="khata-line">{row.firstLineName === instantSaleName ? text.instant : row.firstLineName ?? '—'}
                {row.lineCount > 1 && <small>{text.moreLines(row.lineCount - 1)}</small>}
              </span>
              <Money paisa={row.total} />
              <time dateTime={row.bizDate}>{row.bizDate.split('-').reverse().join('-')}</time>
              {row.status === 'void' && <span class="khata-void-label">{text.voided}</span>}
            </a>
          </li>)}
        </ul>
        {history.next && !loadError && <Button ref={sentinel} disabled={loadingMore} onClick={() => void more()}>{text.more}</Button>}
      </>}
      {loadError && <Button onClick={() => setRefresh(value => value + 1)}>{common.retry}</Button>}
      {!loadError && !history && <p role="status">{common.loading}</p>}
    </section>}
  </section>
}
