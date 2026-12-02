import { useEffect, useState } from 'preact/hooks'
import type { TargetedEvent, TargetedSubmitEvent } from 'preact'
import { safeParse } from 'valibot'
import { invoiceTemplates, receiptSizes, settingsPatchSchema, type ShopSettings } from '../../../shared/settings'
import { Button, Field } from '../../components/ui'
import { api, ApiError } from '../../lib/api'
import { copy, language } from '../../lib/i18n'
import { subscription } from '../../lib/store'
import { bn } from './bn'
import { en } from './en'
import { resizedLogo } from './logo-image'
import { ReceiptPreview } from './receipt-preview'
import './settings.css'

type Result = { settings: ShopSettings }
type Feedback = 'saved' | 'invalid' | 'changed' | 'saveError'

export default function Settings({ path: _path }: { path?: string }) {
  const text = language.value === 'bn' ? bn : en
  const [saved, setSaved] = useState<ShopSettings>()
  const [draft, setDraft] = useState<ShopSettings>()
  const [saving, setSaving] = useState(false)
  const [resizing, setResizing] = useState(false)
  const [logoError, setLogoError] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [feedback, setFeedback] = useState<Feedback>()
  const [invalid, setInvalid] = useState(new Set<string>())
  const readOnly = subscription.value === 'read-only'
  const dirty = draft && saved && Object.keys(draft).some(key => draft[key as keyof ShopSettings] !== saved[key as keyof ShopSettings])

  useEffect(() => {
    const controller = new AbortController()
    setLoadError(false)
    void api<Result>('/settings', { signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return
      setSaved(result.settings)
      setDraft(result.settings)
    }).catch(() => { if (!controller.signal.aborted) setLoadError(true) })
    return () => controller.abort()
  }, [loadAttempt])

  function update<Key extends keyof ShopSettings>(key: Key, value: ShopSettings[Key]) {
    setDraft(current => current && ({ ...current, [key]: value }))
    setFeedback(undefined)
    if (invalid.has(key)) {
      setInvalid(previous => new Set([...previous].filter(field => field !== key)))
    }
  }

  async function upload(event: TargetedEvent<HTMLInputElement>) {
    const input = event.currentTarget
    const file = input.files?.[0]
    if (!file) return
    setResizing(true)
    setLogoError(false)
    try {
      update('logo', await resizedLogo(file))
    } catch {
      setLogoError(true)
    } finally {
      input.value = ''
      setResizing(false)
    }
  }

  async function save(event: TargetedSubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft || !saved || !dirty || saving || resizing || readOnly) return
    const patch = Object.fromEntries(Object.entries(draft)
      .filter(([key, value]) => saved[key as keyof ShopSettings] !== value))
    const parsed = safeParse(settingsPatchSchema, patch)
    if (!parsed.success) {
      setInvalid(new Set(parsed.issues.map(issue => String(issue.path?.[0]?.key ?? ''))))
      setFeedback('invalid')
      return
    }
    setSaving(true)
    setFeedback(undefined)
    try {
      const result = await api<Result>('/settings', { method: 'PATCH', body: parsed.output })
      setSaved(result.settings)
      setDraft(result.settings)
      setFeedback('saved')
    } catch (error) {
      setFeedback(error instanceof ApiError && error.status === 409 ? 'changed' : 'saveError')
    } finally {
      setSaving(false)
    }
  }

  return <section class="route-panel settings-page">
    <h2>{text.title}</h2>
    {loadError && <div class="settings-message">
      <p role="alert">{text.loadError}</p>
      <Button onClick={() => setLoadAttempt(attempt => attempt + 1)}>{copy.value.retry}</Button>
    </div>}
    {!draft && !loadError && <p class="empty" role="status">{copy.value.loading}</p>}
    {draft && <div class="settings-layout">
      <form onSubmit={save} class="settings-form">
        {readOnly && <p class="subscription" role="status">{text.readOnly}</p>}
        <fieldset disabled={saving || readOnly}>
          <legend>{text.profile}</legend>
          <Field label={text.shopName} value={draft.shopName} maxLength={120} required aria-invalid={invalid.has('shopName')}
            onInput={event => update('shopName', event.currentTarget.value)} />
          <label class="field">
            <span>{text.address}</span>
            <textarea value={draft.address ?? ''} rows={2} maxLength={300} aria-invalid={invalid.has('address')}
              onInput={event => update('address', event.currentTarget.value || null)} />
          </label>
          <Field label={text.mobile} type="tel" value={draft.mobile ?? ''} maxLength={30} aria-invalid={invalid.has('mobile')}
            onInput={event => update('mobile', event.currentTarget.value || null)} />
          <Field label={text.logo} type="file" accept="image/png,image/jpeg,image/webp" disabled={resizing}
            aria-describedby="settings-logo-hint" aria-invalid={logoError || invalid.has('logo')} onChange={upload} />
          <p class="settings-hint" id="settings-logo-hint">{text.logoHint}</p>
          {resizing && <p role="status">{text.resizing}</p>}
          {logoError && <p class="settings-error" role="alert">{text.badLogo}</p>}
          {draft.logo && <Button disabled={resizing} onClick={() => { update('logo', null); setLogoError(false) }}>{text.removeLogo}</Button>}
        </fieldset>

        <fieldset disabled={saving || readOnly}>
          <legend>{text.receipt}</legend>
          <div class="settings-pair">
            <label class="field"><span>{text.receiptSize}</span>
              <select value={draft.receiptSize} onChange={event => update('receiptSize', event.currentTarget.value as ShopSettings['receiptSize'])}>
                {receiptSizes.map(size => <option key={size} value={size}>{size}</option>)}
              </select>
            </label>
            <label class="field"><span>{text.invoiceTemplate}</span>
              <select value={draft.invoiceTemplate}
                onChange={event => update('invoiceTemplate', event.currentTarget.value as ShopSettings['invoiceTemplate'])}>
                {invoiceTemplates.map(template => <option key={template} value={template}>{text[template]}</option>)}
              </select>
            </label>
          </div>
          <Field label={text.invoicePrefix} value={draft.invoicePrefix} maxLength={16} required aria-invalid={invalid.has('invoicePrefix')}
            onInput={event => update('invoicePrefix', event.currentTarget.value)} />
          <label class="field">
            <span>{text.invoiceFooter}</span>
            <textarea value={draft.invoiceFooter ?? ''} rows={2} maxLength={300} aria-invalid={invalid.has('invoiceFooter')}
              onInput={event => update('invoiceFooter', event.currentTarget.value || null)} />
          </label>
        </fieldset>

        <fieldset disabled={saving || readOnly}>
          <legend>{text.preferences}</legend>
          <div class="settings-pair">
            <Field label={text.timezone} value={draft.timezone} maxLength={80} required aria-invalid={invalid.has('timezone')}
              onInput={event => update('timezone', event.currentTarget.value)} />
            <label class="field"><span>{text.locale}</span>
              <select value={draft.locale} onChange={event => update('locale', event.currentTarget.value as ShopSettings['locale'])}>
                <option value="bn">বাংলা</option><option value="en">English</option>
              </select>
            </label>
          </div>
          <label class="settings-check">
            <input type="checkbox" checked={draft.allowNegativeStock} aria-describedby="settings-stock-hint"
              onChange={event => update('allowNegativeStock', event.currentTarget.checked)} />
            {text.allowNegativeStock}
          </label>
          <p class="settings-hint" id="settings-stock-hint">{text.negativeStockHint}</p>
        </fieldset>
        <div class="settings-message">
          {feedback && <p class={feedback === 'saved' ? 'settings-saved' : 'settings-error'}
            role={feedback === 'saved' ? 'status' : 'alert'}>{text[feedback]}</p>}
          <Button class="primary" type="submit" disabled={!dirty || saving || resizing || readOnly}>{text.save}</Button>
        </div>
      </form>
      <ReceiptPreview settings={draft} labels={text} />
    </div>}
  </section>
}
