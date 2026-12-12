import type { ComponentChildren, ButtonHTMLAttributes, InputHTMLAttributes } from 'preact'
import { useEffect, useRef } from 'preact/hooks'
import { copy } from '../lib/i18n'

export function Button({ class: classes, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" class={`button ${classes ?? ''}`} {...props} />
}

export function Field({ label, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return <label class="field"><span>{label}</span><input {...props} /></label>
}

export function Empty({ children }: { children: ComponentChildren }) {
  return <p class="empty">{children}</p>
}

export function ListRow({ children }: { children: ComponentChildren }) {
  return <li class="list-row">{children}</li>
}

export function Money({ paisa, due }: { paisa: number; due?: boolean }) {
  const formatted = new Intl.NumberFormat('en-BD', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return <span class={due && paisa !== 0 ? "money due-amount" : "money"}>৳{formatted.format(paisa / 100)}</span>
}

export function Toast({ children }: { children: ComponentChildren }) {
  return <p class="toast" role="status">{children}</p>
}

export function Sheet({ title, open, onClose, children, busy }: {
  title: string; open: boolean; onClose: () => void; children: ComponentChildren; busy?: boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (open) dialog.current?.showModal()
    else dialog.current?.close()
  }, [open])
  return <dialog ref={dialog} class="sheet" aria-label={title} onClose={onClose} onCancel={event => { if (busy) event.preventDefault() }}>
    <h2>{title}</h2>
    {children}
  </dialog>
}

export function ConfirmSheet({ title, open, onClose, onConfirm, confirmLabel, cancelLabel, children }: {
  title: string; open: boolean; onClose: () => void; onConfirm: () => void
  confirmLabel: string; cancelLabel: string; children?: ComponentChildren
}) {
  return <Sheet title={title} open={open} onClose={onClose}>
    {children}
    <div class="sheet-actions">
      <Button onClick={onClose}>{cancelLabel}</Button>
      <Button class="primary" onClick={onConfirm}>{confirmLabel}</Button>
    </div>
  </Sheet>
}

export function StatusMessage() {
  const text = copy.value
  return <div class="status-loading" role="status"><img src="/loader.svg" alt="" width="40" height="40" /><span>{text.loading}</span></div>
}
