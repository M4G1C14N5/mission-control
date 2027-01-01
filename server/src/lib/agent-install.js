/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS: also run by entrypoint.sh */
'use strict';
// The agent install command the hosting box hands out (startup log + /setup page), and
// where the files behind it live. The image carries them in MC_AGENT_DIR (/app/agent):
//   install.sh            deploy/install.sh, served at /install.sh
//   update.sh             deploy/update.sh, served at /update.sh (`mc update`)
//   mc-linux-<arch>.gz    the single mc binary (cli/build-binary.sh), served at /download/...
//   docker-compose.yaml   deploy/docker-compose.yaml (`docker run --rm <image> compose`)

const fs = require('node:fs');
const path = require('node:path');

const agentDir = () => process.env.MC_AGENT_DIR || '/app/agent';
const SCRIPTS = ['install.sh', 'update.sh'];
const BINARIES = ['mc-linux-x64.gz', 'mc-linux-arm64.gz'];

// Files the app may serve from agentDir(), by URL name. Nothing else is reachable.
function agentFile(name) {
  if (!SCRIPTS.includes(name) && !BINARIES.includes(name)) return null;
  const file = path.join(agentDir(), name);
  try {
    const st = fs.statSync(file);
    return st.isFile() ? { file, size: st.size } : null;
  } catch {
    return null;
  }
}

const binaries = () => BINARIES.filter((b) => agentFile(b)).map((b) => b.replace(/^mc-linux-|\.gz$/g, ''));

// Single-quote a value for sh (the secret is hex, the URL could carry odd characters).
const shq = (v) => (/^[A-Za-z0-9_./:@%+=,-]+$/.test(v) ? v : `'${String(v).replace(/'/g, `'\\''`)}'`);

// The one command to paste on an agent box. owner defaults to the Linux user there.
function installCommand({ url, secret, owner } = {}) {
  const base = String(url || '').replace(/\/$/, '');
  const ownerArg = owner ? shq(owner) : '"$(id -un)"';
  return `curl -fsSL ${shq(`${base}/install.sh`)} | sh -s -- --url ${shq(base)} --secret ${shq(secret)} --owner ${ownerArg}`;
}

// The secret appears in the log and on /setup only when the app generated it (first start of
// a new install) or MC_SETUP_SHOW_SECRET=1; an operator-set secret stays a placeholder.
const showSecret = (env = process.env) => env.MC_SECRET_GENERATED === '1' || env.MC_SETUP_SHOW_SECRET === '1';

// Printed by entrypoint.sh after the schema is in place.
function banner(env = process.env) {
  const port = env.MC_PORT || 3000;
  const url = (env.MC_PUBLIC_URL || '').replace(/\/$/, '') || `http://<this-box>:${port}`;
  const line = '='.repeat(78);
  const out = [line, 'Mission Control is up. To connect an agent box, paste this on it:', '',
    `  ${installCommand({ url, secret: showSecret(env) ? env.INTERNAL_API_SECRET : '<INTERNAL_API_SECRET>', owner: env.MC_OWNER_ID })}`, ''];
  if (!env.MC_PUBLIC_URL) out.push(`Replace <this-box> with this machine's address, or open http://<this-box>:${port}/setup (it fills it in).`);
  if (env.MC_SECRET_GENERATED === '1') out.push(`INTERNAL_API_SECRET was generated on first start; it is kept in ${env.MC_SECRET_FILE || '/data/internal-api-secret'} (volume mc-data).`);
  out.push(line);
  return out.join('\n');
}

module.exports = { agentDir, agentFile, binaries, installCommand, banner, showSecret, shq };

if (require.main === module && process.argv[2] === 'banner') console.log(banner());
