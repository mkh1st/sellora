import { useEffect, useLayoutEffect, useState } from 'preact/hooks'
import { validLogo } from '../../../shared/logo'
import type { Sale, SaleReceiptShop } from '../../../shared/sales'
import { invoiceTemplates, receiptSizes } from '../../../shared/settings'
import { Button, Money } from '../../components/ui'
import { api, ApiError } from '../../lib/api'
import { printCopy } from './copy'
import './print.css'

type ReceiptData = { sale: Sale; receipt: SaleReceiptShop }
type ReceiptSize = SaleReceiptShop['receiptSize']
type InvoiceTemplate = SaleReceiptShop['invoiceTemplate']

function formatInvoiceNo(prefix: string, no: number) {
  return `${prefix || 'INV'}-${String(no).padStart(6, '0')}`
}

function formatQty(q3: number) {
  return (q3 / 1000).toLocaleString('en-US', { maximumFractionDigits: 3 })
}

function formatDateTime(unixSeconds: number) {
  return new Date(unixSeconds * 1000).toLocaleString('en-GB', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export default function Print({ id }: { id?: string; path?: string }) {
  const text = printCopy()
  const saleId = id && /^\d+$/.test(id) && Number.isSafeInteger(Number(id)) && Number(id) > 0 ? Number(id) : 0
  const [data, setData] = useState<ReceiptData | null>(null)
  const [error, setError] = useState<'not-found' | 'failed' | null>(null)
  const [loading, setLoading] = useState(true)
  const [attempt, setAttempt] = useState(0)
  const [sizeOverride, setSizeOverride] = useState<ReceiptSize | null>(null)
  const [templateOverride, setTemplateOverride] = useState<InvoiceTemplate | null>(null)
  const activeSize = data ? (sizeOverride ?? data.receipt.receiptSize) : undefined

  useLayoutEffect(() => {
    if (!activeSize) {
      delete document.documentElement.dataset.receiptSize
      return
    }
    document.documentElement.dataset.receiptSize = activeSize
    return () => { delete document.documentElement.dataset.receiptSize }
  }, [activeSize])

  useEffect(() => {
    if (!saleId) {
      setData(null)
      setError('not-found')
      setLoading(false)
      return
    }
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    void api<ReceiptData>(`/sales/${saleId}`, { signal: controller.signal }).then(res => {
      if (controller.signal.aborted) return
      setData(res)
      setSizeOverride(null)
      setTemplateOverride(null)
      setLoading(false)
    }).catch(cause => {
      if (controller.signal.aborted) return
      setData(null)
      if (cause instanceof ApiError && (cause.status === 404 || cause.status === 400)) {
        setError('not-found')
      } else {
        setError('failed')
      }
      setLoading(false)
    })
    return () => controller.abort()
  }, [saleId, attempt])

  if (loading) {
    return <section class="route-panel print-page">
      <div class="print-controls no-print">
        <a class="button" href="/pos">{text.back}</a>
      </div>
      <p class="empty" role="status">{text.loading}</p>
    </section>
  }

  if (error || !data) {
    return <section class="route-panel print-page">
      <div class="print-controls no-print">
        <a class="button" href="/pos">{text.back}</a>
      </div>
      <div class="print-message">
        <p role="alert">{error === 'not-found' ? text.notFound : text.loadError}</p>
        {error === 'failed' && <Button onClick={() => setAttempt(v => v + 1)}>{text.retry}</Button>}
      </div>
    </section>
  }

  const { sale, receipt } = data
  const size = sizeOverride ?? receipt.receiptSize
  const template = templateOverride ?? receipt.invoiceTemplate
  const detailed = template === 'detailed'
  const compact = template === 'compact'
  const logo = receipt.logo && validLogo(receipt.logo) ? receipt.logo : '/favicon.svg'
  const invoiceNo = formatInvoiceNo(receipt.invoicePrefix, sale.invoiceNo)
  const methodLabel = sale.paymentMethod === 'cash' ? text.cash : sale.paymentMethod === 'digital' ? text.digital : null
  const showCustomerBlock = Boolean(sale.customerName || (detailed && (sale.customerMobile || sale.customerAddress)))
  const previousDue = receipt.previousDue ?? 0
  const currentDue = receipt.currentDue ?? 0
  const showDues = previousDue !== 0 || currentDue !== 0

  const sizeLabel = (value: ReceiptSize) => value === '58mm' ? text.size58 : value === '80mm' ? text.size80 : text.sizeA4
  const templateLabel = (value: InvoiceTemplate) => value === 'classic' ? text.classic : value === 'compact' ? text.compact : text.detailed

  return <section class="route-panel print-page">
    <div class="print-controls no-print">
      <div class="print-controls-group">
        <a class="button" href="/pos">{text.back}</a>
        <label class="field">
          <span>{text.size}</span>
          <select value={size} onChange={e => setSizeOverride(e.currentTarget.value as ReceiptSize)}>
            {receiptSizes.map(option => <option key={option} value={option}>{sizeLabel(option)}</option>)}
          </select>
        </label>
        <label class="field">
          <span>{text.template}</span>
          <select value={template} onChange={e => setTemplateOverride(e.currentTarget.value as InvoiceTemplate)}>
            {invoiceTemplates.map(option => <option key={option} value={option}>{templateLabel(option)}</option>)}
          </select>
        </label>
      </div>
      <Button class="primary" onClick={() => window.print()}>{text.print}</Button>
    </div>

    <article class="receipt-paper print-receipt" data-size={size} data-template={template}>
      {sale.status === 'void' && <div class="print-void" role="status">
        <strong>{text.voidBanner}</strong>
        {sale.voidReason && <span>{text.voidReason}: {sale.voidReason}</span>}
      </div>}

      <header class="print-header">
        <div class="print-brand">
          <img src={logo} alt={text.logoAlt} />
          <strong>{receipt.shopName}</strong>
        </div>
        {receipt.address && <span>{receipt.address}</span>}
        {receipt.mobile && <span>{detailed ? `${text.mobile}: ` : ''}{receipt.mobile}</span>}
      </header>

      <div class="print-meta">
        <div class="print-meta-row">
          <span>{text.invoice}: <strong>{invoiceNo}</strong></span>
          <span>{formatDateTime(sale.createdAt)}</span>
        </div>
        {!compact && <div class="print-meta-row">
          <span>{text.cashier}: {sale.actorName}</span>
        </div>}
      </div>

      {showCustomerBlock && <div class="print-customer">
        {sale.customerName && <span>{text.customer}: <strong>{sale.customerName}</strong></span>}
        {!compact && sale.customerMobile && <span>{text.mobile}: {sale.customerMobile}</span>}
        {detailed && sale.customerAddress && <span>{text.address}: {sale.customerAddress}</span>}
      </div>}

      <table class="print-items">
        <thead>
          <tr>
            <th>{text.item}</th>
            {!compact && <th class="num">{text.qty}</th>}
            {detailed && <th class="num">{text.rate}</th>}
            <th class="num">{text.total}</th>
          </tr>
        </thead>
        <tbody>
          {sale.lines.map((line, index) => <tr key={line.id ?? index}>
            <td>{compact ? `${formatQty(line.quantity)} × ${line.name}` : line.name}</td>
            {!compact && <td class="num">{formatQty(line.quantity)} {line.unitName}</td>}
            {detailed && <td class="num"><Money paisa={line.unitPrice} /></td>}
            <td class="num"><Money paisa={line.total} /></td>
          </tr>)}
        </tbody>
      </table>

      <div class="print-totals">
        {(!compact || sale.discount > 0) && <div class="print-total-row">
          <span>{text.subtotal}</span>
          <Money paisa={sale.subtotal} />
        </div>}
        {(sale.discount > 0 || !compact) && <div class="print-total-row">
          <span>{text.discount}</span>
          <Money paisa={sale.discount} />
        </div>}
        <div class="print-total-row print-total-grand">
          <span>{text.total}</span>
          <Money paisa={sale.total} />
        </div>
        <div class="print-total-row">
          <span>{text.paid}{methodLabel ? ` (${methodLabel})` : ''}</span>
          <Money paisa={sale.paid} />
        </div>
        {sale.due > 0 && <div class="print-total-row">
          <span>{text.due}</span>
          <Money due paisa={sale.due} />
        </div>}
      </div>

      {showDues && <div class="print-dues">
        <div class="print-total-row">
          <span>{text.previousDue}</span>
          <Money due paisa={previousDue} />
        </div>
        <div class="print-total-row">
          <strong>{text.currentDue}</strong>
          <strong><Money due paisa={currentDue} /></strong>
        </div>
      </div>}

      {sale.note && <p class="print-note">{text.note}: {sale.note}</p>}
      {receipt.invoiceFooter && <footer class="print-footer">{receipt.invoiceFooter}</footer>}
    </article>
  </section>
}
