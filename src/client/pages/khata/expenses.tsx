import { useEffect, useRef, useState } from 'preact/hooks'
import { safeParse } from 'valibot'
import { newExpense, type ExpensesPage } from '../../../shared/expenses'
import { hasPermission } from '../../../shared/roles'
import { PhotoRetry, SalePhotoPicker } from '../../components/sale-photos'
import type { PhotoDraft } from '../../lib/image'
import { Button, Empty, Field, Money } from '../../components/ui'
import { api, ApiError } from '../../lib/api'
import { copy, language } from '../../lib/i18n'
import { user, type SessionUser } from '../../lib/store'
import { expenseCopy } from '../expenses/copy'
import { hashExpense, readIntent, type ExpenseIntent } from '../expenses/pending'
import { parseDecimal } from '../products/draft'
import { khataCopy } from './copy'

type Notice = 'saved' | 'discarded' | 'invalid' | 'error' | 'unavailable'

// Create only. It shares the Expenses page's retry record, so either screen can resolve a lost response.
export function ExpenseQuickAdd({ actor, categories, online, onSaved }: {
  actor: SessionUser; categories: string[]; online: boolean; onSaved: () => void
}) {
  const text = expenseCopy(language.value)
  const key = `sellora:expense:${actor.tenantId}:${actor.id}`
  const stillSignedIn = () => user.value?.id === actor.id && user.value?.tenantId === actor.tenantId
  const [title, setTitle] = useState('')
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState<'cash' | 'digital'>('cash')
  const [pending, setPending] = useState<ExpenseIntent | null>(null)
  const [notice, setNotice] = useState<Notice>()
  const [busy, setBusy] = useState(false)
  const [photos, setPhotos] = useState<PhotoDraft[]>([])
  const [processing, setProcessing] = useState(false)
  const [photoExpenseId, setPhotoExpenseId] = useState<number>()
  const photoIntent = useRef<string | undefined>(undefined)
  const writing = useRef(false)

  async function clear(intent: ExpenseIntent) {
    await navigator.locks.request(key, () => {
      if (readIntent(key)?.ref === intent.ref) localStorage.removeItem(key)
      setPending(readIntent(key))
    })
  }

  async function exclusive(action: () => Promise<void>) {
    if (writing.current || !stillSignedIn()) return
    writing.current = true
    setBusy(true)
    setNotice(undefined)
    try { await action() }
    finally {
      writing.current = false
      setBusy(false)
    }
  }

  function done(notice: Notice) {
    setNotice(notice)
    if (notice !== 'saved') return
    setTitle('')
    setAmount('')
    setMethod('cash')
    onSaved()
  }

  async function uploadPhoto(id: number) {
    const draft = photos[0]
    if (!draft || !stillSignedIn()) return
    setPhotoExpenseId(id)
    try {
      await api('/expenses/' + id + '/photo', { method: 'POST', body: draft.blob })
      if (!stillSignedIn()) return
      setPhotos([])
      setPhotoExpenseId(undefined)
      onSaved()
    } catch {
      // The saved expense stays visible while the photo can be retried independently.
    }
  }

  const resolve = (intent: ExpenseIntent, close = false) => exclusive(async () => {
    try {
      const result = close
        ? await api<{ state: 'committed' | 'closed'; id?: number }>('/expenses/close', {
          method: 'POST', body: { action: intent.action, clientRef: intent.ref, targetId: intent.target },
        }).then(({ state, id }) => ({ id, saved: state === 'committed', closed: state === 'closed' }))
        : await api<{ id: number | null; closed?: boolean }>(`/expenses/pending?action=${intent.action}&clientRef=${intent.ref}`)
          .then(({ id, closed }) => ({ id, saved: id !== null, closed: Boolean(closed) }))
      if (!stillSignedIn() || (!result.saved && !result.closed)) return
      await clear(intent)
      done(result.saved ? 'saved' : 'discarded')
      if (result.id && intent.ref === photoIntent.current) await uploadPhoto(result.id)
      photoIntent.current = undefined
    } catch {
      setNotice('error')
    }
  })

  useEffect(() => {
    function sync(event?: StorageEvent) {
      if (event && event.key !== key) return
      try {
        const intent = readIntent(key)
        setPending(intent)
        if (!event && intent) void resolve(intent)
      } catch {
        setNotice('unavailable')
      }
    }
    sync()
    addEventListener('storage', sync)
    return () => removeEventListener('storage', sync)
  }, [key])

  const save = () => exclusive(async () => {
    if (pending || !online || processing || photoExpenseId) return
    const clientRef = crypto.randomUUID()
    const parsed = safeParse(newExpense, {
      title, category: title, amount: parseDecimal(amount, 2), paymentMethod: method, note: '', clientRef,
    })
    if (!parsed.success) {
      setNotice('invalid')
      return
    }
    let intent: ExpenseIntent
    try {
      const { clientRef: _, ...details } = parsed.output
      const hash = await hashExpense(clientRef, { action: 'create' }, details)
      const other = await navigator.locks.request(key, () => {
        const existing = readIntent(key)
        if (!existing) localStorage.setItem(key, JSON.stringify({ action: 'create', ref: clientRef, hash }))
        return existing
      })
      intent = other ?? { action: 'create', ref: clientRef, hash }
      setPending(intent)
      if (other) return
      photoIntent.current = intent.ref
    } catch {
      setNotice('unavailable')
      return
    }
    try {
      const { id } = await api<{ id: number }>('/expenses', { method: 'POST', body: parsed.output })
      if (!stillSignedIn()) return
      await clear(intent)
      done('saved')
      await uploadPhoto(id)
      photoIntent.current = undefined
    } catch (error) {
      // A clear 4xx refusal saved nothing. Anything else stays pending until checked.
      if (error instanceof ApiError && error.status < 500 && error.error !== 'EXPENSE_CONFLICT') {
        await clear(intent)
        setNotice('error')
      }
    }
  })

  const success = notice === 'saved' || notice === 'discarded'
  return <form class="khata-card" onSubmit={event => { event.preventDefault(); void save() }}>
    <h3>{text.add}</h3>
    <fieldset disabled={busy || Boolean(pending)}>
      <div class="khata-fields">
        <Field label={khataCopy().expenseTitle} value={title} maxLength={120} required list="khata-expense-categories"
          onInput={event => setTitle(event.currentTarget.value)} />
        <Field label={text.amount} value={amount} inputMode="decimal" required onInput={event => setAmount(event.currentTarget.value)} />
      </div>
      <datalist id="khata-expense-categories">
        {[...new Set([...categories, ...text.suggestions])].map(item => <option key={item} value={item} />)}
      </datalist>
      <div class="khata-payment">
        <div role="group" aria-label={text.method}>
          <Button aria-pressed={method === 'cash'} onClick={() => setMethod('cash')}>{text.cash}</Button>
          <Button aria-pressed={method === 'digital'} onClick={() => setMethod('digital')}>{text.digital}</Button>
        </div>
        {!photoExpenseId && <SalePhotoPicker drafts={photos} onChange={setPhotos} slots={1}
          disabled={!online || busy || Boolean(pending)} onProcessing={setProcessing} />}
      </div>
    </fieldset>
    {photoExpenseId && !busy && <PhotoRetry busy={!online}
      onRetry={() => void exclusive(() => uploadPhoto(photoExpenseId))}
      onDiscard={() => { setPhotos([]); setPhotoExpenseId(undefined) }} />}
    {notice && <p role={success ? 'status' : 'alert'}>{text[notice]}</p>}
    {pending ? <>
      <p role="alert">{text.pending}</p>
      <div class="khata-controls">
        <Button disabled={busy || !online} onClick={() => void resolve(pending)}>{text.check}</Button>
        <Button disabled={busy || !online} onClick={() => void resolve(pending, true)}>{text.discard}</Button>
      </div>
    </> : <Button class="primary" type="submit" disabled={busy || !online || processing || Boolean(photoExpenseId)}>{text.save}</Button>}
  </form>
}

export function ExpenseList({ actor, page }: { actor: SessionUser; page: ExpensesPage }) {
  const text = expenseCopy(language.value)
  const [shown, setShown] = useState(page)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const latest = useRef(page)
  latest.current = page
  useEffect(() => { setShown(page); setFailed(false) }, [page])

  async function more() {
    if (busy || !shown.next) return
    setBusy(true)
    setFailed(false)
    try {
      const next = await api<ExpensesPage>(`/expenses?range=${page.range}&after=${shown.next}`)
      if (latest.current === page) setShown({ ...next, expenses: [...shown.expenses, ...next.expenses] })
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return <>
    {!shown.expenses.length && <Empty>{text.empty}</Empty>}
    <ul class="khata-list">
      {shown.expenses.map(row => <li key={row.id}>
        <div class={row.status === 'void' ? 'khata-row khata-void' : 'khata-row'}>
          <span class="khata-line">{row.title}
            <small>{row.category !== row.title && row.category + ' · '}{text[row.paymentMethod]}</small>
          </span>
          <Money paisa={row.amount} />
          <time dateTime={row.bizDate}>{row.bizDate.split('-').reverse().join('-')}</time>
          {row.hasPhoto && <a class="expense-photo-link" href={'/api/expenses/' + row.id + '/photo'} target="_blank" rel="noopener">
            {khataCopy().expensePhoto}</a>}
          {row.status === 'void' && <span class="khata-void-label">{text.voided}</span>}
        </div>
      </li>)}
    </ul>
    {failed && <p role="alert">{copy.value.retry}</p>}
    {shown.next && <Button disabled={busy} onClick={() => void more()}>{text.more}</Button>}
    {hasPermission(actor.role, 'expense.view') && <a class="button" href="/expenses">{khataCopy().manage}</a>}
  </>
}
