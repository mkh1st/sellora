#!/usr/bin/env node
/* ================================================================
   .ai/trigger-ledger-update.cjs
   Universal AI-agent ledger updater.
   Single source of truth: .ai/ledger.json
   Append-only history:    .ai/progress.md

   Commands:
     --start=<id>                 mark a step in_progress (deps must be done)
     --complete=<id> --notes=".." mark done, pick next eligible step, update current_task
     --block=<id> --reason=".."   mark blocked (then add a change_requests entry)
     --unblock=<id>               back to todo
     --show=<id>                  print one step readably (goal, actions, pitfalls, verify, acceptance)
     --flag-review=<id> --reason=".."  ask the reviewer (Claude) to look at a finished step
     --reviews                    list steps waiting for review, with what to check
     --review-pass=<id> --notes=".."   reviewer: reviewed, nothing to change
     --review-fixed=<id> --notes=".."  reviewer: reviewed, corrected
     --status | --validate        print state | check ledger integrity
     --task-done                  re-validate + save after a manual edit
     --append-progress --notes="" append a block to progress.md (ONLY on user command)
     --init                       bootstrap a fresh project
   ================================================================ */

'use strict';
const fs           = require('fs');
const path         = require('path');
const { execSync } = require('child_process');

// ── Paths ─────────────────────────────────────────────────────────
const projectDir = process.env.AI_PROJECT_DIR
                || process.env.CLAUDE_PROJECT_DIR
                || process.env.ANTIGRAVITY_PROJECT_DIR
                || process.cwd();

const aiDir       = path.join(projectDir, '.ai');
const ledgerPath  = path.join(aiDir, 'ledger.json');
const progressPath = path.join(aiDir, 'progress.md');
const contextPath = path.join(aiDir, 'context.md');

// ── Parse CLI args ────────────────────────────────────────────────
const args = {};
const flags = new Set();
process.argv.slice(2).forEach(arg => {
  const m = arg.match(/^--([^=]+)=(.*)$/s);
  if (m) {
    args[m[1].toLowerCase()] = m[2];
  } else if (arg.startsWith('--')) {
    flags.add(arg.slice(2).toLowerCase());
  }
});

// ── Review guidance (ledger v2.1) ─────────────────────────────────
const RISKS     = ['routine', 'sensitive', 'critical'];
const REVIEWS   = ['none', 'recommended', 'required'];
const REVIEW_STATES = ['pending', 'passed', 'fixed'];
const DEFAULT_MAX_PENDING_REQUIRED = 4;

// ── Helpers ───────────────────────────────────────────────────────
function now() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function nowHuman() {
  return new Date().toISOString().replace('T', ' ').substring(0, 16) + ' UTC';
}

function ensureAiDir() {
  if (!fs.existsSync(aiDir)) fs.mkdirSync(aiDir, { recursive: true });
}

function readLedger() {
  if (!fs.existsSync(ledgerPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  } catch (e) {
    console.error(`❌ Failed to parse ledger.json: ${e.message}`);
    process.exit(1);
  }
}

function writeLedger(ledger) {
  ledger.last_saved = now();
  const json = JSON.stringify(ledger, null, 2);
  // Atomic write: a crash mid-write must never leave a truncated ledger.
  const tmp = ledgerPath + '.tmp';
  fs.writeFileSync(tmp, json + '\n');
  fs.renameSync(tmp, ledgerPath);
}

function validateLedger(l) {
  if (!l || typeof l !== 'object') return 'ledger is not an object';
  if (typeof l.project !== 'string' || !l.project) return 'project must be a non-empty string';
  if (!Array.isArray(l.todo)) return 'todo must be an array';
  let nextCount = 0;
  for (const item of l.todo) {
    if (typeof item.title !== 'string') return 'each todo item needs a title';
    if (typeof item.done !== 'boolean') return `todo "${item.title}": done must be boolean (not "${item.done}")`;
    if (item.next === true) nextCount++;
  }
  const remaining = l.todo.filter(t => !t.done);
  if (remaining.length > 0 && nextCount !== 1) {
    return `exactly one todo item should have next:true (found ${nextCount})`;
  }
  // Step-schema checks (only when items carry ids — ledger v2+).
  if (l.todo.every(t => typeof t.id === 'string')) {
    const ids = new Set();
    const pos = new Map();
    l.todo.forEach((t, i) => { pos.set(t.id, i); });
    for (const t of l.todo) {
      if (ids.has(t.id)) return `duplicate todo id ${t.id}`;
      ids.add(t.id);
      for (const d of (t.depends_on || [])) {
        if (!pos.has(d)) return `${t.id} depends on unknown id ${d}`;
        if (pos.get(d) > pos.get(t.id)) return `${t.id} depends on ${d}, which comes later in the list`;
      }
      if (t.status && !['todo', 'in_progress', 'blocked', 'done'].includes(t.status)) return `${t.id}: bad status "${t.status}"`;
      if (t.status && (t.status === 'done') !== t.done) return `${t.id}: status "${t.status}" disagrees with done=${t.done}`;
      if (t.done && t.next) return `${t.id}: a done item cannot be next`;
      const g = validateGuidance(t);
      if (g) return g;
    }
  }
  return null;
}

// Per-step guidance for weaker agents and for the reviewer: how risky the step is, whether a
// review is needed afterwards, what to watch out for and what to check.
function validateGuidance(t) {
  if (!RISKS.includes(t.risk)) return `${t.id}: risk must be one of ${RISKS.join('/')}`;
  if (!REVIEWS.includes(t.review)) return `${t.id}: review must be one of ${REVIEWS.join('/')}`;
  if (!t.done && t.risk === 'critical' && t.review !== 'required') return `${t.id}: a critical step needs review "required"`;
  if (!t.done && t.risk === 'sensitive' && t.review === 'none') return `${t.id}: a sensitive step needs review "recommended" or "required"`;
  for (const key of ['pitfalls', 'review_focus', 'verify']) {
    if (t[key] !== undefined && (!Array.isArray(t[key]) || t[key].some(x => typeof x !== 'string' || !x))) return `${t.id}: ${key} must be an array of non-empty strings`;
  }
  if (!t.done && t.risk !== 'routine' && !(t.pitfalls && t.pitfalls.length)) return `${t.id}: a ${t.risk} step needs at least one pitfall`;
  if (t.review !== 'none' && !(t.review_focus && t.review_focus.length)) return `${t.id}: a step with review "${t.review}" needs review_focus`;
  if (t.review_state !== undefined && !REVIEW_STATES.includes(t.review_state)) return `${t.id}: bad review_state "${t.review_state}"`;
  if (t.done && t.review !== 'none' && t.review_state === undefined) return `${t.id}: done with review "${t.review}" but no review_state`;
  return null;
}

function pendingReviews(ledger) {
  return ledger.todo.filter(t => t.review_state === 'pending');
}

function maxPendingRequired(ledger) {
  const v = ledger.meta && ledger.meta.review_policy && ledger.meta.review_policy.max_pending_required;
  return Number.isInteger(v) ? v : DEFAULT_MAX_PENDING_REQUIRED;
}

// ── Step helpers (ledger v2: todo items have id/phase/depends_on/status) ──
function findItem(ledger, id) {
  const item = ledger.todo.find(t => t.id === id);
  if (!item) {
    console.error(`❌ No todo item with id "${id}".`);
    process.exit(1);
  }
  return item;
}

function depsDone(ledger, item) {
  return (item.depends_on || []).every(d => (ledger.todo.find(t => t.id === d) || {}).done === true);
}

function addNote(item, text) {
  if (!text) return;
  if (!Array.isArray(item.notes)) item.notes = item.notes ? [String(item.notes)] : [];
  item.notes.push(`${now()} — ${text}`);
}

// Pick the first not-done, not-blocked item whose dependencies are done; fall back
// to the first not-done item so exactly one item is always "next".
function selectNext(ledger) {
  ledger.todo.forEach(t => { t.next = false; });
  const open = ledger.todo.filter(t => !t.done);
  if (open.length === 0) {
    ledger.current_task = { id: null, title: 'All steps done', details: '', next_action: 'Nothing left — ask the user what to do next.', files: [], notes: [] };
    return null;
  }
  const inProgress = open.find(t => t.status === 'in_progress');
  const eligible = inProgress || open.find(t => t.status !== 'blocked' && depsDone(ledger, t)) || open[0];
  eligible.next = true;
  if (eligible.phase !== undefined) ledger.current_phase = eligible.phase;
  const firstAction = (eligible.actions && eligible.actions[0]) ? String(eligible.actions[0]).slice(0, 160) : '';
  ledger.current_task = {
    id: eligible.id || null,
    title: eligible.title,
    details: eligible.goal || eligible.details || '',
    next_action: eligible.status === 'blocked'
      ? `Step ${eligible.id} is BLOCKED — read its notes and the change_requests, ask the user.`
      : `Do step ${eligible.id}${firstAction ? ` — start with: ${firstAction}` : ''}`,
    files: eligible.files || [],
    notes: []
  };
  return eligible;
}

function saveOrDie(ledger, okMessage) {
  const err = validateLedger(ledger);
  if (err) {
    console.error(`❌ Refusing to write an invalid ledger: ${err}`);
    process.exit(1);
  }
  writeLedger(ledger);
  console.log(okMessage);
  if (ledger.current_task) {
    console.log(`⏭️  Next: Phase ${ledger.current_phase} — ${ledger.current_task.id ? ledger.current_task.id + ' ' : ''}${ledger.current_task.title}`);
  }
  process.exit(0);
}

function gitChangedFilesSince(sinceIso) {
  try {
    execSync('git rev-parse --git-dir', { cwd: projectDir, stdio: 'pipe' });
  } catch (_) {
    return [];
  }
  try {
    const logRaw = execSync(
      `git log --since="${sinceIso}" --name-status --pretty=format:"" --diff-filter=ACDMR`,
      { cwd: projectDir, stdio: 'pipe' }
    ).toString().trim();
    const labelMap = { A: 'created', M: 'modified', D: 'deleted', C: 'copied', R: 'renamed' };
    const fileMap = new Map();
    logRaw.split('\n').forEach(line => {
      const parts = line.trim().split('\t');
      const status = parts[0]?.[0]?.toUpperCase();
      const file = parts[parts.length - 1];
      if (!file || !status || !labelMap[status]) return;
      if (file.startsWith('.ai/') || file.startsWith('.claude/') || file.startsWith('.antigravity/')) return;
      fileMap.set(file, labelMap[status]);
    });
    const statusRaw = execSync('git status --porcelain', { cwd: projectDir, stdio: 'pipe' }).toString().trim();
    statusRaw.split('\n').forEach(line => {
      if (!line.trim()) return;
      const code = line.substring(0, 2).trim();
      const file = line.substring(3).trim().replace(/^"(.*)"$/, '$1');
      if (!file) return;
      if (file.startsWith('.ai/') || file.startsWith('.claude/') || file.startsWith('.antigravity/')) return;
      if (fileMap.has(file)) return;
      const label = code === '??' ? 'untracked'
                  : code.includes('M') ? 'modified (unstaged)'
                  : code.includes('A') ? 'staged'
                  : code.includes('D') ? 'deleted' : 'changed';
      fileMap.set(file, label);
    });
    return [...fileMap.entries()].map(([f, l]) => ({ file: f, status: l }));
  } catch (_) {
    return [];
  }
}

function ensureProgressStarter(ledger) {
  const expectedHeader = `# Progress Log — ${ledger.project}

This file is an append-only history. The live state is in \`ledger.json\`.
Detail blocks are added when an AI agent runs:

\`\`\`
node .ai/trigger-ledger-update.cjs --append-progress --notes="..."
\`\`\`

---
`;
  if (!fs.existsSync(progressPath)) {
    fs.writeFileSync(progressPath, expectedHeader);
    return;
  }
  // Update header if project name changed and no blocks appended yet
  const current = fs.readFileSync(progressPath, 'utf8');
  const blocksStart = current.indexOf('\n## ');
  if (blocksStart === -1) {
    // No blocks yet — safe to rewrite header
    fs.writeFileSync(progressPath, expectedHeader);
  }
}

function appendProgressBlock({ ledger, notes, files }) {
  ensureProgressStarter(ledger);
  const task = ledger.current_task || {};
  const phase = ledger.current_phase;
  const filesList = files && files.length
    ? files.map(f => `- \`${f.file || f}\`${f.status ? ` — ${f.status}` : ''}`).join('\n')
    : '- No tracked file changes detected.';

  const block = `
## ${nowHuman()} — Phase ${phase}: ${task.title || 'task'}

**Status**: ${task.done ? '✅ done' : '🔄 in progress'}
**Next action**: ${task.next_action || '—'}

### Notes
${notes || '- (no notes provided)'}

### Files changed
${filesList}

---
`;
  fs.appendFileSync(progressPath, block);
}

// ═════════════════════════════════════════════════════════════════
// MODE: --init   (bootstrap a fresh project)
// ═════════════════════════════════════════════════════════════════
if (flags.has('init')) {
  ensureAiDir();
  if (fs.existsSync(ledgerPath)) {
    console.log('ℹ️  ledger.json already exists — leaving it alone.');
  } else {
    const stub = {
      project: 'Untitled Project',
      stack: '',
      current_phase: 1,
      current_task: {
        title: 'Define first task',
        details: 'Replace this with the first real task',
        next_action: 'Edit .ai/ledger.json to fill in real todo items',
        files: [],
        notes: []
      },
      todo: [
        { phase: 1, title: 'Define first task', details: 'Replace me', done: false, next: true }
      ],
      last_saved: now(),
      last_full_progress_save: null
    };
    writeLedger(stub);
    console.log('✅ Created .ai/ledger.json with stub schema. Edit it to fill in your phases.');
  }

  if (!fs.existsSync(contextPath)) {
    fs.writeFileSync(contextPath, `# Project Context

**Project**: (name)
**Goal**: (one paragraph)
**Stack**: (technologies)
**Conventions**: (code style, folder layout, naming)
**Constraints**: (anything important — performance, compatibility, deadlines)

(Keep this file under 50 lines. It's read at every session start.)
`);
    console.log('✅ Created .ai/context.md template.');
  }

  ensureProgressStarter(readLedger() || { project: 'Untitled Project' });
  console.log('✅ Created .ai/progress.md starter.');
  console.log('\nNext: open .ai/context.md and .ai/ledger.json to fill in real values.');
  process.exit(0);
}

// ═════════════════════════════════════════════════════════════════
// MODE: --start=<id> | --complete=<id> | --block=<id> | --unblock=<id>
//       --status | --validate          (ledger v2 step commands)
// ═════════════════════════════════════════════════════════════════
if (args.start || args.complete || args.block || args.unblock || args.show || args['flag-review'] || args['review-pass'] || args['review-fixed'] || flags.has('reviews') || flags.has('status') || flags.has('validate')) {
  const ledger = readLedger();
  if (!ledger) {
    console.error('❌ No .ai/ledger.json found.');
    process.exit(1);
  }

  if (flags.has('validate')) {
    const err = validateLedger(ledger);
    if (err) { console.error(`❌ Invalid ledger: ${err}`); process.exit(1); }
    console.log(`✅ ledger.json is valid (${ledger.todo.length} items).`);
    process.exit(0);
  }

  if (flags.has('status')) {
    const done = ledger.todo.filter(t => t.done).length;
    const blocked = ledger.todo.filter(t => t.status === 'blocked');
    console.log(`📂 Project: ${ledger.project}`);
    console.log(`📊 Phase ${ledger.current_phase} — task: "${ledger.current_task?.title || '(none)'}" [${ledger.current_task?.id || ''}]`);
    console.log(`⏭️  Resuming: ${ledger.current_task?.next_action || '—'}`);
    console.log(`✅ ${done} / ${ledger.todo.length} done${blocked.length ? ` · ⛔ blocked: ${blocked.map(b => b.id).join(', ')}` : ''}`);
    const waiting = pendingReviews(ledger);
    if (waiting.length) {
      const req = waiting.filter(t => t.review === 'required').length;
      console.log(`🔎 Waiting for review: ${waiting.map(t => `${t.id}${t.review === 'required' ? '*' : ''}`).join(', ')}  (* = required; ${req}/${maxPendingRequired(ledger)} required slots used)`);
    }
    const cur = ledger.todo.find(t => t.next);
    if (cur) console.log(`🧭 ${cur.id}: risk=${cur.risk}, review=${cur.review}  →  node .ai/trigger-ledger-update.cjs --show=${cur.id}`);
    process.exit(0);
  }

  if (args.show) {
    const t = findItem(ledger, args.show);
    const list = (title, arr) => { if (arr && arr.length) { console.log(`\n${title}`); arr.forEach((x, i) => console.log(`  ${i + 1}. ${x}`)); } };
    console.log(`${t.id} — ${t.title}   [${t.status}]`);
    console.log(`risk: ${t.risk}   review after: ${t.review}${t.review_state ? ` (${t.review_state})` : ''}   depends on: ${(t.depends_on || []).join(', ') || '—'}`);
    console.log(`\nGOAL\n  ${t.goal}`);
    list('READ FIRST (refs + .ai/lessons.md + §24.17)', [...(t.refs || []), '.ai/lessons.md']);
    list('ACTIONS (in order)', t.actions);
    list('FILES', t.files);
    list('PITFALLS — mistakes already made or likely here', t.pitfalls);
    list('ACCEPTANCE (run each literally)', t.acceptance);
    list('SECURITY (plus §24.17)', t.security);
    list('VERIFY (in addition to pint, phpstan, full test suite)', t.verify);
    if (t.review !== 'none') list('THE REVIEWER WILL CHECK (so make these easy to see in your notes)', t.review_focus);
    process.exit(0);
  }

  if (flags.has('reviews')) {
    const waiting = pendingReviews(ledger);
    if (!waiting.length) { console.log('✅ No step is waiting for review.'); process.exit(0); }
    waiting.forEach(t => {
      console.log(`\n${t.id} — ${t.title}   [review ${t.review}, risk ${t.risk}]`);
      (t.review_focus || []).forEach(f => console.log(`   • ${f}`));
      (t.notes || []).filter(n => /REVIEW REQUESTED|flag/i.test(n)).forEach(n => console.log(`   ⚑ ${n}`));
    });
    process.exit(0);
  }

  if (args['flag-review']) {
    const t = findItem(ledger, args['flag-review']);
    if (!args.reason) { console.error('❌ --flag-review needs --reason="..."'); process.exit(1); }
    t.review_state = 'pending';
    if (t.review === 'none') t.review = 'recommended';
    if (!t.review_focus || !t.review_focus.length) t.review_focus = ['Check what the agent flagged (see the REVIEW REQUESTED note).'];
    addNote(t, `REVIEW REQUESTED: ${args.reason}`);
    saveOrDie(ledger, `🔎 ${t.id} flagged for review.`);
  }

  if (args['review-pass'] || args['review-fixed']) {
    const id = args['review-pass'] || args['review-fixed'];
    const t = findItem(ledger, id);
    if (t.review_state !== 'pending') { console.error(`❌ ${t.id} is not waiting for review.`); process.exit(1); }
    if (!args.notes || args.notes.length < 20) { console.error('❌ a review needs --notes="what was checked, what was changed" (≥ 20 chars)'); process.exit(1); }
    t.review_state = args['review-pass'] ? 'passed' : 'fixed';
    addNote(t, `REVIEW ${t.review_state.toUpperCase()}: ${args.notes}`);
    saveOrDie(ledger, `✅ ${t.id} review ${t.review_state}.`);
  }

  if (args.start) {
    const item = findItem(ledger, args.start);
    if (item.done) { console.error(`❌ ${item.id} is already done.`); process.exit(1); }
    if (!depsDone(ledger, item)) {
      const missing = item.depends_on.filter(d => !(ledger.todo.find(t => t.id === d) || {}).done);
      console.error(`❌ ${item.id} cannot start — unfinished dependencies: ${missing.join(', ')}`);
      process.exit(1);
    }
    const requiredWaiting = pendingReviews(ledger).filter(t => t.review === 'required');
    if (requiredWaiting.length >= maxPendingRequired(ledger)) {
      console.error(`❌ ${requiredWaiting.length} steps wait for a required review (${requiredWaiting.map(t => t.id).join(', ')}). Ask the reviewer to run them (--reviews) before starting more work.`);
      process.exit(1);
    }
    const other = ledger.todo.find(t => t.status === 'in_progress' && t.id !== item.id);
    if (other) { console.error(`❌ ${other.id} is already in progress — finish or block it first.`); process.exit(1); }
    item.status = 'in_progress';
    addNote(item, 'started');
    selectNext(ledger);
    saveOrDie(ledger, `▶️  ${item.id} in progress.`);
  }

  if (args.complete) {
    const item = findItem(ledger, args.complete);
    if (item.done) { console.error(`❌ ${item.id} is already done.`); process.exit(1); }
    if (!depsDone(ledger, item)) { console.error(`❌ ${item.id} has unfinished dependencies — cannot complete.`); process.exit(1); }
    const notes = args.notes || '';
    if (item.risk && item.risk !== 'routine') {
      if (notes.length < 120 || !/gate/i.test(notes) || !/test/i.test(notes)) {
        console.error(`❌ ${item.id} is ${item.risk}: --notes must say what was done, which tests ran and the security gate result (≥ 120 chars, mention "tests" and "gate").`);
        process.exit(1);
      }
    } else if (notes.length < 40) {
      console.error('❌ --notes must say what was done and which checks passed (≥ 40 chars).');
      process.exit(1);
    }
    item.done = true;
    item.status = 'done';
    item.completed_at = now();
    addNote(item, notes);
    if (args.flag) {
      item.review_state = 'pending';
      if (item.review === 'none') item.review = 'recommended';
      if (!item.review_focus || !item.review_focus.length) item.review_focus = ['Check what the agent flagged (see the REVIEW REQUESTED note).'];
      addNote(item, `REVIEW REQUESTED: ${args.flag}`);
    } else if (item.review && item.review !== 'none') {
      item.review_state = 'pending';
    }
    selectNext(ledger);
    const left = ledger.todo.filter(t => !t.done).length;
    const reviewNote = item.review_state === 'pending'
      ? `\n🔎 Review ${item.review === 'required' ? 'REQUIRED' : 'requested'} for ${item.id}: tell the user to have it reviewed (node .ai/trigger-ledger-update.cjs --reviews).`
        + `\n🛑 CLAUDE CHECK-POINT (see .ai/claude-checkpoints.md). STOP here, do not start the next step.`
        + `\n   If you are not Claude (Gemini, GPT, Codex, …) your last message to the user must end with exactly:`
        + `\n   STEP FINISHED — check now with Claude once, then go for the next step.`
      : '';
    saveOrDie(ledger, `✅ ${item.id} done — ${ledger.todo.length - left} done, ${left} remaining.${reviewNote}`);
  }

  if (args.block) {
    const item = findItem(ledger, args.block);
    if (!args.reason) { console.error('❌ --block needs --reason="..."'); process.exit(1); }
    item.status = 'blocked';
    item.done = false;
    addNote(item, `BLOCKED: ${args.reason}`);
    selectNext(ledger);
    saveOrDie(ledger, `⛔ ${item.id} blocked. Add a change_requests entry and tell the user.`);
  }

  if (args.unblock) {
    const item = findItem(ledger, args.unblock);
    item.status = 'todo';
    addNote(item, `unblocked${args.reason ? `: ${args.reason}` : ''}`);
    selectNext(ledger);
    saveOrDie(ledger, `🔓 ${item.id} unblocked.`);
  }
}

// ═════════════════════════════════════════════════════════════════
// MODE: --task-done   (cheap auto-save after a todo flips to done)
// ═════════════════════════════════════════════════════════════════
if (flags.has('task-done')) {
  const ledger = readLedger();
  if (!ledger) {
    console.error('❌ No .ai/ledger.json found. Run `--init` first.');
    process.exit(1);
  }
  const err = validateLedger(ledger);
  if (err) {
    console.error(`❌ Invalid ledger: ${err}`);
    process.exit(1);
  }
  writeLedger(ledger);
  const remaining = ledger.todo.filter(t => !t.done).length;
  const completed = ledger.todo.filter(t => t.done).length;
  console.log(`✅ ledger.json updated — ${completed} done, ${remaining} remaining`);
  if (ledger.current_task) {
    console.log(`⏭️  Next: Phase ${ledger.current_phase} — ${ledger.current_task.title}`);
  }
  process.exit(0);
}

// ═════════════════════════════════════════════════════════════════
// MODE: --append-progress   (user-commanded detailed save)
// ═════════════════════════════════════════════════════════════════
if (flags.has('append-progress')) {
  const ledger = readLedger();
  if (!ledger) {
    console.error('❌ No .ai/ledger.json found. Run `--init` first.');
    process.exit(1);
  }
  const err = validateLedger(ledger);
  if (err) {
    console.error(`❌ Invalid ledger: ${err}`);
    process.exit(1);
  }

  // Resolve files: explicit --files arg wins, else git scan since last_full_progress_save
  let files;
  if (args.files) {
    files = args.files.split(',').map(s => s.trim()).filter(Boolean).map(f => ({ file: f }));
  } else {
    const sinceIso = ledger.last_full_progress_save || ledger.last_saved
                  || new Date(Date.now() - 6 * 3600 * 1000).toISOString();
    files = gitChangedFilesSince(sinceIso);
  }

  appendProgressBlock({ ledger, notes: args.notes, files });
  ledger.last_full_progress_save = now();
  writeLedger(ledger);

  console.log(`✅ Appended progress block to .ai/progress.md`);
  console.log(`📁 ${files.length} file change(s) recorded`);
  console.log(`🔖 Current: Phase ${ledger.current_phase} — ${ledger.current_task?.title || '(no current task)'}`);
  process.exit(0);
}

// ═════════════════════════════════════════════════════════════════
// MODE: no flags   (manual interactive save from terminal)
// ═════════════════════════════════════════════════════════════════
console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
console.log('🖥️  LEDGER — MANUAL SAVE (interactive)');
console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

const ledger = readLedger();
if (!ledger) {
  console.error('❌ No .ai/ledger.json found.');
  console.error('   Run: node .ai/trigger-ledger-update.cjs --init');
  process.exit(1);
}

console.log(`📂 Project       : ${ledger.project}`);
console.log(`🔖 Current phase : ${ledger.current_phase}`);
console.log(`📌 Current task  : ${ledger.current_task?.title || '(none)'}`);
console.log(`✅ Done so far   : ${ledger.todo.filter(t => t.done).length} / ${ledger.todo.length}`);

const sinceIso = ledger.last_full_progress_save || ledger.last_saved
              || new Date(Date.now() - 6 * 3600 * 1000).toISOString();
const files = gitChangedFilesSince(sinceIso);
if (files.length > 0) {
  console.log(`\n📁 Files changed since last full save (${nowHuman()}):`);
  files.forEach(f => console.log(`   - ${f.file} (${f.status})`));
}

const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = q => new Promise(r => rl.question(q, a => r(a.trim())));

(async () => {
  const notes = await ask('\n💬 Brief notes about what was done (one or two sentences):\n   > ');
  rl.close();

  appendProgressBlock({ ledger, notes, files });
  ledger.last_full_progress_save = now();
  writeLedger(ledger);

  console.log(`\n✅ Saved.`);
  console.log(`   ledger.json   → last_full_progress_save updated`);
  console.log(`   progress.md   → block appended (${files.length} file change(s))`);
  process.exit(0);
})();
