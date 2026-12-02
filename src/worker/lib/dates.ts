export function bizDate(tenant: { timezone: string }, now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tenant.timezone }).format(now)
}

export function businessDay(tenant: { timezone: string }, now = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: tenant.timezone })
  const day = formatter.format(now)
  let before = Math.floor(now.getTime() / 1000)
  let after = before + 172_800
  // Find the first second of the next local date even when an offset changes.
  while (after - before > 1) {
    const midpoint = Math.floor((before + after) / 2)
    if (formatter.format(midpoint * 1000) === day) before = midpoint
    else after = midpoint
  }
  return { day, endsAt: after }
}

export function calendarDaysBetween(first: string, last: string) {
  return (Date.parse(last) - Date.parse(first)) / 86_400_000
}
