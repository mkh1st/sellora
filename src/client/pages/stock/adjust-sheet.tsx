import type { TargetedSubmitEvent } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { safeParse } from 'valibot'
import { hasPermission } from '../../../shared/roles'
import { adjustStock, adjustmentTypes, type AdjustmentType, type StockHistoryResponse, type StockMovement } from '../../../shared/stock'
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

export function StockAdjustSheet({ target, onClose, onSaved }: {
  target: StockTarget
  onClose: () => void
  onSaved: () => void
}) {
  const text = stockCopy()
  const showCost = hasPermission(user.value?.role ?? '', 'cost.view')
  const [type, setType] = useState<AdjustmentType>('damage')
  const [quantity, setQuantity] = useState('')
  const [value, setValue] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const clientRef = useRef(crypto.randomUUID())

  function resetRef() {
    clientRef.current = crypto.randomUUID()
  }

  async function submit(event: TargetedSubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const qty = parseScaled(quantity, 3)
    const parsedValue = type === 'manual_add' && showCost && value.trim() !== ''
      ? parseScaled(value, 2)
      : undefined
    if (type === 'manual_add' && showCost && value.trim() !== '' && parsedValue === null) {
      setError(text.invalid)
      return
    }
    const payload = {
      clientRef: clientRef.current,
      variantId: target.variantId,
      type,
      quantity: qty ?? 0,
      ...(type === 'manual_add' && parsedValue !== undefined ? { value: parsedValue } : {}),
      reason,
    }
    const parsed = safeParse(adjustStock, payload)
    if (!parsed.success) {
      setError(text.invalid)
      return
    }
    setBusy(true)
    setError('')
    try {
      await api('/stock/adjust', { method: 'POST', body: parsed.output })
      onSaved()
      onClose()
    } catch (cause) {
      if (cause instanceof ApiError) {
        if (cause.error === 'INSUFFICIENT_STOCK') setError(text.insufficient)
        else if (cause.error === 'STOCK_CHANGED') setError(text.changed)
        else if (cause.status === 400) setError(text.invalid)
        else setError(text.saveError)
        if (cause.status >= 400 && cause.status < 500) resetRef()
      } else {
        setError(text.saveError)
      }
    } finally {
      setBusy(false)
    }
  }

  return <Sheet title={text.adjustTitle} open onClose={onClose} busy={busy}>
    <form class="stock-form" onSubmit={event => void submit(event)}>
      <div class="stock-meta">
        <strong>{target.label}</strong>
        <span>{text.currentStock}: {target.stock / 1000}</span>
      </div>
      <label class="field">
        <span>{text.type}</span>
        <select value={type} disabled={busy} onChange={event => {
          setType(event.currentTarget.value as AdjustmentType)
          resetRef()
        }}>
          {adjustmentTypes.map(item => <option key={item} value={item}>{text.types[item]}</option>)}
        </select>
      </label>
      <Field label={text.quantity} type="text" inputMode="decimal" required disabled={busy}
        value={quantity} onInput={event => { setQuantity(event.currentTarget.value); resetRef() }} />
      {type === 'manual_add' && showCost && <>
        <Field label={text.value} type="text" inputMode="decimal" disabled={busy}
          value={value} onInput={event => { setValue(event.currentTarget.value); resetRef() }} />
        <small>{text.valueHint}</small>
      </>}
      <Field label={text.reason} type="text" maxLength={500} required disabled={busy}
        placeholder={text.reasonPlaceholder}
        value={reason} onInput={event => { setReason(event.currentTarget.value); resetRef() }} />
      {error && <p role="alert">{error}</p>}
      <div class="sheet-actions">
        <Button onClick={onClose} disabled={busy}>{text.close}</Button>
        <Button class="primary" type="submit" disabled={busy}>{busy ? text.saving : text.save}</Button>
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
