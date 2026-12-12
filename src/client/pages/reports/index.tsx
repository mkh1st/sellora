import { useEffect, useRef, useState } from 'preact/hooks'
import { safeParse } from 'valibot'
import type { CatalogItem } from '../../../shared/catalog'
import {
  formatDecimalQ3, summaryQuerySchema, topProductsQuerySchema,
  type DueReportResponse, type DueReportType, type ReportGroup, type ReportSummaryResponse,
  type StockValueResponse, type TopProductSort, type TopProductsResponse,
} from '../../../shared/reports'
import { Button, Empty, Field, Money } from '../../components/ui'
import { api } from '../../lib/api'
import { copy } from '../../lib/i18n'
import { user } from '../../lib/store'
import { SummaryBarChart } from './chart'
import { reportsCopy } from './copy'
import './reports.css'

type Tab = 'summary' | 'due' | 'stock-value' | 'top-products'

function shiftIsoDate(iso: string, days: number) {
  const date = new Date(Date.parse(iso + 'T00:00:00Z') + days * 86_400_000)
  return date.toISOString().slice(0, 10)
}

export default function Reports({ path: _path }: { path?: string }) {
  const actor = user.value
  return actor ? <ReportsView key={`${actor.tenantId}:${actor.id}:${actor.role}`} /> : null
}

function ReportsView() {
  const text = reportsCopy()
  const shared = copy.value

  const [tab, setTab] = useState<Tab>('summary')
  const [anchorDay, setAnchorDay] = useState('')

  // Summary state
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [group, setGroup] = useState<ReportGroup>('day')
  const [summary, setSummary] = useState<ReportSummaryResponse>()
  const [summaryErr, setSummaryErr] = useState('')
  const [summaryAttempt, setSummaryAttempt] = useState(0)

  // Dues state
  const [dueType, setDueType] = useState<DueReportType>('all')
  const [dueData, setDueData] = useState<DueReportResponse>()
  const [dueErr, setDueErr] = useState(false)
  const [dueAttempt, setDueAttempt] = useState(0)
  const [dueLoadingMore, setDueLoadingMore] = useState(false)
  const dueMoreAbort = useRef<AbortController | null>(null)

  // Stock value state
  const [categories, setCategories] = useState<CatalogItem[]>([])
  const [categoryId, setCategoryId] = useState('')
  const [stockData, setStockData] = useState<StockValueResponse>()
  const [stockErr, setStockErr] = useState(false)
  const [stockAttempt, setStockAttempt] = useState(0)
  const [stockLoadingMore, setStockLoadingMore] = useState(false)
  const stockMoreAbort = useRef<AbortController | null>(null)

  // Top products state
  const [topFrom, setTopFrom] = useState('')
  const [topTo, setTopTo] = useState('')
  const [topSort, setTopSort] = useState<TopProductSort>('revenue')
  const [topData, setTopData] = useState<TopProductsResponse>()
  const [topErr, setTopErr] = useState('')
  const [topAttempt, setTopAttempt] = useState(0)

  // Load summary
  useEffect(() => {
    if (tab !== 'summary') return
    const uninitialized = !from && !to
    if (!uninitialized) {
      const check = safeParse(summaryQuerySchema, { from, to, group })
      if (!check.success) {
        setSummaryErr(text.invalidRange)
        return
      }
    }
    const controller = new AbortController()
    setSummaryErr('')
    const qs = new URLSearchParams(uninitialized ? { group } : { from, to, group })
    void api<ReportSummaryResponse>(`/reports/summary?${qs}`, { signal: controller.signal })
      .then(res => {
        if (controller.signal.aborted) return
        setSummary(res)
        setAnchorDay(res.bizDate)
        if (uninitialized) {
          setFrom(res.from)
          setTo(res.to)
          if (!topFrom && !topTo) {
            setTopFrom(res.bizDate.slice(0, 7) + '-01')
            setTopTo(res.bizDate)
          }
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setSummaryErr(text.loadError)
      })
    return () => controller.abort()
  }, [tab, from, to, group, summaryAttempt])

  // Load due report
  useEffect(() => {
    if (tab !== 'due') return
    const controller = new AbortController()
    setDueErr(false)
    setDueLoadingMore(false)
    void api<DueReportResponse>(`/reports/due?type=${dueType}&page=1`, { signal: controller.signal })
      .then(res => { if (!controller.signal.aborted) setDueData(res) })
      .catch(() => { if (!controller.signal.aborted) setDueErr(true) })
    return () => {
      controller.abort()
      dueMoreAbort.current?.abort()
      dueMoreAbort.current = null
    }
  }, [tab, dueType, dueAttempt])

  async function loadMoreDues() {
    if (!dueData?.nextPage || dueLoadingMore) return
    dueMoreAbort.current?.abort()
    const controller = new AbortController()
    dueMoreAbort.current = controller
    setDueLoadingMore(true)
    try {
      const more = await api<DueReportResponse>(`/reports/due?type=${dueType}&page=${dueData.nextPage}`, { signal: controller.signal })
      if (controller.signal.aborted) return
      setDueData(prev => prev ? { ...more, items: [...prev.items, ...more.items] } : more)
    } catch {
      if (!controller.signal.aborted) setDueErr(true)
    } finally {
      if (dueMoreAbort.current === controller) dueMoreAbort.current = null
      if (!controller.signal.aborted) setDueLoadingMore(false)
    }
  }

  // Load categories & stock value
  useEffect(() => {
    if (tab !== 'stock-value') return
    const controller = new AbortController()
    void api<{ items: CatalogItem[] }>('/catalog?type=category', { signal: controller.signal })
      .then(res => { if (!controller.signal.aborted) setCategories(res.items) })
      .catch(() => {})
    return () => controller.abort()
  }, [tab])

  useEffect(() => {
    if (tab !== 'stock-value') return
    const controller = new AbortController()
    setStockErr(false)
    setStockLoadingMore(false)
    const qs = new URLSearchParams({ page: '1', ...(categoryId ? { category: categoryId } : {}) })
    void api<StockValueResponse>(`/reports/stock-value?${qs}`, { signal: controller.signal })
      .then(res => { if (!controller.signal.aborted) setStockData(res) })
      .catch(() => { if (!controller.signal.aborted) setStockErr(true) })
    return () => {
      controller.abort()
      stockMoreAbort.current?.abort()
      stockMoreAbort.current = null
    }
  }, [tab, categoryId, stockAttempt])

  async function loadMoreStock() {
    if (!stockData?.nextPage || stockLoadingMore) return
    stockMoreAbort.current?.abort()
    const controller = new AbortController()
    stockMoreAbort.current = controller
    setStockLoadingMore(true)
    try {
      const qs = new URLSearchParams({ page: String(stockData.nextPage), ...(categoryId ? { category: categoryId } : {}) })
      const more = await api<StockValueResponse>(`/reports/stock-value?${qs}`, { signal: controller.signal })
      if (controller.signal.aborted) return
      setStockData(prev => prev ? { ...more, items: [...prev.items, ...more.items] } : more)
    } catch {
      if (!controller.signal.aborted) setStockErr(true)
    } finally {
      if (stockMoreAbort.current === controller) stockMoreAbort.current = null
      if (!controller.signal.aborted) setStockLoadingMore(false)
    }
  }

  // Load top products
  useEffect(() => {
    if (tab !== 'top-products') return
    const uninitialized = !topFrom && !topTo
    if (!uninitialized) {
      const check = safeParse(topProductsQuerySchema, { from: topFrom, to: topTo, sort: topSort, limit: 20 })
      if (!check.success) {
        setTopErr(text.invalidRange)
        return
      }
    }
    const controller = new AbortController()
    setTopErr('')
    const qs = new URLSearchParams(uninitialized
      ? { sort: topSort, limit: '20' }
      : { from: topFrom, to: topTo, sort: topSort, limit: '20' })
    void api<TopProductsResponse>(`/reports/top-products?${qs}`, { signal: controller.signal })
      .then(res => {
        if (controller.signal.aborted) return
        setTopData(res)
        if (uninitialized) {
          setTopFrom(res.from)
          setTopTo(res.to)
          if (!anchorDay) setAnchorDay(res.to)
        }
      })
      .catch(() => { if (!controller.signal.aborted) setTopErr(text.loadError) })
    return () => controller.abort()
  }, [tab, topFrom, topTo, topSort, topAttempt])

  const canExportCsv = tab === 'summary'
    ? Boolean(from && to && safeParse(summaryQuerySchema, { from, to, group }).success)
    : tab === 'top-products'
      ? Boolean(topFrom && topTo && safeParse(topProductsQuerySchema, { from: topFrom, to: topTo, sort: topSort, limit: 20 }).success)
      : true

  const csvHref = (() => {
    if (tab === 'summary') return `/api/reports/csv?${new URLSearchParams({ kind: 'summary', from, to, group })}`
    if (tab === 'due') return `/api/reports/csv?${new URLSearchParams({ kind: 'due', type: dueType })}`
    if (tab === 'stock-value') return `/api/reports/csv?${new URLSearchParams({ kind: 'stock-value', ...(categoryId ? { category: categoryId } : {}) })}`
    return `/api/reports/csv?${new URLSearchParams({ kind: 'top-products', from: topFrom, to: topTo, sort: topSort, limit: '50' })}`
  })()

  return <section class="route-panel">
    <div class="rep-head">
      <h2>{text.title}</h2>
      {canExportCsv
        ? <a class="button" href={csvHref} download>{text.exportCsv}</a>
        : <Button disabled>{text.exportCsv}</Button>}
    </div>

    <div class="rep-tabs" role="tablist" aria-label={text.title}>
      <Button role="tab" aria-selected={tab === 'summary'} class={tab === 'summary' ? 'primary' : ''} onClick={() => setTab('summary')}>{text.tabSummary}</Button>
      <Button role="tab" aria-selected={tab === 'due'} class={tab === 'due' ? 'primary' : ''} onClick={() => setTab('due')}>{text.tabDue}</Button>
      <Button role="tab" aria-selected={tab === 'stock-value'} class={tab === 'stock-value' ? 'primary' : ''} onClick={() => setTab('stock-value')}>{text.tabStock}</Button>
      <Button role="tab" aria-selected={tab === 'top-products'} class={tab === 'top-products' ? 'primary' : ''} onClick={() => setTab('top-products')}>{text.tabTop}</Button>
    </div>

    {tab === 'summary' && <>
      <div class="rep-presets">
        <Button disabled={!anchorDay} onClick={() => { setFrom(anchorDay); setTo(anchorDay); setGroup('day') }}>{text.today}</Button>
        <Button disabled={!anchorDay} onClick={() => { setFrom(shiftIsoDate(anchorDay, -6)); setTo(anchorDay); setGroup('day') }}>{text.days7}</Button>
        <Button disabled={!anchorDay} onClick={() => { setFrom(anchorDay.slice(0, 7) + '-01'); setTo(anchorDay); setGroup('day') }}>{text.thisMonth}</Button>
        <Button disabled={!anchorDay} onClick={() => { setFrom(anchorDay.slice(0, 4) + '-01-01'); setTo(anchorDay); setGroup('month') }}>{text.thisYear}</Button>
      </div>

      <div class="rep-controls">
        <Field label={text.from} type="date" value={from} onInput={e => setFrom(e.currentTarget.value)} />
        <Field label={text.to} type="date" value={to} onInput={e => setTo(e.currentTarget.value)} />
        <label class="field">
          <span>{text.group}</span>
          <select value={group} onChange={e => setGroup(e.currentTarget.value as ReportGroup)}>
            <option value="day">{text.day}</option>
            <option value="month">{text.month}</option>
            <option value="year">{text.year}</option>
          </select>
        </label>
      </div>

      {summaryErr ? <div class="rep-error" role="alert">
        <p>{summaryErr}</p>
        <Button onClick={() => setSummaryAttempt(n => n + 1)}>{shared.retry}</Button>
      </div> : summary ? <>
        <h3 class="rep-subhead">{text.bookedHeading}</h3>
        <div class="rep-kpis">
          <article class="rep-card" data-testid="rep-sales">
            <span class="rep-label">{text.sales}</span>
            <strong class="rep-val"><Money paisa={summary.totals.salesTotal} /></strong>
            <small class="rep-sub">{summary.totals.salesCount} · {text.discount} <Money paisa={summary.totals.salesDiscount} /></small>
          </article>
          <article class="rep-card" data-testid="rep-purchases">
            <span class="rep-label">{text.purchases}</span>
            <strong class="rep-val"><Money paisa={summary.totals.purchasesTotal} /></strong>
            <small class="rep-sub">{summary.totals.purchasesCount} · {text.due} <Money due paisa={summary.totals.purchasesDue} /></small>
          </article>
          <article class="rep-card" data-testid="rep-expenses">
            <span class="rep-label">{text.expenses}</span>
            <strong class="rep-val"><Money paisa={summary.totals.expensesTotal} /></strong>
            <small class="rep-sub">{summary.totals.expensesCount}</small>
          </article>
          <article class="rep-card" data-testid="rep-gross-profit">
            <span class="rep-label">{text.grossProfit}</span>
            <strong class="rep-val"><Money paisa={summary.totals.grossProfit ?? 0} /></strong>
            <small class="rep-sub">{text.cogs} <Money paisa={summary.totals.knownCogs ?? 0} /></small>
            {summary.totals.costIncomplete && <span class="rep-badge">{text.incompleteCost}</span>}
          </article>
          <article class="rep-card" data-testid="rep-loss">
            <span class="rep-label">{text.stockLoss}</span>
            <strong class="rep-val"><Money paisa={summary.totals.lossTotal ?? 0} /></strong>
            {summary.totals.lossIncomplete && <span class="rep-badge">{text.incompleteLoss}</span>}
          </article>
          <article class="rep-card" data-testid="rep-net-profit">
            <span class="rep-label">{text.netProfit}</span>
            <strong class="rep-val"><Money paisa={summary.totals.netProfit ?? 0} /></strong>
            {summary.totals.profitIncomplete && <span class="rep-badge">{text.incompleteProfit}</span>}
          </article>
        </div>

        <h3 class="rep-subhead">{text.cashflowHeading}</h3>
        <div class="rep-kpis">
          <article class="rep-card">
            <span class="rep-label">{text.netCash}</span>
            <strong class="rep-val"><Money paisa={summary.totals.netCash} /></strong>
            <small class="rep-sub">{text.cashIn} <Money paisa={summary.totals.cashIn} /> · {text.cashOut} <Money paisa={summary.totals.cashOut} /></small>
          </article>
          <article class="rep-card">
            <span class="rep-label">{text.netDigital}</span>
            <strong class="rep-val"><Money paisa={summary.totals.netDigital} /></strong>
            <small class="rep-sub">{text.digitalIn} <Money paisa={summary.totals.digitalIn} /> · {text.digitalOut} <Money paisa={summary.totals.digitalOut} /></small>
          </article>
          <article class="rep-card">
            <span class="rep-label">{text.dueCollected}</span>
            <strong class="rep-val"><Money paisa={summary.totals.dueCollected} /></strong>
          </article>
          <article class="rep-card">
            <span class="rep-label">{text.supplierPaid}</span>
            <strong class="rep-val"><Money paisa={summary.totals.supplierPaid} /></strong>
          </article>
        </div>

        <h3 class="rep-subhead">{text.chartHeading}</h3>
        <SummaryBarChart rows={summary.rows} title={text.chartHeading} salesLabel={text.sales} expensesLabel={text.expenses} />

        <h3 class="rep-subhead">{text.breakdownHeading}</h3>
        {summary.rows.length ? <div class="rep-table-wrap">
          <table class="rep-table">
            <thead>
              <tr>
                <th>{text.period}</th>
                <th class="rep-num">{text.sales}</th>
                <th class="rep-num">{text.purchases}</th>
                <th class="rep-num">{text.expenses}</th>
                <th class="rep-num">{text.grossProfit}</th>
                <th class="rep-num">{text.netProfit}</th>
                <th class="rep-num">{text.dueCollected}</th>
              </tr>
            </thead>
            <tbody>
              {summary.rows.map(row => <tr key={row.bucket}>
                <td>{row.bucket}</td>
                <td class="rep-num"><Money paisa={row.salesTotal} /></td>
                <td class="rep-num"><Money paisa={row.purchasesTotal} /></td>
                <td class="rep-num"><Money paisa={row.expensesTotal} /></td>
                <td class="rep-num"><Money paisa={row.grossProfit ?? 0} /></td>
                <td class="rep-num"><Money paisa={row.netProfit ?? 0} /></td>
                <td class="rep-num"><Money paisa={row.dueCollected} /></td>
              </tr>)}
            </tbody>
          </table>
        </div> : <Empty>{text.noRows}</Empty>}

        <p class="rep-note">{text.attributionNote}</p>
      </> : <p class="empty" role="status">{text.loading}</p>}
    </>}

    {tab === 'due' && <>
      <div class="rep-filters">
        <Button class={dueType === 'all' ? 'primary' : ''} onClick={() => setDueType('all')}>{text.dueAll}</Button>
        <Button class={dueType === 'customer' ? 'primary' : ''} onClick={() => setDueType('customer')}>{text.dueCustomers}</Button>
        <Button class={dueType === 'supplier' ? 'primary' : ''} onClick={() => setDueType('supplier')}>{text.dueSuppliers}</Button>
      </div>

      {dueErr ? <div class="rep-error" role="alert">
        <p>{text.loadError}</p>
        <Button onClick={() => setDueAttempt(n => n + 1)}>{shared.retry}</Button>
      </div> : dueData ? <>
        <div class="rep-kpis rep-more">
          <article class="rep-card">
            <span class="rep-label">{text.receivables}</span>
            <strong class="rep-val"><Money due paisa={dueData.totals.receivable} /></strong>
            <small class="rep-sub">{dueData.totals.receivableCount}</small>
          </article>
          <article class="rep-card">
            <span class="rep-label">{text.payables}</span>
            <strong class="rep-val"><Money due paisa={dueData.totals.payable} /></strong>
            <small class="rep-sub">{dueData.totals.payableCount}</small>
          </article>
        </div>

        {dueData.items.length ? <div class="rep-table-wrap">
          <table class="rep-table">
            <thead>
              <tr>
                <th>{text.party}</th>
                <th>{text.type}</th>
                <th>{text.mobile}</th>
                <th>{text.status}</th>
                <th class="rep-num">{text.due}</th>
              </tr>
            </thead>
            <tbody>
              {dueData.items.map(item => <tr key={item.id}>
                <td>{item.name}</td>
                <td>{item.type === 'customer' ? text.customer : text.supplier}</td>
                <td>{item.mobile ?? '—'}</td>
                <td><span class={item.isActive ? 'rep-badge rep-badge-muted' : 'rep-badge'}>{item.isActive ? text.active : text.archived}</span></td>
                <td class="rep-num"><Money due paisa={item.due} /></td>
              </tr>)}
            </tbody>
          </table>
        </div> : <Empty>{text.noDues}</Empty>}
        {dueData.nextPage && <div class="rep-more"><Button disabled={dueLoadingMore} onClick={() => void loadMoreDues()}>{text.loadMore}</Button></div>}
      </> : <p class="empty" role="status">{text.loading}</p>}
    </>}

    {tab === 'stock-value' && <>
      <div class="rep-controls">
        <label class="field">
          <span>{text.category}</span>
          <select class="rep-select" value={categoryId} onChange={e => setCategoryId(e.currentTarget.value)}>
            <option value="">{text.allCategories}</option>
            {categories.map(cat => <option key={cat.id} value={String(cat.id)}>{cat.name}</option>)}
          </select>
        </label>
      </div>

      {stockErr ? <div class="rep-error" role="alert">
        <p>{text.loadError}</p>
        <Button onClick={() => setStockAttempt(n => n + 1)}>{shared.retry}</Button>
      </div> : stockData ? <>
        <div class="rep-kpis rep-more">
          <article class="rep-card">
            <span class="rep-label">{text.knownStockValue}</span>
            <strong class="rep-val"><Money paisa={stockData.totals.knownStockValue} /></strong>
            <small class="rep-sub">{stockData.totals.variantCount}</small>
          </article>
          <article class="rep-card">
            <span class="rep-label">{text.unknownCostCount}</span>
            <strong class="rep-val">{stockData.totals.unknownValueCount}</strong>
          </article>
          <article class="rep-card">
            <span class="rep-label">{text.negativeStock}</span>
            <strong class="rep-val">{stockData.totals.negativeStockCount}</strong>
          </article>
          <article class="rep-card">
            <span class="rep-label">{text.lowStock}</span>
            <strong class="rep-val">{stockData.totals.lowStockCount}</strong>
          </article>
        </div>

        {stockData.totals.valuationIncomplete && <p class="toast" role="status">{text.valuationWarning(stockData.totals.unknownValueCount)}</p>}

        {stockData.items.length ? <div class="rep-table-wrap">
          <table class="rep-table">
            <thead>
              <tr>
                <th>{text.product}</th>
                <th>{text.category}</th>
                <th class="rep-num">{text.stock}</th>
                <th class="rep-num">{text.avgCost}</th>
                <th class="rep-num">{text.stockValue}</th>
                <th class="rep-num">{text.retailValue}</th>
              </tr>
            </thead>
            <tbody>
              {stockData.items.map(item => <tr key={item.variantId}>
                <td>{item.productName}{item.variantName !== 'Default' ? ` — ${item.variantName}` : ''}</td>
                <td>{item.categoryName ?? '—'}</td>
                <td class="rep-num">{formatDecimalQ3(item.stock)} {item.unitName}</td>
                <td class="rep-num">{item.avgUnitCost === null ? <span class="rep-badge">{text.unknown}</span> : <Money paisa={item.avgUnitCost} />}</td>
                <td class="rep-num">{item.stockValue === null ? <span class="rep-badge">{text.unknown}</span> : <Money paisa={item.stockValue} />}</td>
                <td class="rep-num"><Money paisa={item.retailValue} /></td>
              </tr>)}
            </tbody>
          </table>
        </div> : <Empty>{text.noVariants}</Empty>}
        {stockData.nextPage && <div class="rep-more"><Button disabled={stockLoadingMore} onClick={() => void loadMoreStock()}>{text.loadMore}</Button></div>}
      </> : <p class="empty" role="status">{text.loading}</p>}
    </>}

    {tab === 'top-products' && <>
      <div class="rep-controls">
        <Field label={text.from} type="date" value={topFrom} onInput={e => setTopFrom(e.currentTarget.value)} />
        <Field label={text.to} type="date" value={topTo} onInput={e => setTopTo(e.currentTarget.value)} />
      </div>
      <div class="rep-filters">
        <Button class={topSort === 'revenue' ? 'primary' : ''} onClick={() => setTopSort('revenue')}>{text.sortRevenue}</Button>
        <Button class={topSort === 'qty' ? 'primary' : ''} onClick={() => setTopSort('qty')}>{text.sortQty}</Button>
      </div>

      {topErr ? <div class="rep-error" role="alert">
        <p>{topErr}</p>
        <Button onClick={() => setTopAttempt(n => n + 1)}>{shared.retry}</Button>
      </div> : topData ? topData.items.length ? <div class="rep-table-wrap">
        <table class="rep-table">
          <thead>
            <tr>
              <th>{text.product}</th>
              <th class="rep-num">{text.qty}</th>
              <th class="rep-num">{text.sales}</th>
              <th class="rep-num">{text.cogs}</th>
              <th class="rep-num">{text.grossProfit}</th>
              <th class="rep-num">{text.invoices}</th>
            </tr>
          </thead>
          <tbody>
            {topData.items.map((item, idx) => <tr key={`${item.variantId ?? item.name}-${idx}`}>
              <td>{item.name}</td>
              <td class="rep-num">{formatDecimalQ3(item.qty)} {item.unitName}</td>
              <td class="rep-num"><Money paisa={item.netSales} /></td>
              <td class="rep-num">
                <Money paisa={item.knownCogs ?? 0} />
                {item.costIncomplete && <> <span class="rep-badge">{text.incompleteCost}</span></>}
              </td>
              <td class="rep-num"><Money paisa={item.grossProfit ?? 0} /></td>
              <td class="rep-num">{item.invoiceCount}</td>
            </tr>)}
          </tbody>
        </table>
      </div> : <Empty>{text.noTopProducts}</Empty> : <p class="empty" role="status">{text.loading}</p>}
    </>}
  </section>
}
