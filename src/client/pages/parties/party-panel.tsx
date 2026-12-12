import type { TargetedSubmitEvent } from 'preact'
import { useRef, useState } from 'preact/hooks'
import * as v from 'valibot'
import { newParty, partyReference, type Party, type PartyResult, type PartyType } from '../../../shared/parties'
import { hasPermission } from '../../../shared/roles'
import { Button, Field, Money, Sheet } from '../../components/ui'
import { api, ApiError } from '../../lib/api'
import { subscription, user } from '../../lib/store'
import { partyLabels } from './labels'
import './parties.css'

export function paisaInput(value: string) {
  const decimal = value.trim().replace(/[০-৯]/g, digit => String('০১২৩৪৫৬৭৮৯'.indexOf(digit)))
  if (!decimal) return 0
  if (!/^\d{1,11}(?:\.\d{1,2})?$/.test(decimal)) return NaN
  const [whole, fraction = ''] = decimal.split('.')
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
}

const intentSchema = v.strictObject({
  ref: partyReference,
  fingerprint: v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/)),
})
type Intent = v.InferOutput<typeof intentSchema>

function readIntent(key: string): Intent | null {
  const raw = localStorage.getItem(key)
  if (!raw) return null
  return v.parse(intentSchema, JSON.parse(raw))
}

async function fingerprint(ref: string, details: v.InferOutput<typeof newParty>) {
  const { type, name, mobile, address, customerCategory, openingDue } = details
  const payload = JSON.stringify([ref, type, name, mobile, address, customerCategory, openingDue])
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

const managePermission = (type: PartyType) => type === 'customer' ? 'customer.manage' : 'supplier.manage'

export function PartyQuickAdd(props: { type: PartyType; onClose: () => void; onCreated: (result: PartyResult) => void }) {
  const role = user.value?.role ?? ''
  if (!hasPermission(role, props.type === 'supplier' ? 'supplier.manage' : 'customer.add') ||
    subscription.value === 'read-only') return null
  return <PartyPanel key={props.type} type={props.type} close={props.onClose} saved={props.onCreated} />
}

export function PartyPanel({ type, party, close, saved, archived, statement }: {
  type: PartyType
  party?: Party
  close: () => void
  saved: (result: PartyResult) => void
  archived?: () => void
  statement?: () => void
}) {
  const text = partyLabels()
  const createLabel = type === 'customer' ? text.addCustomer : text.addSupplier
  const canManage = hasPermission(user.value?.role ?? '', managePermission(type))
  const readOnly = subscription.value === 'read-only'
  const key = `sellora-party-create:${user.value?.tenantId}:${user.value?.id}:${type}`
  const [initial] = useState(() => {
    if (party) return { available: true, intent: null }
    try {
      return { available: Boolean(navigator.locks && crypto.subtle), intent: readIntent(key) }
    } catch {
      return { available: false, intent: null }
    }
  })
  const editable = !readOnly && initial.available && (!party || (canManage && party.isActive))
  const observed = useRef(initial.intent)
  const [pending, setPending] = useState(Boolean(observed.current))
  const [checked, setChecked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<'invalid' | 'saveError' | 'pending' | 'mismatch' | 'recoveryUnavailable' | undefined>(
    initial.available ? undefined : 'recoveryUnavailable',
  )
  const [confirmArchive, setConfirmArchive] = useState(false)

  async function clearReference(ref: string) {
    await navigator.locks.request(key, () => {
      if (readIntent(key)?.ref === ref) localStorage.removeItem(key)
    })
    if (observed.current?.ref === ref) observed.current = null
    setPending(false)
    setChecked(false)
  }

  async function check() {
    setBusy(true)
    setError(undefined)
    try {
      const ref = (observed.current ?? readIntent(key))?.ref
      if (!ref) {
        setPending(false)
        return
      }
      const result = await api<PartyResult | { party: null }>(`/parties/creation?type=${type}&clientRef=${ref}`)
      if (result.party === null) setChecked(true)
      else {
        await clearReference(ref)
        saved(result)
      }
    } catch {
      setError('saveError')
    } finally {
      setBusy(false)
    }
  }

  async function submit(event: TargetedSubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!editable || busy || (pending && !checked)) return
    const data = new FormData(event.currentTarget)
    const profile = {
      name: (data.get('name')?.toString() ?? '').trim(),
      mobile: data.get('mobile')?.toString().trim() || null,
      address: data.get('address')?.toString().trim() || null,
      customerCategory: type === 'customer' ? data.get('customerCategory')?.toString() : null,
    }
    const openingDue = paisaInput(data.get('openingDue')?.toString() ?? '')
    const draft = v.safeParse(newParty, {
      ...profile, type, openingDue, clientRef: observed.current?.ref ?? crypto.randomUUID(),
    })
    if (!draft.success) {
      setError('invalid')
      return
    }
    setBusy(true)
    setError(undefined)
    let ref: string | undefined
    try {
      if (party) {
        const body = Object.fromEntries(Object.entries(profile)
          .filter(([name, value]) => value !== party[name as keyof typeof profile]))
        if (!Object.keys(body).length) return close()
        saved(await api<PartyResult>(`/parties/${party.id}`, { method: 'PATCH', body }))
      } else {
        const candidate = draft.output.clientRef
        const requestFingerprint = await fingerprint(candidate, draft.output)
        ref = await navigator.locks.request(key, () => {
          const existing = readIntent(key)
          if (existing && existing.ref !== observed.current?.ref) {
            observed.current = existing
            setPending(true)
            setChecked(false)
            return
          }
          const pendingIntent = observed.current
          if (pendingIntent && pendingIntent.fingerprint !== requestFingerprint) {
            setError('mismatch')
            return
          }
          const intent = pendingIntent ?? { ref: candidate, fingerprint: requestFingerprint }
          localStorage.setItem(key, JSON.stringify(intent))
          observed.current = intent
          return intent.ref
        })
        if (!ref) return
        const result = await api<PartyResult>('/parties', { method: 'POST', body: { ...draft.output, clientRef: ref } })
        await clearReference(ref)
        saved(result)
      }
    } catch (failure) {
      if (failure instanceof ApiError && [400, 402, 403, 413].includes(failure.status)) {
        // A prior uncertain attempt can still be running, so keep its reference.
        if (ref && !pending) {
          try {
            await clearReference(ref)
          } catch {
            setPending(true)
            setChecked(false)
            setError('recoveryUnavailable')
            return
          }
        }
        setError(failure.status === 400 ? 'invalid' : 'saveError')
      } else if (ref) {
        setPending(true)
        setChecked(false)
        setError('pending')
      } else setError(party ? 'saveError' : 'recoveryUnavailable')
    } finally {
      setBusy(false)
    }
  }

  async function archive() {
    if (!party || !editable || busy) return
    setBusy(true)
    setError(undefined)
    try {
      await api(`/parties/${party.id}`, { method: 'DELETE' })
      archived?.()
    } catch {
      setError('saveError')
    } finally {
      setBusy(false)
    }
  }

  return <Sheet title={confirmArchive ? text.archiveQuestion : party ? text.edit : createLabel} open onClose={close} busy={busy}>
    {confirmArchive ? <>
      <p>{text.archiveHint}</p>
      {error && <p class="party-error" role="alert">{text[error]}</p>}
      <div class="sheet-actions">
        <Button disabled={busy} onClick={() => { setConfirmArchive(false); setError(undefined) }}>{text.cancel}</Button>
        <Button class="primary" disabled={busy || !editable} onClick={() => void archive()}>{text.archive}</Button>
      </div>
    </> : <form class="party-form" onSubmit={submit}>
      {pending && <div class="party-notice">
        <p role="status">{checked ? text.retryDetails : text.pending}</p>
        <Button disabled={busy} onClick={() => void check()}>{text.check}</Button>
      </div>}
      <fieldset disabled={busy || !editable || (pending && !checked)}>
        <Field label={text.name} name="name" required maxLength={120} defaultValue={party?.name} />
        <Field label={text.mobile} name="mobile" type="tel" maxLength={16} defaultValue={party?.mobile ?? ''} />
        <Field label={text.address} name="address" maxLength={240} defaultValue={party?.address ?? ''} />
        {type === 'customer' && <label class="field"><span>{text.category}</span>
          <select name="customerCategory" defaultValue={party?.customerCategory ?? 'b2c'}>
            <option value="b2c">{text.b2c}</option><option value="b2b">{text.b2b}</option>
          </select>
        </label>}
        {!party && canManage && <Field label={text.opening} name="openingDue" inputmode="decimal" maxLength={14} />}
      </fieldset>
      {party && <p class="party-detail-due">{text.due} <Money due paisa={party.due} /></p>}
      {error && <p class="party-error" role="alert">{text[error]}</p>}
      <div class="sheet-actions">
        <Button disabled={busy} onClick={close}>{editable ? text.cancel : text.close}</Button>
        {statement && <Button disabled={busy} onClick={statement}>{text.statement}</Button>}
        {party && editable && <Button disabled={busy} onClick={() => setConfirmArchive(true)}>{text.archive}</Button>}
        {editable && <Button class="primary" disabled={busy || (pending && !checked)} type="submit">{party ? text.save : createLabel}</Button>}
      </div>
    </form>}
  </Sheet>
}
