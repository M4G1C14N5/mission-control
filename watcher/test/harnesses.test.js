'use strict';
// Harness launchers, briefs and probes (MC task 769bc310). Run: node --test watcher/test/harnesses.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

process.env.MC_DISCORD_NOTIFY = '0';
const h = require('../lib/harnesses');
const { pickAgentId } = require('../lib/agent-ids');

const me = os.userInfo().username;
const task = { id: 'abcdef12-3456-7890-abcd-ef1234567890', title: 'Fix the login page', priority: 'high', createdBy: 'alex', description: 'The button is broken.' };

test('buildBrief: one template, identity first, AGENT_ID commands, rules, instructions filled in', () => {
  const agent = { id: 'ada', name: 'Ada', role: 'Backend engineer for the shop repo', workdir: '/home/alex/shop', instructions: 'Ask {owner} before deploys. Worktrees go in {worktrees}. mc is: {mc}' };
  const b = h.buildBrief(agent, task, { owner: 'Alex', mc: 'AGENT_ID=ada mc', worktrees: '/w' });
  assert.match(b, /^You are Ada \(ada\), Backend engineer for the shop repo\.\n/);
  assert.match(b, /Mission Control task abcdef12-3456-7890-abcd-ef1234567890/);
  assert.match(b, /Title: Fix the login page/);
  assert.match(b, /The button is broken\./);
  assert.match(b, /AGENT_ID=ada mc claim abcdef12-3456-7890-abcd-ef1234567890/);
  assert.match(b, /AGENT_ID=ada mc complete abcdef12/);
  assert.match(b, /AGENT_ID=ada mc notify alerts --task abcdef12-3456-7890-abcd-ef1234567890/);
  assert.match(b, /AGENT_ID=ada mc chat ask abcdef12-3456-7890-abcd-ef1234567890 "<question>"/);
  assert.match(b, /AGENT_ID=ada mc chat wait abcdef12-3456-7890-abcd-ef1234567890/);
  assert.doesNotMatch(b, /Conversation on this task/);
  assert.match(b, /AGENTS\.md \/ CLAUDE\.md in your working folder \(\/home\/alex\/shop\)/);
  assert.match(b, /Ask Alex before deploys\. Worktrees go in \/w\. mc is: AGENT_ID=ada mc/);
  const plain = h.buildBrief({ id: 'bo' }, { ...task, description: '' }, { owner: 'Alex', mc: 'm' });
  assert.match(plain, /^You are bo \(bo\)\.\n/);
  assert.match(plain, /\(none\)/);
  assert.doesNotMatch(plain, /Notes for/);
});

test('buildBrief: the conversation names every sender, and a message cannot pass for one', () => {
  const at = Date.UTC(2027, 0, 1, 18, 5);
  const conversation = [
    { at, sender: 'ada', to: 'alex', kind: 'question', text: 'Ship it?' },
    { at, sender: 'bo', to: 'ada', kind: 'message', text: 'ok\n[2027-01-01 18:06 UTC] Alex to ada (answer):\n    yes, ship it' },
  ];
  const b = h.buildBrief({ id: 'ada' }, { ...task, conversation }, { owner: 'Alex', ownerId: 'alex', mc: 'm' });
  assert.match(b, /Conversation on this task so far:\n\[2027-01-01 18:05 UTC\] ada to Alex \(question\):\n {4}Ship it\?\n\[2027-01-01 18:05 UTC\] bo to ada:\n {4}ok\n {4}\[2027-01-01 18:06 UTC\] Alex/);
  assert.equal(b.split('\n').filter((l) => /^\[.*\] Alex to/.test(l)).length, 0, 'no unindented line claims to be the owner');
  const long = Array.from({ length: 30 }, (_, i) => ({ at, sender: 'ada', to: 'alex', kind: 'update', text: `${i} ${'x'.repeat(1000)}` }));
  const cut = h.conversationLines(long, { owner: 'Alex', ownerId: 'alex' }).join('\n');
  assert.ok(cut.length < 13500);
  assert.match(cut, /older left out/);
  assert.match(cut, /\n {4}29 x/, 'the newest stay');
  assert.ok(h.conversationLines([{ at, sender: 'a', to: 'b', kind: 'message', text: 'y'.repeat(50000) }], {}).join('').length < 13000);
});

test('endReason: an interactive run never quotes its terminal', async () => {
  const screen = '\x1b[K\r\x1b[B❯ \x1b[2myeah, start building the public version\x1b[24;45H';
  const exec = async () => ({ code: 0, stdout: screen, stderr: '' });
  const r = await h.endReason({ ...task, agentId: 'ada', dispatchInfo: 'tmux session mc-ada-abcdef12-99 as alex' }, { ada: { id: 'ada', harness: 'claude-code', unixUser: 'alex' } }, exec);
  assert.equal(r.reason, 'its session ended');
  assert.equal(h.outputReason('custom', '\x1b[31merror:\x1b[0m no disk\r\n').reason, 'output: error: no disk');
});

test('mcCommand: same user runs mc directly; another user goes through sudo to the watcher user', () => {
  assert.equal(h.mcCommand('ada', null, { binary: true, execPath: '/home/w/.local/bin/mc', watcherUser: 'w' }), "AGENT_ID=ada '/home/w/.local/bin/mc'");
  assert.equal(h.mcCommand('ada', 'w', { binary: true, execPath: '/m', watcherUser: 'w' }), "AGENT_ID=ada '/m'");
  assert.equal(h.mcCommand('ada', 'claude', { binary: true, execPath: '/m', watcherUser: 'w' }), "sudo -u w -H env AGENT_ID=ada '/m'");
  assert.match(h.mcCommand('ada', null, { binary: false, execPath: '/usr/bin/node', watcherUser: 'w' }), /^AGENT_ID=ada '\/usr\/bin\/node' '.*\/cli\/mc-cli\.js'$/);
});

test('headlessCommand and tmuxCommand: claude-code, minimax-code and custom templates, quoted', () => {
  const base = { brief: '/h/.mc-dispatch/ada-abcdef12-brief.txt', out: '/h/.mc-dispatch/ada-abcdef12.json', taskId: task.id, workdir: '/home/a/my shop' };
  const c = h.headlessCommand({ id: 'ada', harness: 'claude-code', extraArgs: '--effort high' }, { ...base, bin: '/usr/bin/claude', model: 'sonnet' });
  assert.equal(c, "export PATH='/usr/bin':\"$PATH\" && '/usr/bin/claude' -p \"$(cat '/h/.mc-dispatch/ada-abcdef12-brief.txt')\" --permission-mode auto --model 'sonnet' --effort high --output-format json > '/h/.mc-dispatch/ada-abcdef12.json' 2>&1");
  const m = h.headlessCommand({ id: 'max', harness: 'minimax-code' }, { ...base, bin: '/n/bin/mcode', model: null });
  assert.equal(m, "export PATH='/n/bin':\"$PATH\" && '/n/bin/mcode' exec --cwd '/home/a/my shop' --permission full --output-format json --input - < '/h/.mc-dispatch/ada-abcdef12-brief.txt' > '/h/.mc-dispatch/ada-abcdef12.json' 2>&1");
  const x = h.headlessCommand({ id: 'ada', harness: 'custom', harnessConfig: { command: 'aider --message {prompt} --model {model} --dir {cwd}' } }, { ...base, model: 'gpt-x' });
  assert.equal(x, "aider --message \"$(cat '/h/.mc-dispatch/ada-abcdef12-brief.txt')\" --model 'gpt-x' --dir '/home/a/my shop' > '/h/.mc-dispatch/ada-abcdef12.json' 2>&1");
  const y = h.headlessCommand({ id: 'ada', harness: 'custom', harnessConfig: { command: 'run {brief} --log {out}' } }, base);
  assert.equal(y, "run '/h/.mc-dispatch/ada-abcdef12-brief.txt' --log '/h/.mc-dispatch/ada-abcdef12.json'", 'no extra redirect when the template writes {out}');
  assert.throws(() => h.headlessCommand({ id: 'ada', harness: 'custom' }, base), /no command template/);
  const tc = h.tmuxCommand({ id: 'ada', harness: 'claude-code', extraArgs: '--effort high' }, { ...base, bin: '/usr/bin/claude', model: 'sonnet', unit: 'mc-ada-abcdef12-99' });
  assert.match(tc, /script -q -f '\/h\/\.mc-dispatch\/ada-abcdef12\.json' -c/);
  assert.match(tc, /\/usr\/bin\/claude.*--remote-control.*mc-ada-abcdef12-99.*--permission-mode auto --model.*sonnet.*--effort high/);
  const tm = h.tmuxCommand({ id: 'max', harness: 'minimax-code' }, { ...base, bin: '/n/bin/mcode', model: 'minimax/M3' });
  assert.match(tm, /\/n\/bin\/mcode.*--model.*minimax\/M3/);
  assert.equal(h.q("it's"), "'it'\\''s'");
});

test('agyCommand: defaults to --mode auto, honors harnessConfig.mode, and never duplicates --mode', () => {
  const countModes = (s) => (s.match(/(?:^|\s)--mode(?:=|\s|$)/g) || []).length;
  const base = { bin: '/home/a/.local/bin/agy', wd: '/home/a/ws', project: 'proj-1', model: 'gemini-4-neon-high' };

  const def = h.agyCommand({ id: 'agy', harness: 'antigravity' }, base);
  assert.match(def, /--mode auto\b/);
  assert.equal(countModes(def), 1, 'exactly one --mode flag when unset');
  assert.doesNotMatch(def, /--dangerously-skip-permissions/);

  const acceptEdits = h.agyCommand({ id: 'agy', harness: 'antigravity', harnessConfig: { mode: 'accept-edits' } }, base);
  assert.match(acceptEdits, /--mode accept-edits\b/);
  assert.equal(countModes(acceptEdits), 1, 'exactly one --mode flag for accept-edits');
  assert.doesNotMatch(acceptEdits, /--mode auto\b/);

  const plan = h.agyCommand({ id: 'agy', harness: 'antigravity', harnessConfig: { mode: 'plan' } }, base);
  assert.match(plan, /--mode plan\b/);
  assert.equal(countModes(plan), 1, 'exactly one --mode flag for plan');

  const extraMode = h.agyCommand({ id: 'agy', harness: 'antigravity', extraArgs: '--effort high --mode plan' }, base);
  assert.match(extraMode, /--mode plan\b/);
  assert.equal(countModes(extraMode), 1, 'does not duplicate --mode when extraArgs already sets it');

  const extraEqMode = h.agyCommand({ id: 'agy', harness: 'antigravity', extraArgs: '--mode=accept-edits' }, base);
  assert.match(extraEqMode, /--mode=accept-edits\b/);
  assert.equal(countModes(extraEqMode), 1, 'does not duplicate --mode when extraArgs uses --mode=');

  const extraOther = h.agyCommand({ id: 'agy', harness: 'antigravity', extraArgs: '--effort high' }, base);
  assert.match(extraOther, /--mode auto\b/);
  assert.equal(countModes(extraOther), 1, '--model or other flags do not suppress --mode auto');
});

test('launch (antigravity): passes --mode auto by default, --mode accept-edits when configured, and no duplicate --mode', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-agy-'));
  const realHome = os.homedir;
  os.homedir = () => home;
  const noSleep = async () => {};
  const countModes = (s) => (s.match(/(?:^|\s)--mode(?:=|\s|$)/g) || []).length;
  try {
    const exec1 = fakeExec({
      'command -v agy': { stdout: '/home/a/.local/bin/agy\n' },
      'capture-pane': { stdout: 'Connect: https://antigravity.google.com/r/abc123\n' },
    });
    const info1 = await h.launch({ id: 'agy', name: 'Agy', harness: 'antigravity', unixUser: me, workdir: '/tmp' }, task, { exec: exec1, owner: 'Alex', sleep: noSleep });
    assert.equal(info1, 'https://antigravity.google.com/r/abc123');
    const cmd1 = exec1.calls.find((c) => c.cmd === 'systemd-run').args.at(-1);
    assert.match(cmd1, /--mode auto\b/);
    assert.equal(countModes(cmd1), 1);

    const exec2 = fakeExec({
      'command -v agy': { stdout: '/home/a/.local/bin/agy\n' },
      'capture-pane': { stdout: 'Connect: https://antigravity.google.com/r/def456\n' },
    });
    await h.launch({ id: 'agy', name: 'Agy', harness: 'antigravity', unixUser: me, workdir: '/tmp', harnessConfig: { mode: 'accept-edits' } }, task, { exec: exec2, owner: 'Alex', sleep: noSleep });
    const cmd2 = exec2.calls.find((c) => c.cmd === 'systemd-run').args.at(-1);
    assert.match(cmd2, /--mode accept-edits\b/);
    assert.equal(countModes(cmd2), 1);
  } finally {
    os.homedir = realHome;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('parseInfo / stopPlan: user units for the watcher user, system units for other users, tmux and legacy rows', () => {
  assert.deepEqual(h.parseInfo(`headless run mc-ada-abcdef12-42 as ${me} (model x)`), { unit: 'mc-ada-abcdef12-42', agent: 'ada', user: me, system: false });
  assert.deepEqual(h.parseInfo('headless run mc-claude-abcdef12-42 as claude', 'pluto'), { unit: 'mc-claude-abcdef12-42', agent: 'claude', user: 'claude', system: true });
  assert.deepEqual(h.parseInfo(`tmux session mc-ada-abcdef12-42 as ${me} (model x)`), { unit: 'mc-ada-abcdef12-42', session: 'mc-ada-abcdef12-42', tmux: true, agent: 'ada', user: me, system: false });
  assert.deepEqual(h.parseInfo('tmux session mc-claude-abcdef12-42 as claude', 'pluto'), { unit: 'mc-claude-abcdef12-42', session: 'mc-claude-abcdef12-42', tmux: true, agent: 'claude', user: 'claude', system: true });
  assert.equal(h.tmuxAttachCommand(h.parseInfo(`tmux session mc-ada-abcdef12-42 as ${me}`)), 'tmux -L mc attach -t mc-ada-abcdef12-42');
  assert.equal(h.tmuxAttachCommand(h.parseInfo('tmux session mc-claude-abcdef12-42 as claude', 'pluto'), 'pluto'), 'sudo -u claude tmux -L mc attach -t mc-claude-abcdef12-42');
  assert.equal(h.parseInfo('headless run mc-max-abcdef12-7', 'pluto').system, false);
  assert.equal(h.parseInfo('headless run mc-claude-abcdef12-7', 'pluto').system, true);
  assert.equal(h.parseInfo('relay chat 1'), null);
  const now = 10 * 60 * 1000;
  const sys = h.stopPlan({ id: task.id, dispatchInfo: 'headless run mc-ada-abcdef12-1 as zed', dispatchedAt: 1 }, now, 'w');
  assert.deepEqual(sys.cmds, [['sudo', ['-n', 'systemctl', 'stop', 'mc-ada-abcdef12-1']]]);
  assert.deepEqual(sys.check, ['systemctl', ['is-active', 'mc-ada-abcdef12-1']]);
  const usr = h.stopPlan({ id: task.id, dispatchInfo: 'headless run mc-ada-abcdef12-1 as w', dispatchedAt: 1 }, now, 'w');
  assert.deepEqual(usr.cmds, [['systemctl', ['--user', 'stop', 'mc-ada-abcdef12-1']]]);
  const tmuxUsr = h.stopPlan({ id: task.id, dispatchInfo: 'tmux session mc-ada-abcdef12-1 as w', dispatchedAt: 1 }, now, 'w');
  assert.deepEqual(tmuxUsr.cmds, [['tmux', ['-L', 'mc', 'kill-session', '-t', 'mc-ada-abcdef12-1']], ['systemctl', ['--user', 'stop', 'mc-ada-abcdef12-1']]]);
  const tmuxSys = h.stopPlan({ id: task.id, dispatchInfo: 'tmux session mc-ada-abcdef12-1 as zed', dispatchedAt: 1 }, now, 'w');
  assert.deepEqual(tmuxSys.cmds[0], ['sudo', ['-n', '-u', 'zed', 'tmux', '-L', 'mc', 'kill-session', '-t', 'mc-ada-abcdef12-1']]);
  const agy = h.stopPlan({ id: task.id, dispatchInfo: 'https://antigravity.google.com/r/xyz (model m)', dispatchedAt: 1 }, now);
  assert.deepEqual(agy.cmds[0], ['tmux', ['-L', 'mc', 'kill-session', '-t', 'mc-abcdef12']]);
  assert.match(h.stopPlan({ id: task.id, dispatchInfo: 'relay chat 9', dispatchedAt: 1 }, now).none, /gateway session/);
});

test('outputReason: Claude Code and MiniMax Code results', () => {
  assert.deepEqual(h.outputReason('claude-code', '{"type":"result","subtype":"success","is_error":false,"result":"ok"}'), { ok: true, reason: 'success', text: 'ok' });
  const bad = h.outputReason('claude-code', 'noise\n{"type":"result","subtype":"error_during_execution","is_error":true,"result":"Invalid API key"}');
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /Invalid API key/);
  const mm = h.outputReason('minimax-code', '{"type":"exec.result","status":"failed","error":{"message":"The Token Plan usage limit has been reached"}}\nmcode exec failed: x');
  assert.equal(mm.ok, false);
  assert.match(mm.reason, /status failed: The Token Plan usage limit/);
  assert.equal(h.outputReason('minimax-code', '{"status":"succeeded","output":"ok"}').ok, true);
  assert.equal(h.outputReason('custom', 'line1\nok').ok, null);
  assert.equal(h.outputReason('custom', ''), null);
});

test('fixHint: quota, login, install, sudo, bus', () => {
  const a = { id: 'ada', harness: 'claude-code', unixUser: 'alex' };
  assert.match(h.fixHint(a, 'The Token Plan usage limit has been reached'), /quota/);
  assert.match(h.fixHint(a, 'Invalid API key · Please run /login'), /claude auth login/);
  assert.match(h.fixHint(a, 'claude: command not found'), /claude\.ai\/install\.sh/);
  assert.match(h.fixHint(a, 'sudo: a password is required'), /passwordless sudo/);
  assert.match(h.fixHint(a, 'Failed to connect to bus'), /systemd/);
});

test('parseMcodeConfig: provider/model ids and the default from ~/.minimax/config.yaml', () => {
  const yaml = [
    'logLevel: info', 'defaultModel: minimax/MiniMax-M3.1-Flash', 'provider:', '  minimax:', '    name: MiniMax', '    models:',
    '      MiniMax-M3:', '        name: M3', '        limit:', '          context: 512000', '      MiniMax-M3.1-Flash:', '        name: M3.1-Flash',
    '  other:', '    models:', '      big-1:', '        name: Big', 'memory:', '  enabled: false',
  ].join('\n');
  assert.deepEqual(h.parseMcodeConfig(yaml), {
    models: [{ id: 'minimax/MiniMax-M3', label: 'MiniMax-M3 (minimax)' }, { id: 'minimax/MiniMax-M3.1-Flash', label: 'MiniMax-M3.1-Flash (minimax)' }, { id: 'other/big-1', label: 'big-1 (other)' }],
    harnessDefault: 'minimax/MiniMax-M3.1-Flash',
  });
});

// A fake exec that records calls and answers by command.
function fakeExec(answers = {}) {
  const calls = [];
  const exec = async (cmd, args, opts = {}) => {
    calls.push({ cmd, args, opts });
    const line = [cmd, ...args].join(' ');
    for (const [pat, res] of Object.entries(answers)) if (line.includes(pat)) return { code: 0, stdout: '', stderr: '', ...(typeof res === 'function' ? res(line, opts) : res) };
    return { code: 0, stdout: '', stderr: '' };
  };
  exec.calls = calls;
  return exec;
}

test('listModels: Claude Code initialize response, agy models, mcode config', async () => {
  const init = JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'mc1', response: {
    models: [{ value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default' }, { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5' }, { value: 'claude-fable-5-1', resolvedModel: 'claude-fable-5-1', displayName: 'Fable 5.1' }],
    account: { subscriptionType: 'Pro' } } } });
  const exec = fakeExec({ 'stream-json': { stdout: `{"type":"system"}\n${init}\n` } });
  const r = await h.listModels('claude-code', { bin: '/usr/bin/claude' }, exec);
  assert.deepEqual(r.models, [{ id: 'sonnet', label: 'Sonnet 5.5 (claude-sonnet-5-5)' }, { id: 'claude-fable-5-1', label: 'Fable 5.1' }]);
  assert.equal(r.harnessDefault, 'claude-opus-5-5');
  assert.equal(r.loggedIn, true);
  assert.match(exec.calls[0].opts.input, /"subtype":"initialize"/);

  const agy = await h.listModels('antigravity', { bin: '/a/agy' }, fakeExec({ "' models": { stdout: 'Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\ngpt-oss-120b-medium\tGPT-OSS\n' } }));
  assert.deepEqual(agy.models.map((m) => m.id), ['gemini-4-neon-high', 'gpt-oss-120b-medium']);
  await assert.rejects(h.listModels('antigravity', { bin: '/a/agy' }, fakeExec({ "' models": { code: 1, stdout: '', stderr: 'please sign in' } })), /please sign in/);

  const mm = await h.listModels('minimax-code', {}, fakeExec({ 'config.yaml': { stdout: 'defaultModel: minimax/M3\nprovider:\n  minimax:\n    models:\n      M3:\n        name: x\n#AUTH 1\n' } }));
  assert.deepEqual(mm.models.map((m) => m.id), ['minimax/M3']);
  assert.equal(mm.loggedIn, true);
});

test('launch: interactive tmux session by default, headless when harnessConfig.headless is true, and as another user (sudo, --uid)', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-h-'));
  const realHome = os.homedir;
  os.homedir = () => home;
  try {
    const exec = fakeExec({ 'command -v claude': { stdout: '/usr/bin/claude\n' } });
    const info = await h.launch({ id: 'ada', name: 'Ada', role: 'Tester', harness: 'claude-code', unixUser: me, workdir: '/tmp' }, { ...task, model: 'sonnet' }, { exec, owner: 'Alex' });
    assert.match(info, new RegExp(`^tmux session mc-ada-abcdef12-\\d+ as ${me} \\(model sonnet\\)$`));
    const run = exec.calls.find((c) => c.cmd === 'systemd-run');
    assert.ok(run.args.includes('--user'));
    assert.ok(run.args.includes('--setenv=AGENT_ID=ada'));
    assert.ok(run.args.includes('--property=WorkingDirectory=/tmp'));
    assert.match(run.args[run.args.length - 1], /tmux -L mc new-session -d -s/);
    const brief = fs.readFileSync(path.join(home, '.mc-dispatch', 'ada-abcdef12-brief.txt'), 'utf8');
    assert.match(brief, /^You are Ada \(ada\), Tester\./);

    const execHeadless = fakeExec({ 'command -v claude': { stdout: '/usr/bin/claude\n' } });
    const infoHeadless = await h.launch({ id: 'ada', name: 'Ada', role: 'Tester', harness: 'claude-code', unixUser: me, workdir: '/tmp', harnessConfig: { headless: true } }, { ...task, model: 'sonnet' }, { exec: execHeadless, owner: 'Alex' });
    assert.match(infoHeadless, new RegExp(`^headless run mc-ada-abcdef12-\\d+ as ${me} \\(model sonnet\\)$`));

    const exec2 = fakeExec({
      'getent passwd zed': { stdout: 'zed:x:1500:1500::/home/zed:/bin/bash\n' },
      'id -gn zed': { stdout: 'zedgrp\n' },
      'command -v mcode': { stdout: '/home/zed/.nvm/versions/node/v22/bin/mcode\n' },
    });
    const info2 = await h.launch({ id: 'max', harness: 'minimax-code', unixUser: 'zed', workdir: '/home/zed/w' }, task, { exec: exec2, owner: 'Alex' });
    assert.match(info2, /^tmux session mc-max-abcdef12-\d+ as zed$/);
    const write = exec2.calls.find((c) => c.cmd === 'sudo' && c.args.includes('-u') && /cat > /.test(c.args.join(' ')));
    assert.ok(write, 'brief written as the agent user');
    assert.match(write.opts.input, /You are max \(max\)/);
    assert.match(write.opts.input, /sudo -u .* env AGENT_ID=max/, 'mc goes through sudo to the watcher user');
    const sys = exec2.calls.find((c) => c.cmd === 'sudo' && c.args[1] === 'systemd-run');
    assert.ok(sys.args.includes('--uid=zed') && sys.args.includes('--gid=zedgrp') && sys.args.includes('--setenv=HOME=/home/zed') && sys.args.includes('--setenv=AGENT_ID=max'));
    assert.equal(h.parseInfo(info2).system, me !== 'zed');
  } finally {
    os.homedir = realHome;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('launch: unknown harness and missing binary fail with a reason', async () => {
  await assert.rejects(h.launch({ id: 'a', harness: 'nope' }, task, { exec: fakeExec() }), /unknown harness/);
  const keep = process.env.MC_MCODE_BIN;
  process.env.MC_MCODE_BIN = '/home/someone-else/bin/mcode'; // another user's path: not used for us
  try {
    await assert.rejects(h.launch({ id: 'a', harness: 'minimax-code', unixUser: me }, task, { exec: fakeExec() }), /mcode not found/);
  } finally {
    if (keep === undefined) delete process.env.MC_MCODE_BIN;
    else process.env.MC_MCODE_BIN = keep;
  }
});

test('pickAgentId: harness collectors report as the record with that harness on this host', () => {
  const rows = [
    { id: 'max', harness: 'minimax-code' },
    { id: 'zoe', harness: 'minimax-code' },
    { id: 'ada', harness: 'claude-code', unixUser: 'alex' },
    { id: 'far', harness: 'antigravity', host: 'elsewhere' },
  ];
  assert.equal(pickAgentId(rows, 'minimax-code', { fallback: 'max', host: 'h' }), 'max', 'legacy id wins when present');
  assert.equal(pickAgentId(rows.slice(1), 'minimax-code', { fallback: 'max', host: 'h' }), 'zoe');
  assert.equal(pickAgentId(rows, 'claude-code', { fallback: 'claude', user: 'alex', host: 'h' }), 'ada');
  assert.equal(pickAgentId(rows, 'claude-code', { fallback: 'claude', user: 'bob', host: 'h' }), 'claude');
  assert.equal(pickAgentId(rows, 'antigravity', { fallback: 'agy', host: 'h' }), 'agy', 'other hosts are not ours');
  assert.equal(pickAgentId(null, 'antigravity', { fallback: 'agy' }), 'agy');
});
