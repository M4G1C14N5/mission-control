'use strict';
// Notification DB persistence, Mission.result appending, linkification, and optional Discord delivery.
// Run: node --test test/notifications.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const execFileAsync = promisify(execFile);

const {
  redactNotificationText,
  formatNotificationText,
  appendMissionResult,
  splitTextWithLinks,
} = require('../src/lib/notifications');
const { handleMc } = require('../src/lib/mc-api');

function fakePrisma({ agents = [], missions = [] } = {}) {
  const A = new Map(agents.map((a) => [a.id, { ...a }]));
  const M = new Map(missions.map((m) => [m.id, { createdAt: new Date(), result: null, ...m }]));
  const events = [];
  const sel = (row, select) =>
    select ? Object.fromEntries(Object.keys(select).map((k) => [k, row[k] === undefined ? null : row[k]])) : { ...row };
  return {
    A,
    M,
    events,
    agentState: {
      async findUnique({ where, select }) {
        const r = A.get(where.id);
        return r ? sel(r, select) : null;
      },
      async findMany({ select } = {}) {
        return [...A.values()].sort((a, b) => a.id.localeCompare(b.id)).map((r) => sel(r, select));
      },
    },
    mission: {
      async findUnique({ where }) {
        const r = M.get(where.id);
        return r ? { ...r } : null;
      },
      async findMany({ where }) {
        return [...M.values()].filter((m) => !where || !where.id || m.id.startsWith(where.id.startsWith));
      },
      async findFirst({ where }) {
        const hits = [...M.values()].filter(
          (m) => m.agentId === where.agentId && m.status === where.status && m.id !== where.id?.not,
        );
        hits.sort((a, b) => b.createdAt - a.createdAt);
        return hits[0] ? { ...hits[0] } : null;
      },
      async update({ where, data }) {
        const r = M.get(where.id);
        Object.assign(r, data);
        return { ...r };
      },
    },
    taskMessage: { create: async ({ data }) => ({ ...data }) },
    agentEvent: {
      async create({ data }) {
        const row = { id: `evt-${events.length + 1}`, createdAt: new Date(), ...data };
        events.push(row);
        return { ...row };
      },
    },
  };
}

function withEnv(overrides, fn) {
  const saved = {};
  for (const k of Object.keys(overrides)) saved[k] = process.env[k];
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const restore = () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  try {
    const out = fn();
    if (out && typeof out.then === 'function') return out.finally(restore);
    restore();
    return out;
  } catch (err) {
    restore();
    throw err;
  }
}

test('redactNotificationText preserves PR links and newlines while stripping secrets', () => {
  const prMsg =
    'PR ready: Store notifications\nhttps://github.com/example/private-repo-with-long-name/pull/83\nhttps://github.com/example/public-repo/pull/4 - summary';
  assert.equal(redactNotificationText(prMsg), prMsg);

  const leaky = 'token=supersecret123 sk-1234567890abcdef Bearer abcdefghijklmnop https://alice:secret@example.com/hook';
  const clean = redactNotificationText(leaky);
  assert.doesNotMatch(clean, /supersecret123|1234567890abcdef|abcdefghijklmnop|alice:secret/);
  assert.match(clean, /\[redacted\]/);

  assert.equal(formatNotificationText('PR ready: UI', 'https://github.com/org/repo/pull/9 - done'), 'PR ready: UI\nhttps://github.com/org/repo/pull/9 - done');
  assert.equal(formatNotificationText('', 'just a body'), 'just a body');
});

test('appendMissionResult sets when empty and appends with blank line when non-empty', () => {
  assert.equal(appendMissionResult(null, 'first'), 'first');
  assert.equal(appendMissionResult('', 'first'), 'first');
  assert.equal(appendMissionResult('first', 'second'), 'first\n\nsecond');
  assert.equal(appendMissionResult('first\n\nsecond', 'third'), 'first\n\nsecond\n\nthird');
});

test('splitTextWithLinks parses http/https URLs cleanly and ignores unsafe schemes', () => {
  const segs = splitTextWithLinks(
    'See <https://github.com/org/repo/pull/12> and (https://en.wikipedia.org/wiki/Mission_(space)). Not javascript:alert(1).',
  );
  const links = segs.filter((s) => s.type === 'link');
  assert.deepEqual(
    links.map((l) => l.href),
    ['https://github.com/org/repo/pull/12', 'https://en.wikipedia.org/wiki/Mission_(space)'],
  );
  // Ensure the trailing punctuation was preserved outside the links.
  assert.equal(segs.map((s) => (s.type === 'link' ? s.label : s.value)).join(''),
    'See <https://github.com/org/repo/pull/12> and (https://en.wikipedia.org/wiki/Mission_(space)). Not javascript:alert(1).');
});

test('mc notify without Discord configured saves AgentEvent and appends Mission.result (explicit --task and active fallback)', async () => {
  const t1 = {
    id: '11111111-aaaa-bbbb-cccc-111111111111',
    title: 'Completed PR task',
    agentId: 'agy',
    status: 'completed',
    result: null,
    createdAt: new Date('2026-11-29T10:00:00Z'),
  };
  const t2 = {
    id: '22222222-aaaa-bbbb-cccc-222222222222',
    title: 'Active task',
    agentId: 'agy',
    status: 'active',
    result: 'Earlier note',
    createdAt: new Date('2026-11-29T11:00:00Z'),
  };
  const prisma = fakePrisma({
    agents: [
      { id: 'agy', name: 'Agy', emoji: '🚀' },
      { id: 'idle-bot', name: 'Idle Bot', emoji: '🤖' },
    ],
    missions: [t1, t2],
  });

  await withEnv(
    {
      MC_DISCORD_NOTIFY: undefined,
      MC_DISCORD_NOTIFY_DRY_RUN: undefined,
      DISCORD_WEBHOOK_ALERTS: undefined,
      DISCORD_WEBHOOK_AGENTS: undefined,
      DISCORD_WEBHOOK_GENERAL: undefined,
      DISCORD_BOT_TOKEN: undefined,
      OPENCLAW_DISCORD_BOT_TOKEN: undefined,
    },
    async () => {
      // 1) Explicit --task (prefix) on an already-completed task
      const r1 = await handleMc(prisma, 'notify', {
        actor: 'agy',
        lane: 'alerts',
        title: 'PR ready: Notifications',
        severity: 'success',
        taskId: '11111111',
        message: 'https://github.com/org/repo/pull/42 - stored in DB',
      });
      assert.equal(r1.status, 200);
      assert.equal(r1.body.saved, true);
      assert.equal(r1.body.delivered, false);
      assert.equal(r1.body.discordSkipped, true);
      assert.equal(r1.body.taskId, t1.id);
      assert.equal(prisma.events.length, 1);
      assert.equal(prisma.events[0].agentId, 'agy');
      assert.equal(prisma.events[0].kind, 'notify');
      assert.equal(prisma.events[0].runtime, 'mc');
      assert.equal(prisma.events[0].tool, 'alerts');
      assert.equal(prisma.events[0].severity, 'success');
      assert.equal(prisma.events[0].runId, t1.id);
      assert.equal(prisma.M.get(t1.id).result, 'PR ready: Notifications\nhttps://github.com/org/repo/pull/42 - stored in DB');

      // 2) Second notify on same task appends to Mission.result
      const r2 = await handleMc(prisma, 'notify', {
        actor: 'agy',
        lane: 'alerts',
        taskId: t1.id,
        message: 'Public port: https://github.com/org/public-repo/pull/5',
      });
      assert.equal(r2.status, 200);
      assert.equal(
        prisma.M.get(t1.id).result,
        'PR ready: Notifications\nhttps://github.com/org/repo/pull/42 - stored in DB\n\nPublic port: https://github.com/org/public-repo/pull/5',
      );

      // 3) No --task falls back to the actor's currently active task and appends to existing result
      const r3 = await handleMc(prisma, 'notify', {
        actor: 'agy',
        lane: 'agents',
        message: 'Working on tests',
      });
      assert.equal(r3.status, 200);
      assert.equal(r3.body.taskId, t2.id);
      assert.equal(prisma.events[2].runId, t2.id);
      assert.equal(prisma.events[2].tool, 'agents');
      assert.equal(prisma.M.get(t2.id).result, 'Earlier note\n\nWorking on tests');

      // 4) No --task and no active task -> saved as standalone AgentEvent (runId: null)
      const r4 = await handleMc(prisma, 'notify', {
        actor: 'idle-bot',
        lane: 'general',
        message: 'Standalone ping',
      });
      assert.equal(r4.status, 200);
      assert.equal(r4.body.taskId, null);
      assert.equal(prisma.events[3].agentId, 'idle-bot');
      assert.equal(prisma.events[3].runId, null);
      assert.equal(prisma.events[3].tool, 'general');
      assert.equal(prisma.events[3].detail, 'Standalone ping');

      // 5) Invalid explicit --task returns 404 and does not write an event
      const r5 = await handleMc(prisma, 'notify', {
        actor: 'agy',
        lane: 'alerts',
        taskId: 'deadbeef-0000-0000-0000-000000000000',
        message: 'nope',
      });
      assert.equal(r5.status, 404);
      assert.equal(prisma.events.length, 4);
    },
  );
});

test('mc notify with Discord configured delivers both DB and webhook; webhook failure never drops DB record', async () => {
  const received = [];
  let nextStatus = 200;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      received.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      res.writeHead(nextStatus, { 'content-type': 'application/json' });
      res.end(JSON.stringify(nextStatus === 200 ? { id: 'discord-msg-99' } : { error: 'boom' }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const webhookUrl = `http://127.0.0.1:${port}/webhook`;

  const task = {
    id: '33333333-aaaa-bbbb-cccc-333333333333',
    title: 'Dual delivery task',
    agentId: 'agy',
    status: 'active',
    result: null,
    createdAt: new Date(),
  };
  const prisma = fakePrisma({
    agents: [{ id: 'agy', name: 'Agy', emoji: '🚀' }],
    missions: [task],
  });

  try {
    await withEnv(
      {
        MC_DISCORD_NOTIFY: undefined,
        MC_DISCORD_NOTIFY_DRY_RUN: undefined,
        DISCORD_WEBHOOK_ALERTS: webhookUrl,
      },
      async () => {
        // Discord returns 200: both DB and Discord succeed
        const okRes = await handleMc(prisma, 'notify', {
          actor: 'agy',
          lane: 'alerts',
          title: 'PR ready',
          taskId: task.id,
          message: 'https://github.com/org/repo/pull/7 - ready',
        });
        assert.equal(okRes.status, 200);
        assert.equal(okRes.body.saved, true);
        assert.equal(okRes.body.delivered, true);
        assert.equal(okRes.body.messageId, 'discord-msg-99');
        assert.equal(received.length, 1);
        assert.match(received[0].embeds[0].description, /pull\/7/);
        assert.equal(prisma.events.length, 1);
        assert.match(prisma.M.get(task.id).result, /pull\/7/);

        // Discord returns 500: DB record is STILL saved and not dropped
        nextStatus = 500;
        const failRes = await handleMc(prisma, 'notify', {
          actor: 'agy',
          lane: 'alerts',
          taskId: task.id,
          message: 'Follow-up update while Discord is down',
        });
        assert.equal(failRes.status, 200);
        assert.equal(failRes.body.saved, true);
        assert.equal(failRes.body.delivered, false);
        assert.equal(failRes.body.discordSkipped, false);
        assert.equal(failRes.body.discordError, 'http-500');
        assert.equal(prisma.events.length, 2);
        assert.match(prisma.M.get(task.id).result, /Follow-up update while Discord is down/);
      },
    );
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('mc CLI notify parses --task and --task=, rejects empty --task with exit code 2', async () => {
  const cliPath = path.resolve(__dirname, '../../cli/mc-cli.js');
  const calls = [];
  const apiServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      calls.push({ url: req.url, body });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          lane: body.lane,
          eventId: 'evt-1',
          taskId: body.taskId || null,
          saved: true,
          delivered: false,
          discordSkipped: true,
          discordError: null,
          messageId: null,
        }),
      );
    });
  });
  await new Promise((resolve) => apiServer.listen(0, '127.0.0.1', resolve));
  const { port } = apiServer.address();
  const env = {
    ...process.env,
    AGENT_ID: 'agy',
    MC_API_URL: `http://127.0.0.1:${port}`,
    INTERNAL_API_SECRET: 'test-secret',
  };

  try {
    const { stdout: out1 } = await execFileAsync(
      process.execPath,
      [cliPath, 'notify', 'alerts', '--title', 'PR ready', '--task', 'abcdef12', 'https://github.com/org/repo/pull/1 - done'],
      { env, encoding: 'utf8' },
    );
    assert.match(out1, /Saved notification for #alerts \(task abcdef12\)/);
    assert.equal(calls[0].url, '/api/mc/notify');
    assert.equal(calls[0].body.taskId, 'abcdef12');
    assert.equal(calls[0].body.title, 'PR ready');

    await execFileAsync(
      process.execPath,
      [cliPath, 'notify', 'agents', '--task=99887766', '--severity=success', 'All good'],
      { env, encoding: 'utf8' },
    );
    assert.equal(calls[1].body.taskId, '99887766');
    assert.equal(calls[1].body.severity, 'success');

    let badCode = 0;
    try {
      await execFileAsync(process.execPath, [cliPath, 'notify', 'alerts', '--task=', 'hello'], { env, encoding: 'utf8' });
    } catch (err) {
      badCode = err.code;
    }
    assert.equal(badCode, 2);
    assert.equal(calls.length, 2, 'usage error does not call the API');
  } finally {
    apiServer.closeAllConnections();
    await new Promise((resolve) => apiServer.close(resolve));
  }
});
