## Fresh Project Bootstrap

> **This project is already bootstrapped** (`.ai/ledger.json` v2.0 exists). Use this file only for a brand-new project or a full rewrite. For normal work follow `.ai/context.md §0` and `step-execution.md`.

This is a new project. The agent's job on the first session is to **bootstrap the structure** so every later session has a clean starting point.

Steps:

1. Identify phases from (in priority order):
   - User instruction in chat
   - `.ai/SKILL.md` or any "SKILL.md" (in root) if present
   - `.ai/context.md` if present
   - `.ai/progress.md` if present and see the context.md or skill.md to what to do and what is done in progress.
   - Project observation (`package.json`, file structure, and recent user instructions in this conversation etc.)

2. Create `.ai/ledger.json` with the schema in `.ai/protocols/ledger-schema.md`, populated with all detected todo items, `current_phase: 1`, first task marked `next: true`.
3. Run `node .ai/trigger-ledger-update.cjs --init` to verify the schema is valid and to seed `.ai/progress.md` with a starter header.
4. Announce: `📋 Bootstrap complete — N phases detected. Starting task 1.`
5. Begin work.
