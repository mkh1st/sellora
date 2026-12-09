import type { SaleRange } from '../../shared/sales'

// First business day of a khata period; the week starts on Saturday (plan Q8).
export function periodStart(range: SaleRange, day: string) {
  const start = new Date(day)
  if (range === 'week') start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 1) % 7)
  if (range === 'month') start.setUTCDate(1)
  return start.toISOString().slice(0, 10)
}
