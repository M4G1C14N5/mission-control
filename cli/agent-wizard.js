'use strict';
// `mc agent add`: add a working AI agent from Mission Control itself (MC task 769bc310).
//
//   mc agent add                      the wizard (also run at the end of install.sh)
//   mc agent add <id> --harness <h> [--model <m>] [--name N] [--role R] [--user U]
//       [--workdir W] [--args A] [--command T] [--models-command T] [--project P]
//       [--session S] [--instructions I] [--emoji E] [--picture P] [--no-test] [--yes]   scripts
//   mc agent add <id> [--name N] [--role R] [--emoji E]                   board-only record (the owner)
//
// Wizard steps: a) harness (detected, marked, install hints) b) default model, listed live
// by the harness c) nickname -> id d) role e) runs as (Unix user + working folder)
// f) test run through the real launcher g) register, enable the dispatcher (+ the harness
// collector), restart the watcher, mc doctor, and print the next command.
// Everything is injectable for tests (cli/test/agent-wizard.test.js).

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');

// Static requires (bundled into the single binary).
const lib = {
  cfg: () => require('../server/src/lib/mc-config.js'),
  client: () => require('../server/src/lib/mc-client.js'),
  record: () => require('../server/src/lib/agent-record.js'),
  harnesses: () => require('../watcher/lib/harnesses.js'),
  collectors: () => require('../watcher/lib/collector.js'),
  doctor: () => require('./doctor.js'),
};

// The harness collector that observes this kind of agent, when it can run here.
const HARNESS_COLLECTOR = { 'minimax-code': 'minimax-code', antigravity: 'antigravity', 'claude-code': 'claude-code', openclaw: 'openclaw' };
const ORDER = ['openclaw', 'antigravity', 'claude-code', 'minimax-code', 'host', 'projects', 'dispatcher', 'limits', 'alerts'];

// A line-queue prompt reader: works on a TTY, on /dev/tty when stdin is a pipe (curl | sh),
// and with answers piped in (tests, scripts).
function makeIO({ input, output = process.stdout } = {}) {
  let src = input;
  let piped = Boolean(input);
  if (!src) {
    src = process.stdin;
    piped = !process.stdin.isTTY;
    if (piped && process.env.MC_WIZARD_STDIN !== '1') {
      try {
        const fd = fs.openSync('/dev/tty', 'r');
        src = fs.createReadStream(null, { fd });
        piped = false;
      } catch {
        /* no terminal: piped answers */
      }
    }
  }
  const rl = readline.createInterface({ input: src, output, terminal: false });
  const lines = [];
  const waiting = [];
  let closed = false;
  rl.on('line', (l) => (waiting.length ? waiting.shift()(l) : lines.push(l)));
  rl.on('close', () => {
    closed = true;
    while (waiting.length) waiting.shift()(null);
  });
  const next = () => (lines.length ? Promise.resolve(lines.shift()) : closed ? Promise.resolve(null) : new Promise((r) => waiting.push(r)));
  return {
    print: (s = '') => output.write(`${s}\n`),
    async ask(question, def = '') {
      output.write(def ? `${question} [${def}] ` : `${question} `);
      const a = await next();
      if (a === null) throw Object.assign(new Error('no more input (wizard cancelled)'), { isUsage: true });
      if (piped) output.write(`${a.trim()}\n`); // a terminal echoes the answer itself
      return a.trim() || def;
    },
    close: () => rl.close(),
  };
}

const mark = (d) => {
  if (!d.installed) return `✘ not installed${d.detail ? ` (${d.detail.replace(/\. Install:.*/, '')})` : ''}`;
  const v = d.version ? ` ${d.version}` : '';
  if (d.loggedIn === false) return `⚠ installed${v}, not logged in`;
  return `✔ installed${v}${d.loggedIn ? ', logged in' : ''}`;
};

// MC_COLLECTORS with the dispatcher and (optionally) one harness collector added, in the
// built-in order, module paths kept at their place before limits/alerts. Pure; unit-tested.
function withCollectors(current, add) {
  const list = current.length ? [...current] : null;
  if (!list) return null; // unset = every built-in already
  for (const name of add) {
    if (!name || list.includes(name)) continue;
    const at = ORDER.indexOf(name);
    let i = list.findIndex((x) => ORDER.indexOf(x) > at);
    if (i < 0) i = list.length;
    list.splice(i, 0, name);
  }
  return list;
}

// Replace KEY=... in an env file or append it (mode kept). Returns the file.
function setEnvKey(file, key, value) {
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    /* new file */
  }
  const line = `${key}="${value}"`;
  const re = new RegExp(`^\\s*(export\\s+)?${key}=.*$`, 'm');
  text = re.test(text) ? text.replace(re, line) : `${text}${text && !text.endsWith('\n') ? '\n' : ''}${line}\n`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode: 0o600 });
  return file;
}

// Which config file holds (or should hold) a key on this box.
function configFile(cfg, key) {
  const w = cfg.where(key);
  if (w === 'env') return null; // set in the process environment: can't edit it from here
  if (w === 'repo .env') return cfg.REPO_ENV;
  if (w === '~/.config/mc/env') return cfg.USER_ENV;
  return cfg.REPO_ENV && fs.existsSync(cfg.REPO_ENV) ? cfg.REPO_ENV : cfg.USER_ENV;
}

function parseFlags(args) {
  const out = { _: [] };
  const valued = ['--harness', '--model', '--name', '--nickname', '--role', '--user', '--workdir', '--folder', '--args', '--command', '--models-command',
    '--project', '--session', '--agy-mode', '--instructions', '--instructions-file', '--emoji', '--picture', '--host', '--needs-approval', '--can-approve', '--tool-lock', '--start'];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const eq = a.indexOf('=');
    const name = a.startsWith('--') && eq > 0 ? a.slice(0, eq) : a;
    if (valued.includes(name)) {
      out[name.slice(2)] = eq > 0 && a.startsWith('--') ? a.slice(eq + 1) : args[++i] ?? '';
    } else if (['--no-test', '--yes', '-y', '--save-on-fail', '--no-restart', '--clear-model', '--headless', '--tmux', '--interactive'].includes(a)) {
      out[a.replace(/^-+/, '')] = true;
    } else {
      out._.push(a);
    }
  }
  if (out.nickname && !out.name) out.name = out.nickname;
  if (out.folder && !out.workdir) out.workdir = out.folder;
  if (out['instructions-file']) out.instructions = fs.readFileSync(out['instructions-file'], 'utf8');
  return out;
}

// Record fields from flags (only the ones given). Pure.
function fieldsFromFlags(f) {
  const fields = {};
  if (f.name !== undefined) fields.name = f.name;
  if (f.role !== undefined) fields.role = f.role;
  if (f.emoji !== undefined) fields.emoji = f.emoji;
  if (f.picture !== undefined) fields.picture = f.picture;
  if (f.harness !== undefined) fields.harness = f.harness;
  if (f.user !== undefined) fields.unixUser = f.user;
  if (f.workdir !== undefined) fields.workdir = f.workdir;
  if (f.args !== undefined) fields.extraArgs = f.args;
  if (f.instructions !== undefined) fields.instructions = f.instructions;
  if (f.host !== undefined) fields.host = f.host;
  if (f['needs-approval'] !== undefined) fields.needsApproval = f['needs-approval'];
  if (f['can-approve'] !== undefined) fields.canApprove = f['can-approve'];
  if (f['tool-lock'] !== undefined) fields.toolLock = f['tool-lock'];
  const hc = {};
  if (f.command !== undefined) hc.command = f.command;
  if (f['models-command'] !== undefined) hc.models = f['models-command'];
  if (f.project !== undefined) hc.project = f.project;
  if (f.session !== undefined) hc.session = f.session;
  if (f['agy-mode'] !== undefined) hc.mode = f['agy-mode'];
  if (f.headless) hc.headless = true;
  if (f.tmux || f.interactive) hc.headless = false;
  if (Object.keys(hc).length) fields.harnessConfig = hc;
  if (f.model !== undefined) fields.defaultModel = f.model;
  return fields;
}

class Wizard {
  constructor(deps = {}) {
    this.cfg = deps.cfg || lib.cfg();
    this.call = deps.call || lib.client().call;
    this.record = deps.record || lib.record();
    this.h = deps.harnesses || lib.harnesses();
    this.exec = deps.exec || this.h.realExec;
    this.io = deps.io;
    this.me = deps.me || os.userInfo().username;
    this.hostname = deps.hostname || os.hostname();
    this.fromOpenClaw = Boolean(deps.fromOpenClaw);
    this.restartWatcher = deps.restartWatcher || (() => this.exec('systemctl', ['--user', 'restart', 'agent-status-watcher.service'], { timeout: 30000 }));
    this.runDoctor = deps.runDoctor || (() => lib.doctor().runDoctor({ argv: [] }));
    this.sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  print(s) {
    this.io.print(s);
  }

  async taken() {
    const { agents } = await this.call('mc/agent-list', {});
    return agents;
  }

  // a) harness
  async pickHarness() {
    const ids = this.record.HARNESS_IDS;
    for (;;) {
      this.print('\nWhich harness runs this agent? (checking what is installed...)');
      const found = await Promise.all(ids.map((h) => (h === 'custom' ? { installed: true, loggedIn: null, detail: '' } : this.h.detect(h, { user: null }, this.exec))));
      ids.forEach((h, i) => {
        const d = found[i];
        const label = this.record.HARNESSES[h].label;
        this.print(`  ${i + 1}) ${label.padEnd(36)} ${h === 'custom' ? 'any CLI, from a command template' : mark(d)}`);
        if (h !== 'custom' && !d.installed) this.print(`       install: ${this.h.INSTALL_HINTS[h]}`);
        else if (d.loggedIn === false) this.print(`       log in: ${this.h.LOGIN_HINTS[h]}`);
      });
      const ready = ids.findIndex((h, i) => h !== 'custom' && found[i].installed && found[i].loggedIn !== false);
      const a = (await this.io.ask('Choose a number (r = check again, q = quit):', String((ready < 0 ? ids.length - 1 : ready) + 1))).toLowerCase();
      if (a === 'q') return null;
      if (a === 'r') continue;
      const n = Number(a);
      if (!(n >= 1 && n <= ids.length)) {
        this.print(`  Type a number from 1 to ${ids.length}.`);
        continue;
      }
      const h = ids[n - 1];
      const d = found[n - 1];
      if (h !== 'custom' && (!d.installed || d.loggedIn === false)) {
        this.print(`  ${this.record.HARNESSES[h].label} is ${d.installed ? 'not logged in' : 'not installed'} for ${this.me}. ${d.installed ? `Log in: ${this.h.LOGIN_HINTS[h]}` : `Install: ${this.h.INSTALL_HINTS[h]}`}`);
        const b = (await this.io.ask('Do that in another terminal, then press Enter to check again (or c = continue anyway, q = quit):', '')).toLowerCase();
        if (b === 'q') return null;
        if (b !== 'c') continue;
      }
      return { harness: h, detected: d };
    }
  }

  async customCommand(draft) {
    this.print('\nThe command that runs one task. Placeholders: {prompt} (the brief as text), {brief} (its file),');
    this.print('{model} {cwd} {agent} {task} {out}. Output goes to {out} unless you redirect it. Example:');
    this.print('  aider --yes-always --message {prompt} --model {model}');
    for (;;) {
      const cmd = await this.io.ask('Command:', (draft.harnessConfig && draft.harnessConfig.command) || '');
      if (cmd) {
        const models = await this.io.ask('Command that prints model ids, one per line (optional, Enter to skip):', '');
        draft.harnessConfig = { command: cmd, ...(models ? { models } : {}) };
        return true;
      }
      this.print('  A custom harness needs a command.');
    }
  }

  // b) default model, live from the harness
  async pickModel(draft) {
    if (draft.harness === 'openclaw') {
      const res = await this.h.listModels('openclaw', { user: draft.unixUser }, this.exec).catch(() => null);
      this.print(`\nModel: managed by OpenClaw${res && res.harnessDefault ? ` (its default is ${res.harnessDefault})` : ''}; change it in OpenClaw.`);
      return { model: null, models: [] };
    }
    for (;;) {
      this.print(`\nDefault model (asking ${this.record.HARNESSES[draft.harness].label} which models this account has...)`);
      let res;
      try {
        res = await this.h.listModels(draft.harness, { user: draft.unixUser, harnessConfig: draft.harnessConfig }, this.exec);
      } catch (err) {
        this.print(`  Could not list models: ${err.message}`);
        this.print(`  Fix: ${this.h.fixHint(draft, err.message)}`);
        const a = (await this.io.ask('[r]etry, [s]kip (use the harness default), [q]uit:', 'r')).toLowerCase();
        if (a.startsWith('q')) return null;
        if (a.startsWith('s')) return { model: null, models: [] };
        continue;
      }
      if (!res.models.length) {
        if (draft.harness !== 'custom') return { model: null, models: [] };
        const typed = await this.io.ask('Model id for {model} (Enter = none):', '');
        return { model: typed || null, models: [] };
      }
      this.print(`  0) harness default${res.harnessDefault ? ` (${res.harnessDefault})` : ''}`);
      res.models.forEach((m, i) => this.print(`  ${i + 1}) ${m.id}${m.label && m.label !== m.id ? `  ${m.label}` : ''}`));
      const a = await this.io.ask('Choose a number:', '0');
      const n = Number(a);
      if (!Number.isInteger(n) || n < 0 || n > res.models.length) {
        this.print(`  Type a number from 0 to ${res.models.length}.`);
        continue;
      }
      return { model: n === 0 ? null : res.models[n - 1].id, models: res.models };
    }
  }

  // c) nickname -> id
  async pickName(draft, agents) {
    const ids = agents.map((a) => a.id);
    const suggested = { 'claude-code': 'Claude', 'minimax-code': 'Max', antigravity: 'Agy', openclaw: 'Claw', custom: 'Agent' }[draft.harness];
    let name;
    for (;;) {
      name = await this.io.ask('\nNickname (how the agent is called on the board and in its brief):', ids.includes(this.record.slugify(suggested)) ? '' : suggested);
      if (name && name.length <= 60) break;
      this.print('  A nickname of 1-60 characters, please.');
    }
    let id = this.record.slugify(name);
    if (ids.includes(id)) {
      const free = this.record.freeId(id, ids);
      for (;;) {
        const a = await this.io.ask(`  The id "${id}" is taken. Id to use:`, free);
        if (this.record.validId(a) && !ids.includes(a)) {
          id = a;
          break;
        }
        this.print('  Lowercase letters, digits, - or _, not taken.');
      }
    }
    this.print(`  id: ${id}  (tasks use --agent ${id}; the agent acts as AGENT_ID=${id})`);
    return { name, id };
  }

  async defaultFolder(user) {
    const ws = this.cfg.workspaceDir();
    if (!user || user === this.me) return fs.existsSync(ws) ? ws : os.homedir();
    const info = await this.h.userInfo(user, this.exec).catch(() => null);
    return info ? info.home : `/home/${user}`;
  }

  // e) runs as: one step, two fields
  async pickRunsAs(draft) {
    let user = this.me;
    let folder = await this.defaultFolder(user);
    for (;;) {
      this.print(`\nRuns as: Unix user ${user}, working folder ${folder}`);
      const a = await this.io.ask('Enter accepts both; or type "<user> <folder>", just a user, or just a /folder:', '');
      if (a) {
        const parts = a.split(/\s+/);
        if (parts.length === 1 && parts[0].startsWith('/')) folder = parts[0];
        else {
          user = parts[0];
          folder = parts[1] || (await this.defaultFolder(user));
        }
      }
      const checked = this.record.validateAgentFields({ unixUser: user, workdir: folder });
      if (checked.error) {
        this.print(`  ${checked.error}`);
        continue;
      }
      if (user !== this.me) {
        const r = await this.exec('sudo', ['-n', '-u', user, 'true'], { timeout: 10000 });
        if (r.code !== 0) {
          this.print(`  ${this.me} cannot run commands as ${user} without a password (sudo -n -u ${user} true failed). Pick ${this.me}, or allow it in sudoers.`);
          user = this.me;
          folder = await this.defaultFolder(user);
          continue;
        }
        const d = await this.h.detect(draft.harness, { user, harnessConfig: draft.harnessConfig }, this.exec);
        if (draft.harness !== 'custom' && (!d.installed || d.loggedIn === false)) this.print(`  Note: for ${user}, ${draft.harness} is ${mark(d)}. ${d.detail || ''}`);
      }
      const [c, args] = this.h.shellAs(user === this.me ? null : user, `test -d ${this.h.q(folder)}`);
      const r = await this.exec(c, args, { timeout: 10000 });
      if (r.code !== 0) {
        const b = (await this.io.ask(`  ${folder} does not exist for ${user}. Create it? [Y/n]`, 'y')).toLowerCase();
        if (b.startsWith('n')) continue;
        const [c2, a2] = this.h.shellAs(user === this.me ? null : user, `mkdir -p ${this.h.q(folder)}`);
        const m = await this.exec(c2, a2, { timeout: 10000 });
        if (m.code !== 0) {
          this.print(`  Could not create it: ${m.stderr.trim()}`);
          continue;
        }
      }
      return { unixUser: user === this.me ? this.me : user, workdir: folder };
    }
  }

  // f) test run
  async test(draft, model) {
    for (;;) {
      this.print(`\nTest run: asking ${draft.name} to reply "ok" through the real launcher (up to 4 min)...`);
      let dots = 0;
      const res = await this.h.testRun(draft, { model, exec: this.exec, onTick: () => {
        if (++dots % 5 === 0) this.io.print(`  ...still running (${dots * 2} s)`);
      } });
      const access = res.ok ? await this.h.checkMcAccess(draft.id, draft.unixUser, this.exec) : null;
      if (res.ok && access.ok) {
        this.print(`  ✔ passed: ${res.detail}; ${access.detail}`);
        return true;
      }
      if (!res.ok) {
        this.print(`  ✘ failed: ${res.detail}`);
        if (res.output) this.print(`  output (end):\n${res.output.trim().split('\n').slice(-12).map((l) => `    ${l}`).join('\n')}`);
        if (res.hint) this.print(`  fix: ${res.hint}`);
      } else {
        this.print(`  ✘ the agent answered, but ${access.detail}`);
        this.print('  fix: the agent claims and completes tasks with mc; give its user access (see docs/SETUP.md, "Agents as another user"), or run it as you.');
      }
      const a = (await this.io.ask('[r]etry, [s]kip and save, [q]uit:', 'r')).toLowerCase();
      if (a.startsWith('q')) return null;
      if (a.startsWith('s')) return false;
    }
  }

  // g) register, collectors, watcher, doctor, next line
  async register(draft, model, models, { restart = true } = {}) {
    const fields = {
      name: draft.name, role: draft.role || null, harness: draft.harness, unixUser: draft.unixUser, workdir: draft.workdir,
      extraArgs: draft.extraArgs || null, harnessConfig: draft.harnessConfig || null, instructions: draft.instructions || null,
      emoji: draft.emoji || null, host: draft.host === undefined ? this.hostname : draft.host, defaultModel: model || null,
    };
    const { agent } = await this.call('mc/agent-add', { id: draft.id, fields, models, fromOpenClaw: this.fromOpenClaw });
    this.print(`\n✔ Registered ${agent.name} (${agent.id}): ${agent.harness}, runs as ${agent.unixUser} in ${agent.workdir}${agent.defaultModel ? `, model ${agent.defaultModel}` : ''}`);
    await this.enableCollectors(draft);
    if (!this.cfg.get('MC_OWNER_ID')) {
      const owner = (await this.taken()).find((a) => /^owner$/i.test(a.role || ''));
      if (owner) {
        const file = configFile(this.cfg, 'MC_OWNER_ID');
        if (file) {
          setEnvKey(file, 'MC_OWNER_ID', owner.id);
          process.env.MC_OWNER_ID = owner.id;
          this.print(`✔ MC_OWNER_ID=${owner.id} (the dispatcher needs the owner's id) in ${file}`);
        }
      } else {
        this.print('⚠ MC_OWNER_ID is not set and no agent has role Owner: the dispatcher will not start. Re-run install.sh with --owner <your-id>.');
      }
    }
    if (restart) {
      const r = await this.restartWatcher();
      if (r && r.code) this.print(`⚠ could not restart the watcher: ${(r.stderr || '').trim()} (systemctl --user restart agent-status-watcher)`);
      else {
        this.print('✔ restarted the watcher; checking the setup in a few seconds...');
        await this.sleep(12000);
        await this.runDoctor();
      }
    }
    this.print(`\nNext: AGENT_ID=${this.cfg.get('MC_OWNER_ID') || '<your-id>'} mc task add "Say hello" --description "Introduce yourself in #alerts, then complete this task" --agent ${agent.id}`);
    return agent;
  }

  async enableCollectors(draft) {
    const coll = lib.collectors();
    const current = this.cfg.list('MC_COLLECTORS', []);
    const want = ['dispatcher'];
    const hc = HARNESS_COLLECTOR[draft.harness];
    const sameUser = !draft.unixUser || draft.unixUser === this.me;
    if (hc === 'claude-code' ? fs.existsSync(process.env.CLAUDE_EXPORT_DIR || '/var/lib/agent-status/claude-code') : hc && sameUser) want.push(hc);
    const next = withCollectors(current, want);
    if (!next || next.join(',') === current.join(',')) {
      this.print(`✔ collectors: ${current.length ? current.join(',') : `all built-ins (${coll.DEFAULT.join(',')})`}`);
      return;
    }
    const file = configFile(this.cfg, 'MC_COLLECTORS');
    if (!file) {
      this.print(`⚠ MC_COLLECTORS is set in the environment; add ${want.join(', ')} to it yourself: ${next.join(',')}`);
      return;
    }
    setEnvKey(file, 'MC_COLLECTORS', next.join(','));
    process.env.MC_COLLECTORS = next.join(',');
    this.print(`✔ MC_COLLECTORS=${next.join(',')} in ${file}`);
  }

  async run() {
    this.print('Add an AI agent to Mission Control. Ctrl-C quits at any point; nothing is saved until the end.');
    const agents = await this.taken();
    const picked = await this.pickHarness();
    if (!picked) return null;
    const draft = { harness: picked.harness, unixUser: this.me, harnessConfig: null };
    if (draft.harness === 'custom') await this.customCommand(draft);
    if (draft.harness === 'antigravity' && !this.cfg.get('MC_AGY_PROJECT')) {
      const p = await this.io.ask('\nAntigravity project id or name for its sessions (Enter = its default project):', '');
      if (p) draft.harnessConfig = { project: p };
    }
    const m = await this.pickModel(draft);
    if (!m) return null;
    Object.assign(draft, await this.pickName(draft, agents));
    draft.role = await this.io.ask('Role, one line (e.g. "Backend engineer for the shop repo"):', '');
    const runsAs = draft.harness === 'antigravity' || draft.harness === 'openclaw' ? null : await this.pickRunsAs(draft);
    if (runsAs) Object.assign(draft, runsAs);
    else Object.assign(draft, { unixUser: this.me, workdir: await this.defaultFolder(this.me) });
    if (!runsAs) this.print(`\nRuns as ${this.me} (the watcher's user; ${draft.harness} sessions run there), working folder ${draft.workdir}`);
    const passed = await this.test(draft, m.model);
    if (passed === null) {
      this.print('Nothing saved.');
      return null;
    }
    return this.register(draft, m.model, m.models);
  }

  // Flags (scripts): same checks, no questions.
  async runFlags(f) {
    const id = (f._[0] || '').trim();
    if (!this.record.validId(id)) throw Object.assign(new Error(`agent id "${id}": lowercase letters, digits, - or _`), { isUsage: true });
    const fields = fieldsFromFlags(f);
    const checked = this.record.validateAgentFields({ name: fields.name || id, ...fields });
    if (checked.error) throw Object.assign(new Error(checked.error), { isUsage: true });
    const draft = { id, name: fields.name || id, ...checked.data, unixUser: checked.data.unixUser || this.me };
    if (!draft.workdir) draft.workdir = await this.defaultFolder(draft.unixUser);
    const d = await this.h.detect(draft.harness, { user: draft.unixUser === this.me ? null : draft.unixUser, harnessConfig: draft.harnessConfig }, this.exec);
    this.print(`${draft.harness}: ${mark(d)}`);
    if (!d.installed) throw new Error(d.detail || `${draft.harness} is not installed`);
    let models = [];
    if (draft.harness !== 'openclaw') {
      try {
        models = (await this.h.listModels(draft.harness, { user: draft.unixUser === this.me ? null : draft.unixUser, harnessConfig: draft.harnessConfig, bin: d.bin }, this.exec)).models;
      } catch (err) {
        this.print(`⚠ could not list models: ${err.message}`);
      }
    }
    const model = fields.defaultModel || null;
    if (model && models.length && !models.some((x) => x.id === model)) {
      throw Object.assign(new Error(`model "${model}" is not offered by ${draft.harness} for this account. Available: ${models.map((x) => x.id).join(', ')}`), { isUsage: true });
    }
    if (!f['no-test']) {
      this.print('Test run ("reply ok")...');
      const res = await this.h.testRun(draft, { model, exec: this.exec });
      const access = res.ok ? await this.h.checkMcAccess(id, draft.unixUser, this.exec) : { ok: false, detail: '' };
      if (!res.ok || !access.ok) {
        this.print(`✘ test run failed: ${res.ok ? access.detail : res.detail}${res.hint ? `\n  fix: ${res.hint}` : ''}${res.output ? `\n${res.output.trim().split('\n').slice(-8).join('\n')}` : ''}`);
        if (!f['save-on-fail']) throw new Error('not registered (pass --save-on-fail to register anyway, or --no-test to skip the test)');
      } else {
        this.print(`✔ test run passed: ${res.detail}`);
      }
    }
    return this.register(draft, model, models, { restart: !f['no-restart'] });
  }
}

// mc agent add [...]
async function agentAdd(rawArgs, { fromOpenClaw = false, io } = {}) {
  if (fromOpenClaw) throw Object.assign(new Error('mc agent add is an operator command; it cannot run from inside the OpenClaw gateway.'), { isUsage: true });
  const f = parseFlags(rawArgs);
  const { ownerCall, signInFirst } = require('./sign-in');
  const call = ownerCall;
  if (f._.length && !f.harness) {
    // Board-only record (the owner, install.sh --owner): no harness, never dispatched.
    const id = f._[0];
    if (f._.length > 1 || !lib.record().validId(id)) throw Object.assign(new Error('Usage: mc agent add <id> [--name N] [--role R] [--emoji E]  (or mc agent add for the wizard)'), { isUsage: true });
    const { agent } = await call('mc/agent-add', { id, fields: { name: f.name || id, role: f.role || null, emoji: f.emoji || null }, fromOpenClaw });
    console.log(`Added agent: ${agent.id} (${agent.name})${agent.role ? `, role ${agent.role}` : ''}`);
    return agent;
  }
  await signInFirst();
  const w = new Wizard({ io: io || makeIO(), call, fromOpenClaw });
  try {
    return f._.length ? await w.runFlags(f) : await w.run();
  } finally {
    w.io.close();
  }
}

module.exports = { Wizard, agentAdd, makeIO, parseFlags, fieldsFromFlags, withCollectors, setEnvKey, configFile };
