import { useEffect, useState } from 'preact/hooks'
import { Button } from './ui'

export function PwaUpdate({ message, reload }: { message: string; reload: string }) {
  const [waiting, setWaiting] = useState<ServiceWorker | null>(null)
  const [applying, setApplying] = useState(false)

  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
    const listeners = new AbortController()
    const options = { signal: listeners.signal }
    const serviceWorker = navigator.serviceWorker
    serviceWorker.addEventListener('controllerchange', () => setWaiting(null), options)

    void serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then((registration) => {
      if (listeners.signal.aborted) return
      const showUpdate = () => {
        if (serviceWorker.controller && registration.waiting) setWaiting(registration.waiting)
      }
      const watchInstaller = () => {
        registration.installing?.addEventListener('statechange', showUpdate, options)
      }
      registration.addEventListener('updatefound', watchInstaller, options)
      watchInstaller()
      showUpdate()
    }).catch(() => undefined)

    return () => listeners.abort()
  }, [])

  if (!waiting) return null

  return <div class="flex flex-wrap items-center justify-center gap-2 border-b px-4 py-2">
    <span role="status">{message}</span>
    <Button class="primary" disabled={applying} onClick={() => {
      setApplying(true)
      navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true })
      waiting.postMessage('activate-update')
    }}>{reload}</Button>
  </div>
}
