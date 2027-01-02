'use strict';
// `mc doctor`: is this install wired up? One line per check, exit 1 if any check fails.
//   config     MC_API_URL and INTERNAL_API_SECRET are set (and where they came from)
//   api        GET <MC_API_URL>/api/health answers ok (app up, database connected)
//   secret     the internal API accepts INTERNAL_API_SECRET
//   collectors every enabled collector (MC_COLLECTORS) has its config and a fresh heartbeat
//   agents     AI agents (records with a harness) for this box: harness installed and logged
//              in for their Unix user, dispatcher enabled. With none: "Next steps: mc agent add".
//   delivery   the #alerts lane can deliver: the webhook (or bot token + channel) is valid.
//              Read-only by default; --send posts a real test message.
// Everything is injectable for tests (cli/test/doctor.test.js).

// Static requires (not path.join) so the single binary's bundler includes them.
const { allOf } = require('../server/src/lib/agent-harness');
const lib = {
  cfg: () => require('../server/src/lib/mc-config.js'),
  client: () => require('../server/src/lib/mc-client.js'),
  settings: () => require('../server/src/lib/settings.js'),
  lanes: () => require('../server/src/lib/lane-notify.js'),
  collector: () => require('../watcher/lib/collector.js'),
  alerts: () => require('../watcher/lib/alerts.js'),
  harnesses: () => require('../watcher/lib/harnesses.js'),
};
const WATCHER_DOWN_MS = 2 * 60 * 1000;

const ago = (ms) => (ms < 90 * 1000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60000)} min`);

async function getJson(fetchFn, url, headers = {}) {
  const res = await fetchFn(url, { headers: { 'user-agent': 'mission-control-doctor/1.0', ...headers }, signal: AbortSignal.timeout(10000) });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

async function runDoctor({
  argv = [],
  cfg = lib.cfg(),
  client = lib.client(),
  lanes = lib.lanes(),
  collectorLib = lib.collector(),
  staleMs = lib.alerts().collectorStaleMs,
  fetchFn = globalThis.fetch,
  now = Date.now(),
  out = console.log,
  agentId = process.env.AGENT_ID || '',
  detect = (h, o) => lib.harnesses().detect(h, o),
  hostname = require('node:os').hostname(),
} = {}) {
  const results = [];
  const report = (level, name, detail) => {
    results.push({ level, name, detail });
    out(`${{ ok: '✅', warn: '⚠️ ', fail: '❌', skip: '➖' }[level]} ${name.padEnd(12)} ${detail}`);
  };
  const send = argv.includes('--send');

  // 1. config
  const missing = ['MC_API_URL', 'INTERNAL_API_SECRET'].filter((k) => !cfg.get(k));
  if (missing.length) {
    report('fail', 'config', `${missing.join(', ')} not set. Set in the environment, ${cfg.REPO_ENV ? `${cfg.REPO_ENV} or ` : ''}${cfg.USER_ENV}; see deploy/.env.example`);
  } else {
    report('ok', 'config', `MC_API_URL=${cfg.get('MC_API_URL')} (${cfg.where('MC_API_URL')}), INTERNAL_API_SECRET from ${cfg.where('INTERNAL_API_SECRET')}`);
  }

  // 2. api reachable
  let apiUp = false;
  if (cfg.get('MC_API_URL')) {
    const url = `${cfg.get('MC_API_URL').replace(/\/$/, '')}/api/health`;
    try {
      const r = await getJson(fetchFn, url);
      apiUp = r.status === 200 && r.json && r.json.ok;
      report(apiUp ? 'ok' : 'fail', 'api', apiUp ? `${url} ok (db ${r.json.db || 'connected'})` : `${url} answered HTTP ${r.status}${r.json && r.json.error ? `: ${r.json.error}` : ''}`);
    } catch (err) {
      report('fail', 'api', `${url} unreachable: ${err.cause ? err.cause.code || err.cause.message : err.message}`);
    }
  } else {
    report('skip', 'api', 'no MC_API_URL');
  }

  // 3. secret valid (and the heartbeats, from the same call)
  let rows = null;
  if (apiUp && !missing.length) {
    try {
      rows = (await client.call('watcher/query', { name: 'collectors' }, { timeoutMs: 15000 })).result || [];
      report('ok', 'secret', 'INTERNAL_API_SECRET accepted');
    } catch (err) {
      report('fail', 'secret', err.status === 401 ? 'INTERNAL_API_SECRET rejected (401): it must match the app\'s INTERNAL_API_SECRET' : `query failed: ${err.message}`);
    }
  } else {
    report('skip', 'secret', 'API not reachable or not configured');
  }

  // 4. collectors: config + fresh heartbeats
  let enabled = null;
  try {
    enabled = collectorLib.loadCollectors();
  } catch (err) {
    report('fail', 'collectors', err.message);
  }
  if (enabled) {
    const gaps = collectorLib.missingConfig(enabled, cfg.get);
    if (gaps.length) report('fail', 'collectors', `missing config: ${gaps.map((g) => `${g.name} needs ${g.missing.join(', ')}`).join('; ')}`);
  }
  if (rows) {
    const byId = new Map(rows.map((r) => [r.id, r]));
    const newest = Math.max(0, ...rows.map((r) => r.observedAt || 0));
    if (now - newest > WATCHER_DOWN_MS) {
      report('fail', 'heartbeat', newest ? `newest collector heartbeat is ${ago(now - newest)} old: is the watcher running? (journalctl --user -u agent-status-watcher)` : 'no collector heartbeats at all: is the watcher running?');
    } else {
      report('ok', 'heartbeat', `newest collector heartbeat ${ago(now - newest)} ago`);
    }
    for (const d of enabled || []) {
      const r = byId.get(d.name);
      if (!r) {
        report('fail', d.name, 'enabled but never heartbeated');
        continue;
      }
      const age = now - (r.observedAt || 0);
      const detail = `${r.status}, ${ago(age)} ago${r.detail ? `: ${String(r.detail).slice(0, 100)}` : ''}`;
      if (age > staleMs(d.name)) report('fail', d.name, `stale (${detail})`);
      else if (r.status === 'error') report('fail', d.name, detail);
      else if (r.status === 'degraded') report('warn', d.name, detail);
      else report('ok', d.name, detail);
    }
    if (enabled) {
      const names = new Set(enabled.map((d) => d.name));
      const extra = rows.filter((r) => !names.has(r.id) && now - (r.observedAt || 0) < WATCHER_DOWN_MS).map((r) => r.id);
      if (extra.length) report('warn', 'collectors', `heartbeating but not in this config's MC_COLLECTORS: ${extra.join(', ')}`);
    }
  }

  // 4b. agents: is there an AI agent to give work to, and can this box start it?
  if (apiUp && !missing.length) {
    try {
      const { agents } = await client.call('mc/agent-list', {}, { timeoutMs: 15000 });
      const ai = agents.filter((a) => a.harness);
      if (!ai.length) {
        const who = agents.map((a) => a.id).join(', ') || 'nobody';
        report('warn', 'agents', `no AI agents yet (registered: ${who}). Next steps: mc agent add  (picks a harness and model, test-runs it, and the dispatcher starts it on tasks)`);
      } else {
        const here = ai.filter((a) => !a.host || a.host === hostname);
        const elsewhere = ai.length - here.length;
        const names = enabled ? enabled.map((d) => d.name) : [];
        if (here.length && enabled && !names.includes('dispatcher')) report('fail', 'agents', `${here.map((a) => a.id).join(', ')} need the dispatcher collector, which MC_COLLECTORS leaves out: add dispatcher and restart the watcher`);
        for (const a of here.flatMap((r) => allOf(r).map((x) => ({ ...x, main: x.harness === r.harness })))) {
          const d = await detect(a.harness, { user: a.unixUser && a.unixUser !== require('node:os').userInfo().username ? a.unixUser : null, harnessConfig: a.harnessConfig });
          const label = a.main ? `agent ${a.id}` : `agent ${a.id} on ${a.harness}`;
          if (!d.installed) report('fail', label, `${a.harness} missing for ${d.user}: ${d.detail}`);
          else if (d.loggedIn === false) report('fail', label, `${a.harness} logged out for ${d.user}: ${d.detail}`);
          else report('ok', label, `${a.harness}${d.version ? ` ${d.version}` : ''} as ${d.user}${d.loggedIn ? ', logged in' : ''}${a.defaultModel ? `, model ${a.defaultModel}` : ''}`);
        }
        if (elsewhere) report('ok', 'agents', `${elsewhere} more on other boxes (checked by their own mc doctor)`);
      }
    } catch (err) {
      report('warn', 'agents', `could not list agents: ${err.message}`);
    }
  }

  // 5. alert delivery, with what was saved on the Settings page
  if (apiUp) await client.call('watcher/query', { name: 'settings' }, { timeoutMs: 15000 }).then((r) => lib.settings().apply(r.result), () => {});
  const webhook = lanes.resolveWebhook('alerts');
  const token = lanes.resolveBotToken();
  const channel = lanes.resolveChannel('alerts');
  if (send) {
    const text = { title: 'mc doctor: test alert', severity: 'info', description: 'Test message from `mc doctor --send`. Nothing is wrong.' };
    let res = null;
    if (webhook || (token && channel)) res = await lanes.notifyLane('alerts', text);
    else if (apiUp && agentId) res = await client.call('mc/notify', { actor: agentId, lane: 'alerts', severity: 'info', title: text.title, message: text.description }).then((r) => (r && r.delivered === false && r.discordError ? { ok: false, error: r.discordError } : { ok: true, path: r && r.delivered === false ? 'api (saved in DB; Discord not configured)' : 'api' }), (e) => ({ ok: false, error: e.message }));
    if (!res) report('fail', 'delivery', 'no local alerts webhook or bot token, and no AGENT_ID for the API path');
    else report(res.ok ? 'ok' : 'fail', 'delivery', res.ok ? `test message delivered (${res.path})` : `delivery failed: ${res.error || res.status}`);
  } else if (webhook) {
    try {
      const r = await getJson(fetchFn, webhook);
      const good = r.status === 200 && r.json && r.json.id;
      report(good ? 'ok' : 'fail', 'delivery', good ? `DISCORD_WEBHOOK_ALERTS valid (channel ${r.json.channel_id}); --send posts a test` : `DISCORD_WEBHOOK_ALERTS answered HTTP ${r.status}: recreate the webhook`);
    } catch (err) {
      report('fail', 'delivery', `Discord unreachable: ${err.message}`);
    }
  } else if (token && channel) {
    try {
      const r = await getJson(fetchFn, `https://discord.com/api/v10/channels/${channel}`, { authorization: `Bot ${token}` });
      report(r.status === 200 ? 'ok' : 'fail', 'delivery', r.status === 200 ? `bot can see DISCORD_CHANNEL_ALERTS #${r.json && r.json.name}; --send posts a test` : `bot token / DISCORD_CHANNEL_ALERTS check answered HTTP ${r.status}`);
    } catch (err) {
      report('fail', 'delivery', `Discord unreachable: ${err.message}`);
    }
  } else {
    report(apiUp ? 'warn' : 'fail', 'delivery', 'no Discord channel for alerts (Settings page, Discord); host alerts (watcher, watchdog) cannot post. `mc notify` still goes through the app');
  }

  const failed = results.filter((r) => r.level === 'fail').length;
  const warned = results.filter((r) => r.level === 'warn').length;
  out(failed ? `\nmc doctor: ${failed} check(s) failed${warned ? `, ${warned} warning(s)` : ''}` : `\nmc doctor: all checks passed${warned ? ` (${warned} warning(s))` : ''}`);
  return { ok: failed === 0, results };
}

module.exports = { runDoctor };
