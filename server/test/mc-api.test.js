'use strict';
// Server side of the watcher and mc APIs (src/lib/mc-api.js) against a real Postgres.
// Needs a scratch database with the schema pushed; skipped otherwise:
//   MC_TEST_DATABASE_URL=postgresql://... npx prisma db push --skip-generate  (with DATABASE_URL set to it)
//   MC_TEST_DATABASE_URL=postgresql://... node --test test/mc-api.test.js
// It wipes every table, so never point it at a real Mission Control database.

const test = require('node:test');
const assert = require('node:assert/strict');

const url = process.env.MC_TEST_DATABASE_URL;
const skip = url ? false : 'MC_TEST_DATABASE_URL not set';
process.env.MC_DISCORD_NOTIFY = '0';

let prisma;
let api;
const TABLES = ['AgentState', 'Mission', 'Idea', 'DataStore', 'Chat', 'Message', 'AgentEvent', 'Claim', 'Collector', 'Project', 'UsageHourly', 'AuthProfile'];

test.before(async () => {
  if (skip) return;
  const { PrismaClient } = require('@prisma/client');
  prisma = new PrismaClient({ datasourceUrl: url });
  api = require('../src/lib/mc-api');
  await prisma.$executeRawUnsafe(`TRUNCATE ${TABLES.map((t) => `"${t}"`).join(', ')} CASCADE`);
  await prisma.agentState.create({ data: { id: 'pluto', name: 'Pluto' } });
});

test.after(async () => {
  if (prisma) await prisma.$disconnect();
});

const batch = (ops) => api.handleWatcher(prisma, 'batch', { ops });
const query = async (name, params) => (await api.handleWatcher(prisma, 'query', { name, params })).body.result;

test('watcher batch: usage buckets add up, auth profiles are replaced', { skip }, async () => {
  const hour = Date.parse('2026-11-02T18:00:00Z');
  const u = (x) => ({ op: 'recordUsage', args: { u: { agentId: 'pluto', runtime: 'openclaw', provider: 'minimax', model: 'M3', ts: hour, calls: 0, errors: 0, limited: 0, tokensIn: 0, tokensOut: 0, cacheRead: 0, costUsd: 0, ...x } } });
  await batch([u({ calls: 1 }), u({ calls: 1, errors: 1, limited: 1 }), u({ tokensIn: 100, tokensOut: 20, cacheRead: 80, costUsd: 0.5 })]);
  await batch([u({ ts: hour + 3600000, calls: 1 })]);
  const rows = await prisma.usageHourly.findMany({ orderBy: { hour: 'asc' } });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].hour.getTime(), hour);
  assert.deepEqual([rows[0].calls, rows[0].errors, rows[0].limited, rows[0].tokensIn, rows[0].tokensOut, rows[0].cacheRead, rows[0].costUsd], [2, 1, 1, 100, 20, 80, 0.5]);

  const prof = (list) => ({ op: 'saveAuthProfiles', args: { agentId: 'pluto', runtime: 'openclaw', profiles: list } });
  await batch([prof([{ profileId: 'a:1', provider: 'a' }, { profileId: 'b:1', provider: 'b', cooldownUntil: hour }])]);
  await batch([prof([{ profileId: 'b:1', provider: 'b' }])]);
  const profiles = await prisma.authProfile.findMany();
  assert.deepEqual(profiles.map((p) => [p.profileId, p.cooldownUntil]), [['b:1', null]]);
});

test('watcher batch: agents, events, heartbeats, data, projects; reads come back in ms', { skip }, async () => {
  const t = Date.parse('2026-11-25T12:00:00Z');
  await batch([
    { op: 'updateAgent', args: { id: 'pluto', fields: { status: 'working', lastEventAt: t }, observedAt: t } },
    { op: 'updateAgent', args: { id: 'ghost', fields: { status: 'working' } } }, // unknown: no row created
    { op: 'addEvents', args: { events: [{ agentId: 'pluto', ts: t, runtime: 'openclaw', kind: 'tool', detail: 'x' }] } },
    { op: 'heartbeat', args: { id: 'openclaw', status: 'ok', detail: 'fine', observedAt: t } },
    { op: 'saveData', args: { key: 'alerts', value: { cursor: t, incidents: {} } } },
    { op: 'saveProjects', args: { rows: [{ id: 'p1', name: 'p1', path: '/x', hasGit: true, lastCommitAt: t }, { id: 'p2', name: 'p2', path: '/y', hasGit: false }] } },
  ]);
  await batch([{ op: 'saveProjects', args: { rows: [{ id: 'p2', name: 'p2', path: '/y', hasGit: false }] } }]);
  assert.equal(await prisma.agentState.count(), 1);
  const agents = await query('agents');
  assert.equal(agents[0].lastEventAt, t);
  assert.equal(agents[0].status, 'working');
  assert.equal(await query('maxEventTs', { agentId: 'pluto', runtime: 'openclaw' }), t);
  assert.equal(await query('maxEventTs', { agentId: 'pluto', runtime: 'nope' }), 0);
  assert.equal(await query('newestHeartbeat'), t);
  assert.deepEqual(await query('getData', { key: 'alerts' }), { cursor: t, incidents: {} });
  assert.deepEqual(await query('getOrInitData', { key: 'alerts', value: { other: 1 } }), { cursor: t, incidents: {} });
  assert.deepEqual(await query('getOrInitData', { key: 'fresh', value: { enabledAt: 5 } }), { enabledAt: 5 });
  assert.deepEqual((await prisma.project.findMany()).map((p) => p.id), ['p2']);
  const ev = await query('eventsSince', { createdAfter: 0 });
  assert.equal(ev.length, 1);
  assert.equal(typeof ev[0].createdAt, 'number');
});

test('watcher: dispatcher queries and mission updates', { skip }, async () => {
  const now = Date.now();
  await prisma.agentState.create({ data: { id: 'claude', name: 'Claude' } });
  const m = await prisma.mission.create({ data: { title: 't', description: '', agentId: 'claude', approval: 'needed' } });
  const open = await query('openMissions', { createdSince: now - 60000 });
  assert.deepEqual(open.map((x) => x.id), [m.id]);
  assert.equal(typeof open[0].createdAt, 'number');
  await batch([{ op: 'updateMission', args: { id: m.id, fields: { dispatchedAt: now, dispatchInfo: 'claude run mc-claude-x', title: 'ignored' } } }]);
  const row = await prisma.mission.findUnique({ where: { id: m.id } });
  assert.equal(row.dispatchedAt.getTime(), now);
  assert.equal(row.title, 't'); // not an allowed column
  assert.deepEqual(await query('busyDispatchAgents', { since: now - 1000 }), ['claude']);
  await batch([{ op: 'updateMission', args: { id: m.id, fields: { dispatchInfo: 'launch failed: x' } } }]);
  assert.deepEqual(await query('busyDispatchAgents', { since: now - 1000 }), []);
  assert.deepEqual(await query('dispatchCounts', { since: now - 1000 }), [{ agentId: 'claude', n: 1 }]);
  assert.equal((await query('missionByIdPrefix', { prefix: m.id.slice(0, 8) })).dispatchedAt, now);
  assert.equal(await query('missionByIdPrefix', { prefix: 'ab' }), null);
  assert.equal((await query('missionsDispatchedSince', { agentId: 'claude', since: now - 1000 })).length, 1);
  await batch([{ op: 'addChat', args: { title: 'Max finished', sender: 'max', content: 'hi', at: now } }]);
  const chat = await prisma.chat.findFirst({ include: { messages: true } });
  assert.equal(chat.messages[0].sender, 'max');
});

test('watcher: prune keeps 14 days of events', { skip }, async () => {
  const old = Date.now() - 15 * 24 * 3600 * 1000;
  await batch([{ op: 'addEvents', args: { events: [{ agentId: 'pluto', ts: old, runtime: 'openclaw', kind: 'tool' }] } }]);
  // Fixtures from other tests have fixed dates and may be past 14 days by now.
  const before = await prisma.agentEvent.count({ where: { ts: { gte: new Date(Date.now() - 14 * 24 * 3600 * 1000) } } });
  await batch([{ op: 'prune', args: {} }]);
  assert.equal(await prisma.agentEvent.count(), before);
  assert.equal(await prisma.agentEvent.count({ where: { ts: new Date(old) } }), 0);
});

test('watcher: unknown ops and queries are refused', { skip }, async () => {
  assert.equal((await batch([{ op: 'dropEverything' }])).status, 400);
  assert.equal((await api.handleWatcher(prisma, 'query', { name: 'raw' })).status, 400);
  assert.equal((await api.handleWatcher(prisma, 'nope', {})).status, 404);
});

test('mc: tasks, usage errors, chat allowlist', { skip }, async () => {
  const r = await api.handleMc(prisma, 'tasks', { statuses: ['pending', 'bogus'] });
  assert.equal(r.status, 200);
  assert.ok(r.body.tasks.every((t) => t.status === 'pending'));
  const noActor = await api.handleMc(prisma, 'claim', { taskId: 'x' });
  assert.equal(noActor.status, 400);
  assert.equal(noActor.body.usage, true);
  assert.match((await api.handleMc(prisma, 'log', { actor: 'ghost', message: 'x' })).body.error, /Unknown AGENT_ID "ghost"/);
  assert.equal((await api.handleMc(prisma, 'complete', { actor: 'pluto', taskId: 'missing' })).status, 404);
  assert.equal((await api.handleMc(prisma, 'notify', { actor: 'pluto', lane: 'nope', message: 'x' })).status, 400);
  assert.equal((await api.handleMc(prisma, 'chat', { model: 'mission', op: 'deleteMany', args: {} })).status, 400);
  assert.equal((await api.handleMc(prisma, 'chat', { model: 'chat', op: 'delete', args: {} })).status, 400);
  const c = await api.handleMc(prisma, 'chat', { model: 'chat', op: 'create', args: { data: { title: 'x' } } });
  assert.equal(c.body.result.title, 'x');
  assert.equal((await api.handleMc(prisma, 'nope', {})).status, 404);
});

test('mc notify: saves AgentEvent and appends Mission.result even without Discord', { skip }, async () => {
  const m = await prisma.mission.create({ data: { title: 'Notify target', description: '', agentId: 'pluto', status: 'active' } });
  const r1 = await api.handleMc(prisma, 'notify', { actor: 'pluto', lane: 'alerts', title: 'PR ready', message: 'https://github.com/org/repo/pull/1 - first' });
  assert.equal(r1.status, 200);
  assert.equal(r1.body.saved, true);
  assert.equal(r1.body.taskId, m.id);
  const r2 = await api.handleMc(prisma, 'notify', { actor: 'pluto', lane: 'alerts', taskId: m.id.slice(0, 8), message: 'second' });
  assert.equal(r2.status, 200);
  const updated = await prisma.mission.findUnique({ where: { id: m.id } });
  assert.equal(updated.result, 'PR ready\nhttps://github.com/org/repo/pull/1 - first\n\nsecond');
  const evts = await prisma.agentEvent.findMany({ where: { kind: 'notify', runId: m.id }, orderBy: { ts: 'asc' } });
  assert.equal(evts.length, 2);
  assert.equal(evts[0].tool, 'alerts');
});
