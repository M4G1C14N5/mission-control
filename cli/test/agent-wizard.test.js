'use strict';
// The `mc agent add` wizard (MC task 769bc310), with scripted answers and fakes for the
// harnesses and the API. Run: node --test cli/test/agent-wizard.test.js
process.env.MC_DISCORD_NOTIFY = '0';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough, Writable } = require('node:stream');

const { Wizard, makeIO, withCollectors, parseFlags, fieldsFromFlags, setEnvKey } = require('../agent-wizard');
const record = require('../../server/src/lib/agent-record');

function scripted(answers) {
  const input = new PassThrough();
  let out = '';
  const output = new Writable({ write(c, _e, cb) { out += c; cb(); } });
  const io = makeIO({ input, output });
  input.end(`${answers.join('\n')}\n`);
  return { io, text: () => out };
}

function fakes({ detect = {}, models, test: testResult = { ok: true, detail: 'answered "ok"' }, agents = [{ id: 'alex', role: 'Owner' }] } = {}) {
  const calls = [];
  const harnesses = {
    INSTALL_HINTS: { 'claude-code': 'install claude', 'minimax-code': 'install mcode', antigravity: 'install agy', openclaw: 'install openclaw', custom: '' },
    LOGIN_HINTS: { 'claude-code': 'claude auth login', 'minimax-code': 'mcode login', antigravity: 'agy', openclaw: 'openclaw onboard', custom: '' },
    async detect(h) { return detect[h] || { installed: false, loggedIn: null, detail: 'not found' }; },
    async listModels() { if (models instanceof Error) throw models; return models || { models: [{ id: 'sonnet', label: 'Sonnet' }, { id: 'opus', label: 'Opus' }], harnessDefault: 'claude-opus-5-5' }; },
    async testRun(draft, o) { calls.push(['testRun', draft, o.model]); return typeof testResult === 'function' ? testResult() : testResult; },
    async checkMcAccess() { return { ok: true, detail: 'alex can run mc' }; },
    async userInfo(u) { return { user: u, home: `/home/${u}` }; },
    fixHint: () => 'fix it',
    shellAs: (u, s) => ['/bin/bash', ['-lc', s]],
    q: (s) => `'${s}'`,
    realExec: async () => ({ code: 0, stdout: '', stderr: '' }),
  };
  const call = async (route, body) => {
    calls.push([route, body]);
    if (route === 'mc/agent-list') return { agents };
    if (route === 'mc/agent-add') return { agent: { id: body.id, ...body.fields } };
    throw new Error(`unexpected ${route}`);
  };
  const cfgValues = { MC_OWNER_ID: 'alex', MC_COLLECTORS: '' };
  const cfg = {
    get: (k) => cfgValues[k] || '', list: () => [], where: () => null, workspaceDir: () => '/nonexistent-ws', REPO_ENV: null, USER_ENV: '/dev/null',
  };
  return { calls, harnesses, call, cfg };
}

const ready = { installed: true, loggedIn: true, version: '2.1', detail: '' };

test('wizard: Enter through every default registers a tested agent with the live model and runs-as defaults', async () => {
  const f = fakes({ detect: { 'claude-code': ready } });
  // harness (default 3 = claude-code, the first ready one), model 1 (sonnet), nickname, role, runs-as Enter
  const { io, text } = scripted(['', '1', 'Ada Lovelace', 'Backend engineer for the shop repo', '']);
  const w = new Wizard({ io, call: f.call, cfg: f.cfg, record, harnesses: f.harnesses, exec: async () => ({ code: 0, stdout: '', stderr: '' }), me: 'alex', hostname: 'box1', restartWatcher: async () => ({ code: 0 }), runDoctor: async () => {}, sleep: async () => {} });
  const agent = await w.run();
  assert.equal(agent.id, 'ada-lovelace');
  const add = f.calls.find((c) => c[0] === 'mc/agent-add')[1];
  assert.deepEqual(add.fields, {
    name: 'Ada Lovelace', role: 'Backend engineer for the shop repo', harness: 'claude-code', unixUser: 'alex', workdir: os.homedir(),
    extraArgs: null, harnessConfig: null, instructions: null, emoji: null, host: 'box1', defaultModel: 'sonnet',
  });
  assert.deepEqual(add.models.map((m) => m.id), ['sonnet', 'opus']);
  const tr = f.calls.find((c) => c[0] === 'testRun');
  assert.equal(tr[2], 'sonnet', 'the test run uses the picked model');
  const out = text();
  assert.match(out, /Claude Code\s+✔ installed 2\.1, logged in/);
  assert.match(out, /install: install mcode/, 'missing harnesses get install hints');
  assert.match(out, /0\) harness default \(claude-opus-5-5\)/);
  assert.match(out, /id: ada-lovelace/);
  assert.match(out, /✔ passed/);
  assert.match(out, /Next: AGENT_ID=alex mc task add .* --agent ada-lovelace/);
});

test('wizard: a failed test run shows the harness error and fix; retry, then skip and save', async () => {
  let n = 0;
  const f = fakes({
    detect: { 'claude-code': ready },
    test: () => (++n === 1 ? { ok: false, detail: 'Invalid API key', output: 'Invalid API key · Please run /login', hint: 'Log in as alex: claude auth login' } : { ok: false, detail: 'still failing', output: '', hint: '' }),
  });
  const { io, text } = scripted(['1', '0', 'Bo', '', '', 'r', 's']);
  const w = new Wizard({ io, call: f.call, cfg: f.cfg, record, harnesses: f.harnesses, exec: async () => ({ code: 0, stdout: '', stderr: '' }), me: 'alex', hostname: 'box1', restartWatcher: async () => ({ code: 0 }), runDoctor: async () => {}, sleep: async () => {} });
  const agent = await w.run();
  assert.equal(agent.id, 'bo');
  assert.equal(n, 2, 'retried once');
  const out = text();
  assert.match(out, /✘ failed: Invalid API key/);
  assert.match(out, /Invalid API key · Please run \/login/);
  assert.match(out, /fix: Log in as alex: claude auth login/);
  assert.match(out, /Registered Bo \(bo\)/);
});

test('wizard: taken nickname slug gets a free id; quit saves nothing', async () => {
  const f = fakes({ detect: { 'claude-code': ready }, agents: [{ id: 'alex', role: 'Owner' }, { id: 'claude' }] });
  const { io, text } = scripted(['1', '0', 'Claude', '', '', '', 'q']);
  const w = new Wizard({ io, call: f.call, cfg: f.cfg, record, harnesses: f.harnesses, exec: async () => ({ code: 0, stdout: '', stderr: '' }), me: 'alex', test: null });
  f.harnesses.testRun = async () => ({ ok: false, detail: 'boom', output: '', hint: 'fix it' });
  const agent = await w.run();
  assert.equal(agent, null);
  assert.match(text(), /The id "claude" is taken\. Id to use: \[claude-2\]/);
  assert.match(text(), /Nothing saved/);
  assert.equal(f.calls.some((c) => c[0] === 'mc/agent-add'), false);
});

test('wizard: model listing errors offer retry / skip with the harness error', async () => {
  const f = fakes({ detect: { 'claude-code': ready }, models: new Error('claude did not answer the model query: not logged in') });
  const { io, text } = scripted(['1', 's', 'Bo', '', '']);
  const w = new Wizard({ io, call: f.call, cfg: f.cfg, record, harnesses: f.harnesses, exec: async () => ({ code: 0, stdout: '', stderr: '' }), me: 'alex', hostname: 'h', restartWatcher: async () => ({ code: 0 }), runDoctor: async () => {}, sleep: async () => {} });
  const agent = await w.run();
  assert.equal(agent.defaultModel, null);
  assert.match(text(), /Could not list models: claude did not answer the model query: not logged in/);
});

test('withCollectors adds the dispatcher and the harness collector in order; unset stays unset', () => {
  assert.deepEqual(withCollectors(['host', 'projects', 'alerts'], ['dispatcher', 'minimax-code']), ['minimax-code', 'host', 'projects', 'dispatcher', 'alerts']);
  assert.deepEqual(withCollectors(['host', 'dispatcher', '/x/my.js', 'alerts'], ['dispatcher']), ['host', 'dispatcher', '/x/my.js', 'alerts']);
  assert.equal(withCollectors([], ['dispatcher']), null);
});

test('parseFlags / fieldsFromFlags / setEnvKey', () => {
  const f = parseFlags(['ada', '--harness', 'custom', '--command=aider {prompt}', '--user', 'bob', '--no-test', '--model', 'x-1', '--headless']);
  assert.deepEqual(f._, ['ada']);
  assert.equal(f['no-test'], true);
  assert.deepEqual(fieldsFromFlags(f), { harness: 'custom', unixUser: 'bob', harnessConfig: { command: 'aider {prompt}', headless: true }, defaultModel: 'x-1' });
  const f2 = parseFlags(['ada', '--tmux']);
  assert.deepEqual(fieldsFromFlags(f2), { harnessConfig: { headless: false } });
  const f3 = parseFlags(['agy', '--harness', 'antigravity', '--agy-mode', 'accept-edits']);
  assert.deepEqual(fieldsFromFlags(f3), { harness: 'antigravity', harnessConfig: { mode: 'accept-edits' } });
  const f4 = parseFlags(['agy', '--agy-mode=plan']);
  assert.deepEqual(fieldsFromFlags(f4), { harnessConfig: { mode: 'plan' } });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-env-'));
  const file = path.join(dir, 'env');
  fs.writeFileSync(file, 'A="1"\nMC_COLLECTORS="host"\n');
  setEnvKey(file, 'MC_COLLECTORS', 'host,dispatcher');
  setEnvKey(file, 'NEW', 'v');
  assert.equal(fs.readFileSync(file, 'utf8'), 'A="1"\nMC_COLLECTORS="host,dispatcher"\nNEW="v"\n');
  fs.rmSync(dir, { recursive: true, force: true });
});
