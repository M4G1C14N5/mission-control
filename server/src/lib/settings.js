/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS: shared by Next.js, the watcher and the tests */
'use strict';
/**
 * The Settings page: values the owner changes in the browser instead of in an .env file.
 *
 * They live in DataStore `settings` ({ values: { KEY: text }, secrets: { KEY: sealed } }) and win
 * over the environment (mc-config.js, setOverrides). The watcher reads them with every pass
 * through POST /api/watcher/query `settings`, so a change needs no restart anywhere.
 * Only the KEYS below can be set: never where the API is, its secret, or a path to a program.
 *
 * Changing anything needs the settings password (DataStore `settings-auth`, scrypt), chosen on
 * the first visit. Secrets are sealed with a key made from INTERNAL_API_SECRET and never leave
 * the server again, except to the watcher.
 */

const crypto = require('node:crypto');
const cfg = require('./mc-config');

const STORE = 'settings';
const AUTH = 'settings-auth';
const LANES = ['alerts', 'kanban', 'agents', 'heartbeat', 'general'];
const SESSION_MS = 30 * 24 * 3600 * 1000;
const FRESH_MS = 5000;

const ok = (value) => ({ value });
const bad = (error) => ({ error });
const line = (max, what) => (v) => (v.length <= max && !/[\r\n]/.test(v) ? ok(v) : bad(`${what}: one line, at most ${max} characters.`));
const flag = (v) => (v === '1' || v === '' ? ok(v) : bad('On or off.'));
const names = (v) => (/^[A-Za-z0-9_.,-]{0,1000}$/.test(v) ? ok(v) : bad('Names, separated by commas.'));
const snowflake = (what) => (v) => (/^\d{15,22}$/.test(v) ? ok(v) : bad(`${what} is a number of 15 to 22 digits. In Discord, turn on Developer Mode, right-click it and choose Copy ID.`));
const WEBHOOK = /^https:\/\/(?:[a-z]+\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[\w-]+$/;

// Every key the page may set: how it is checked, and whether it is a secret.
const KEYS = {
  MC_NAME: { check: line(40, 'Name') },
  MC_PUBLIC_URL: {
    check(v) {
      let u;
      try { u = new URL(v); } catch { return bad('Write the whole address, like https://mc.example.com.'); }
      return /^https?:$/.test(u.protocol) && !u.username && !u.search && !u.hash ? ok(v.replace(/\/+$/, '')) : bad('Write the whole address, like https://mc.example.com.');
    },
  },
  MC_TIMEZONE: {
    check(v) {
      try { new Intl.DateTimeFormat('en', { timeZone: v }); return ok(v); } catch { return bad(`There is no time zone "${v}". An example is America/New_York.`); }
    },
  },
  MC_OWNER_NAME: { check: line(60, 'Your name') },
  MC_OWNER_DISCORD_ID: { check: snowflake('A Discord account') },
  DISCORD_BOT_TOKEN: { secret: true, check: (v) => (/^[\w-]{20,40}\.[\w-]{5,10}\.[\w-]{20,80}$/.test(v) ? ok(v) : bad('That does not look like a bot token. Copy it from your application on discord.com/developers, under Bot.')) },
  MC_REACTIONS_OFF: { check: flag },
  MC_LANES_OFF: { check: names },
  MC_STARTS_PAUSED: { check: flag },
  DISPATCH_DAILY_CAP: { check: (v) => (/^\d{1,3}$/.test(v) && Number(v) >= 1 ? ok(String(Number(v))) : bad('A number from 1 to 999.')) },
  MC_COLLECTORS_OFF: { check: names },
};
for (const lane of LANES) {
  KEYS[`DISCORD_WEBHOOK_${lane.toUpperCase()}`] = { secret: true, check: (v) => (WEBHOOK.test(v) ? ok(v) : bad('That is not a Discord webhook address.')) };
  KEYS[`DISCORD_CHANNEL_${lane.toUpperCase()}`] = { check: snowflake('A channel') };
}

const keyFrom = (env, use) => {
  const secret = env.INTERNAL_API_SECRET;
  return secret ? Buffer.from(crypto.hkdfSync('sha256', secret, 'mission-control', use, 32)) : null;
};

function seal(text, env = process.env) {
  const key = keyFrom(env, 'settings');
  if (!key) return null;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), body].map((b) => b.toString('base64url')).join('.');
}

// null when it can't be read, e.g. INTERNAL_API_SECRET has changed since.
function unseal(sealed, env = process.env) {
  try {
    const [iv, tag, body] = String(sealed).split('.').map((p) => Buffer.from(p, 'base64url'));
    const d = crypto.createDecipheriv('aes-256-gcm', keyFrom(env, 'settings'), iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(body), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}

const stored = (row) => ({ values: {}, secrets: {}, ...(row && row.data && typeof row.data === 'object' ? row.data : {}) });

/** What is saved, as { KEY: text }. A secret that can't be read any more is left out. */
async function readSettings(prisma, env = process.env) {
  const { values, secrets } = stored(await prisma.dataStore.findUnique({ where: { key: STORE } }));
  const out = {};
  for (const [k, v] of Object.entries(values)) if (KEYS[k] && !KEYS[k].secret) out[k] = String(v);
  for (const [k, v] of Object.entries(secrets)) {
    if (!KEYS[k] || !KEYS[k].secret) continue;
    const text = v === '' ? '' : unseal(v, env);
    if (text !== null) out[k] = text;
  }
  return out;
}

/** Put saved values in place for this process. Anything that is not in KEYS is ignored. */
function apply(values) {
  cfg.setOverrides(Object.fromEntries(Object.entries(values || {}).filter(([k, v]) => KEYS[k] && typeof v === 'string')));
}

// The app: read them again at most every few seconds. A failed read keeps what was there.
async function refresh(prisma, { force = false } = {}) {
  const g = globalThis;
  if (!force && g.__mcSettingsAt && Date.now() - g.__mcSettingsAt < FRESH_MS) return;
  g.__mcSettingsAt = Date.now();
  try {
    apply(await readSettings(prisma));
  } catch (err) {
    console.error(`[settings] could not read them: ${err.message}`);
  }
}

/**
 * Save some settings: { KEY: text }. null forgets one, so the environment counts again; '' says
 * "nothing", also when the environment has a value. All are checked before any is saved.
 */
async function saveSettings(prisma, changes, env = process.env) {
  const set = {};
  for (const [k, raw] of Object.entries(changes)) {
    const spec = Object.hasOwn(KEYS, k) ? KEYS[k] : null;
    if (!spec) return { error: `"${k}" can't be changed here.` };
    if (raw === null || raw === '') { set[k] = raw; continue; }
    const res = spec.check(String(raw).trim());
    if (res.error) return res;
    set[k] = spec.secret ? seal(res.value, env) : res.value;
    if (set[k] === null) return { error: 'INTERNAL_API_SECRET is not set, so a secret can\'t be stored safely.' };
  }
  await prisma.$transaction(async (tx) => {
    await tx.dataStore.upsert({ where: { key: STORE }, create: { key: STORE, data: { values: {}, secrets: {} } }, update: {} });
    await tx.$queryRaw`SELECT 1 FROM "DataStore" WHERE "key" = ${STORE} FOR UPDATE`; // two saves at once
    const now = stored(await tx.dataStore.findUnique({ where: { key: STORE } }));
    for (const [k, v] of Object.entries(set)) {
      const part = KEYS[k].secret ? now.secrets : now.values;
      if (v === null) delete part[k];
      else part[k] = v;
    }
    await tx.dataStore.update({ where: { key: STORE }, data: { data: { values: now.values, secrets: now.secrets } } });
  });
  await refresh(prisma, { force: true });
  return { ok: true };
}

/** Add a name to a comma separated setting, or take it out. */
async function toggleIn(prisma, key, name, listed) {
  const now = new Set(String((await readSettings(prisma))[key] ?? '').split(',').filter(Boolean));
  if (listed) now.add(name); else now.delete(name);
  return saveSettings(prisma, { [key]: [...now].sort().join(',') || null });
}

// --- the password -----------------------------------------------------------

const scrypt = (password, salt) => new Promise((resolve, reject) => crypto.scrypt(password, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (e, k) => (e ? reject(e) : resolve(k))));
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);

async function authRow(prisma) {
  const row = await prisma.dataStore.findUnique({ where: { key: AUTH } });
  return row && row.data && row.data.hash ? row.data : null;
}
const hasPassword = async (prisma) => Boolean(await authRow(prisma));

const hashed = async (password) => {
  const salt = crypto.randomBytes(16);
  return { salt: salt.toString('base64url'), hash: (await scrypt(password, salt)).toString('base64url') };
};
const weak = (password) => (String(password || '').length < 8 ? 'Use at least 8 characters.' : String(password).length > 200 ? 'Use at most 200 characters.' : null);

/** The first password. Only works while there is none. */
async function choosePassword(prisma, password) {
  const error = weak(password);
  if (error) return { error };
  try {
    await prisma.dataStore.create({ data: { key: AUTH, data: await hashed(password) } });
  } catch (err) {
    if (err.code === 'P2002') return { error: 'A password was chosen already. Sign in with it.' };
    throw err;
  }
  return { ok: true };
}

const TRIES = 10;
const TRIES_MS = 15 * 60 * 1000;
async function checkPassword(prisma, password, now = Date.now()) {
  const g = globalThis;
  g.__mcSettingsTries = (g.__mcSettingsTries || []).filter((t) => now - t < TRIES_MS);
  if (g.__mcSettingsTries.length >= TRIES) return { error: 'Too many wrong passwords. Try again in 15 minutes.' };
  const row = await authRow(prisma);
  if (!row) return { error: 'No password was chosen yet.' };
  g.__mcSettingsTries.push(now); // before the slow part, so many at once count too
  if (!same(await scrypt(String(password || '').slice(0, 200), Buffer.from(row.salt, 'base64url')), Buffer.from(row.hash, 'base64url'))) return { error: 'That is not the password.' };
  g.__mcSettingsTries = [];
  return { ok: true };
}

async function changePassword(prisma, password) {
  const error = weak(password);
  if (error) return { error };
  await prisma.dataStore.update({ where: { key: AUTH }, data: { data: await hashed(password) } });
  return { ok: true };
}

// A session is "<until>.<signature>". The signature covers the password's hash, so a new password ends them all.
const sign = (until, row, env) => crypto.createHmac('sha256', keyFrom(env, 'session') || 'none').update(`${until}.${row.salt}.${row.hash}`).digest();

async function newSession(prisma, now = Date.now(), env = process.env) {
  const row = await authRow(prisma);
  if (!row) return null;
  const until = now + SESSION_MS;
  return { value: `${until}.${sign(until, row, env).toString('base64url')}`, maxAge: SESSION_MS / 1000 };
}

async function validSession(prisma, value, now = Date.now(), env = process.env) {
  const [until, sig] = String(value || '').split('.');
  if (!/^\d{13,15}$/.test(until || '') || !sig || Number(until) <= now) return false;
  const row = await authRow(prisma);
  return Boolean(row && same(sign(until, row, env), Buffer.from(sig, 'base64url')));
}

module.exports = {
  KEYS, LANES, STORE, AUTH, seal, unseal, readSettings, apply, refresh, saveSettings, toggleIn,
  hasPassword, choosePassword, checkPassword, changePassword, newSession, validSession,
};
