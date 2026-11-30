# Design ledger — Shop POS & Inventory

Every UI step appends here: what was decided, tokens added, component made, where the pattern came from. Agents read
this before UI work so the app stays one system. Base direction: `plan.md §8`; references:
`C:\Users\Laptop Point\.claude\design-references.md` (glass chrome, sliding active indicator, choreographed add-to-cart).

## Direction (2026-12-01, planning)
- Product feel: a calm, premium tool that is fast to use with one thumb — not a marketing site. Delight lives in the
  POS motion (add-to-cart fly dot, pay success), the sliding nav pill and count-up numbers on the dashboard.
- Tokens (to be finalised in P0-S06, Tailwind v4 `@theme`): neutral ground (`--bg`, `--surface`, `--line`, `--ink`,
  `--muted`), one brand accent (`--brand`, `--brand-ink`), state colours (`--ok`, `--warn`, `--danger`), radius 14/20 px,
  shadows soft and few. Dark mode via `prefers-color-scheme` + manual toggle.
- Type: Inter (latin) + Hind Siliguri (bn), subset, `font-display: swap`; money in tabular numerals, large.
- Touch: ≥ 44 px targets, bottom sheets instead of modals on phones, primary action within thumb reach.
- Glass only on floating chrome (bottom nav, sheet headers); solid fallback where `backdrop-filter` is slow.

## Decisions log
| Date | Decision | Source |
|---|---|---|
| 2026-12-01 | Bottom nav: Home · Sell (raised centre) · Products · Reports · More; one sliding pill indicator | design-references "Navigation Tabs V10" |
| 2026-12-01 | Motion via `motion` vanilla `animate()` + CSS, not React framer-motion components (bundle budget) | plan D-004 |
| 2026-12-01 | P0-S01 uses a single responsive heading and Tailwind defaults to verify SPA rendering | scaffold browser journey |
