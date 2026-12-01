const reserved = new Set(['www', 'app', 'admin', 'api', 'static', 'assets', 'mail', 'ftp', 'cdn', 'dev', 'staging', 'test'])

export function isShopCode(value: string) {
  return /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(value) && !reserved.has(value)
}
