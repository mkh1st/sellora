import type { TargetedSubmitEvent } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import * as v from 'valibot'
import { paymentInput, reversalInput, type DueKind, type DueOperationResult, type DueTransaction, type Statement } from '../../../shared/dues'
import { partyReference, type Party } from '../../../shared/parties'
import { hasPermission } from '../../../shared/roles'
import { Button, Field, Money, Sheet } from '../../components/ui'
import { api, ApiError } from '../../lib/api'
import { copy, language } from '../../lib/i18n'
import { subscription, user } from '../../lib/store'
import { partyLabels } from './labels'
import { paisaInput } from './party-panel'
import './statement.css'

const en = {
  due: 'Closing balance', collect: 'Collect payment', pay: 'Pay supplier', payment: 'Payment',
  reversal: 'Payment reversal', reverse: 'Reverse payment', reversed: 'Reversed', reason: 'Reason',
  reverseHint: 'This records a correction and restores the due. It does not transfer or refund money.',
  opening: 'Opening due', invoice: 'Invoice', invoiceVoid: 'Voided invoice', balance: 'Balance',
  amount: 'Amount (৳)', method: 'Payment method', cash: 'Cash', digital: 'Digital', note: 'Note',
  load: 'Could not load statement.', empty: 'No transactions yet.', more: 'Load older entries',
  print: 'Print statement', share: 'Share statement', copied: 'Statement copied.',
  shareError: 'Could not share the statement.', full: 'Load older entries to print or share the full statement.',
  mismatch: 'The statement and saved balance differ. Review this contact before posting a payment.',
  invalid: 'Check the amount, method, or reason and try again.',
  changed: 'The balance or payment changed. Review the statement and try again.',
  saved: 'Payment recorded.', reversedDone: 'Payment reversed.',
  pending: 'A payment action is pending. Check its result first.',
  resume: 'No result was found. Enter the same details to retry.',
  closePending: 'Cancel pending action', cancelled: 'The pending action was cancelled.',
  stale: 'Enter the details from the original attempt.',
  unavailable: 'Save recovery is unavailable. Enable browser storage and use a browser that supports Web Locks.',
}
const bn: typeof en = {
  due: 'শেষ বাকি', collect: 'বাকি আদায় করুন', pay: 'সরবরাহকারীকে পরিশোধ করুন', payment: 'পরিশোধ',
  reversal: 'পরিশোধ প্রত্যাহার', reverse: 'পরিশোধ প্রত্যাহার করুন', reversed: 'প্রত্যাহার করা হয়েছে', reason: 'কারণ',
  reverseHint: 'এটি হিসাব সংশোধন করে বাকি ফিরিয়ে দেবে। কোনো টাকা পাঠানো বা ফেরত দেওয়া হবে না।',
  opening: 'প্রারম্ভিক বাকি', invoice: 'চালান', invoiceVoid: 'বাতিল চালান', balance: 'বাকি',
  amount: 'পরিমাণ (৳)', method: 'পরিশোধের মাধ্যম', cash: 'নগদ', digital: 'ডিজিটাল', note: 'নোট',
  load: 'বিবরণী লোড করা যায়নি।', empty: 'এখনো কোনো লেনদেন নেই।', more: 'আগের লেনদেন দেখুন',
  print: 'বিবরণী প্রিন্ট করুন', share: 'বিবরণী শেয়ার করুন', copied: 'বিবরণী কপি হয়েছে।',
  shareError: 'বিবরণী শেয়ার করা যায়নি।', full: 'পুরো বিবরণী প্রিন্ট বা শেয়ার করতে আগের লেনদেনগুলো লোড করুন।',
  mismatch: 'বিবরণী ও সংরক্ষিত বাকি মেলে না। পরিশোধের আগে এই হিসাব যাচাই করুন।',
  invalid: 'পরিমাণ, মাধ্যম বা কারণ যাচাই করে আবার চেষ্টা করুন।',
  changed: 'বাকি বা পরিশোধের তথ্য বদলেছে। বিবরণী দেখে আবার চেষ্টা করুন।',
  saved: 'পরিশোধ নথিভুক্ত হয়েছে।', reversedDone: 'পরিশোধ প্রত্যাহার করা হয়েছে।',
  pending: 'একটি পরিশোধের ফলাফল বাকি আছে। আগে ফলাফল দেখুন।',
  resume: 'কোনো ফলাফল পাওয়া যায়নি। আবার চেষ্টা করতে একই বিবরণ দিন।',
  closePending: 'অসম্পূর্ণ কাজ বাতিল করুন', cancelled: 'অসম্পূর্ণ কাজ বাতিল হয়েছে।',
  stale: 'আগের চেষ্টার বিবরণ দিন।',
  unavailable: 'সংরক্ষণ পুনরুদ্ধার করা যাচ্ছে না। ব্রাউজার স্টোরেজ চালু করুন এবং Web Locks সমর্থিত ব্রাউজার ব্যবহার করুন।',
}

const intentSchema = v.strictObject({
  ref: partyReference,
  fingerprint: v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/)),
  target: v.nullable(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
})
type Intent = v.InferOutput<typeof intentSchema>
type Action = { target: number | null }
type Message = 'load' | 'invalid' | 'changed' | 'saved' | 'reversedDone' | 'stale' | 'unavailable' | 'copied' | 'shareError' | 'cancelled'

function readIntent(key: string): Intent | null {
  const saved = localStorage.getItem(key)
  return saved ? v.parse(intentSchema, JSON.parse(saved)) : null
}
const kindOf = (action: Action): DueKind => action.target === null ? 'payment' : 'reversal'

export function StatementPanel({ initial, close }: { initial: Party; close: () => void }) {
  const text = language.value === 'bn' ? bn : en
  const labels = partyLabels()
  const endpoint = `/parties/${initial.id}`
  const key = `sellora-payment:${user.value?.tenantId}:${user.value?.id}:${initial.id}`
  const [starting] = useState(() => {
    try {
      return { available: Boolean(navigator.locks && crypto.subtle), intent: readIntent(key) }
    } catch {
      return { available: false, intent: null }
    }
  })
  const pending = useRef(starting.intent)
  const [action, setAction] = useState<Action | null>(starting.intent)
  const [checked, setChecked] = useState(false)
  const [statement, setStatement] = useState<Statement>()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<Message>()
  const [refresh, setRefresh] = useState(0)
  const party = statement?.party ?? initial
  const role = user.value?.role ?? ''
  const kind = action && kindOf(action)
  const canCollect = hasPermission(role, party.type === 'supplier' ? 'supplier.pay' : 'due.collect')
  const canReverse = hasPermission(role, party.type === 'supplier' ? 'supplier.pay' : 'customer.manage')
  const readOnly = subscription.value === 'read-only'
  const consistent = !!statement && statement.closingBalance === party.due
  const canWrite = starting.available && consistent && !readOnly
  const canRetry = kind === 'reversal' ? canReverse : canCollect
  const selectedPayment = action?.target == null ? undefined
    : statement?.entries.find(entry => entry.kind === 'payment' && entry.id === action.target)
  const actionTitle = kind === 'reversal' ? text.reverse : party.type === 'supplier' ? text.pay : text.collect

  useEffect(() => {
    const controller = new AbortController()
    void api<Statement>(`${endpoint}/statement`, { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setStatement(value) })
      .catch(() => { if (!controller.signal.aborted) setMessage('load') })
    return () => controller.abort()
  }, [endpoint, refresh])

  async function loadMore() {
    if (!statement?.next || busy) return
    setBusy(true)
    setMessage(undefined)
    try {
      const older = await api<Statement>(`${endpoint}/statement?before=${statement.next}`)
      if (older.eventCount !== statement.eventCount ||
        older.closingBalance !== statement.closingBalance || older.party.due !== statement.party.due) {
        setStatement(undefined)
        setRefresh(value => value + 1)
        setMessage('changed')
      } else setStatement({ ...older, entries: [...statement.entries, ...older.entries] })
    } catch {
      setMessage('load')
    } finally {
      setBusy(false)
    }
  }

  async function clear(ref: string) {
    await navigator.locks.request(key, () => {
      if (readIntent(key)?.ref === ref) localStorage.removeItem(key)
    })
    pending.current = null
    setChecked(false)
  }

  async function completed(transaction: DueTransaction | null, ref: string) {
    await clear(ref)
    setAction(null)
    setStatement(undefined)
    setMessage(transaction ? transaction.kind === 'payment' ? 'saved' : 'reversedDone' : 'cancelled')
    setRefresh(value => value + 1)
  }

  async function check(cancel = false) {
    const intent = pending.current
    if (!intent) return
    setBusy(true)
    setMessage(undefined)
    try {
      const outcome = cancel
        ? await api<DueOperationResult>(`${endpoint}/payment-operation/cancel`, {
          method: 'POST', body: { kind: kindOf(intent), clientRef: intent.ref },
        })
        : await api<DueOperationResult>(`${endpoint}/payment-operation?kind=${kindOf(intent)}&clientRef=${intent.ref}`)
      if (outcome.transaction || outcome.cancelled) await completed(outcome.transaction, intent.ref)
      else setChecked(true)
    } catch {
      setChecked(false)
      setMessage('load')
    } finally {
      setBusy(false)
    }
  }

  async function submit(event: TargetedSubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!action || !canWrite || !canRetry || busy || (pending.current && !checked)) return
    const target = action.target
    const fields = new FormData(event.currentTarget)
    const ref = pending.current?.ref ?? crypto.randomUUID()
    const parsed = target === null
      ? v.safeParse(paymentInput, {
        clientRef: ref, amount: paisaInput(String(fields.get('amount'))),
        method: fields.get('method'), note: String(fields.get('note')).trim() || undefined,
      })
      : v.safeParse(reversalInput, { clientRef: ref, reason: fields.get('reason') })
    if (!parsed.success || ('amount' in parsed.output && parsed.output.amount > party.due)) {
      setMessage('invalid')
      return
    }
    const hadPending = !!pending.current
    setBusy(true)
    setMessage(undefined)
    let sent = false
    try {
      const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([target, parsed.output])))
      const fingerprint = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
      const intent = await navigator.locks.request(key, () => {
        const existing = readIntent(key)
        if (existing && existing.ref !== pending.current?.ref) {
          pending.current = existing
          setAction(existing)
          setChecked(false)
          return
        }
        if (pending.current && pending.current.fingerprint !== fingerprint) {
          setMessage('stale')
          return
        }
        const chosen = pending.current ?? { ref, fingerprint, target }
        localStorage.setItem(key, JSON.stringify(chosen))
        pending.current = chosen
        return chosen
      })
      if (!intent) return
      sent = true
      const url = target === null ? `${endpoint}/payments` : `${endpoint}/payments/${target}/reverse`
      const { transaction } = await api<{ transaction: DueTransaction }>(url, { method: 'POST', body: parsed.output })
      await completed(transaction, ref)
    } catch (error) {
      if (sent && !hadPending && error instanceof ApiError && error.status >= 400 && error.status < 500) {
        try {
          await clear(ref)
          setStatement(undefined)
          setRefresh(value => value + 1)
          setMessage('changed')
        } catch {
          setChecked(false)
          setMessage('unavailable')
        }
      } else if (sent) setChecked(false)
      else setMessage('unavailable')
    } finally {
      setBusy(false)
    }
  }

  async function share() {
    if (!statement || statement.next || busy) return
    const amount = (paisa: number) => `৳${(paisa / 100).toFixed(2)}`
    const body = [
      party.name, `${text.due} ${amount(statement.closingBalance)}`, '',
      ...statement.entries.map(entry => [entry.date, text[entry.kind], entry.invoiceNo && `#${entry.invoiceNo}`,
        amount(entry.change), `${text.balance} ${amount(entry.balance)}`, entry.note].filter(Boolean).join(' · ')),
    ].join('\n')
    setBusy(true)
    try {
      if (navigator.share) await navigator.share({ title: labels.statement, text: body })
      else {
        await navigator.clipboard.writeText(body)
        setMessage('copied')
      }
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) setMessage('shareError')
    } finally {
      setBusy(false)
    }
  }

  return <Sheet title={action ? actionTitle : labels.statement} open onClose={close} busy={busy}>
    {message && <p class="party-notice" role={['saved', 'reversedDone', 'copied', 'cancelled'].includes(message) ? 'status' : 'alert'}>{text[message]}</p>}
    {!starting.available && !message && <p role="status">{text.unavailable}</p>}
    {!statement && !message && <p role="status">{copy.value.loading}</p>}
    {message === 'load' && !statement && <Button onClick={() => {
      setMessage(undefined); setRefresh(value => value + 1)
    }}>{copy.value.retry}</Button>}
    {statement && !consistent && <p role="alert">{text.mismatch}</p>}
    {action ? <form class="party-form due-form" onSubmit={submit} key={action.target ?? 'payment'}>
      <p>{party.name}</p>
      <p class="party-detail-due">{labels.due} <Money due paisa={party.due} /></p>
      {pending.current && <div class="party-notice">
        <p role="status">{checked ? text.resume : text.pending}</p>
        <Button disabled={busy} onClick={() => void check()}>{labels.check}</Button>
        {checked && <Button disabled={busy || readOnly || !canRetry}
          onClick={() => void check(true)}>{text.closePending}</Button>}
      </div>}
      {kind === 'reversal' && <p>{text.reverseHint} {selectedPayment && <Money paisa={-selectedPayment.change} />}</p>}
      <fieldset disabled={busy || !canWrite || !canRetry || (!!pending.current && !checked)}>
        {kind === 'payment' ? <>
          <Field name="amount" label={text.amount} inputmode="decimal" maxLength={14} required />
          <label class="field"><span>{text.method}</span><select name="method" defaultValue="cash">
            <option value="cash">{text.cash}</option><option value="digital">{text.digital}</option>
          </select></label>
          <Field name="note" label={text.note} maxLength={240} />
        </> : <Field name="reason" label={text.reason} maxLength={240} required />}
      </fieldset>
      <div class="sheet-actions">
        <Button disabled={busy} onClick={() => pending.current ? close() : setAction(null)}>{labels.cancel}</Button>
        <Button class="primary" type="submit" disabled={busy || !canWrite || !canRetry || (!!pending.current && !checked)}>{actionTitle}</Button>
      </div>
    </form> : <>
      {statement && <div class="statement-print">
        <h3>{party.name}</h3>
        <p class="party-detail-due">{text.due} <strong><Money due paisa={statement.closingBalance} /></strong></p>
        {!statement.entries.length && <p>{text.empty}</p>}
        <ol class="due-list">
          {statement.entries.map(entry => <li key={`${entry.kind}:${entry.id}`}>
            <div><strong>{text[entry.kind]} {entry.invoiceNo && `#${entry.invoiceNo}`}</strong>
              <small>{entry.date}{entry.method && ` · ${text[entry.method]}`}</small>
              {entry.note && <small>{entry.note}</small>}
              {entry.reversed && <small>{text.reversed}</small>}
            </div>
            <div class="due-numbers"><Money paisa={entry.change} />
              <small>{text.balance} <Money paisa={entry.balance} /></small>
              {entry.kind === 'payment' && !entry.reversed && canWrite && canReverse && <Button
                class="due-hide-print" onClick={() => { setMessage(undefined); setAction({ target: entry.id }) }}>{text.reverse}</Button>}
            </div>
          </li>)}
        </ol>
      </div>}
      {statement?.next && <div class="party-notice">
        <Button disabled={busy} onClick={() => void loadMore()}>{text.more}</Button>
        <p>{text.full}</p>
      </div>}
      <div class="sheet-actions due-actions">
        <Button disabled={busy} onClick={close}>{labels.close}</Button>
        <Button disabled={!statement || !!statement.next || busy} onClick={() => window.print()}>{text.print}</Button>
        <Button disabled={!statement || !!statement.next || busy} onClick={() => void share()}>{text.share}</Button>
        {canWrite && canCollect && party.due > 0 && <Button class="primary"
          onClick={() => { setMessage(undefined); setAction({ target: null }) }}>{actionTitle}</Button>}
      </div>
    </>}
  </Sheet>
}
