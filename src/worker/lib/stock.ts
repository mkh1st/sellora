import { maxPurchaseTotal } from '../../shared/purchases'

export function purchaseBaseQuantity(quantity: number, rate: number) {
  const entered = BigInt(quantity) * BigInt(rate)
  return entered % 1000n === 0n && entered / 1000n <= BigInt(maxPurchaseTotal) ? Number(entered / 1000n) : null
}

export function roundedShare(amount: number, part: number, whole: number) {
  return Number((BigInt(amount) * BigInt(part) + BigInt(whole) / 2n) / BigInt(whole))
}

export function purchaseDiscount(gross: number[], subtotal: number, discount: number) {
  const amounts = gross.map(() => 0)
  if (!discount) return amounts
  const denominator = BigInt(subtotal)
  const order = gross.map((total, index) => {
    const share = BigInt(total) * BigInt(discount)
    amounts[index] = Number(share / denominator)
    return { index, remainder: share % denominator }
  }).sort((a, b) => a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1)
  const extra = discount - amounts.reduce((sum, value) => sum + value, 0)
  for (let i = 0; i < extra; i++) amounts[order[i].index]++
  return amounts
}

export function receiveStock(stock: number, value: number | null, qty: number, cost: number) {
  const nextStock = stock + qty
  if (nextStock > maxPurchaseTotal) return null
  if (nextStock < 0) return { nextStock, nextValue: null, delta: 0 }
  if (!nextStock) return { nextStock, nextValue: 0, delta: 0 }
  if (stock > 0 && value === null) return { nextStock, nextValue: null, delta: null }
  const delta = stock < 0 ? cost - roundedShare(cost, -stock, qty) : cost
  const nextValue = (value ?? 0) + delta
  return nextValue <= maxPurchaseTotal ? { nextStock, nextValue, delta } : null
}

export function undoStockReceipt(stock: number, value: number | null, qty: number, delta: number | null) {
  if (value === null || delta === null) return null
  const nextStock = stock - qty
  const remaining = value - delta
  if (remaining < 0 || (nextStock <= 0 && remaining !== 0) || nextStock < -maxPurchaseTotal) return null
  return { nextStock, nextValue: nextStock < 0 ? null : remaining, delta: -delta }
}
