import { expect, test } from 'vitest'
import { businessDay } from '../../src/worker/lib/dates'

test.each([
  ['Asia/Dhaka', '2026-12-02T17:59:59.500Z', '2026-12-02', '2026-12-02T18:00:00Z'],
  ['Asia/Kathmandu', '2026-12-02T12:00:00Z', '2026-12-02', '2026-12-02T18:15:00Z'],
  ['America/New_York', '2026-11-01T04:00:00Z', '2026-11-01', '2026-11-02T05:00:00Z'],
  ['America/Santiago', '2026-09-05T13:00:00Z', '2026-09-05', '2026-09-06T04:00:00Z'],
])('finds the local day boundary in %s', (timezone, now, day, endsAt) => {
  expect(businessDay({ timezone }, new Date(now))).toEqual({
    day, endsAt: Date.parse(endsAt) / 1000,
  })
})
