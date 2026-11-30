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
