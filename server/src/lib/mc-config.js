/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS: also loaded by node scripts on the host */
'use strict';
/**
 * Deployment config for everything outside the container (mc CLI, chat relays, watcher,
 * watchdog, deploy script) and for the few values the server shares with them (lane
 * channel ids). Every host-specific value lives in one place: the keys documented in
 * deploy/.env.example. No paths, ids or addresses of a particular install belong in code.
 *
 * Lookup (first non-empty value wins):
 *   0. what was saved on the Settings page (settings.js; only the keys listed there)
 *   1. the process environment
 *   2. the repo's .env (host checkout)
 *   3. ~/.config/mc/env (KEY=VALUE lines; a laptop with just the CLI)
 *
 * required() throws a ConfigError naming the key and where to set it, so a missing
 * value fails fast with a clear message instead of a confusing network error later.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Inside the single `mc` binary (cli/build-binary.sh sets this global before loading
// anything) there is no checkout, so there is no repo .env: only env + ~/.config/mc/env.
const isBinary = () => Boolean(globalThis.__MC_BINARY__);
const REPO_ROOT = path.resolve(__dirname, '../../..');
const REPO_ENV = isBinary() ? null : path.join(REPO_ROOT, '.env');
const USER_ENV = path.join(os.homedir(), '.config/mc/env');

class ConfigError extends Error {
  constructor(message, keys = []) {
    super(message);
    this.name = 'ConfigError';
    this.keys = keys;
    this.isUsage = true; // a setup mistake: explain it, don't page #alerts
  }
}

function readEnvFile(file) {
  const out = {};
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return out; // a missing file is fine
  }
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^(["'])(.*)\1$/, '$2');
  }
  return out;
}

let files = null;
function sources() {
  if (!files) files = [['env', process.env], ...(REPO_ENV ? [['repo .env', readEnvFile(REPO_ENV)]] : []), ['~/.config/mc/env', readEnvFile(USER_ENV)]];
  return files;
}

// For tests: forget the cached files (process.env is always read live).
function reload() {
  files = null;
}

// Values from the Settings page. On globalThis: Next.js may load this module more than once.
// An empty string means "not set", also when the environment has a value.
function setOverrides(values) {
  globalThis.__mcOverrides = values || {};
}
const override = (key) => (globalThis.__mcOverrides || {})[key];

function lookup(key) {
  const own = override(key);
  if (own !== undefined) return own === '' ? null : { value: own, where: 'Settings' };
  for (const [where, src] of sources()) {
    const v = src[key];
    if (v != null && String(v).trim() !== '') return { value: String(v).trim(), where };
  }
  return null;
}

function get(key, fallback = '') {
  const hit = lookup(key);
  return hit ? hit.value : fallback;
}

// Which source a key came from ('env', 'repo .env', '~/.config/mc/env'), or null.
function where(key) {
  const hit = lookup(key);
  return hit ? hit.where : null;
}

function hint(keys) {
  return `Set ${keys.length > 1 ? 'them' : 'it'} in the environment, ${REPO_ENV ? `${REPO_ENV} or ` : ''}${USER_ENV}; see deploy/.env.example.`;
}

function required(key, why = '') {
  const v = get(key);
  if (!v) throw new ConfigError(`${key} is not set${why ? ` (${why})` : ''}. ${hint([key])}`, [key]);
  return v;
}

// Throws one ConfigError listing every missing key (empty list = fine).
function requireAll(keys, why = '') {
  const missing = keys.filter((k) => !get(k));
  if (missing.length) throw new ConfigError(`missing config${why ? ` for ${why}` : ''}: ${missing.join(', ')}. ${hint(missing)}`, missing);
}

function list(key, fallback = []) {
  const v = get(key);
  return v ? v.split(',').map((s) => s.trim()).filter(Boolean) : fallback;
}

const home = () => os.homedir();

// Named accessors for the keys several files share. Defaults are generic (relative to
// the running user's home or found on PATH), never one install's values.
const config = {
  isBinary,
  REPO_ROOT,
  REPO_ENV,
  USER_ENV,
  // Mission Control's internal API (host clients -> the Next.js app).
  apiUrl: () => required('MC_API_URL', "Mission Control's API, e.g. http://<mc-host>:3100").replace(/\/$/, ''),
  apiSecret: () => required('INTERNAL_API_SECRET', 'the shared secret of the internal API'),
  // Browser-facing URL used in links posted to Discord; falls back to the API URL.
  publicUrl: () => (get('MC_PUBLIC_URL') || get('MC_API_URL')).replace(/\/$/, ''),
  // The folder of project checkouts (projects collector, agent workspaces).
  workspaceDir: () => get('MC_WORKSPACE_DIR') || path.join(home(), 'ai-workspace'),
  worktreesDir: () => get('MC_WORKTREES_DIR') || path.join(home(), '.worktrees'),
  // Lanes: DISCORD_CHANNEL_<LANE> is only needed for the bot-token path (no webhook).
  discordChannel: (lane) => get(`DISCORD_CHANNEL_${String(lane).toUpperCase()}`),
  ownerDiscordId: () => get('MC_OWNER_DISCORD_ID'),
  ownerName: () => get('MC_OWNER_NAME', 'the owner'),
  // The human who approves work (Approve button, `mc task approve`, #alerts reactions are
  // recorded under this id). Server side: MC_APPROVER_ID, else MC_OWNER_ID; when neither is
  // set, mission-service falls back to the agent registered with role "Owner".
  approverId: () => get('MC_APPROVER_ID') || get('MC_OWNER_ID'),
  timezone: () => get('MC_TIMEZONE') || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  // Agent CLIs. A bare name is resolved on PATH.
  openclawBin: () => get('OPENCLAW_BIN', 'openclaw'),
  mcodeBin: () => get('MC_MCODE_BIN', 'mcode'),
  agyBin: () => get('MC_AGY_BIN') || path.join(home(), '.local/bin/agy'),
  claudeUser: () => get('MC_CLAUDE_USER', 'claude'),
  claudeHome: () => get('MC_CLAUDE_HOME') || path.join(path.dirname(home()), config.claudeUser()),
  claudeBin: () => get('MC_CLAUDE_BIN') || path.join(config.claudeHome(), '.local/bin/claude'),
  claudeWorkdir: () => get('MC_CLAUDE_WORKDIR') || path.join(config.claudeHome(), 'workspace'),
};

module.exports = { ...config, config, setOverrides, override, get, where, required, requireAll, list, reload, readEnvFile, ConfigError };
