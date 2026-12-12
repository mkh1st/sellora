import { khataCopy } from '../khata/copy'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { TargetedSubmitEvent } from 'preact'
import { safeParse } from 'valibot'
import { correctExpense, newExpense, voidExpense, type Expense, type ExpenseAction, type ExpensesPage } from '../../../shared/expenses'
import { hasPermission } from '../../../shared/roles'
import { Button, Empty, Field, Money, Sheet } from '../../components/ui'
import { api, ApiError } from '../../lib/api'
import { copy, language } from '../../lib/i18n'
import { subscription, user, type SessionUser } from '../../lib/store'
import { expenseCopy } from './copy'
import { hashExpense, readIntent, type ExpenseIntent, type ExpenseTarget } from './pending'
import './expenses.css'

type Notice = 'pending' | 'recover' | 'saved' | 'corrected' | 'removed' | 'discarded' | 'mismatch' | 'error' | 'invalid' | 'locked' | 'unavailable'
type Form = ExpenseTarget & { row?: Expense }

function localPaisa(value: string) {
  const digits = value.trim().replace(/[০-৯]/g, digit => String('০১২৩৪৫৬৭৮৯'.indexOf(digit)))
  if (!/^\d{1,11}(?:\.\d{1,2})?$/.test(digits)) return NaN
  const [whole, fraction = ''] = digits.split('.')
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
}

function formatTotal(total: string | number) {
  const digits = String(total).padStart(3, '0')
  const whole = BigInt(digits.slice(0, -2)).toLocaleString('en-BD')
  return <span class="money">৳{whole}.{digits.slice(-2)}</span>
}

export default function Expenses({ path: _path }: { path?: string }) {
  const actor = user.value
  return actor && <ExpenseTracker key={actor.tenantId + ':' + actor.id} actor={actor} />
}

function ExpenseTracker({ actor }: { actor: SessionUser }) {
  const text = expenseCopy(language.value)
  const canView = hasPermission(actor.role, 'expense.view')
  const canAdd = hasPermission(actor.role, 'expense.add')
  const canWrite = subscription.value !== 'read-only' && subscription.value !== 'suspended'
  const sameActor = () => user.value?.id === actor.id && user.value?.tenantId === actor.tenantId
  const storageKey = `sellora:expense:${actor.tenantId}:${actor.id}`
  const [periodMode, setPeriodMode] = useState<'day' | 'month'>('day')
  const [period, setPeriod] = useState('')
  const [page, setPage] = useState<ExpensesPage>()
  const [loadedQuery, setLoadedQuery] = useState<string>()
  const [refresh, setRefresh] = useState(0)
  const [failed, setFailed] = useState(false)
  const [moreBusy, setMoreBusy] = useState(false)
  const [form, setForm] = useState<Form>()
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  const [notice, setNotice] = useState<Notice>()
  const [pending, setPending] = useState<ExpenseIntent | null>(() => {
    try { return readIntent(storageKey) } catch { return null }
  })
  const [checked, setChecked] = useState(false)
  const [ownCategories, setOwnCategories] = useState<string[]>([])
  const query = period ? '/expenses?date=' + period : '/expenses'
  const shown = loadedQuery === query ? page : undefined

  useEffect(() => {
    if (!canView) return
    const controller = new AbortController()
    setFailed(false)
    void api<ExpensesPage>(query, { signal: controller.signal }).then(next => {
      if (!controller.signal.aborted) {
        setPage(next)
        setLoadedQuery(query)
      }
    }, () => {
      if (!controller.signal.aborted) setFailed(true)
    })
    return () => controller.abort()
  }, [query, refresh, canView])

  useEffect(() => {
    function followPending(event: StorageEvent) {
      if (event.key !== storageKey) return
      try {
        setPending(readIntent(storageKey))
        setChecked(false)
      } catch {
        setNotice('unavailable')
      }
    }
    window.addEventListener('storage', followPending)
    return () => window.removeEventListener('storage', followPending)
  }, [storageKey])

  async function more() {
    if (!shown?.next || moreBusy) return
    setMoreBusy(true)
    try {
      const next = await api<ExpensesPage>(query + (period ? '&' : '?') + 'after=' + shown.next)
      setPage(previous => previous === shown ? { ...next, expenses: [...shown.expenses, ...next.expenses] } : previous)
    } catch {
      setFailed(true)
    } finally {
      setMoreBusy(false)
    }
  }

  function close() {
    if (inFlight.current) return
    setForm(undefined)
    setNotice(undefined)
  }

  async function clearIntent(intent: ExpenseIntent) {
    await navigator.locks.request(storageKey, () => {
      if (readIntent(storageKey)?.ref === intent.ref) localStorage.removeItem(storageKey)
      setPending(readIntent(storageKey))
    })
    setChecked(false)
  }

  function finish(action: ExpenseAction) {
    if (!sameActor()) return
    setForm(undefined)
    setNotice(action === 'create' ? 'saved' : action === 'correct' ? 'corrected' : 'removed')
    setLoadedQuery(undefined)
    setRefresh(value => value + 1)
  }

  async function discardPending() {
    if (!pending || !checked || !canWrite || inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setNotice(undefined)
    try {
      const { state } = await api<{ state: 'committed' | 'closed' }>('/expenses/close', {
        method: 'POST', body: { action: pending.action, clientRef: pending.ref, targetId: pending.target },
      })
      if (!sameActor()) return
      await clearIntent(pending)
      if (state === 'committed') finish(pending.action)
      else {
        setForm(undefined)
        setNotice('discarded')
      }
    } catch {
      setChecked(false)
      setNotice('error')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  async function check() {
    if (!pending || inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setNotice(undefined)
    try {
      const { id, closed } = await api<{ id: number | null; closed?: boolean }>(`/expenses/pending?action=${pending.action}&clientRef=${pending.ref}`)
      if (!sameActor()) return
      if (closed) {
        await clearIntent(pending)
        setForm(undefined)
        setNotice('discarded')
      } else if (id === null) {
        const latest = readIntent(storageKey)
        setPending(latest)
        setChecked(latest?.ref === pending.ref)
        setNotice(latest?.ref === pending.ref ? 'recover' : undefined)
      } else {
        await clearIntent(pending)
        finish(pending.action)
      }
    } catch {
      setNotice('error')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  async function submit(event: TargetedSubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!form || inFlight.current || !canWrite || (pending && (!checked || pending.action !== form.action || pending.target !== form.target))) return
    const values = new FormData(event.currentTarget)
    const read = (key: string) => String(values.get(key) ?? '')
    const candidate = pending?.ref ?? crypto.randomUUID()
    const fields = {
      title: read('title'), amount: localPaisa(read('amount')), category: read('category'),
      paymentMethod: read('paymentMethod'), note: read('note'), clientRef: candidate,
    }
    const result = form.action === 'create' ? safeParse(newExpense, { ...fields, bizDate: read('date') || undefined })
      : form.action === 'correct' ? safeParse(correctExpense, { ...fields, reason: read('reason') })
        : safeParse(voidExpense, { reason: read('reason'), clientRef: candidate })
    if (!result.success) { setNotice('invalid'); return }
    inFlight.current = true
    setBusy(true)
    setNotice(undefined)
    let intent: ExpenseIntent | undefined
    let previous = false
    try {
      const { clientRef: _, ...details } = result.output
      const hash = await hashExpense(candidate, form, details)
      await navigator.locks.request(storageKey, () => {
        if (!sameActor()) return
        const existing = readIntent(storageKey)
        if (existing && (existing.ref !== pending?.ref || !checked)) {
          setPending(existing)
          setChecked(false)
          setNotice('pending')
          return
        }
        if (existing && existing.hash !== hash) { setNotice('mismatch'); return }
        if (!existing && pending) {
          setPending(null)
          setChecked(false)
          return
        }
        const next = { action: form.action, target: form.target, ref: candidate, hash }
        localStorage.setItem(storageKey, JSON.stringify(next))
        previous = Boolean(existing)
        intent = next
        setPending(next)
      })
      if (!intent || !sameActor()) return
      if (form.action === 'create') await api('/expenses', { method: 'POST', body: result.output })
      else if (form.action === 'correct') await api('/expenses/' + form.target, { method: 'PATCH', body: result.output })
      else await api('/expenses/' + form.target + '/void', { method: 'POST', body: result.output })
      await clearIntent(intent)
      if ('category' in result.output) {
        const category = result.output.category
        setOwnCategories(current => [category, ...current.filter(item => item !== category)].slice(0, 8))
      }
      finish(form.action)
    } catch (error) {
      if (!intent) setNotice('unavailable')
      else if (!previous && error instanceof ApiError && error.status < 500 && error.error !== 'EXPENSE_CONFLICT') {
        try {
          await clearIntent(intent)
          setNotice(error.error === 'EXPENSE_CHANGED' ? 'locked' : 'error')
        } catch {
          setNotice('unavailable')
        }
      } else {
        setChecked(false)
        setNotice('pending')
      }
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  function open(next: Form) {
    setNotice(undefined)
    setForm(next)
  }

  function changeMode(mode: 'day' | 'month') {
    const today = page?.today ?? ''
    const active = period || today
    setPeriodMode(mode)
    setPeriod(mode === 'month' ? active.slice(0, 7) : active.length === 7 ? (today.startsWith(active) ? today : active + '-01') : active)
  }

  const pendingMessage = pending && <div class="expense-pending">
    <p role="status">{checked ? text.recover : text.pending}</p>
    {!checked && <Button disabled={busy} onClick={() => void check()}>{text.check}</Button>}
    {checked && canWrite && <div class="expense-actions">
      {!form && <Button disabled={busy} onClick={() => open({ action: pending.action, target: pending.target })}>{text.resume}</Button>}
      <Button disabled={busy} onClick={() => void discardPending()}>{text.discard}</Button>
    </div>}
  </div>
  const noticeIsSuccess = notice && ['saved', 'corrected', 'removed', 'discarded'].includes(notice)
  const status = notice && notice !== 'pending' && notice !== 'recover' &&
    <p class={noticeIsSuccess ? 'expense-notice' : 'expense-error'} role={noticeIsSuccess ? 'status' : 'alert'}>{text[notice]}</p>
  const categories = [...new Set([...(page?.categories ?? ownCategories), ...text.suggestions])]
  const canSubmit = canWrite && (!pending || (checked && pending.action === form?.action && pending.target === form?.target))

  return <section class="route-panel expense-page">
    <div class="expense-header">
      <h2>{text.heading}</h2>
      {canAdd && <Button class="primary" disabled={!canWrite || !!pending} onClick={() => open({ action: 'create' })}>{text.add}</Button>}
    </div>
    {!form && <>{pendingMessage}{status}</>}
    {canView && <>
      <div class="expense-filters">
        <div class="expense-periods">
          <Button disabled={!page} aria-pressed={periodMode === 'day'} onClick={() => changeMode('day')}>{text.day}</Button>
          <Button disabled={!page} aria-pressed={periodMode === 'month'} onClick={() => changeMode('month')}>{text.month}</Button>
        </div>
        <Field label={periodMode === 'day' ? text.date : text.month} type={periodMode === 'day' ? 'date' : 'month'}
          value={period || (periodMode === 'month' ? page?.today.slice(0, 7) : page?.today) || ''}
          onInput={event => { if (event.currentTarget.value) setPeriod(event.currentTarget.value) }} />
      </div>
      {failed && <div class="expense-pending"><p role="alert">{text.load}</p>
        <Button onClick={() => setRefresh(value => value + 1)}>{copy.value.retry}</Button></div>}
      {!shown && !failed && <p role="status">{copy.value.loading}</p>}
      {shown && <>
        <dl class="expense-total"><dt>{text.period}</dt><dd>{formatTotal(shown.total)}</dd></dl>
        {shown.expenses.length ? <ul class="expense-list">
          {shown.expenses.map(row => <li class="list-row expense-row" key={row.id}>
            <div class="expense-details">
              <strong>{row.title}</strong>
              <span>{row.category} · {text[row.paymentMethod]} · <time dateTime={row.bizDate}>{row.bizDate}</time></span>
              {row.note && <small>{row.note}</small>}
              {row.voidReason && <small>{text.reason} · {row.voidReason}</small>}
            </div>
            <div class="expense-actions">
              <Money paisa={row.amount} />
              {row.hasPhoto && <a href={'/api/expenses/' + row.id + '/photo'} target="_blank" rel="noopener">
                {khataCopy().expensePhoto}</a>}
              {row.status === 'void' ? <span class="expense-voided">{text.voided}</span> : canWrite && <>
                {row.bizDate === shown.today && <Button disabled={!!pending} onClick={() => open({ action: 'correct', target: row.id, row })}>{text.correct}</Button>}
                <Button disabled={!!pending} onClick={() => open({ action: 'void', target: row.id, row })}>{text.void}</Button>
              </>}
            </div>
          </li>)}
        </ul> : <Empty>{text.empty}</Empty>}
        {shown.next && <Button disabled={moreBusy} onClick={() => void more()}>{text.more}</Button>}
      </>}
    </>}
    {form && <Sheet title={form.action === 'create' ? text.add : form.action === 'correct' ? text.correct : text.void} open onClose={close} busy={busy}>
      {pendingMessage}
      <form class="expense-form" onSubmit={event => void submit(event)}>
        <fieldset disabled={busy || !canSubmit}>
          {form.action === 'void' ? <p>{text.voidHelp}</p> : <>
            <Field label={text.title} name="title" defaultValue={form.row?.title} maxLength={120} required />
            <Field label={text.category} name="category" defaultValue={form.row?.category} list="recent-expense-categories" maxLength={120} required />
            <datalist id="recent-expense-categories">{categories.map(category => <option key={category} value={category} />)}</datalist>
            <div class="expense-form-row">
              <Field label={text.amount} name="amount" inputMode="decimal" maxLength={14} required
                defaultValue={form.row && (form.row.amount / 100).toFixed(2)} />
              <label class="field"><span>{text.method}</span>
                <select name="paymentMethod" defaultValue={form.row?.paymentMethod ?? 'cash'}>
                  <option value="cash">{text.cash}</option><option value="digital">{text.digital}</option>
                </select>
              </label>
            </div>
            {form.action === 'create' && <>
              <Field label={text.date} name="date" type="date" />
              <small>{text.dateDefault}</small>
            </>}
            <Field label={text.note} name="note" defaultValue={form.row?.note ?? ''} maxLength={500} />
          </>}
          {form.action !== 'create' && <Field label={text.reason} name="reason" maxLength={240} required />}
        </fieldset>
        {status}
        <div class="sheet-actions">
          <Button disabled={busy} onClick={close}>{text.cancel}</Button>
          <Button type="submit" class="primary" disabled={busy || !canSubmit}>
            {form.action === 'create' ? text.save : form.action === 'correct' ? text.saveCorrection : text.confirmVoid}
          </Button>
        </div>
      </form>
    </Sheet>}
  </section>
}
