export function bizDate(tenant: { timezone: string }, now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tenant.timezone }).format(now)
}

export function calendarDaysBetween(first: string, last: string) {
  return (Date.parse(last) - Date.parse(first)) / 86_400_000
}
