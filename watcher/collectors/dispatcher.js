'use strict';
// Dispatcher: turns Mission Control tasks into work. For each to-do task assigned to an
// agent whose record has a harness (MC task 769bc310) it starts that agent with the one
// brief template, through the harness's launcher (watcher/lib/harnesses.js), within these
// guardrails (docs/WATCHER_CONTRACT.md, "Dispatcher"):
//   - Work for a coding agent that the owner (MC_OWNER_*) didn't create (an OpenClaw agent, the API,
//     intake) waits for their approval: the Approve button in Mission Control, `mc task
//     approve`, or (with Discord set up) a check-mark reaction from MC_OWNER_DISCORD_ID on
//     the #alerts request.
// Config (deploy/.env.example): MC_OWNER_ID is required (checked at watcher start);
// DISCORD_CHANNEL_ALERTS + MC_OWNER_DISCORD_ID + a bot token enable reaction approvals.
// MC_DISPATCH_AGENTS limits who gets started; agents with a `host` are only started by
// the watcher on that host.
//   - One dispatched task per agent at a time, and not while the agent is busy.
//   - At most DISPATCH_DAILY_CAP (10) automatic starts per agent per day (MC_TIMEZONE).
//   - None while starting is turned off on the Settings page. Everything else here goes on.
//   - Only tasks created after the dispatcher was first enabled (no backlog surprises).
// Every session runs in its own systemd unit, so restarting the watcher never kills it.

const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');

const run = promisify(execFile);
const REPO = path.resolve(__dirname, '../..');
const { notifyLane } = require('../../server/src/lib/lane-notify.js');
// modelHint / resolveModel: task "Model:" line > agent default > harness default (MC task 401e8d2b).
const { modelHint, resolveModel } = require('../../server/src/lib/agent-model.js');
// The harnesses an agent may use, and which of them ask the owner each time.
const { allOf, asks, label, listKey, runsOn } = require('../../server/src/lib/agent-harness.js');
const maxReport = require('./max-report');
const cfg = require('../../server/src/lib/mc-config.js');
const harnesses = require('../lib/harnesses.js');
const { observe } = require('../lib/presence.js');
const { isDispatchable } = require('../../server/src/lib/agent-record.js');

const EVERY_MS = 15 * 1000;
const REACTIONS_EVERY_MS = 30 * 1000;
const dailyCap = () => Number(cfg.get('DISPATCH_DAILY_CAP')) || 10;
// Settings page, "Starting agents".
const startsPaused = () => cfg.get('MC_STARTS_PAUSED') === '1';
const reactionsOff = () => cfg.get('MC_REACTIONS_OFF') === '1';
const BUSY = new Set(['tool', 'thinking', 'stuck']);
const WATCH_EVERY_MS = 10 * 1000; // agents no detailed collector covers (lib/presence.js)
const PROBE_EVERY_MS = 6 * 3600 * 1000; // live model lists + harness health per agent
const HOME = require('node:os').homedir();
const HOSTNAME = require('node:os').hostname();
// Deployment values, read when used (all in deploy/.env.example).
const ALERTS_CHANNEL = () => cfg.discordChannel('alerts');
const OWNER_DISCORD_ID = () => cfg.ownerDiscordId();
const OWNER = () => cfg.ownerName();
const OWNER_ID = () => cfg.required('MC_OWNER_ID', "the human operator's agent id in Mission Control");
const MC_URL = () => cfg.publicUrl();
const OPENCLAW = () => cfg.openclawBin();
const REQUIRED = ['MC_OWNER_ID'];

// Agents this watcher may start: the record has a harness (and, for custom, a command),
// its host is this box (or unset), and MC_DISPATCH_AGENTS (if set) lists it. Pure.
function dispatchable(agent, { host = HOSTNAME, only = cfg.list('MC_DISPATCH_AGENTS', []) } = {}) {
  if (!agent || !isDispatchable(agent)) return false;
  if (agent.host && agent.host !== host) return false;
  return !only.length || only.includes(agent.id);
}

const short = (id) => id.slice(0, 8);

// The transient unit behind a headless run, from a task's dispatchInfo. Pure; unit-tested.
// (Kept for max-report; harnesses.parseInfo has the details.)
function headlessUnit(info) {
  const h = harnesses.parseInfo(info);
  return h ? { unit: h.unit, agent: h.agent, system: h.system, user: h.user } : null;
}

const stopPlan = (t, now = Date.now()) => harnesses.stopPlan(t, now);

// Model for a dispatched task: the task's own (Mission.model, or a "Model: <id>" line in an older
// task), else the agent's default model on the harness the task uses, else the harness
// default. See server/src/lib/agent-model.js; pass() resolves it into t.model before launching.

// Start of the current day in timeZone (default MC_TIMEZONE), for the daily cap.
function localDayStart(now = Date.now(), timeZone = cfg.timezone()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(now)).map((x) => [x.type, x.value]));
  const sinceMidnight = ((Number(p.hour) * 60 + Number(p.minute)) * 60 + Number(p.second)) * 1000;
  return now - sinceMidnight - (now % 1000);
}

// Which to-do tasks may start now. Pure; unit-tested.
// tasks: rows with id, agentId, status, approval, createdAt, approvedAt, dispatchedAt
// agents: { [id]: agent record with status }, active: Set of agentIds with a dispatched task still open,
// startedToday: { [agentId]: n }
function eligible(tasks, { enabledAt, agents, active, startedToday, cap = dailyCap(), paused = startsPaused(), canStart = (a) => dispatchable(agents[a]) }) {
  const picked = new Set();
  const out = [];
  if (paused) return out;
  for (const t of [...tasks].sort((a, b) => a.createdAt - b.createdAt)) {
    const a = t.agentId;
    if (!canStart(a) || t.status !== 'pending' || t.dispatchedAt) continue;
    // Never idea / blocked / stopped (only pending passes the check above). Older tasks
    // count once the owner approved them after the dispatcher was enabled (approved ideas).
    if (t.createdAt < enabledAt && !(t.approvedAt && t.approvedAt >= enabledAt)) continue;
    if (t.approval === 'needed' || t.approval === 'rejected') continue;
    if (asks(agents[a], t.harness) && t.approval !== 'approved') continue;
    if (picked.has(a) || active.has(a)) continue;
    if (agents[a] && BUSY.has(agents[a].status)) continue;
    if ((startedToday[a] || 0) >= cap) continue;
    picked.add(a);
    out.push(t);
  }
  return out;
}

// The brief a task's agent gets (one template for every agent; harnesses.buildBrief).
function briefFor(t, agent = { id: t.agentId }) {
  return harnesses.buildBrief(agent, t);
}

let botToken = null;
let botTokenAt = 0;
// DISCORD_BOT_TOKEN from the config, else the OpenClaw Bitwarden helper (MC_BW_GET,
// default ~/.openclaw/bin/bw-get.sh, with the session in ~/.openclaw/bw-session).
async function discordToken() {
  const direct = cfg.get('DISCORD_BOT_TOKEN');
  if (direct) return direct;
  if (botToken && Date.now() - botTokenAt < 3600 * 1000) return botToken;
  // No bot token and no OpenClaw Bitwarden helper: approvals only via the UI / mc (no reactions).
  if (!fs.existsSync(cfg.get('MC_BW_SESSION_FILE') || path.join(HOME, '.openclaw/bw-session'))) return null;
  const req = JSON.stringify({ protocolVersion: 1, provider: 'bw', ids: ['discord-bot-token'] });
  const out = await new Promise((resolve, reject) => {
    const p = spawn(cfg.get('MC_BW_GET') || path.join(HOME, '.openclaw/bin/bw-get.sh'), [], {
      env: { ...process.env, BW_SESSION: fs.readFileSync(cfg.get('MC_BW_SESSION_FILE') || path.join(HOME, '.openclaw/bw-session'), 'utf8').trim() },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    let s = '';
    p.stdout.on('data', (c) => (s += c));
    p.on('exit', () => resolve(s));
    p.on('error', reject);
    p.stdin.end(req);
  });
  botToken = JSON.parse(out).values['discord-bot-token'] || null;
  botTokenAt = Date.now();
  return botToken;
}

function discordGet(pathname, token) {
  return new Promise((resolve) => {
    const req = https.get({ host: 'discord.com', path: `/api/v10${pathname}`, headers: { Authorization: `Bot ${token}`, 'User-Agent': 'mission-control-dispatcher (1.0)' }, timeout: 10000 }, (res) => {
      let b = '';
      res.on('data', (c) => (b += c));
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, json: JSON.parse(b) });
        } catch {
          resolve({ status: res.statusCode, json: null });
        }
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve({ status: 0, json: null }));
  });
}

function discordPost(pathname, token, body) {
  const data = JSON.stringify(body);
  return new Promise((resolve) => {
    const req = https.request({ method: 'POST', host: 'discord.com', path: `/api/v10${pathname}`, timeout: 10000, headers: {
      Authorization: `Bot ${token}`, 'User-Agent': 'mission-control-dispatcher (1.0)', 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data),
    } }, (res) => {
      let b = '';
      res.on('data', (c) => (b += c));
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, json: JSON.parse(b) });
        } catch {
          resolve({ status: res.statusCode, json: null });
        }
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve({ status: 0, json: null }));
    req.end(data);
  });
}

// A DM to the owner (MC_OWNER_DISCORD_ID) from the bot. Bot API first (fast); `openclaw message send` as the fallback
// (slow, ~40 s, but uses the gateway's own Discord account). Returns how it was sent.
async function dmOwner(report) {
  const embed = { title: report.title.slice(0, 256), description: report.description, color: report.ok ? 0x2ecc71 : 0xf1c40f, timestamp: new Date().toISOString() };
  try {
    const token = await discordToken();
    if (token) {
      const ch = await discordPost('/users/@me/channels', token, { recipient_id: OWNER_DISCORD_ID() });
      if (ch.status === 200 && ch.json && ch.json.id) {
        const msg = await discordPost(`/channels/${ch.json.id}/messages`, token, { embeds: [embed], allowed_mentions: { parse: [] } });
        if (msg.status === 200) return `bot DM ${msg.json && msg.json.id}`;
        throw new Error(`message HTTP ${msg.status}`);
      }
      throw new Error(`DM channel HTTP ${ch.status}`);
    }
    throw new Error('no bot token');
  } catch (err) {
    const text = `**${report.title}**\n\n${report.description}`.slice(0, 1900);
    await run(OPENCLAW(), ['message', 'send', '--channel', 'discord', '--target', `user:${OWNER_DISCORD_ID()}`, '-m', text], { timeout: 120000 });
    return `openclaw DM (bot API: ${err.message})`;
  }
}

async function reactedByOwner(messageId, emoji, token) {
  const r = await discordGet(`/channels/${ALERTS_CHANNEL()}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}?limit=100`, token);
  return r.status === 200 && Array.isArray(r.json) && r.json.some((u) => u && u.id === OWNER_DISCORD_ID());
}

async function agySessions() {
  try {
    const { stdout } = await run('tmux', ['-L', 'mc', 'ls', '-F', '#{session_name}'], { timeout: 10000 });
    return stdout.split('\n').filter((s) => /^mc-[0-9a-f]{8}$|^mc-[a-z0-9][a-z0-9_-]*?-[0-9a-f]{4,8}-\d+$/.test(s));
  } catch {
    return []; // no tmux server: nothing to close
  }
}

function prefixFromSession(name) {
  const m = /^mc-([0-9a-f]{8})$/.exec(name);
  if (m) return m[1];
  const m2 = /^mc-[a-z0-9][a-z0-9_-]*?-([0-9a-f]{4,8})-\d+$/.exec(name);
  return m2 ? m2[1] : name.slice(3);
}

class DispatcherCollector {
  constructor(mc, log) {
    this.mc = mc;
    this.log = log;
    this.lastRun = 0;
    this.lastReactions = 0;
    this.busy = false;
    this.launching = new Set();
  }

  // Dispatcher bookkeeping on one task, written at once (not batched with the pass).
  setMission(id, fields) {
    return this.mc.exec([{ op: 'updateMission', args: { id, fields } }]);
  }

  async checkHeadlessRuns(agents, tasks, now) {
    // Agy sessions stay open, so a stalled one (e.g. Antigravity network errors) never
    // "ends": alert once when its task is open and the agent has been idle for 20 minutes.
    for (const t of tasks) {
      if (!/^https:\/\/antigravity\.google\.com\//.test(t.dispatchInfo || '') || /stalled/.test(t.dispatchInfo)) continue;
      if (t.askedAt || t.answeredAt) continue; // it asked the owner and waits: quiet on purpose
      const agy = agents[t.agentId];
      const quietFor = now - Math.max(t.dispatchedAt || 0, (agy && agy.lastEventAt) || 0);
      if (agy && agy.status === 'idle' && quietFor > 20 * 60 * 1000) {
        const link = t.dispatchInfo.split(' ')[0];
        await this.setMission(t.id, { dispatchInfo: `${t.dispatchInfo} (stalled, alerted)`.slice(0, 200) });
        await notifyLane('alerts', {
          title: `${t.agentId} looks stalled on: ${t.title}`,
          severity: 'warn',
          description: `The task is still ${t.status} but ${t.agentId} has been idle for ${Math.round(quietFor / 60000)} min. Open the session to nudge it: ${link}`,
        });
        this.log(`${t.agentId} stalled on ${short(t.id)} (${Math.round(quietFor / 60000)} min idle)`);
      }
    }
    for (const t of tasks) {
      const h = harnesses.parseInfo(t.dispatchInfo);
      if (!h || !t.dispatchedAt || now - t.dispatchedAt < 90 * 1000) continue;
      const state = await harnesses.unitState(h);
      if (state === 'active' || state === 'activating' || state === 'unknown') {
        if (h.tmux && !t.askedAt && !t.answeredAt && !/stalled/.test(t.dispatchInfo || '')) {
          const ag = agents[t.agentId];
          const quietFor = now - Math.max(t.dispatchedAt || 0, (ag && ag.lastEventAt) || 0);
          if (ag && ag.status === 'idle' && quietFor > 20 * 60 * 1000) {
            const attach = harnesses.tmuxAttachCommand(h);
            await this.setMission(t.id, { dispatchInfo: `${t.dispatchInfo} (stalled, alerted)`.slice(0, 200) });
            await notifyLane('alerts', {
              title: `${t.agentId} looks stalled on: ${t.title}`,
              severity: 'warn',
              description: `The task is still ${t.status} but ${t.agentId} has been idle for ${Math.round(quietFor / 60000)} min. Attach to nudge it: \`${attach}\``,
            });
            this.log(`${t.agentId} stalled on ${short(t.id)} (${Math.round(quietFor / 60000)} min idle)`);
          }
        }
        continue;
      }
      if (t.askedAt || t.answeredAt) {
        // Expected: it asked and stopped. The owner's answer starts the task again.
        await this.setMission(t.id, { dispatchInfo: 'run ended without completing (waiting for an answer)' });
        this.log(`run for ${short(t.id)} (${h.agent}) ended; waiting for the owner's answer`);
        continue;
      }
      let reason = `the run's unit is ${state}`;
      try {
        const out = await harnesses.endReason(t, agents);
        if (out && out.reason) reason = out.reason;
      } catch {
        /* no readable result file */
      }
      await this.setMission(t.id, { dispatchInfo: `run ended without completing (${reason})`.slice(0, 200) });
      await notifyLane('alerts', {
        title: `${t.agentId}'s run ended without finishing: ${t.title}`,
        severity: 'warn',
        description: `${reason.slice(0, 300)}. The task is left ${t.status}; check its output, then restart it with \`mc task restart ${short(t.id)}\` (or the Restart button in Mission Control: ${MC_URL()}/missions/${t.id}), or complete it. Not retried automatically.`,
      });
      this.log(`headless run for ${short(t.id)} (${h.agent}) ended without completing: ${reason}`);
    }
  }

  // Live model lists and harness health for the agents this watcher starts, every 6 h (and
  // on start). Stored per agent (DataStore agent-models:<id>, agent-health:<id>) for the
  // UI pickers, mc doctor and the dashboard. Runs in the background, one agent at a time.
  probeHarnesses(records, now) {
    if (this.probing) return;
    this.probed = this.probed || new Map(); // what was checked -> when; a new or changed harness is due at once
    const all = records.filter((r) => dispatchable(r)).flatMap((r) => allOf(r).map((a) => ({ a, key: listKey(r, a.harness), sig: JSON.stringify([r.id, a.harness, a.unixUser, a.harnessConfig]) })));
    for (const sig of this.probed.keys()) if (!all.some((x) => x.sig === sig)) this.probed.delete(sig); // added back later: check again
    const due = all.filter((x) => now - (this.probed.get(x.sig) || 0) >= PROBE_EVERY_MS);
    if (!due.length) return;
    this.probing = true;
    for (const x of due) this.probed.set(x.sig, now);
    (async () => {
      for (const { a, key } of due) {
        try {
          const health = await harnesses.detect(a.harness, { user: a.unixUser, harnessConfig: a.harnessConfig });
          const ops = [{ op: 'saveData', args: { key: `agent-health:${key}`, value: { ...health, at: Date.now(), host: HOSTNAME } } }];
          if (health.installed && health.loggedIn !== false && a.harness !== 'custom') {
            const res = await harnesses.listModels(a.harness, { user: a.unixUser, bin: health.bin, harnessConfig: a.harnessConfig }).catch(() => null);
            if (res && res.models.length) ops.push({ op: 'saveData', args: { key: `agent-models:${key}`, value: { models: res.models, harnessDefault: res.harnessDefault || null, probedAt: Date.now() } } });
          }
          await this.mc.exec(ops);
          if (!health.installed || health.loggedIn === false) this.log(`harness check ${key} (${a.harness}): ${health.detail}`);
        } catch (err) {
          this.log(`harness check ${key}: ${err.message}`);
        }
      }
    })().finally(() => {
      this.probing = false;
    });
  }

  // Report every ended Max run to the owner by DM (and the Chat tab), completed or not. Once per task.
  // MiniMax Code agents (Max): the owner gets a DM per ended run.
  async reportMaxRuns(now, agents = {}) {
    const mc = this.mc;
    const ids = Object.values(agents).filter((a) => dispatchable(a) && allOf(a).some((x) => x.harness === 'minimax-code')).map((a) => a.id);
    if (!ids.length) return;
    const state = await maxReport.loadState(mc, now);
    const tasks = [];
    for (const agentId of ids) tasks.push(...(await mc.query('missionsDispatchedSince', { agentId, since: Math.max(state.since, now - 24 * 3600 * 1000) })));
    for (let i = tasks.length - 1; i >= 0; i--) if (runsOn(agents[tasks[i].agentId], tasks[i].harness)?.harness !== 'minimax-code') tasks.splice(i, 1);
    const states = {};
    for (const t of tasks) {
      const h = harnesses.parseInfo(t.dispatchInfo);
      if (h && !state.reported[t.id]) states[h.unit] = await harnesses.unitState(h);
    }
    const due = maxReport.dueReports(tasks, { since: state.since, reported: state.reported, unitState: (u) => states[u], now, headlessUnit, agentIds: ids });
    for (const t of due) {
      t.agentName = agents[t.agentId] && agents[t.agentId].name && agents[t.agentId].name !== t.agentId ? agents[t.agentId].name : null;
      state.reported[t.id] = now; // mark first: a failing send must not repeat every 15 s
      await maxReport.saveState(mc, state, now);
      const out = maxReport.readRunOutput(HOME, t);
      const runOut = maxReport.parseMaxOutput(out);
      if (!out && /^launch failed/.test(t.dispatchInfo || '')) runOut.error = t.dispatchInfo;
      const report = maxReport.buildReport(t, runOut, { mcUrl: MC_URL() });
      try {
        await maxReport.logChat(mc, report, now);
      } catch (err) {
        this.log(`max report ${short(t.id)}: chat log failed: ${err.message}`);
      }
      try {
        const how = await dmOwner(report);
        this.log(`max report ${short(t.id)} sent to ${OWNER()} (${how})`);
      } catch (err) {
        this.log(`max report ${short(t.id)}: DM failed: ${err.message}`);
        await notifyLane('alerts', { title: report.title, severity: report.severity, description: `${report.description}\n\n(DM to ${OWNER()} failed: ${String(err.message).slice(0, 120)})` });
      }
    }
  }

  // Tasks set to "stopped" (mc task stop): kill their run once and record it.
  async stopRuns(now) {
    for (const t of await this.mc.query('stoppedRuns')) {
      const plan = stopPlan(t, now);
      if (plan.wait) continue;
      let info;
      if (plan.none) {
        info = `stopped: nothing killed (${plan.none})`;
      } else {
        for (const [cmd, args] of plan.cmds) await run(cmd, args, { timeout: 20000 }).catch(() => {});
        // is-active / has-session exit 0 only while the unit or session still exists.
        const alive = await run(plan.check[0], plan.check[1], { timeout: 10000 }).then(() => true, () => false);
        info = alive ? `stopped: tried to kill ${plan.what}, still running` : `stopped: killed ${plan.what}`;
      }
      await this.setMission(t.id, { dispatchInfo: info.slice(0, 200) });
      await notifyLane('kanban', { title: '\u{1F6D1} Run stopped', severity: /still running/.test(info) ? 'warn' : 'info', fields: [['Task', t.title], ['Agent', t.agentId || '-'], ['Result', info], ['ID', t.id]] });
      if (/still running/.test(info)) await notifyLane('alerts', { title: `Couldn't stop ${t.agentId}'s run: ${t.title}`, severity: 'error', description: info });
      this.log(`${short(t.id)}: ${info}`);
    }
  }

  async reapAgySessions(now, agents = {}, tasks = []) {
    for (const name of await agySessions()) {
      const row = await this.mc.query('missionByIdPrefix', { prefix: prefixFromSession(name) });
      const doneAt = row && (row.status === 'completed' || row.status === 'failed') ? (row.completedAt || now) : null;
      const orphan = !row;
      const stale = row && row.dispatchedAt && now - row.dispatchedAt > 12 * 3600 * 1000;
      if (orphan || stale || (doneAt && now - doneAt > 5 * 60 * 1000)) {
        await run('tmux', ['-L', 'mc', 'kill-session', '-t', name], { timeout: 10000 }).catch(() => {});
        await run('systemctl', ['--user', 'stop', name], { timeout: 10000 }).catch(() => {});
        this.log(`closed tmux session ${name} (${orphan ? 'no task' : stale ? 'older than 12 h' : 'task finished'})`);
      }
    }
    // Also close finished or 12 h-stale tmux sessions running as another Unix user (e.g. claude).
    for (const t of tasks) {
      const h = harnesses.parseInfo(t.dispatchInfo);
      if (!h || !h.tmux || !h.system) continue;
      const stale = t.dispatchedAt && now - t.dispatchedAt > 12 * 3600 * 1000;
      if (stale) {
        const plan = harnesses.stopPlan(t, now);
        if (plan.cmds) for (const [cmd, args] of plan.cmds) await run(cmd, args, { timeout: 15000 }).catch(() => {});
        this.log(`closed tmux session ${h.unit} as ${h.user} (older than 12 h)`);
      }
    }
    for (const agentId of Object.keys(agents)) {
      const a = agents[agentId];
      if (!allOf(a).some((x) => ['claude-code', 'minimax-code', 'custom'].includes(x.harness) && !harnesses.sameUser(x.unixUser))) continue;
      for (const t of await this.mc.query('missionsDispatchedSince', { agentId, since: now - 14 * 3600 * 1000 })) {
        const h = harnesses.parseInfo(t.dispatchInfo);
        if (!h || !h.tmux || !h.system) continue;
        const doneAt = (t.status === 'completed' || t.status === 'failed') ? (t.completedAt || now) : null;
        if (doneAt && now - doneAt > 5 * 60 * 1000) {
          const state = await harnesses.unitState(h);
          if (state === 'active' || state === 'activating') {
            const plan = harnesses.stopPlan(t, now);
            if (plan.cmds) for (const [cmd, args] of plan.cmds) await run(cmd, args, { timeout: 15000 }).catch(() => {});
            this.log(`closed tmux session ${h.unit} as ${h.user} (task finished)`);
          }
        }
      }
    }
  }

  async enabledAt() {
    if (this.enabled) return this.enabled;
    const now = Date.now();
    const data = await this.mc.query('getOrInitData', { key: 'dispatcher', value: { enabledAt: now } });
    if (data.enabledAt === now) this.log(`dispatcher enabled at ${new Date(now).toISOString()}; only tasks created from now on are dispatched`);
    this.enabled = data.enabledAt;
    return this.enabled;
  }

  // Status of the agents no detailed collector covers. On its own timer and with its own
  // errors: it must never hold up or fail a dispatcher pass.
  async watchAgents(now = Date.now()) {
    if (this.watching || now - (this.lastWatch || 0) < WATCH_EVERY_MS) return;
    this.watching = true;
    this.lastWatch = now;
    try {
      const [agents, tasks] = await Promise.all([this.mc.query('agents'), this.mc.query('openMissions', { createdSince: 0, harnesses: true })]);
      const rows = await observe({ agents, tasks, now, dispatchable: (a) => dispatchable(a) });
      this.mc.observedElsewhere(rows);
      for (const { id, fields } of rows) this.mc.updateAgent(id, fields, 'dispatcher');
      this.watchError = null;
    } catch (err) {
      this.mc.observedElsewhere([]);
      if (this.watchError !== err.message) this.log(`agent status: ${err.message}`);
      this.watchError = err.message;
    } finally {
      this.watching = false;
    }
  }

  tick() {
    this.watchAgents();
    if (this.busy || Date.now() - this.lastRun < EVERY_MS) return;
    this.busy = true;
    this.lastRun = Date.now();
    this.pass().catch((err) => {
      this.log(`dispatcher: ${err.message}`);
      this.mc.heartbeat('dispatcher', 'error', err.message, 'dispatcher-v1');
    }).finally(() => {
      this.busy = false;
    });
  }

  async pass() {
    const mc = this.mc;
    const enabledAt = await this.enabledAt();
    // 0. Answers from the owner that no run picked up (an app older than this watcher doesn't know it).
    await mc.query('resumeAnswered').catch((err) => {
      if (this.answersError !== err.message) this.log(`answers: ${err.message}`);
      this.answersError = err.message;
    });
    const [tasks, agentRows] = await Promise.all([mc.query('openMissions', { createdSince: enabledAt, harnesses: true }), mc.query('agents')]);
    const now = Date.now();
    const agents = Object.fromEntries(agentRows.map((a) => [a.id, a]));

    // 1. Ask the owner about work that needs their approval, also when the harness began to ask after the task was made.
    for (const t of tasks) {
      if (t.status !== 'pending' || t.dispatchedAt || t.approval || !asks(agents[t.agentId], t.harness)) continue;
      await this.setMission(t.id, { approval: 'needed' });
      t.approval = 'needed';
    }
    for (const t of tasks.filter((x) => x.approval === 'needed' && !x.approvalAlertId && x.status === 'pending')) {
      const res = await notifyLane('alerts', {
        title: `Decision needed: approve work for ${t.agentId}?`,
        severity: 'warn',
        description: `${t.createdBy || 'Someone'} created a task for ${t.agentId}${t.harness ? ` on ${label(t.harness)}` : ''}: **${t.title}**\n${(t.description || '').slice(0, 600)}\n\n${reactionsOff() ? 'Use' : 'React ✅ to approve or ❌ to reject, or use'} the Approve button in Mission Control: ${MC_URL()}/missions`,
      });
      if (res && res.messageId) await this.setMission(t.id, { approvalAlertId: res.messageId });
    }

    // 2. Read the owner's reactions (only their account counts).
    const waiting = tasks.filter((x) => x.approval === 'needed' && x.approvalAlertId);
    if (waiting.length && !reactionsOff() && now - this.lastReactions >= REACTIONS_EVERY_MS) {
      this.lastReactions = now;
      const token = await discordToken().catch((err) => {
        this.log(`no Discord bot token (reaction approvals off): ${err.message}`);
        return null;
      });
      for (const t of waiting) {
        if (!token) break;
        if (await reactedByOwner(t.approvalAlertId, '✅', token)) {
          await this.setMission(t.id, { approval: 'approved', approvedBy: OWNER_ID(), approvedAt: now });
          t.approval = 'approved';
          t.approvedBy = OWNER_ID();
          await notifyLane('alerts', { title: `Approved: ${t.title}`, severity: 'success', description: `Approved by ${OWNER()} via Discord. Starting ${t.agentId} shortly.` });
        } else if (await reactedByOwner(t.approvalAlertId, '❌', token)) {
          await this.setMission(t.id, { approval: 'rejected', approvedBy: OWNER_ID(), approvedAt: now, status: 'failed', result: `Rejected by ${OWNER()} via Discord; not started.` });
          t.approval = 'rejected';
          await notifyLane('alerts', { title: `Rejected: ${t.title}`, severity: 'info', description: `Rejected by ${OWNER()} via Discord. Nothing was started.` });
        }
      }
    }

    // 3. Start agents.
    const [busy, counts] = await Promise.all([
      mc.query('busyDispatchAgents', { since: now - 6 * 3600 * 1000 }),
      mc.query('dispatchCounts', { since: localDayStart(now) }),
    ]);
    this.probeHarnesses(agentRows, now);
    const active = new Set(busy);
    for (const a of this.launching) active.add(a);
    const startedToday = Object.fromEntries(counts.map((r) => [r.agentId, r.n]));
    for (const t of eligible(tasks, { enabledAt, agents, active, startedToday })) {
      this.launching.add(t.agentId);
      // Recorded before the launch: if this write fails, nothing is started (no double start).
      try {
        await this.setMission(t.id, { dispatchedAt: Date.now() });
      } catch (err) {
        this.launching.delete(t.agentId);
        throw err;
      }
      const pick = resolveModel(t, agents);
      t.model = pick.model;
      t.modelFrom = pick.from;
      t.conversation = await mc.query('taskConversation', { taskId: t.id }).catch((err) => {
        this.log(`conversation of ${short(t.id)}: ${err.message}`);
        return [];
      });
      const as = runsOn(agents[t.agentId], t.harness);
      const started = as ? harnesses.launch(as, t, { owner: OWNER() }) : Promise.reject(new Error(`${t.agentId} may not use ${t.harness} any more; pick another harness for this task`));
      started.then(async (info) => {
        await this.setMission(t.id, { dispatchInfo: String(info).slice(0, 200) });
        const last = (t.conversation || []).at(-1);
        if (last) await mc.exec([{ op: 'markConversationRead', args: { taskId: t.id, agentId: t.agentId, upTo: last.seq } }]).catch((err) => this.log(`conversation of ${short(t.id)}: ${err.message}`));
        await notifyLane('alerts', { title: `Started ${t.agentId}: ${t.title}`, severity: 'info', description: `Dispatched by Mission Control${t.harness ? ` on ${label(t.harness)}` : ''} (${info}).` });
        this.log(`dispatched ${short(t.id)} to ${t.agentId}: ${info}`);
      }).catch(async (err) => {
        // No automatic retry: it stays marked, counts toward the cap, and waits for a person.
        await this.setMission(t.id, { dispatchInfo: `launch failed: ${String(err.message).slice(0, 150)}` }).catch((e) => this.log(`dispatch ${short(t.id)}: could not record failure: ${e.message}`));
        await notifyLane('alerts', { title: `Couldn't start ${t.agentId}: ${t.title}`, severity: 'error', description: `${String(err.message).slice(0, 300)}\nNot retried automatically.` });
        this.log(`dispatch ${short(t.id)} failed: ${err.message}`);
      }).finally(() => this.launching.delete(t.agentId));
    }

    // 3b. Stopped tasks: kill their run (systemd unit / tmux session) within this pass.
    await this.stopRuns(now).catch((err) => this.log(`stop runs: ${err.message}`));

    // 4. Headless runs that ended without completing their task (crash, API timeout):
    //    report once, mark the task so it stops blocking the agent; never retried.
    await this.checkHeadlessRuns(agents, tasks, now);

    // 4b. Ended MiniMax Code runs (completed or not): summary to the owner by DM.
    await this.reportMaxRuns(now, agents).catch((err) => this.log(`max reports: ${err.message}`));

    // 5. Close finished tmux sessions (interactive sessions don't exit by themselves).
    await this.reapAgySessions(now, agents, tasks);

    const needed = tasks.filter((x) => x.approval === 'needed').length;
    this.mc.heartbeat('dispatcher', 'ok', `${startsPaused() ? 'starting is turned off; ' : ''}${needed} waiting for approval; started today: ${JSON.stringify(startedToday)}`, 'dispatcher-v1');
  }
}

// The watcher's collector interface (watcher/lib/collector.js).
const collector = { name: 'dispatcher', every: 1, requires: REQUIRED, create: (mc, log) => new DispatcherCollector(mc, log) };

module.exports = { DispatcherCollector, collector, eligible, dispatchable, localDayStart, briefFor, modelHint, headlessUnit, stopPlan };
