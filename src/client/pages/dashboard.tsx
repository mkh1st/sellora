import { useEffect, useState } from 'preact/hooks'
import type { DashboardData, DashboardRecentSale } from '../../shared/reports'
import { hasPermission } from '../../shared/roles'
import { Button, Empty, Money } from '../components/ui'
import { api } from '../lib/api'
import { copy, language } from '../lib/i18n'
import { subscription, user, type SessionUser } from '../lib/store'
import './dashboard.css'

const en = {
  ownSubtitle: 'Your sales today',
  newSale: 'New sale',
  newPurchase: 'New purchase',
  addExpense: 'Add expense',
  collectDue: 'Collect due',
  todaySales: "Today's sales",
  mySales: 'My sales today',
  cashDigital: 'Cash vs digital',
  cash: 'Cash',
  digital: 'Digital',
  grossProfit: 'Gross profit',
  cogs: 'COGS',
  incompleteCost: 'Incomplete cost',
  expenses: "Today's expenses",
  dueCollected: 'Due collected',
  receivable: 'Receivables',
  payable: 'Payables',
  lowStock: 'Low stock',
  due: 'Due',
  salesCount: (count: number) => `${count} sale${count === 1 ? '' : 's'}`,
  entriesCount: (count: number) => `${count} entr${count === 1 ? 'y' : 'ies'}`,
  recentSales: 'Recent sales',
  viewHistory: 'Sales history',
  walkIn: 'Walk-in customer',
  noSales: 'No sales recorded yet.',
  loadError: 'Could not load dashboard.',
  loading: 'Loading dashboard...',
}

const bn: typeof en = {
  ownSubtitle: 'আজ আপনার বিক্রি',
  newSale: 'নতুন বিক্রি',
  newPurchase: 'নতুন ক্রয়',
  addExpense: 'খরচ যোগ করুন',
  collectDue: 'বাকি আদায়',
  todaySales: 'আজকের বিক্রি',
  mySales: 'আজ আমার বিক্রি',
  cashDigital: 'নগদ বনাম ডিজিটাল',
  cash: 'নগদ',
  digital: 'ডিজিটাল',
  grossProfit: 'মোট লাভ',
  cogs: 'বিক্রিত পণ্যের খরচ',
  incompleteCost: 'অসম্পূর্ণ খরচ',
  expenses: 'আজকের খরচ',
  dueCollected: 'বাকি আদায়',
  receivable: 'পাওনা',
  payable: 'দেনা',
  lowStock: 'কম মজুত',
  due: 'বাকি',
  salesCount: count => `${count}টি বিক্রি`,
  entriesCount: count => `${count}টি খরচ`,
  recentSales: 'সাম্প্রতিক বিক্রি',
  viewHistory: 'সব বিক্রি',
  walkIn: 'সাধারণ গ্রাহক',
  noSales: 'এখনো কোনো বিক্রি হয়নি।',
  loadError: 'ড্যাশবোর্ড লোড করা যায়নি।',
  loading: 'ড্যাশবোর্ড লোড হচ্ছে...',
}

function reducedMotion() {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function countUp(target: number, onUpdate: (value: number) => void) {
  if (reducedMotion() || target === 0) {
    onUpdate(target)
    return () => {}
  }
  let frame = 0
  const start = performance.now()
  const duration = 220
  const tick = (now: number) => {
    const progress = Math.min(1, (now - start) / duration)
    const eased = 1 - (1 - progress) ** 3
    onUpdate(Math.round(target * eased))
    if (progress < 1) frame = requestAnimationFrame(tick)
  }
  frame = requestAnimationFrame(tick)
  return () => cancelAnimationFrame(frame)
}

function AnimatedMoney({ paisa }: { paisa: number }) {
  const [shown, setShown] = useState(() => reducedMotion() ? paisa : 0)

  useEffect(() => countUp(paisa, setShown), [paisa])

  return <Money paisa={shown} />
}

function AnimatedCount({ value }: { value: number }) {
  const [shown, setShown] = useState(() => reducedMotion() ? value : 0)

  useEffect(() => countUp(value, setShown), [value])

  return <>{shown}</>
}

export default function Dashboard({ path: _path }: { path?: string }) {
  const actor = user.value
  return actor ? <DashboardView key={`${actor.tenantId}:${actor.id}:${actor.role}`} actor={actor} /> : null
}

function DashboardView({ actor }: { actor: SessionUser }) {
  const text = language.value === 'bn' ? bn : en
  const shared = copy.value
  const permits = (permission: Parameters<typeof hasPermission>[1]) => hasPermission(actor.role, permission)
  const writable = subscription.value !== 'read-only' && subscription.value !== 'suspended'
  const canCatalog = permits('catalog.view')

  const [data, setData] = useState<DashboardData>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setFailed(false)
    void api<DashboardData>('/dashboard', { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setData(result) })
      .catch(() => { if (!controller.signal.aborted) setFailed(true) })
    return () => controller.abort()
  }, [attempt])

  const quickActions = writable ? [
    permits('pos.sell') && { href: '/pos', label: text.newSale, primary: true },
    permits('purchase.manage') && { href: '/purchases', label: text.newPurchase, primary: false },
    permits('expense.add') && { href: '/expenses', label: text.addExpense, primary: false },
    permits('due.collect') && { href: '/parties', label: text.collectDue, primary: false },
  ].filter((item): item is { href: string; label: string; primary: boolean } => Boolean(item)) : []

  return <section class="route-panel">
    <div class="dash-head">
      <h2>{shared.home}</h2>
      {data && <p class="dash-date">{data.scope === 'own' ? `${data.bizDate} · ${text.ownSubtitle}` : data.bizDate}</p>}
    </div>

    {quickActions.length > 0 && <div class="dash-actions">
      {quickActions.map(action => <a key={action.href} class={`button${action.primary ? ' primary' : ''}`} href={action.href}>
        {action.label}
      </a>)}
    </div>}

    {data ? <>
      <div class="dash-kpis">
        <article class="dash-card" data-testid="kpi-sales">
          <span class="dash-label">{data.scope === 'own' ? text.mySales : text.todaySales}</span>
          <strong class="dash-value"><AnimatedMoney paisa={data.today.salesTotal} /></strong>
          <small class="dash-sub">
            {text.salesCount(data.today.salesCount)} · {text.due} <Money due paisa={data.today.salesDue} />
          </small>
        </article>

        <article class="dash-card" data-testid="kpi-cash-digital">
          <span class="dash-label">{text.cashDigital}</span>
          <strong class="dash-value">
            <AnimatedMoney paisa={data.scope === 'shop' ? data.today.cashIn : data.today.salesCash} />
          </strong>
          <small class="dash-sub">
            {text.cash} · {text.digital} <Money paisa={data.scope === 'shop' ? data.today.digitalIn : data.today.salesDigital} />
          </small>
        </article>

        {data.scope === 'shop' && data.today.grossProfit !== undefined && <article class="dash-card" data-testid="kpi-profit">
          <span class="dash-label">{text.grossProfit}</span>
          <strong class="dash-value"><AnimatedMoney paisa={data.today.grossProfit} /></strong>
          <small class="dash-sub">{text.cogs} <Money paisa={data.today.knownCogs ?? 0} /></small>
          {data.today.costIncomplete && <span class="dash-warn">{text.incompleteCost}</span>}
        </article>}

        {data.scope === 'shop' && <article class="dash-card" data-testid="kpi-expenses">
          <span class="dash-label">{text.expenses}</span>
          <strong class="dash-value"><AnimatedMoney paisa={data.today.expensesTotal} /></strong>
          <small class="dash-sub">{text.entriesCount(data.today.expensesCount)}</small>
        </article>}

        {data.scope === 'shop' && <article class="dash-card" data-testid="kpi-due-collected">
          <span class="dash-label">{text.dueCollected}</span>
          <strong class="dash-value"><AnimatedMoney paisa={data.today.dueCollected} /></strong>
          <small class="dash-sub">
            {text.cash} <Money paisa={data.today.dueCollectedCash} /> · {text.digital} <Money paisa={data.today.dueCollectedDigital} />
          </small>
        </article>}

        {data.scope === 'shop' && <article class="dash-card" data-testid="kpi-receivable">
          <span class="dash-label">{text.receivable}</span>
          <strong class={data.totals.receivable ? "dash-value due-amount" : "dash-value"}><AnimatedMoney paisa={data.totals.receivable} /></strong>
        </article>}

        {data.scope === 'shop' && <article class="dash-card" data-testid="kpi-payable">
          <span class="dash-label">{text.payable}</span>
          <strong class={data.totals.payable ? "dash-value due-amount" : "dash-value"}><AnimatedMoney paisa={data.totals.payable} /></strong>
        </article>}

        {canCatalog && <a class="dash-card dash-card-link" href="/stock/low" data-testid="low-stock-badge">
          <span class="dash-label">{text.lowStock}</span>
          <strong class="dash-value"><AnimatedCount value={data.totals.lowStockCount} /></strong>
          <small class="dash-sub">{shared.lowStockCount(data.totals.lowStockCount)}</small>
        </a>}
      </div>

      <div class="dash-section-head">
        <h3>{text.recentSales}</h3>
        {permits('pos.sell') && <a class="button quiet" href="/sales">{text.viewHistory}</a>}
      </div>

      {data.recentSales.length ? <ul class="dash-sales">
        {data.recentSales.map((sale: DashboardRecentSale) => <li key={sale.id}>
          <a class="list-row dash-sale-row" href={`/print/${sale.id}`}>
            <span class="dash-sale-main">
              <strong>{sale.displayNo}</strong>
              <small>{sale.customerName ?? text.walkIn} · {sale.bizDate}</small>
            </span>
            <span class="dash-sale-meta">
              <Money paisa={sale.total} />
              <small>
                {sale.paymentMethod === null
                  ? <>{text.due} <Money due paisa={sale.due} /></>
                  : <>
                      {sale.paymentMethod === 'digital' ? text.digital : text.cash}
                      {sale.due > 0 && <> · {text.due} <Money due paisa={sale.due} /></>}
                    </>}
              </small>
            </span>
          </a>
        </li>)}
      </ul> : <Empty>{text.noSales}</Empty>}
    </> : failed ? <div class="dash-error" role="alert">
      <p>{text.loadError}</p>
      <Button onClick={() => setAttempt(value => value + 1)}>{shared.retry}</Button>
    </div> : <p class="empty" role="status">{text.loading}</p>}
  </section>
}
