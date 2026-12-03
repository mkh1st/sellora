import type { TargetedSubmitEvent } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { safeParse } from 'valibot'
import { hasPermission } from '../../../shared/roles'
import { adjustStock, adjustmentTypes, recoverStockAdjust, type AdjustmentType, type StockHistoryResponse, type StockMovement } from '../../../shared/stock'
import { Button, Empty, Field, Money, Sheet } from '../../components/ui'
import { api, ApiError } from '../../lib/api'
import { copy } from '../../lib/i18n'
import { user } from '../../lib/store'
import { stockCopy } from './copy'
import './stock.css'

export type StockTarget = {
  variantId: number
  label: string
  stock: number
}

type Intent = { clientRef: string; variantId: number; hash: string }
type Recovery = { movement: StockMovement | null; cancelled?: boolean }

function adjustKey(tenantId: number | null, userId: number, variantId: number) {
  return `sellora:stock-adjust:${tenantId}:${userId}:${variantId}`
}

function readIntent(key: string): Intent | null {
  const stored = localStorage.getItem(key)
  if (stored === null) return null
  const { hash, ...record } = JSON.parse(stored)
  const parsed = safeParse(recoverStockAdjust, record)
  if (!parsed.success || typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) {
    throw new Error('Invalid stock adjustment retry record')
  }
  return { ...parsed.output, hash }
}

function parseScaled(raw: string, decimals: number): number | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const match = /^(\d+)(?:\.(\d+))?$/.exec(trimmed)
  if (!match || (match[2] && match[2].length > decimals)) return null
  const whole = Number(match[1])
  const frac = Number((match[2] ?? '').padEnd(decimals, '0'))
  const scale = 10 ** decimals
  const total = whole * scale + frac
  return Number.isSafeInteger(total) ? total : null
}

async function hashPayload(key: string, payload: unknown) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([key, payload])))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function StockAdjustSheet({ target, onClose, onSaved }: {
  target: StockTarget
  onClose: () => void
  onSaved: () => void
}) {
  const text = stockCopy()
  const actor = user.value!
  const key = adjustKey(actor.tenantId, actor.id, target.variantId)
  const sameActor = () => user.value?.id === actor.id && user.value?.tenantId === actor.tenantId
  const showCost = hasPermission(actor.role, 'cost.view')
  const [type, setType] = useState<AdjustmentType>('damage')
  const [quantity, setQuantity] = useState('')
  const [value, setValue] = useState('')
  const [reason, setReason] = useState('')
  const [pending, setPending] = useState<Intent | null>(null)
  const [checked, setChecked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const inFlight = useRef(false)

  useEffect(() => {
    function sync() {
      try {
        setPending(readIntent(key))
        setChecked(false)
      } catch {
        setError(text.storageError)
      }
    }
    function onStorage(event: StorageEvent) {
      if (event.key === key) sync()
    }
    sync()
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [key])

  async function clearIntent(intent: Intent) {
    if (!sameActor()) return
    await navigator.locks.request(key, () => {
      if (!sameActor()) return
      if (readIntent(key)?.clientRef === intent.clientRef) localStorage.removeItem(key)
      setPending(readIntent(key))
    })
    setChecked(false)
  }

  async function recover(discard: boolean) {
    if (!pending || (discard && !checked) || inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError('')
    try {
      const query = new URLSearchParams({ clientRef: pending.clientRef, variantId: String(pending.variantId) })
      const outcome = await api<Recovery>(
        discard ? '/stock/adjust/recovery' : '/stock/adjust/recovery?' + query,
        discard ? { method: 'POST', body: { clientRef: pending.clientRef, variantId: pending.variantId } } : undefined,
      )
      if (!sameActor()) return
      if (outcome.movement) {
        await clearIntent(pending)
        onSaved()
        onClose()
      } else if (outcome.cancelled) {
        await clearIntent(pending)
        setError(text.discarded)
      } else {
        setChecked(true)
        setError(text.retryNotice)
      }
    } catch {
      if (sameActor()) setError(text.saveError)
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  async function submit(event: TargetedSubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    event.stopPropagation()
    if (busy || inFlight.current) return
    const qty = parseScaled(quantity, 3)
    const parsedValue = type === 'manual_add' && showCost && value.trim() !== ''
      ? parseScaled(value, 2)
      : undefined
    if (type === 'manual_add' && showCost && value.trim() !== '' && parsedValue === null) {
      setError(text.invalid)
      return
    }
    const details = {
      variantId: target.variantId,
      type,
      quantity: qty ?? 0,
      ...(type === 'manual_add' && parsedValue !== undefined ? { value: parsedValue } : {}),
      reason: reason.trim(),
    }
    const parsed = safeParse(adjustStock, { ...details, clientRef: '00000000-0000-4000-8000-000000000000' })
    if (!parsed.success) {
      setError(text.invalid)
      return
    }

    inFlight.current = true
    setBusy(true)
    setError('')
    let intent: Intent | null = null
    try {
      const hash = await hashPayload(key, details)
      intent = await navigator.locks.request(key, () => {
        if (!sameActor()) return null
        const existing = readIntent(key)
        setPending(existing)
        if (existing) return checked && existing.hash === hash ? existing : null
        const next: Intent = { clientRef: crypto.randomUUID(), variantId: target.variantId, hash }
        localStorage.setItem(key, JSON.stringify(next))
        setPending(next)
        return next
      })
    } catch {
      inFlight.current = false
      setBusy(false)
      setError(text.storageError)
      return
    }
    if (!sameActor()) {
      inFlight.current = false
      setBusy(false)
      return
    }
    if (!intent) {
      inFlight.current = false
      setBusy(false)
      setError(checked ? text.mismatch : text.pendingNotice)
      return
    }

    try {
      await api<Recovery>('/stock/adjust', { method: 'POST', body: { ...details, clientRef: intent.clientRef } })
      if (!sameActor()) return
      await clearIntent(intent)
      onSaved()
      onClose()
    } catch (cause) {
      if (!sameActor()) return
      if (cause instanceof ApiError && cause.status >= 400 && cause.status < 500) {
        const closed = await api<Recovery>('/stock/adjust/recovery', {
          method: 'POST',
          body: { clientRef: intent.clientRef, variantId: intent.variantId },
        }).catch(() => null)
        if (!sameActor()) return
        if (closed?.movement) {
          await clearIntent(intent)
          onSaved()
          onClose()
          return
        }
        if (closed?.cancelled) {
          await clearIntent(intent)
          if (cause.error === 'INSUFFICIENT_STOCK') setError(text.insufficient)
          else if (cause.error === 'STOCK_CHANGED') setError(text.changed)
          else if (cause.status === 400) setError(text.invalid)
          else setError(text.saveError)
          return
        }
      }
      setChecked(false)
      setError(text.pendingNotice)
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return <Sheet title={text.adjustTitle} open onClose={onClose} busy={busy}>
    <form class="stock-form" onSubmit={event => void submit(event)}>
      <div class="stock-meta">
        <strong>{target.label}</strong>
        <span>{text.currentStock}: {target.stock / 1000}</span>
      </div>
      {pending && <div class="stock-form">
        <p role="alert">{checked ? text.retryNotice : text.pendingNotice}</p>
        <div class="sheet-actions">
          <Button disabled={busy} onClick={() => void recover(false)}>{text.checkPending}</Button>
          {checked && <Button disabled={busy} onClick={() => void recover(true)}>{text.cancelPending}</Button>}
        </div>
      </div>}
      <label class="field">
        <span>{text.type}</span>
        <select value={type} disabled={busy || Boolean(pending && !checked)}
          onChange={event => setType(event.currentTarget.value as AdjustmentType)}>
          {adjustmentTypes.map(item => <option key={item} value={item}>{text.types[item]}</option>)}
        </select>
      </label>
      <Field label={text.quantity} type="text" inputMode="decimal" required disabled={busy || Boolean(pending && !checked)}
        value={quantity} onInput={event => setQuantity(event.currentTarget.value)} />
      {type === 'manual_add' && showCost && <>
        <Field label={text.value} type="text" inputMode="decimal" disabled={busy || Boolean(pending && !checked)}
          value={value} onInput={event => setValue(event.currentTarget.value)} />
        <small>{text.valueHint}</small>
      </>}
      <Field label={text.reason} type="text" maxLength={500} required disabled={busy || Boolean(pending && !checked)}
        placeholder={text.reasonPlaceholder}
        value={reason} onInput={event => setReason(event.currentTarget.value)} />
      {error && <p role="alert">{error}</p>}
      <div class="sheet-actions">
        <Button onClick={onClose} disabled={busy}>{text.close}</Button>
        <Button class="primary" type="submit" disabled={busy || Boolean(pending && !checked)}>{busy ? text.saving : text.save}</Button>
      </div>
    </form>
  </Sheet>
}

export function StockHistorySheet({ target, onClose }: {
  target: StockTarget
  onClose: () => void
}) {
  const text = stockCopy()
  const showCost = hasPermission(user.value?.role ?? '', 'cost.view')
  const [data, setData] = useState<StockHistoryResponse>()
  const [error, setError] = useState(false)
  const [moreBusy, setMoreBusy] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setError(false)
    void api<StockHistoryResponse>(`/stock/${target.variantId}/history`, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setData(result) })
      .catch(() => { if (!controller.signal.aborted) setError(true) })
    return () => controller.abort()
  }, [target.variantId, attempt])

  async function loadMore() {
    if (!data?.next || moreBusy) return
    setMoreBusy(true)
    try {
      const nextPage = await api<StockHistoryResponse>(`/stock/${target.variantId}/history?after=${data.next}`)
      setData(prev => prev ? {
        ...nextPage,
        movements: [...prev.movements, ...nextPage.movements],
      } : nextPage)
    } catch {
      setError(true)
    } finally {
      setMoreBusy(false)
    }
  }

  return <Sheet title={text.historyTitle} open onClose={onClose}>
    <div class="stock-meta">
      <strong>{target.label}</strong>
      {data && <span>{text.currentStock}: {data.variant.stock / 1000} {data.variant.unitName}</span>}
    </div>
    {error && <div>
      <p role="alert">{text.loadError}</p>
      <Button onClick={() => setAttempt(v => v + 1)}>{copy.value.retry}</Button>
    </div>}
    {!data && !error && <p role="status">{copy.value.loading}</p>}
    {data && (data.movements.length ? <ul class="stock-history-list">
      {data.movements.map((move: StockMovement) => <li key={move.id} class="stock-history-item">
        <div class="stock-history-row">
          <strong>{text.types[move.type]}</strong>
          <span class="stock-qty" data-sign={move.qty > 0 ? 'plus' : 'minus'}>
            {move.qty > 0 ? `+${move.qty / 1000}` : move.qty / 1000} {data.variant.unitName}
          </span>
        </div>
        <div class="stock-history-row">
          <small>{move.bizDate} · {move.actorName}</small>
          {showCost && (move.valueDelta === null || move.valueDelta === undefined
            ? <small>{text.unknownValue}</small>
            : <small><Money paisa={move.valueDelta} /></small>)}
        </div>
        {move.note && <small>{move.note}</small>}
      </li>)}
    </ul> : <Empty>{text.emptyHistory}</Empty>)}
    <div class="sheet-actions">
      {data?.next != null && <Button disabled={moreBusy} onClick={() => void loadMore()}>{text.loadMore}</Button>}
      <Button onClick={onClose}>{text.close}</Button>
    </div>
  </Sheet>
}
