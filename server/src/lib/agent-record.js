'use strict';
/**
 * Agent records (MC task 769bc310): who an agent is and how the dispatcher starts it.
 *
 * An AgentState row with a `harness` is a dispatchable agent. The harness says which
 * launcher starts it (watcher/lib/harnesses.js); the rest says as whom and where:
 *   name (nickname), id, role (one line)  -> the brief's "You are <name> (<id>), <role>"
 *   harness, defaultModel, unixUser, workdir, extraArgs, harnessConfig, instructions, host
 * Rows without a harness (the owner, retired agents) are board-only and never dispatched.
 *
 * Everything here is pure (no I/O) so the CLI, the API and the watcher share one check.
 */

const HARNESSES = Object.freeze({
  'claude-code': { label: 'Claude Code', bin: 'claude' },
  'minimax-code': { label: 'MiniMax Code', bin: 'mcode' },
  antigravity: { label: 'Antigravity', bin: 'agy' },
  openclaw: { label: 'OpenClaw (relay to a gateway agent)', bin: 'openclaw' },
  custom: { label: 'Custom command', bin: null },
});
const HARNESS_IDS = Object.freeze(Object.keys(HARNESSES));
// Antigravity CLI --mode values (from `agy --help`; never --dangerously-skip-permissions).
const AGY_MODES = Object.freeze(['auto', 'accept-edits', 'plan']);
const DEFAULT_AGY_MODE = 'auto';
// The robots an agent can have as its picture (drawn in src/components/robots.tsx).
const PICTURES = Object.freeze(['welder', 'painter', 'titan', 'scholar', 'lookout', 'tinker', 'operator']);

const ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const UNIX_USER = /^[a-z_][a-z0-9_-]{0,31}$/;
const HOST = /^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/;
// Characters that would let a value escape its place on the launcher's command line.
const SHELL_META = /[;&|`$<>\\\n\r"']/;
const ONE_LINE = /[\n\r]/;

// "Ada Lovelace!" -> "ada-lovelace". Pure.
function slugify(name) {
  const s = String(name || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return s || 'agent';
}

// The first of slug, slug-2, slug-3, ... not in `taken`. Pure.
function freeId(slug, taken) {
  const set = new Set(taken);
  if (!set.has(slug)) return slug;
  for (let i = 2; ; i++) {
    const c = `${slug.slice(0, 36)}-${i}`;
    if (!set.has(c)) return c;
  }
}

const validId = (id) => typeof id === 'string' && ID.test(id);

// Check the record fields a caller wants to set. Returns { data } (only the given keys,
// cleaned; '' / null clear a field) or { error }. Pure.
function validateAgentFields(input = {}) {
  const data = {};
  const err = (m) => ({ error: m });
  const has = (k) => Object.prototype.hasOwnProperty.call(input, k) && input[k] !== undefined;
  const text = (k) => (input[k] === null ? '' : String(input[k]).trim());

  if (has('name')) {
    const v = text('name');
    if (!v || v.length > 60 || ONE_LINE.test(v)) return err('nickname: one line, 1-60 characters');
    data.name = v;
  }
  if (has('role')) {
    const v = text('role');
    if (v.length > 200 || ONE_LINE.test(v)) return err('role: one line, at most 200 characters');
    data.role = v || null;
  }
  if (has('emoji')) {
    const v = text('emoji');
    if (v.length > 16) return err('emoji: at most 16 characters');
    data.emoji = v || null;
  }
  if (has('picture')) {
    const v = text('picture');
    if (v && !PICTURES.includes(v)) return err(`picture: one of ${PICTURES.join(', ')}`);
    data.picture = v || null;
  }
  if (has('harness')) {
    const v = text('harness');
    if (v && !HARNESS_IDS.includes(v)) return err(`harness: one of ${HARNESS_IDS.join(', ')}`);
    data.harness = v || null;
  }
  if (has('unixUser')) {
    const v = text('unixUser');
    if (v && !UNIX_USER.test(v)) return err(`Unix user "${v}" is not a valid user name`);
    data.unixUser = v || null;
  }
  if (has('workdir')) {
    const v = text('workdir');
    if (v && (!v.startsWith('/') || SHELL_META.test(v) || v.length > 300)) {
      return err('working folder: an absolute path (no quotes, $, ;, |, &, <, > or backslashes)');
    }
    data.workdir = v ? v.replace(/(.)\/+$/, '$1') : null;
  }
  if (has('extraArgs')) {
    const v = text('extraArgs');
    if (v.length > 500 || SHELL_META.test(v)) return err('extra args: plain arguments only (no quotes, $, ;, |, &, <, > or backslashes)');
    data.extraArgs = v || null;
  }
  if (has('instructions')) {
    const v = input.instructions === null ? '' : String(input.instructions).trim();
    if (v.length > 4000) return err('instructions: at most 4000 characters');
    data.instructions = v || null;
  }
  if (has('host')) {
    const v = text('host');
    if (v && !HOST.test(v)) return err(`host "${v}" is not a valid hostname`);
    data.host = v || null;
  }
  for (const k of ['needsApproval', 'canApprove', 'toolLock']) {
    if (!has(k)) continue;
    const v = input[k];
    if (v === null || v === '') data[k] = null;
    else if (v === true || v === 'true' || v === '1' || v === 1) data[k] = true;
    else if (v === false || v === 'false' || v === '0' || v === 0) data[k] = false;
    else return err(`${k}: boolean (true or false)`);
  }
  if (has('harnessConfig')) {
    const c = input.harnessConfig;
    if (c === null || c === '') {
      data.harnessConfig = null;
    } else if (typeof c !== 'object' || Array.isArray(c)) {
      return err('harnessConfig must be an object');
    } else {
      const out = {};
      for (const [k, v] of Object.entries(c)) {
        if (!['command', 'models', 'project', 'session', 'headless', 'mode'].includes(k)) return err(`harnessConfig: unknown key "${k}"`);
        if (k === 'headless') {
          if (v === true || v === 'true' || v === '1' || v === 1) out.headless = true;
          else if (v === false || v === 'false' || v === '0' || v === 0 || v === '' || v == null) { /* default: interactive tmux */ }
          else return err('harnessConfig.headless: boolean (true or false)');
          continue;
        }
        if (k === 'mode') {
          const s = String(v == null ? '' : v).trim();
          if (!s) continue; // unset reverts to default ('auto')
          if (!AGY_MODES.includes(s)) return err(`harnessConfig.mode: one of ${AGY_MODES.join(', ')}`);
          out.mode = s;
          continue;
        }
        const s = String(v == null ? '' : v).trim();
        if (s.length > 1000 || ONE_LINE.test(s)) return err(`harnessConfig.${k}: one line, at most 1000 characters`);
        if (k !== 'command' && k !== 'models' && SHELL_META.test(s)) return err(`harnessConfig.${k}: no shell characters`);
        if (s) out[k] = s;
      }
      data.harnessConfig = Object.keys(out).length ? out : null;
    }
  }
  return { data };
}

// A record that the dispatcher can start must say how. Pure. Returns an error or null.
function dispatchProblem(agent) {
  if (!agent || !agent.harness) return 'no harness';
  if (agent.harness === 'custom' && !(agent.harnessConfig && agent.harnessConfig.command)) return 'custom harness without a command template';
  return null;
}

// Board-only rows, plus the dispatchable ones. Pure.
const isDispatchable = (agent) => !dispatchProblem(agent);

// True when a CLI harness (claude-code, minimax-code, custom) is configured to run headless
// without a tmux session; interactive tmux is the default. Pure.
function isHeadless(agent) {
  return Boolean(agent && ['claude-code', 'minimax-code', 'custom'].includes(agent.harness) && agent.harnessConfig && agent.harnessConfig.headless);
}

// Antigravity execution mode (--mode); defaults to 'auto' when unset. Pure.
function agyMode(agent) {
  const m = agent && agent.harnessConfig && typeof agent.harnessConfig === 'object' ? agent.harnessConfig.mode : null;
  return typeof m === 'string' && AGY_MODES.includes(m) ? m : DEFAULT_AGY_MODE;
}

// Public view of a record for the CLI and the API (no secrets live here; all fields are safe).
const RECORD_FIELDS = ['id', 'name', 'emoji', 'picture', 'role', 'status', 'statusReason', 'defaultModel', 'harness', 'unixUser', 'workdir',
  'extraArgs', 'harnessConfig', 'instructions', 'host', 'needsApproval', 'canApprove', 'harnesses', 'toolLock', 'observedAt', 'currentTask'];

module.exports = { HARNESSES, HARNESS_IDS, AGY_MODES, DEFAULT_AGY_MODE, PICTURES, slugify, freeId, validId, validateAgentFields, dispatchProblem, isDispatchable, isHeadless, agyMode, RECORD_FIELDS };
