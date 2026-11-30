# Progress Log — Shop POS & Inventory SaaS

This file is an append-only history. The live state is in `ledger.json`.
Detail blocks are added when an AI agent runs:

```
node .ai/trigger-ledger-update.cjs --append-progress --notes="..."
```

---

## 2026-11-30 18:29 UTC — Phase P0: Scaffold Vite + Preact + Hono worker + D1 + tests

**Status**: 🔄 in progress
**Next action**: Do step P0-S01 — start with: git init; .gitignore (node_modules, .wrangler, dist, .dev.vars); first commit of .ai/ and AGENTS.md

### Notes
- Planning/bootstrap session (no code yet).
- Wrote .ai/plan.md (architecture, hosts + tenant detection, D1 schema, roles matrix, UX direction, receipts, security gate, testing tiers, roadmap P0-P9, open questions Q1-Q7, backlog).
- Wrote context.md, SKILL.md (code patterns), design.md (design ledger), lessons.md, AGENTS.md; ledger.json v2.1 with 30 steps and decisions D-001..D-008.
- Key decisions: one Worker (Hono + SPA assets) + one D1; app.<root> as the single TWA origin; integer paisa + q3 qty + tenant biz_date; stock_movements as the stock ledger; hashed opaque sessions; voids not deletes; Preact + Tailwind v4 for the 60 KB budget.
- Adapted protocols (step-execution, agent-tiers, ledger-schema) from the origin Laravel project to this stack.

### Files changed
- `.ai/plan.md`
- `.ai/context.md`
- `.ai/SKILL.md`
- `.ai/design.md`
- `.ai/ledger.json`
- `.ai/lessons.md`
- `AGENTS.md`
- `.ai/protocols/step-execution.md`

---

## 2026-11-30 23:41 UTC — Phase P0: D1 schema migration 0001 + dev seed

**Status**: 🔄 in progress
**Next action**: Do step P0-S02 — start with: Write migrations/0001_init.sql from plan §6; PRAGMA foreign_keys is on in D1 by default — keep FK order valid

### Notes
P0-S01: Vite serves Preact SPA and Hono health/JSON 404 on workerd with local-only D1. Node 22.22.0. Pins: Hono 4.13.23, Preact 11.2.0, Vite 8.4.0, Cloudflare Vite 1.70.2, Wrangler 4.169.1, Vitest 4.1.12, Workers Vitest 1.10.1, TypeScript 5.9.3, Tailwind 4.3.5, Playwright 1.65.1; all remaining pins in package.json and lockfile. New dependencies are planned scaffold layers plus Node types for tool configs. T1 health 3 pass after expected RED (missing health and JSON 404); T2/T3/T5 5 each including local D1 read/write and per-file isolation; npm run check passes. T4: 4 Chromium cases (375x812 and 1280x800; localhost and demo.localhost), initial blank SPA RED; dedicated ephemeral E2E state on 5174. Default Vite 5173 and built preview health/SPA verified at both hosts, plus CSP, Referrer-Policy and nosniff on built HTML. Client gzip JS 5.03 kB, CSS 2.43 kB. Gate 1 exempt (no tenant routes); 2 public health only; 3–8 exempt (no business writes, money or credentials); 9–10 verified scoped responses, headers and output. Windows sandbox needed local loopback access for workerd. Lockfile validated with npm ci dry run; GitHub Actions workflow added, hosted CI not yet run. Migration and seed commands wired for P0-S02. CR-001 scaffold portion done; UI portability portion remains at P0-S06.

### Files changed
- `.ai/SKILL.md`
- `.ai/context.md`
- `.ai/design.md`
- `.ai/ledger.json`
- `.ai/plan.md`
- `.ai/protocols/agent-tiers.md`
- `.ai/protocols/ledger-schema.md`
- `.ai/protocols/ledger-update.md`
- `.ai/protocols/step-execution.md`
- `.ai/trigger-ledger-update.cjs`
- `.github/workflows/ci.yml`
- `.gitignore`
- `.nvmrc`
- `index.html`
- `package-lock.json`
- `package.json`
- `playwright.config.ts`
- `public/_headers`
- `src/client/main.tsx`
- `src/client/styles.css`
- `src/worker/env.ts`
- `src/worker/index.ts`
- `tests/e2e/journey.spec.ts`
- `tests/worker/d1-isolation.test.ts`
- `tests/worker/d1.test.ts`
- `tests/worker/health.test.ts`
- `tsconfig.json`
- `vite.config.ts`
- `vitest.config.ts`
- `wrangler.jsonc`

---
