'use strict';
/**
 * The owner's side of `mc`: once a settings password was chosen, acting as the owner needs it
 * (server/src/lib/owner-proof.js). `mc` asks for it in a terminal, and `mc sign-in` keeps the
 * session for 30 days in ~/.config/mc/session, readable only by this Unix user.
 *
 * The kept session is used from a terminal only, never inside a run the dispatcher started, so an
 * agent of the same Unix user doesn't act as the owner just by setting AGENT_ID. It can still read
 * the file if it sets out to: sign in from a user that runs no agents.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { Writable } = require('node:stream');

const FILE = () => path.join(os.homedir(), '.config/mc/session');
const inRun = () => Boolean((process.env.MC_TASK_ID || '').trim());
const atTerminal = () => !inRun() && Boolean(process.stdin.isTTY || process.stdout.isTTY || process.stderr.isTTY);
const canAsk = () => !inRun() && Boolean(process.stdin.isTTY && process.stderr.isTTY);
const usage = (message) => Object.assign(new Error(message), { isUsage: true });
const client = () => require('../server/src/lib/mc-client');

// Only for the Mission Control it came from.
function kept(url) {
  try {
    const s = JSON.parse(fs.readFileSync(FILE(), 'utf8'));
    return s.url === url && typeof s.session === 'string' ? s.session : undefined;
  } catch {
    return undefined;
  }
}

function keep(url, session) {
  const file = FILE();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify({ url, session })}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

// Asks without showing what is typed.
function askPassword(question) {
  const silent = new Writable({ write: (_c, _e, cb) => cb() });
  const rl = readline.createInterface({ input: process.stdin, output: silent, terminal: true, historySize: 0 });
  process.stderr.write(question); // only now: the line above turns the terminal's echo off
  return new Promise((resolve, reject) => {
    let done = false;
    rl.on('line', (line) => { done = true; rl.close(); resolve(line); });
    rl.on('close', () => { process.stderr.write('\n'); if (!done) reject(usage('Not signed in.')); });
  });
}

/** Ask, check, keep. io is for tests. */
async function signIn({ call = client().call, url = client().config().url, ask = askPassword, tries = 3 } = {}) {
  for (let i = 1; ; i++) {
    const password = await ask('Settings password: ');
    try {
      const { session } = await call('mc/sign-in', { password });
      keep(url, session);
      return session;
    } catch (err) {
      if (!err.isUsage || i >= tries || !/not the password/i.test(err.message)) throw err;
      process.stderr.write(`${err.message}\n`);
    }
  }
}

/** Like mc-client's call, with the kept session; asks for the password when the server wants it. */
async function ownerCall(route, body = {}, io = {}) {
  const call = io.call || client().call;
  const url = io.url || client().config().url;
  const session = (io.atTerminal || atTerminal)() ? kept(url) : undefined;
  const send = (s) => call(route, s ? { ...body, session: s } : body);
  try {
    return await send(session);
  } catch (err) {
    if (!(err.body && err.body.signIn) || !(io.canAsk || canAsk)()) throw err;
    process.stderr.write('This needs the settings password. Your terminal then stays signed in for 30 days.\n');
    return send(await signIn({ ...io, call, url }));
  }
}

/** Before a wizard's questions: sign in now if the end of it will need it. An older app doesn't know. */
async function signInFirst(io = {}) {
  await ownerCall('mc/sign-in', { check: true }, {
    ...io,
    call: async (route, body) => {
      const call = io.call || client().call;
      if (!body.check) return call(route, body);
      const res = await call(route, body).catch((err) => { if (err.status === 404) return { needed: false }; throw err; });
      if (res.needed) throw Object.assign(usage('Adding an agent needs the settings password. Run this in a terminal, or add it in the dashboard.'), { body: { signIn: true } });
      return res;
    },
  });
}

async function signInCommand({ fromOpenClaw = false } = {}) {
  if (fromOpenClaw || inRun()) throw usage("mc sign-in is the owner's; it cannot run inside an agent's run.");
  if (!canAsk()) throw usage('Run mc sign-in in a terminal: it asks for the settings password.');
  const { needed } = await client().call('mc/sign-in', { check: true });
  if (!needed) {
    console.log('There is no password yet. Choose one on the Settings page of the dashboard.');
    return;
  }
  await signIn();
  console.log(`Signed in for 30 days, as ${os.userInfo().username} on this machine. mc sign-out ends it.`);
}

function signOutCommand() {
  const had = fs.existsSync(FILE());
  fs.rmSync(FILE(), { force: true });
  console.log(had ? 'Signed out.' : 'You were not signed in.');
}

module.exports = { ownerCall, signIn, signInFirst, signInCommand, signOutCommand, kept, keep, FILE };
