'use strict';
// Alerts: turns what the collectors observed into debounced Discord messages in #alerts
// (one per incident, then a "recovered" message). Rules live in watcher/lib/alerts.js.
// Read-only towards the agents: alerts never start or message an agent (no loop risk).
// Open incidents and the event cursor are kept in DataStore key "alerts", so a watcher
// restart neither repeats an alert nor forgets to send its "recovered" message.

const { redact } = require('../lib/redact');
const { stateConditions, step, openMessage, recoveredMessage } = require('../lib/alerts');

const EVERY_MS = 15 * 1000;
const MAX_LOOKBACK_MS = 10 * 60 * 1000;
const HOURLY_CAP = Number(process.env.ALERT_HOURLY_CAP || 20);
const STORE_KEY = 'alerts';
const cfg = require('../../server/src/lib/mc-config.js');

class AlertsCollector {
  constructor(mc, log, notify = null) {
    this.mc = mc;
    this.log = log;
    this.notify = notify || require('../../server/src/lib/lane-notify.js').notifyLane;
    this.lastRun = 0;
    this.busy = false;
    this.state = null;
    this.seen = []; // what Mission Control's own activity log shows, saved with the state
    this.sent = []; // timestamps of posts in the last hour
    this.mutedNoticeAt = 0;
  }

  async load(now) {
    let s = (await this.mc.query('getData', { key: STORE_KEY })) || {};
    if (typeof s !== 'object') s = {};
    // Pick up events missed during a short restart, but never replay old history.
    s.cursor = Math.max(s.cursor || now, now - MAX_LOOKBACK_MS);
    s.incidents = s.incidents || {};
    return s;
  }

  async save() {
    const events = this.seen;
    await this.mc.exec([
      { op: 'saveData', args: { key: STORE_KEY, value: this.state } },
      ...(events.length ? [{ op: 'addEvents', args: { events } }] : []),
    ]);
    this.seen = [];
  }

  // One line in the activity log, whether or not Discord is set up.
  record(kind, i, now) {
    const detail = redact(kind === 'alert' && i.detail ? `${i.title}. ${i.detail}` : i.title, 400);
    this.seen.push({ agentId: 'watcher', ts: now, runtime: 'host', kind, severity: kind === 'recovered' ? 'info' : i.severity === 'error' ? 'error' : 'warn', detail });
  }

  tick() {
    if (this.busy || Date.now() - this.lastRun < EVERY_MS) return;
    this.busy = true;
    this.lastRun = Date.now();
    this.pass().catch((err) => {
      this.log(`alerts: ${err.message}`);
      this.mc.heartbeat('alerts', 'error', err.message, 'alerts-v1');
    }).finally(() => {
      this.busy = false;
    });
  }

  // Rate guard: a broken rule must never flood the channel.
  allowed(now) {
    this.sent = this.sent.filter((t) => now - t < 3600 * 1000);
    return this.sent.length < HOURLY_CAP;
  }

  async post(payload, now) {
    if (!this.allowed(now)) return 'muted';
    const res = await this.notify('alerts', { ...payload, description: `${redact(payload.description || '', 1500)}\n${cfg.publicUrl()}/agents` });
    // No Discord here: the activity log is where it shows, so it counts as sent.
    if (!res || (!res.ok && !res.skipped)) throw new Error(`notify failed: ${(res && (res.error || res.status)) || 'unknown'}`);
    this.sent.push(now);
    return 'sent';
  }

  async pass() {
    const now = Date.now();
    if (!this.state) this.state = await this.load(now);
    const [agents, collectors, events] = await Promise.all([
      this.mc.query('agents'),
      this.mc.query('collectors'),
      this.mc.query('eventsSince', { createdAfter: this.state.cursor, limit: 1000 }),
    ]);
    if (events.length) this.state.cursor = events[events.length - 1].createdAt;

    const { open, recovered } = step(this.state, stateConditions({ agents, collectors }, now), events, now);
    const inc = this.state.incidents;
    let muted = 0;
    for (const key of open) {
      const i = inc[key];
      try {
        const r = await this.post(openMessage(i), now);
        i.alertedAt = now;
        this.record('alert', i, now);
        if (r === 'muted') {
          i.muted = true;
          muted++;
        }
        this.log(`alert ${r}: ${key}`);
      } catch (err) {
        this.log(`alert ${key}: ${err.message}`); // retried next pass
      }
    }
    for (const key of recovered) {
      const i = inc[key];
      if (i.muted) {
        this.record('recovered', i, now);
        delete inc[key];
        continue;
      }
      try {
        await this.post(recoveredMessage(i, now), now);
        this.record('recovered', i, now);
        delete inc[key];
        this.log(`recovered: ${key}`);
      } catch (err) {
        this.log(`recovered ${key}: ${err.message}`);
      }
    }
    if (muted && now - this.mutedNoticeAt > 3600 * 1000) {
      this.mutedNoticeAt = now;
      // Bypasses the cap on purpose, at most once an hour.
      await this.notify('alerts', { title: 'Alerts muted', severity: 'warn', description: `More than ${HOURLY_CAP} alerts in an hour; ${muted} more not posted. See ${cfg.publicUrl()}/agents.` }).catch(() => {});
    }
    await this.save();

    const openKeys = Object.entries(inc).filter(([, i]) => i.alertedAt || i.type === 'event' || now - i.since >= (i.forMs || 0)).map(([k]) => k);
    this.mc.heartbeat('alerts', 'ok', openKeys.length ? `open: ${openKeys.join(', ')}` : 'no open incidents', 'alerts-v1');
  }
}

// Runs last in a pass: it reads what the other collectors wrote.
const collector = { name: 'alerts', every: 1, last: true, create: (mc, log) => new AlertsCollector(mc, log) };

module.exports = { AlertsCollector, collector };
