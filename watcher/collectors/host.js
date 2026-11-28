'use strict';
// Host collector: the shared infrastructure the agents depend on. Emits events on
// changes only (gateway up/down, Ollama down, Bitwarden locked, disk filling up).
// Each check only runs when its piece is installed on this host (a user unit that exists,
// a CLI on PATH), so a box without OpenClaw, Antigravity, Ollama or Bitwarden reports "n/a"
// for those instead of being degraded (docs/SETUP.md).

const { spawnSync, spawn } = require('node:child_process');
const http = require('node:http');
const { agentIdFor } = require('../lib/agent-ids');

const BW_EVERY_MS = 5 * 60 * 1000;
const DISK_WARN_PCT = 90;

function unitState(unit) {
  return (spawnSync('systemctl', ['--user', 'is-active', unit], { encoding: 'utf8' }).stdout || '').trim() || 'unknown';
}

// False only when systemd says the unit does not exist; errors count as installed.
function unitInstalled(unit) {
  const r = spawnSync('systemctl', ['--user', 'show', '-p', 'LoadState', '--value', unit], { encoding: 'utf8' });
  return (r.stdout || '').trim() !== 'not-found';
}

function onPath(bin) {
  return spawnSync('sh', ['-c', `command -v ${bin}`], { stdio: 'ignore' }).status === 0;
}

function ollamaModels() {
  return new Promise((resolve) => {
    const req = http.get('http://127.0.0.1:11434/api/ps', { timeout: 3000 }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        try {
          resolve((JSON.parse(body).models || []).map((m) => m.name));
        } catch {
          resolve(null);
        }
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
  });
}

function diskPct() {
  const out = spawnSync('df', ['--output=pcent', '/'], { encoding: 'utf8' }).stdout || '';
  const m = /(\d+)%/.exec(out);
  return m ? Number(m[1]) : null;
}

class HostCollector {
  constructor(mc, log) {
    this.mc = mc;
    this.log = log;
    this.prev = {};
    this.bw = null;
    this.bwCheckedAt = 0;
  }

  checkBitwarden() {
    if (Date.now() - this.bwCheckedAt < BW_EVERY_MS) return;
    this.bwCheckedAt = Date.now();
    if (!onPath('bw')) {
      this.bw = 'n/a';
      return;
    }
    // `bw status` never prints secrets; it reports locked/unlocked.
    const child = spawn('bash', ['-c', 'BW_SESSION="$(cat ~/.openclaw/bw-session 2>/dev/null)" timeout 30 bw status'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (c) => (out += c));
    child.on('exit', () => {
      try {
        this.bw = JSON.parse(out).status || 'unknown';
      } catch {
        this.bw = 'unknown';
      }
    });
  }

  change(key, value, event) {
    if (this.prev[key] !== undefined && this.prev[key] !== value && event) this.mc.addEvents([event]);
    this.prev[key] = value;
  }

  async tick() {
    const now = Date.now();
    this.checkBitwarden();
    const gatewayUnit = 'openclaw-gateway.service';
    const agyUnit = 'antigravity-cli-daemon.service';
    const gateway = unitInstalled(gatewayUnit) ? unitState(gatewayUnit) : 'n/a';
    const agyDaemon = unitInstalled(agyUnit) ? unitState(agyUnit) : 'n/a';
    const watcherSelf = 'running';
    const models = await ollamaModels();
    // Ollama counts once it is installed here or has answered at least once.
    if (models !== null) this.ollamaSeen = true;
    const ollama = models !== null ? 'up' : this.ollamaSeen || onPath('ollama') ? 'down' : 'n/a';
    const disk = diskPct();
    const ocAgent = agentIdFor(this.mc, 'openclaw', null, null);
    const agyAgent = agentIdFor(this.mc, 'antigravity', 'agy', null);
    const hostAgent = ocAgent || agyAgent || (this.mc && this.mc.known && [...this.mc.known][0]) || 'host';
    const ev = (kind, severity, detail, agentId = hostAgent) => (agentId ? { agentId, ts: now, runtime: 'host', kind, severity, detail } : null);

    if (gateway !== 'n/a') this.change('gateway', gateway, ev('gateway', gateway === 'active' ? 'info' : 'error', `OpenClaw gateway is ${gateway}`));
    if (agyDaemon !== 'n/a') this.change('agyDaemon', agyDaemon, ev('channel', agyDaemon === 'active' ? 'info' : 'warn', `Antigravity remote-control daemon is ${agyDaemon}`, agyAgent));
    if (ollama !== 'n/a') this.change('ollama', ollama, ev('error', ollama === 'down' ? 'error' : 'info', ollama === 'down' ? 'Ollama is not answering' : 'Ollama is back'));
    if (this.bw && this.bw !== 'n/a') this.change('bw', this.bw, ev('error', this.bw === 'unlocked' ? 'info' : 'error', `Bitwarden vault is ${this.bw}`));
    if (disk !== null) this.change('diskHigh', disk >= DISK_WARN_PCT, ev('error', disk >= DISK_WARN_PCT ? 'warn' : 'info', `root disk at ${disk}%`));

    const problems = [];
    if (gateway !== 'active' && gateway !== 'n/a') problems.push(`gateway ${gateway}`);
    if (ollama === 'down') problems.push('ollama down');
    if (this.bw && this.bw !== 'unlocked' && this.bw !== 'n/a') problems.push(`bitwarden ${this.bw}`);
    if (disk !== null && disk >= DISK_WARN_PCT) problems.push(`disk ${disk}%`);
    const ollamaDetail = models !== null ? models.join(', ') || 'no model loaded' : ollama;
    const detail = `gateway ${gateway}, agy daemon ${agyDaemon}, ollama ${ollamaDetail}, bitwarden ${this.bw || 'checking'}, disk ${disk}%, watcher ${watcherSelf}`;
    this.mc.heartbeat('host', problems.length ? 'degraded' : 'ok', detail, 'host-v1');
  }
}

// Host checks every 6th pass (30 s at the default tick).
const collector = { name: 'host', every: 6, create: (mc, log) => new HostCollector(mc, log) };

module.exports = { HostCollector, collector };
