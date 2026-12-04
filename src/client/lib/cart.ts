import { signal } from '@preact/signals'
import { grossSaleLine } from '../../shared/sales'

export type CartLine = {
  variantId: number | null
  name: string
  unitName: string
  quantity: number
  unitPrice: number
  catalogPrice: number
  priceOverride: boolean
}

export type CartState = {
  lines: CartLine[]
  discount: number
  note: string
}

const emptyCart = (): CartState => ({ lines: [], discount: 0, note: '' })

export const cart = signal<CartState>(emptyCart())
let activeScope = ''

function cartKey(tenantId: number | null, userId: number) {
  return `sellora:cart:${tenantId}:${userId}`
}

export function loadCart(tenantId: number | null, userId: number) {
  const key = cartKey(tenantId, userId)
  if (activeScope === key) return
  activeScope = key
  try {
    const raw = localStorage.getItem(key)
    if (!raw) { cart.value = emptyCart(); return }
    const parsed = JSON.parse(raw) as Partial<CartState>
    const lines = Array.isArray(parsed.lines) ? parsed.lines.filter(line =>
      line &&
      (line.variantId === null || (Number.isSafeInteger(line.variantId) && line.variantId > 0)) &&
      typeof line.name === 'string' && line.name.trim().length > 0 &&
      typeof line.unitName === 'string' && line.unitName.trim().length > 0 &&
      Number.isSafeInteger(line.quantity) && line.quantity > 0 &&
      Number.isSafeInteger(line.unitPrice) && line.unitPrice > 0 &&
      Number.isSafeInteger(line.catalogPrice) && line.catalogPrice > 0) : []
    cart.value = {
      lines,
      discount: Number.isSafeInteger(parsed.discount) && parsed.discount! >= 0 ? parsed.discount! : 0,
      note: typeof parsed.note === 'string' ? parsed.note.slice(0, 500) : '',
    }
  } catch {
    cart.value = emptyCart()
  }
}

function persist(next: CartState) {
  cart.value = next
  if (!activeScope) return
  try { localStorage.setItem(activeScope, JSON.stringify(next)) } catch {}
}

export function addToCart(item: Omit<CartLine, 'quantity'> & { quantity?: number }) {
  const qty = item.quantity ?? 1000
  const current = cart.value
  const index = current.lines.findIndex(l =>
    l.variantId === item.variantId &&
    (item.variantId !== null || (l.name === item.name && l.unitName === item.unitName)) &&
    !l.priceOverride &&
    l.unitPrice === item.unitPrice,
  )
  if (index >= 0) {
    const lines = current.lines.map((line, i) => i === index ? { ...line, quantity: line.quantity + qty } : line)
    persist({ ...current, lines })
  } else {
    persist({ ...current, lines: [...current.lines, { ...item, quantity: qty }] })
  }
}

export function updateCartLine(index: number, patch: Partial<Pick<CartLine, 'quantity' | 'unitPrice' | 'priceOverride'>>) {
  const current = cart.value
  const lines = current.lines.map((line, i) => i === index ? { ...line, ...patch } : line)
  persist({ ...current, lines })
}

export function removeCartLine(index: number): CartLine | null {
  const current = cart.value
  const removed = current.lines[index] ?? null
  if (!removed) return null
  persist({ ...current, lines: current.lines.filter((_, i) => i !== index) })
  return removed
}

export function restoreCartLine(line: CartLine, index: number) {
  const current = cart.value
  const lines = [...current.lines]
  lines.splice(Math.min(index, lines.length), 0, line)
  persist({ ...current, lines })
}

export function setCartDiscount(discount: number) {
  persist({ ...cart.value, discount: Math.max(0, discount) })
}

export function setCartNote(note: string) {
  persist({ ...cart.value, note: note.slice(0, 500) })
}

export function clearCart() {
  persist(emptyCart())
}

export function cartTotals(state: CartState) {
  const subtotal = state.lines.reduce((sum, line) => sum + grossSaleLine(line.quantity, line.unitPrice), 0)
  const discount = Math.min(state.discount, subtotal)
  const total = Math.max(0, subtotal - discount)
  return { subtotal, discount, total }
}
