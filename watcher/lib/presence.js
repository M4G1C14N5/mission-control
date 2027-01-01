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
//
// An agent with a detailed collector is observed here too while that collector can't tell:
// its run is on another of its harnesses, or another agent's run is on the watched one.

const { pickAgentId } = require('./agent-ids');
const harnesses = require('./harnesses');
const cfg = require('../../server/src/lib/mc-config');
const { runsOn } = require('../../server/src/lib/agent-harness');
const { resolveModel } = require('../../server/src/lib/agent-model');

const WORKING_MS = 60 * 1000;
const STARTING_MS = 2 * 60 * 1000;
const ENDED = /^(run ended|launch failed|stopped:)/;
const AGY = /^https:\/\/antigravity\.google\.com\//;

// What each detailed collector reports on: [{ harness, user, id }], user = whose processes it sees
// (null = the watcher's own). Pure.
function collectorAgents(rows, { collectors = cfg.list('MC_COLLECTORS', []), claudeUser = cfg.claudeUser(), host } = {}) {
  return [['claude-code', 'claude', claudeUser], ['antigravity', 'agy', null], ['minimax-code', 'max', null]]
    .filter(([harness]) => !collectors.length || collectors.includes(harness))
    .map(([harness, fallback, user]) => ({ harness, user, id: pickAgentId(rows, harness, { fallback, user, ...(host ? { host } : {}) }) }));
}

// The agents only the dispatcher can observe: what this watcher may start, minus what a detailed
// collector writes. OpenClaw agents live in the gateway, which only its collector can see. Pure.
function covered(rows, { dispatchable, ...opts } = {}) {
  const taken = new Set(collectorAgents(rows, opts).map((c) => c.id));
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

const sameUnixUser = (a, b) => (a || harnesses.me()) === (b || harnesses.me());

// One pass. Returns [{ id, fields, standIn? }]; standIn is the one agent whose run a collector
// takes for this agent's.
async function observe({ agents, tasks, now, dispatchable, exec = harnesses.realExec, ...opts }) {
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
  const mine = agents.filter((a) => a.harness !== 'openclaw' && dispatchable(a));
  const byId = Object.fromEntries(mine.map((a) => [a.id, a]));
  const seen = await Promise.all(mine.map(async (a) => {
    const [found] = tasks.filter((t) => t.agentId === a.id).map((t) => ({ t, run: runOf(t, now) })).filter((x) => x.run).sort((x, y) => y.t.dispatchedAt - x.t.dispatchedAt);
    if (!found) return { id: a.id };
    const as = runsOn(a, found.t.harness) || a;
    const look1 = found.run.starting ? {} : await look(found.run).catch((err) => ({ alive: null, error: err.message }));
    return { id: a.id, ...found, as, seen: look1, going: Boolean(found.run.starting || look1.alive) };
  }));
  const shown = new Map(covered(agents, { dispatchable, ...opts }).map((a) => [a.id, null]));
  for (const c of collectorAgents(agents, opts)) {
    if (!byId[c.id]) continue;
    const on = seen.filter((s) => s.going && s.as.harness === c.harness && sameUnixUser(s.as.unixUser, c.user));
    const own = seen.find((s) => s.id === c.id);
    const others = on.filter((s) => s.id !== c.id);
    if (others.length) shown.set(c.id, others.length === 1 && own.as?.harness !== c.harness ? others[0].id : null);
    else if (own.going && own.as.harness !== c.harness) shown.set(c.id, null);
  }
  return seen.filter((s) => shown.has(s.id)).map((s) => ({
    id: s.id,
    standIn: shown.get(s.id),
    fields: {
      runtime: (s.as || byId[s.id]).harness,
      model: s.run ? resolveModel(s.t, byId).model : null,
      ...presence(s.t, s.run, s.seen || {}, now),
    },
  }));
}

module.exports = { collectorAgents, covered, runOf, presence, tmuxActivity, observe };
