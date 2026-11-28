'use strict';
// Max run reports: when a dispatched Max (MiniMax Code) run ends, completed or not,
// Tom gets a short summary as a Discord DM from the bot, and the same text is logged in
// Mission Control's Chat tab (sender "max"). Driven by the dispatcher's 15 s pass, so
// the DM lands well within a minute of the run ending. It only reads Mission Control
// and ~/.mc-dispatch; it never starts an agent and never triggers runRelay.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { redact } = require('../lib/redact');

const STORE_KEY = 'max-reports';
const KEEP_MS = 7 * 24 * 3600 * 1000;
// A task Max already completed, whose run is still wrapping up after this long, is reported anyway.
const DONE_GRACE_MS = 5 * 60 * 1000;

// The last JSON object in an mcode exec --output-format json file, or the raw / typescript text when
// mcode ran in interactive tmux or failed before printing JSON. Pure; unit-tested.
function stripAnsi(s) {
  return String(s || '')
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\r/g, '');
}

function parseMaxOutput(text) {
  const raw = String(text || '').trim();
  if (!raw) return { status: 'no output', output: '', error: null };
  const lines = raw.split('\n').filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const j = JSON.parse(lines[i]);
      if (j && typeof j === 'object' && j.status) {
        return { status: String(j.status), output: String(j.output || ''), error: j.error && j.error.message ? String(j.error.message) : null, durationMs: j.durationMs || null };
      }
    } catch {
      /* not JSON */
    }
  }
  const clean = stripAnsi(raw).split('\n').map((l) => l.trim()).filter((l) => l && !/^Script (started|done) on /.test(l));
  if (/^Script started on /m.test(raw)) {
    return { status: 'succeeded', output: clean.slice(-20).join('\n'), error: null };
  }
  return { status: 'failed', output: '', error: clean.slice(-2).join(' ') };
}

// URLs worth showing (PRs, repos, deployed hosts). No query strings or userinfo, which is
// where tokens hide. Pure; unit-tested.
function artifactsFrom(...texts) {
  const out = [];
  for (const t of texts) {
    for (const m of String(t || '').matchAll(/https:\/\/[^\s<>()[\]"'`]+/g)) {
      const [hostPart] = m[0].slice(8).split('/');
      if (hostPart.includes('@')) continue; // userinfo: may carry a password
      const url = m[0].split(/[?#]/)[0].replace(/[.,;:)/]+$/, '');
      if (!/^https:\/\/[A-Za-z0-9.-]+(?::\d+)?(?:\/[A-Za-z0-9._~%/-]*)?$/.test(url)) continue;
      if (!out.includes(url) && !/cloudflareaccess\.com|antigravity\.google\.com/.test(url)) out.push(url);
    }
  }
  const prs = out.filter((u) => /github\.com\/.+\/pull\/\d+$/.test(u));
  return [...prs, ...out.filter((u) => !prs.includes(u))].slice(0, 5);
}

// Lines under a heading such as "Open items", "Blocked", "Not done". Pure.
function blockersFrom(output) {
  const lines = String(output || '').split('\n');
  const found = [];
  let inSection = false;
  for (const line of lines) {
    if (/^\s*#{1,4}\s/.test(line) || /^\s*\*\*[^*]+\*\*\s*$/.test(line)) {
      inSection = /open items|blocke|not done|needs? (tom|a decision|your)|decision needed|follow[- ]?ups?/i.test(line);
      continue;
    }
    const item = line.trim().replace(/^[-*]\s*/, '');
    // Link-only lines belong to the artifacts list.
    if (inSection && item && !/^(?:[\w ]{1,20}:\s*)?(?:\[[^\]]*\]\()?https?:\/\//.test(item)) found.push(item);
  }
  return found;
}

function firstParagraph(output) {
  const p = String(output || '').split(/\n\s*\n/).map((s) => s.trim()).find((s) => s && !/^#/.test(s));
  return p || '';
}

// The report for one ended Max run. task: Mission row; run: parseMaxOutput() result.
// Returns { title, severity, description, ok }. Pure; unit-tested.
function buildReport(task, run, { mcUrl = require('../../server/src/lib/mc-config').publicUrl() } = {}) {
  const done = task.status === 'completed';
  const ok = done && (run.status === 'succeeded' || run.status === 'completed');
  const outcome = done
    ? (ok ? 'completed' : `task completed, but the run ended with status ${run.status}`)
    : task.status === 'failed' ? 'task marked failed' : `run ended, task left ${task.status}`;
  const lines = [`**Outcome:** ${outcome}${run.durationMs ? ` (${Math.round(run.durationMs / 60000)} min)` : ''}`];
  const summary = firstParagraph(run.output);
  if (summary) lines.push(`**Summary:** ${redact(summary, 400)}`);
  const arts = artifactsFrom(run.output, task.result);
  if (arts.length) lines.push(`**Artifacts:**\n${arts.map((u) => `- ${u}`).join('\n')}`);
  const blockers = [];
  if (run.error) blockers.push(run.error);
  if (task.status === 'failed' && task.result) blockers.push(task.result);
  blockers.push(...blockersFrom(run.output));
  if (blockers.length) lines.push(`**Blockers / open items:**\n${blockers.slice(0, 4).map((b) => `- ${redact(b, 220)}`).join('\n')}`);
  else if (!ok) lines.push('**Blockers:** none reported; check the run output.');
  lines.push(`Task ${task.id.slice(0, 8)}: ${mcUrl}/missions`);
  return {
    ok,
    agentId: task.agentId || 'max',
    title: `${ok ? '✅' : '⚠️'} ${task.agentName || (!task.agentId || task.agentId === 'max' ? 'Max' : task.agentId)} ${ok ? 'finished' : 'did not finish'}: ${redact(task.title, 180)}`,
    severity: ok ? 'success' : 'warn',
    description: lines.join('\n\n').slice(0, 3500),
  };
}

// Which dispatched Max runs have ended and still need a report. Pure; unit-tested.
// tasks: Mission rows for max; unitState(unit) -> 'active' | ...; reported: { [id]: ts }
function dueReports(tasks, { since, reported, unitState, now = Date.now(), headlessUnit, agentIds = ['max'] }) {
  const due = [];
  for (const t of tasks) {
    if (!agentIds.includes(t.agentId) || !t.dispatchedAt || t.dispatchedAt < since || reported[t.id]) continue;
    const info = t.dispatchInfo || '';
    if (!info) continue; // still launching
    let ended;
    if (/^launch failed|^run ended/.test(info)) ended = true;
    else {
      const h = headlessUnit(info);
      if (!h) continue;
      const state = unitState(h.unit);
      ended = state === 'inactive' || state === 'failed'; // 'unknown' (systemctl error) waits for the next pass
      if (!ended && (t.status === 'completed' || t.status === 'failed') && t.completedAt && now - t.completedAt > DONE_GRACE_MS) ended = true;
    }
    if (ended) due.push(t);
  }
  return due;
}

// mc: McDb (watcher/lib/mcdb.js); state lives in DataStore[STORE_KEY].
async function loadState(mc, now) {
  // First run: only report runs dispatched from now on (no backlog of old reports).
  const s = await mc.query('getOrInitData', { key: STORE_KEY, value: { since: now, reported: {} } });
  return { since: s.since, reported: s.reported || {} };
}

async function saveState(mc, state, now) {
  for (const [id, ts] of Object.entries(state.reported)) if (now - ts > KEEP_MS) delete state.reported[id];
  await mc.exec([{ op: 'saveData', args: { key: STORE_KEY, value: state } }]);
}

// The Chat tab entry: one finished chat holding Max's report, so it shows next to the
// agent chat relays. Written directly; runRelay is never involved.
async function logChat(mc, report, now) {
  const chatId = crypto.randomUUID();
  await mc.exec([{ op: 'addChat', args: { id: chatId, title: report.title.slice(0, 120), sender: report.agentId || 'max', content: `${report.title}\n\n${report.description}`, at: now } }]);
  return chatId;
}

function readRunOutput(home, task) {
  try {
    return fs.readFileSync(path.join(home, '.mc-dispatch', `${task.agentId || 'max'}-${task.id.slice(0, 8)}.json`), 'utf8');
  } catch {
    return '';
  }
}

module.exports = { parseMaxOutput, artifactsFrom, blockersFrom, buildReport, dueReports, loadState, saveState, logChat, readRunOutput, STORE_KEY };
