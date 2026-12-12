import { Camera, ImagePlus } from 'lucide-preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { salePhotoLimit, type SalePhoto } from '../../shared/sale-photos'
import { api } from '../lib/api'
import { language } from '../lib/i18n'
import { prepareSalePhoto, type PhotoDraft } from '../lib/image'
import { user } from '../lib/store'
import { Button, Field } from './ui'
import './sale-photos.css'

const en = {
  photos: 'Sale photos', camera: 'Take photo', gallery: 'Choose file', remove: 'Remove photo', reason: 'Reason for removal',
  failed: 'Photos could not be saved. Retry or discard them.', retry: 'Retry photos', discard: 'Discard photos',
  invalid: 'Choose a readable JPEG, PNG or WebP photo.', removeFailed: 'The photo could not be removed.',
}
const bn: typeof en = {
  photos: 'বিক্রির ছবি', camera: 'ছবি তুলুন', gallery: 'গ্যালারি থেকে বাছুন', remove: 'ছবি সরান', reason: 'ছবি সরানোর কারণ',
  failed: 'ছবি সংরক্ষণ করা যায়নি। আবার চেষ্টা করুন বা বাদ দিন।', retry: 'আবার চেষ্টা করুন', discard: 'ছবি বাদ দিন',
  invalid: 'পাঠযোগ্য JPEG, PNG বা WebP ছবি বেছে নিন।', removeFailed: 'ছবিটি সরানো যায়নি।',
}
const photoCopy = () => language.value === 'bn' ? bn : en
const path = (id: number) => '/sales/' + id + '/attachments'
const emptyPhotos: SalePhoto[] = []

export async function uploadSalePhoto(id: number, draft: PhotoDraft) {
  return (await api<{ attachment: SalePhoto }>(path(id), {
    method: 'POST', body: draft.blob, headers: { 'X-Client-Ref': draft.ref },
  })).attachment
}

function DraftPreview({ draft }: { draft: PhotoDraft }) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    const reader = new FileReader()
    reader.onload = () => setUrl(String(reader.result))
    reader.readAsDataURL(draft.blob)
    return () => { if (reader.readyState === FileReader.LOADING) reader.abort() }
  }, [draft])
  return url && <img src={url} alt="" />
}

export function SalePhotoPicker({ drafts, onChange, disabled, slots = salePhotoLimit, onProcessing }: {
  drafts: PhotoDraft[]; onChange: (drafts: PhotoDraft[]) => void; disabled?: boolean; slots?: number
  onProcessing?: (processing: boolean) => void
}) {
  const text = photoCopy()
  const [error, setError] = useState(false)
  const [processing, setProcessing] = useState(false)
  const alive = useRef(true)
  const selecting = useRef(false)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  async function select(file: File) {
    if (selecting.current) return
    selecting.current = true
    const actor = user.value
    setProcessing(true)
    onProcessing?.(true)
    setError(false)
    try {
      const draft = await prepareSalePhoto(file)
      if (alive.current && user.value === actor) onChange([...drafts, draft])
    } catch {
      if (alive.current) setError(true)
    } finally {
      selecting.current = false
      if (alive.current) { setProcessing(false); onProcessing?.(false) }
    }
  }
  return <div class="sale-photos">
    {drafts.length > 0 && <ul class="sale-photo-list">{drafts.map(draft => <li key={draft.ref}>
      <DraftPreview draft={draft} />
      <Button disabled={disabled || processing} onClick={() => onChange(drafts.filter(item => item.ref !== draft.ref))}>{text.remove}</Button>
    </li>)}</ul>}
    {drafts.length < slots && <div class="sale-photo-inputs">
      {([[text.camera, 'environment', Camera], [text.gallery, undefined, ImagePlus]] as const).map(([label, capture, Icon]) =>
        <label key={label} class="button sale-photo-button">
          <Icon size={16} aria-hidden="true" /><span>{label}</span>
          <input class="sr-only" aria-label={label} type="file" accept="image/*" capture={capture} disabled={disabled || processing}
            onChange={event => {
              const input = event.currentTarget
              const file = input.files?.[0]
              input.value = ''
              if (file) void select(file)
            }} />
        </label>)}
    </div>}
    {error && <p role="alert">{text.invalid}</p>}
  </div>
}

export function PhotoRetry({ onRetry, onDiscard, busy }: { onRetry: () => void; onDiscard: () => void; busy: boolean }) {
  const text = photoCopy()
  return <div class="sale-photos">
    <p role="alert">{text.failed}</p>
    <Button disabled={busy} onClick={onRetry}>{text.retry}</Button>
    <Button disabled={busy} onClick={onDiscard}>{text.discard}</Button>
  </div>
}

export function SalePhotoStrip({ saleId, initial = emptyPhotos, editable }: {
  saleId: number; initial?: SalePhoto[]; editable: boolean
}) {
  const text = photoCopy()
  const [photos, setPhotos] = useState(initial)
  const [pending, setPending] = useState<PhotoDraft[]>([])
  const [busy, setBusy] = useState(false)
  const [removing, setRemoving] = useState<number>()
  const [reason, setReason] = useState('')
  const [error, setError] = useState(false)
  const writing = useRef(false)

  async function upload(drafts: PhotoDraft[]) {
    if (writing.current || !editable || !drafts.length) return
    writing.current = true
    setBusy(true)
    setPending(drafts)
    try {
      const photo = await uploadSalePhoto(saleId, drafts[0])
      setPhotos(current => current.some(item => item.id === photo.id) ? current : [...current, photo])
      setPending([])
    } catch {
      // Keep the same reference for retry.
    } finally {
      writing.current = false
      setBusy(false)
    }
  }

  async function remove() {
    if (writing.current || !editable || !removing || !reason.trim()) return
    writing.current = true
    setBusy(true)
    setError(false)
    try {
      await api(path(saleId) + '/' + removing + '/remove', { method: 'POST', body: { reason: reason.trim() } })
      setPhotos(current => current.filter(photo => photo.id !== removing))
      setRemoving(undefined)
      setReason('')
    } catch { setError(true) }
    finally {
      writing.current = false
      setBusy(false)
    }
  }

  if (!photos.length && !editable) return null
  return <section class="sales-panel sale-photos">
    <h3>{text.photos}</h3>
    <ul class="sale-photo-list">{photos.map(photo => {
      const url = '/api' + path(saleId) + '/' + photo.id
      return <li key={photo.id}>
        <a href={url} target="_blank" rel="noopener noreferrer"><img src={url} alt={text.photos} /></a>
        {editable && removing !== photo.id && <Button disabled={busy} onClick={() => { setRemoving(photo.id); setReason(''); setError(false) }}>{text.remove}</Button>}
        {editable && removing === photo.id && <div>
          <Field label={text.reason} value={reason} maxLength={500} onInput={event => setReason(event.currentTarget.value)} />
          <Button disabled={busy || !reason.trim()} onClick={() => void remove()}>{text.remove}</Button>
          {error && <p role="alert">{text.removeFailed}</p>}
        </div>}
      </li>
    })}</ul>
    {editable && !busy && pending.length > 0 && <PhotoRetry busy={busy} onRetry={() => void upload(pending)} onDiscard={() => setPending([])} />}
    {editable && pending.length === 0 && photos.length < salePhotoLimit &&
      <SalePhotoPicker drafts={[]} slots={1} disabled={busy} onChange={drafts => void upload(drafts)} />}
  </section>
}
