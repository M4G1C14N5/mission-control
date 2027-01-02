'use strict';
// The owner's session in `mc` (cli/sign-in.js), and mc itself against a small fake app.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawnSync } = require('node:child_process');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-sign-in-'));
os.homedir = () => home;
const s = require('../sign-in');
test.after(() => fs.rmSync(home, { recursive: true, force: true }));
test.beforeEach(() => fs.rmSync(s.FILE(), { force: true }));

const refusal = (body) => Object.assign(new Error(body.error), { status: 401, body, isUsage: true });
function app({ password = 'right' } = {}) {
  const calls = [];
  const call = async (route, body) => {
    calls.push([route, body]);
    if (route === 'mc/sign-in' && body.check) return { needed: body.session !== 'good' };
    if (route === 'mc/sign-in') {
      if (body.password !== password) throw Object.assign(new Error('That is not the password.'), { isUsage: true });
      return { session: 'good', days: 30 };
    }
    if (body.session !== 'good') throw refusal({ error: 'needs the settings password', usage: true, signIn: true });
    return { done: true };
  };
  return { call, calls, url: 'http://a' };
}
const answers = (...list) => async () => list.shift();

test('asks once, keeps the session for this user only, and uses it the next time', async () => {
  const a = app();
  const io = { ...a, canAsk: () => true, atTerminal: () => true, ask: answers('wrong', 'right') };
  assert.deepEqual(await s.ownerCall('mc/task-approve', { taskId: 't' }, io), { done: true });
  assert.equal(fs.statSync(s.FILE()).mode & 0o777, 0o600);
  assert.ok(!fs.readFileSync(s.FILE(), 'utf8').includes('right'), 'never the password');
  a.calls.length = 0;
  await s.ownerCall('mc/task-approve', { taskId: 't' }, { ...io, ask: () => assert.fail('asked again') });
  assert.deepEqual(a.calls, [['mc/task-approve', { taskId: 't', session: 'good' }]]);
  assert.equal(s.kept('http://other'), undefined, 'only for the app it came from');
});

test('without a terminal it neither asks nor uses the kept session', async () => {
  const a = app();
  s.keep(a.url, 'good');
  await assert.rejects(s.ownerCall('mc/task-approve', {}, { ...a, canAsk: () => false, atTerminal: () => false, ask: () => assert.fail('asked') }), /settings password/);
  assert.deepEqual(a.calls, [['mc/task-approve', {}]]);
});

test('three wrong passwords end it, and other errors are not a reason to ask', async () => {
  const a = app();
  const io = { ...a, canAsk: () => true, atTerminal: () => true, ask: answers('1', '2', '3', 'right') };
  await assert.rejects(s.ownerCall('mc/x', {}, io), /not the password/);
  assert.equal(fs.existsSync(s.FILE()), false);
  const other = { ...a, call: async () => { throw Object.assign(new Error('nope'), { status: 403, body: {} }); }, canAsk: () => true, ask: () => assert.fail('asked') };
  await assert.rejects(s.ownerCall('mc/x', {}, other), /nope/);
});

test('the wizard signs in before its questions, also with an older app', async () => {
  const a = app();
  await s.signInFirst({ ...a, canAsk: () => true, atTerminal: () => true, ask: answers('right') });
  assert.equal(s.kept(a.url), 'good');
  fs.rmSync(s.FILE());
  await assert.rejects(s.signInFirst({ ...a, canAsk: () => false, atTerminal: () => false }), /Run this in a terminal/);
  await s.signInFirst({ url: 'http://a', call: async () => { throw Object.assign(new Error('unknown'), { status: 404 }); }, canAsk: () => true, atTerminal: () => true });
});

// The real mc in a real (pseudo) terminal.
const hasScript = spawnSync('script', ['--version']).status === 0;
test('mc: asks in a terminal without showing it; an agent\'s run and a script are refused', { skip: hasScript ? false : 'script(1) is not installed' }, async () => {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d)).on('end', () => {
      const body = JSON.parse(raw);
      seen.push([req.url, body]);
      const reply = (status, out) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(out)); };
      if (req.url === '/api/mc/sign-in') return body.password === 'hunter22' ? reply(200, { session: 'good', days: 30 }) : reply(400, { error: 'That is not the password.', usage: true });
      if (body.session !== 'good') return reply(401, { error: 'needs the settings password', usage: true, signIn: true });
      return reply(200, { logged: body.message });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const cli = path.join(__dirname, '../mc-cli.js');
  const env = { PATH: process.env.PATH, HOME: home, AGENT_ID: 'sam', INTERNAL_API_SECRET: 'x', MC_API_URL: `http://127.0.0.1:${server.address().port}`, MC_DISCORD_NOTIFY: '0' };
  const run = (cmd, args, { extra = {}, type } = {}) => new Promise((resolve) => {
    const p = execFile(cmd, args, { env: { ...env, ...extra }, timeout: 20000 }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, out: stdout + stderr }));
    if (type === undefined) p.stdin.end();
    else p.stdout.on('data', function wait(d) { if (/password: /.test(d)) { p.stdout.off('data', wait); p.stdin.write(type); } });
  });
  const tty = (line, opts) => run('script', ['-qec', `${process.execPath} ${cli} ${line}`, '/dev/null'], opts);
  try {
    const plain = await run(process.execPath, [cli, 'log', 'hi']);
    assert.equal(plain.code, 2);
    assert.match(plain.out, /needs the settings password/);
    const inRun = await tty('log hi', { extra: { MC_TASK_ID: 't1' }, type: '' });
    assert.ok(!/password: /.test(inRun.out), inRun.out);

    const asked = await tty('log hi', { type: 'hunter22\r' });
    assert.match(asked.out, /Logged: hi/);
    assert.ok(!asked.out.includes('hunter22'), 'not shown');
    seen.length = 0;
    assert.match((await tty('log again', { type: '' })).out, /Logged: again/);
    assert.equal(seen.length, 1, 'no second question');
    assert.equal((await run(process.execPath, [cli, 'log', 'hi'])).code, 2, 'a script does not get the kept session');
    assert.match((await run(process.execPath, [cli, 'sign-out'])).out, /Signed out/);
    assert.equal(fs.existsSync(path.join(home, '.config/mc/session')), false);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
