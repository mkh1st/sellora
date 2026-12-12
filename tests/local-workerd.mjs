import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'

// Workerd's local D1 runtime cannot use the Windows app-container temp path.
// Keep its scratch files and Wrangler logs in the ignored local state directory.
if (process.platform === 'win32' && /[\\/]#!sandbox\./i.test(process.env.TEMP ?? '')) {
  const directory = resolve('.wrangler/test-tmp')
  mkdirSync(directory, { recursive: true })
  process.env.TEMP = directory
  process.env.TMP = directory
  process.env.WRANGLER_LOG_PATH ??= resolve(directory, 'wrangler.log')
}
