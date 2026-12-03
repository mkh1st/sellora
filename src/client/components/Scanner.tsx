import { useEffect, useRef, useState } from 'preact/hooks'
import { language } from '../lib/i18n'
import { Button, Field, Sheet } from './ui'
import './scanner.css'

type Detector = { detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]> }
type DetectorConstructor = { new(): Detector; getSupportedFormats(): Promise<string[]> }

const en = {
  title: 'Scan barcode', camera: 'Start camera', barcode: 'Barcode', use: 'Use barcode', close: 'Close',
  unavailable: 'Camera scanning unavailable. Enter the barcode or use a keyboard scanner.',
  loading: 'Starting camera', preview: 'Barcode scanner preview',
}
const bn: typeof en = {
  title: 'বারকোড স্ক্যান', camera: 'ক্যামেরা চালু করুন', barcode: 'বারকোড', use: 'বারকোড ব্যবহার করুন', close: 'বন্ধ করুন',
  unavailable: 'ক্যামেরা দিয়ে স্ক্যান করা যাচ্ছে না। বারকোড লিখুন অথবা কিবোর্ড স্ক্যানার ব্যবহার করুন।',
  loading: 'ক্যামেরা চালু হচ্ছে', preview: 'বারকোড স্ক্যানারের প্রিভিউ',
}

export function Scanner({ onScan, onClose }: { onScan: (barcode: string) => void; onClose: () => void }) {
  const text = language.value === 'bn' ? bn : en
  const Detector = (globalThis as typeof globalThis & { BarcodeDetector?: DetectorConstructor }).BarcodeDetector
  const video = useRef<HTMLVideoElement>(null)
  const callbacks = useRef({ onScan, onClose })
  callbacks.current = { onScan, onClose }
  const [barcode, setBarcode] = useState('')
  const [camera, setCamera] = useState<'idle' | 'starting' | 'active' | 'unavailable'>('idle')
  const cameraAvailable = Boolean(Detector && navigator.mediaDevices?.getUserMedia)

  useEffect(() => {
    if (camera !== 'starting') return
    const element = video.current
    if (!element || !Detector) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let stream: MediaStream | undefined
    function stop() {
      stopped = true
      clearTimeout(timer)
      stream?.getTracks().forEach(track => track.stop())
      if (element) element.srcObject = null
    }
    function fail() {
      if (stopped) return
      stop()
      setCamera('unavailable')
    }
    void (async () => {
      try {
        if (!(await Detector.getSupportedFormats()).length || stopped) return fail()
        const detector = new Detector()
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: {
          facingMode: { ideal: 'environment' }, width: { ideal: 720 }, height: { ideal: 540 },
        } })
        if (stopped) return stream.getTracks().forEach(track => track.stop())
        element.srcObject = stream
        await element.play()
        if (stopped) return
        element.dataset.scanning = 'true'
        async function detect() {
          if (stopped || !element) return
          try {
            const results = element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA ? await detector.detect(element) : []
            if (stopped) return
            const found = results.map(result => result.rawValue.trim()).find(value => value.length > 0 && value.length <= 80)
            if (found) {
              stop()
              callbacks.current.onScan(found)
              callbacks.current.onClose()
            } else timer = setTimeout(detect, 125)
          } catch { fail() }
        }
        void detect()
      } catch { fail() }
    })()
    return stop
  }, [Detector, camera])

  const running = camera === 'starting'
  return <Sheet title={text.title} open onClose={onClose}>
    {running && <video ref={video} class="scanner-preview" aria-label={text.preview} playsInline muted />}
    {running && <p class="scanner-status" role="status">{text.loading}</p>}
    {(!cameraAvailable || camera === 'unavailable') && <p role="status">{text.unavailable}</p>}
    {cameraAvailable && camera === 'idle' && <Button onClick={() => setCamera('starting')}>{text.camera}</Button>}
    <form class="scanner-form" onSubmit={event => {
      event.preventDefault()
      const value = barcode.trim()
      if (!value) return
      onScan(value)
      onClose()
    }}>
      <Field label={text.barcode} type="text" value={barcode} maxLength={80} autoComplete="off"
        onInput={event => setBarcode(event.currentTarget.value)} />
      <div class="sheet-actions">
        <Button onClick={onClose}>{text.close}</Button>
        <Button class="primary" type="submit" disabled={!barcode.trim()}>{text.use}</Button>
      </div>
    </form>
  </Sheet>
}
