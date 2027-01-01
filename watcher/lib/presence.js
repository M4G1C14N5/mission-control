'use strict';
// Who is ready and who is working, for the agents no detailed collector covers.
//
// The claude-code, antigravity and minimax-code collectors each report on one agent per
// harness (lib/agent-ids.js). Every other agent this watcher can start is observed here,
// on any harness, from two facts the machine already has:
//   - is its run there (systemd unit, tmux session)
//   - when did its tmux window last print something (a working harness keeps drawing)
// Only times are read, never what is on the screen. The dispatcher runs this on its own
// timer (collectors/dispatcher.js), so it needs no MC_COLLECTORS entry.

const { pickAgentId } = require('./agent-ids');
const harnesses = require('./harnesses');
const cfg = require('../../server/src/lib/mc-config');

const WORKING_MS = 60 * 1000;
const STARTING_MS = 2 * 60 * 1000;
const ENDED = /^(run ended|launch failed|stopped:)/;
const AGY = /^https:\/\/antigravity\.google\.com\//;

// The agents to observe: what this watcher may start, minus what a detailed collector
// already writes. OpenClaw agents live in the gateway, which only its collector can see. Pure.
function covered(rows, { dispatchable, collectors = cfg.list('MC_COLLECTORS', []), claudeUser = cfg.claudeUser(), host } = {}) {
  const on = (name) => !collectors.length || collectors.includes(name);
  const opts = (fallback, user = null) => ({ fallback, user, ...(host ? { host } : {}) });
  const taken = new Set([
    on('claude-code') && pickAgentId(rows, 'claude-code', opts('claude', claudeUser)),
    on('antigravity') && pickAgentId(rows, 'antigravity', opts('agy')),
    on('minimax-code') && pickAgentId(rows, 'minimax-code', opts('max')),
  ]);
  return rows.filter((a) => a.harness !== 'openclaw' && dispatchable(a) && !taken.has(a.id));
}

// The run behind a task: { unit, user, tmux } | { starting } | null (nothing recorded, or over). Pure.
function runOf(t, now) {
  if (!t || !t.dispatchedAt) return null;
  const info = t.dispatchInfo || '';
  if (!info) return now - t.dispatchedAt < STARTING_MS ? { starting: true } : null;
  if (ENDED.test(info)) return null;
  const h = harnesses.parseInfo(info);
  if (h) return h;
  return AGY.test(info) ? { unit: `mc-${t.id.slice(0, 8)}`, tmux: true, user: null } : null;
}

const minutes = (ms) => `${Math.max(1, Math.round(ms / 60000))} min`;

// What to show for one agent. seen: { alive: true | false | null (could not check), activity: ms | null }. Pure.
function presence(t, run, seen, now) {
  const base = { currentTask: null, sessionKey: null, lastError: null, runId: null };
  if (!run) return { ...base, status: 'idle', statusReason: 'no run going' };
  const on = { ...base, currentTask: t.title, sessionKey: run.unit || null };
  if (run.starting) return { ...on, status: 'thinking', statusReason: 'starting' };
  if (seen.alive === null) return { ...on, status: 'degraded', statusReason: `could not check its run${seen.error ? `: ${seen.error}` : ''}` };
  if (!seen.alive) return { ...base, status: 'idle', statusReason: 'its run has ended' };
  const quiet = seen.activity ? now - seen.activity : 0;
  const at = { lastEventAt: seen.activity || now };
  if (t.askedAt) return { ...on, ...at, status: 'waiting', statusReason: "waiting for the owner's answer" };
  if (quiet < WORKING_MS) return { ...on, ...at, status: 'thinking', statusReason: 'working' };
  return { ...on, ...at, status: 'idle', statusReason: `session open, quiet for ${minutes(quiet)}` };
}

// Last output per tmux session of one user: Map(name -> ms). No tmux server = no sessions.
async function tmuxActivity(user, exec = harnesses.realExec) {
  const args = ['-L', 'mc', 'list-windows', '-a', '-F', '#{session_name} #{window_activity}'];
  const r = harnesses.sameUser(user) ? await exec('tmux', args, { timeout: 8000 }) : await exec('sudo', ['-n', '-u', user, 'tmux', ...args], { timeout: 8000 });
  const out = new Map();
  if (r.code !== 0) {
    if (/no server running|error connecting/.test(r.stderr || '')) return out;
    throw new Error(String(r.stderr || `tmux exited ${r.code}`).trim().slice(0, 120));
  }
  for (const line of r.stdout.split('\n')) {
    const m = /^(\S+) (\d+)$/.exec(line.trim());
    if (m) out.set(m[1], Math.max(out.get(m[1]) || 0, Number(m[2]) * 1000));
  }
  return out;
}

// One pass. Returns [{ id, fields }].
async function observe({ agents, tasks, now, dispatchable, exec = harnesses.realExec, collectors, host }) {
  const byUser = new Map();
  const sessions = (user) => {
    const key = user || '';
    if (!byUser.has(key)) byUser.set(key, tmuxActivity(user, exec).then((map) => ({ map }), (err) => ({ error: err.message })));
    return byUser.get(key);
  };
  const look = async (run) => {
    if (run.tmux) {
      const { map, error } = await sessions(run.user);
      if (error) return { alive: null, error };
      return { alive: map.has(run.unit), activity: map.get(run.unit) || null };
    }
    const state = await harnesses.unitState(run, exec);
    // A headless run prints only at the end, so being alive is all it says.
    return { alive: state === 'unknown' ? null : ['active', 'activating'].includes(state), activity: null };
  };
  return Promise.all(covered(agents, { dispatchable, ...(collectors ? { collectors } : {}), host }).map(async (a) => {
    const [found] = tasks.filter((t) => t.agentId === a.id).map((t) => ({ t, run: runOf(t, now) })).filter((x) => x.run).sort((x, y) => y.t.dispatchedAt - x.t.dispatchedAt);
    const { t, run } = found || {};
    const seen = run && !run.starting ? await look(run).catch((err) => ({ alive: null, error: err.message })) : {};
    return { id: a.id, fields: { runtime: a.harness, ...presence(t, run, seen, now) } };
  }));
}

module.exports = { covered, runOf, presence, tmuxActivity, observe };
