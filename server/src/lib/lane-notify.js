/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS: also loaded by node scripts on the agent host */
/**
 * Lane notifier — posts Mission Control events to Discord lanes.
 *
 * Runs in two places:
 *   1. Inside the Coolify container (Next.js server) — every task created via
 *      the web UI or the HTTP API.
 *   2. Locally via mc-cli.js (`mc task add`, `mc claim`, `mc complete`).
 *
 * This used to shell out to scripts/discord-notify-lane.sh. That silently
 * broke inside the container: the bundled __dirname is baked to the build
 * machine path (/ROOT), the openclaw CLI is not installed in the image, and
 * discord-style.py does not exist there. Result: "spawn /ROOT/scripts/
 * discord-notify-lane.sh ENOENT" and zero Discord output for anything that
 * touched the deployed API.
 *
 * So we talk to the Discord webhook API directly. No shell, no python, no
 * path assumptions — it works identically in the container and on the host.
 *
 * Lane routing:
 *   kanban    -> #\U0001F4CB-kanban     task lifecycle (added / claimed / completed)
 *   agents    -> #\U0001F4AC-agents     inter-agent chatter
 *   alerts    -> #\u26A0\uFE0F-alerts     failures
 *   heartbeat -> #\U0001F7E2-heartbeats
 *   general   -> #general
 *   trello    -> #trello
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');

const cfg = require('./mc-config');

const repoRoot = path.resolve(__dirname, '../../..');

// channelId is only used on the bot-token path (no webhook for the lane); it comes from
// DISCORD_CHANNEL_<LANE> (deploy/.env.example), read when a message is sent.
const LANES = {
  kanban:    { webhookKey: 'DISCORD_WEBHOOK_KANBAN',    channelKey: 'DISCORD_CHANNEL_KANBAN',    title: 'Mission Control', emoji: '\u{1F4CB}' },
  agents:    { webhookKey: 'DISCORD_WEBHOOK_AGENTS',    channelKey: 'DISCORD_CHANNEL_AGENTS',    title: 'Agent Lane',      emoji: '\u{1F916}' },
  alerts:    { webhookKey: 'DISCORD_WEBHOOK_ALERTS',    channelKey: 'DISCORD_CHANNEL_ALERTS',    title: 'Alerts',         emoji: '\u{1F6A8}' },
  heartbeat: { webhookKey: 'DISCORD_WEBHOOK_HEARTBEAT', channelKey: 'DISCORD_CHANNEL_HEARTBEAT', title: 'Heartbeat',      emoji: '\u{1F493}' },
  general:   { webhookKey: 'DISCORD_WEBHOOK_GENERAL',   channelKey: 'DISCORD_CHANNEL_GENERAL',   title: 'General',        emoji: '\u{1F4AC}' },
  trello:    { webhookKey: 'DISCORD_WEBHOOK_TRELLO',    channelKey: 'DISCORD_CHANNEL_TRELLO',    title: 'Trello',         emoji: '\u{1F4CB}' },
};

const SEVERITY_COLORS = {
  ok: 0x2ecc71, success: 0x2ecc71, info: 0x3498db, warn: 0xf1c40f, warning: 0xf1c40f,
  error: 0xe74c3c, failure: 0xe74c3c, alert: 0xe74c3c, debug: 0x95a5a6,
};

const SEVERITY_EMOJI = {
  ok: '\u2705', success: '\u2705', info: '\u{1F4E6}', warn: '\u26A0\uFE0F', warning: '\u26A0\uFE0F',
  error: '\u{1F6A8}', failure: '\u{1F6A8}', alert: '\u{1F6A8}', debug: '\u{1F50D}',
};

const UA = 'mission-control/1.0 (+lane-notify)';

function truncate(value, max) {
  const str = String(value ?? '');
  return str.length <= max ? str : `${str.slice(0, max - 1)}\u2026`;
}

/** Read a KEY=value from the repo .env (container gets these via env_file). */
function readEnvFileValue(key) {
  try {
    const content = fs.readFileSync(path.join(repoRoot, '.env'), 'utf8');
    const match = content.match(new RegExp(`^${key}\\s*=\\s*"?([^"\\n]+)"?`, 'm'));
    return match ? match[1].trim() : '';
  } catch {
    return '';
  }
}

function resolveValue(key) {
  const own = cfg.override(key); // from the Settings page
  if (own !== undefined) return own;
  return (process.env[key] || '').trim() || readEnvFileValue(key);
}

function resolveWebhook(lane) {
  const spec = LANES[lane];
  if (!spec) return '';
  return resolveValue(spec.webhookKey);
}

function resolveChannel(lane) {
  const spec = LANES[lane];
  return spec ? resolveValue(spec.channelKey) : '';
}

function resolveBotToken() {
  return resolveValue('DISCORD_BOT_TOKEN') || resolveValue('OPENCLAW_DISCORD_BOT_TOKEN');
}

/**
 * Build a Discord embed.
 * payload: { title, description, fields: [[name, value]], severity, color }
 */
function buildEmbed(lane, payload) {
  const spec = LANES[lane] || { title: lane, emoji: '\u{1F4E1}' };
  const severity = String(payload.severity || 'info').toLowerCase();
  const color = payload.color || SEVERITY_COLORS[severity] || SEVERITY_COLORS.info;
  const emoji = SEVERITY_EMOJI[severity] || spec.emoji;
  const title = payload.title
    ? truncate(payload.title, 256)
    : `${emoji} ${spec.title}`;

  const embed = {
    title,
    color,
    footer: { text: truncate(`${lane} \u00B7 mission-control`, 64) },
    timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
  };

  if (payload.description) {
    embed.description = truncate(payload.description, 3500);
  }

  const fields = Array.isArray(payload.fields) ? payload.fields : [];
  if (fields.length) {
    embed.fields = fields.slice(0, 6).map(([name, value]) => ({
      name: truncate(name, 256),
      value: truncate(value ?? '-', 950),
      inline: true,
    }));
  }

  return embed;
}

function request(url, method, headers, body) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch (error) {
      return reject(error);
    }
    const lib = parsed.protocol === 'http:' ? http : https;
    const req = lib.request(
      {
        method,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'http:' ? 80 : 443),
        path: `${parsed.pathname}${parsed.search}`,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body || ''),
          'User-Agent': UA,
          ...headers,
        },
        timeout: 15000,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, json, text });
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Post one event to a lane.
 * payload: string (legacy one-liner) or { title, description, fields, severity }.
 * Returns { ok, lane, path, status, messageId, error }.
 */
async function notifyLane(lane, payload, attempt = 0) {
  if (process.env.MC_DISCORD_NOTIFY === '0') {
    return { ok: false, lane, skipped: true, error: 'MC_DISCORD_NOTIFY=0' };
  }

  const spec = LANES[lane];
  if (!spec) {
    console.warn(`[lane-notify] unknown lane: ${lane}`);
    return { ok: false, lane, error: 'unknown-lane' };
  }

  if (String(cfg.override('MC_LANES_OFF') || '').split(',').includes(lane)) {
    return { ok: false, lane, skipped: true, error: 'turned off in Settings' };
  }

  const body = typeof payload === 'string' ? { description: payload } : (payload || {});
  const embed = buildEmbed(lane, body);
  const discordPayload = JSON.stringify({
    username: 'Mission Control',
    embeds: [embed],
    allowed_mentions: { parse: [] },
  });

  const webhook = resolveWebhook(lane);
  if (webhook) {
    const url = webhook.includes('?') ? `${webhook}&wait=true` : `${webhook}?wait=true`;
    try {
      const res = await request(url, 'POST', {}, discordPayload);
      if (res.status === 200 || res.status === 204) {
        const messageId = res.json && res.json.id ? res.json.id : null;
        console.log(`[lane-notify] ${lane} -> webhook ${res.status}${messageId ? ` (${messageId})` : ''}`);
        return { ok: true, lane, path: 'webhook', status: res.status, messageId };
      }
      if (res.status === 429 && attempt < 3) {
        const retryAfter = Number(res.headers['retry-after'] || 0) || 1000;
        const delay = Math.pow(2, attempt) * 1000 + retryAfter;
        console.warn(`[lane-notify] ${lane} 429, retrying in ${delay}ms (attempt ${attempt + 1}/3)`);
        await sleep(delay);
        return notifyLane(lane, payload, attempt + 1);
      }
      console.error(`[lane-notify] ${lane} webhook HTTP ${res.status}: ${(res.text || '').slice(0, 200)}`);
      return { ok: false, lane, path: 'webhook', status: res.status, error: `http-${res.status}` };
    } catch (error) {
      console.error(`[lane-notify] ${lane} webhook error: ${error.message}`);
      return { ok: false, lane, path: 'webhook', status: 0, error: error.message };
    }
  }

  // No webhook for this lane — fall back to the bot API if a token is available.
  const token = resolveBotToken();
  const channelId = resolveChannel(lane);
  if (token && !channelId) {
    console.warn(`[lane-notify] ${lane}: bot token set but ${spec.channelKey} is not; skipped`);
    return { ok: false, lane, skipped: true, error: `no-${spec.channelKey}` };
  }
  if (token) {
    try {
      const res = await request(
        `https://discord.com/api/v10/channels/${channelId}/messages`,
        'POST',
        { Authorization: `Bot ${token}` },
        discordPayload,
      );
      if (res.status === 200 || res.status === 201) {
        const messageId = res.json && res.json.id ? res.json.id : null;
        console.log(`[lane-notify] ${lane} -> bot API ${res.status}${messageId ? ` (${messageId})` : ''}`);
        return { ok: true, lane, path: 'bot', status: res.status, messageId };
      }
      if (res.status === 429 && attempt < 3) {
        const delay = Math.pow(2, attempt) * 1000;
        await sleep(delay);
        return notifyLane(lane, payload, attempt + 1);
      }
      console.error(`[lane-notify] ${lane} bot API HTTP ${res.status}: ${(res.text || '').slice(0, 200)}`);
      return { ok: false, lane, path: 'bot', status: res.status, error: `http-${res.status}` };
    } catch (error) {
      console.error(`[lane-notify] ${lane} bot API error: ${error.message}`);
      return { ok: false, lane, path: 'bot', status: 0, error: error.message };
    }
  }

  console.warn(`[lane-notify] ${lane}: no webhook and no bot token configured — skipped`);
  return { ok: false, lane, skipped: true, error: 'no-webhook-no-token' };
}

module.exports = {
  notifyLane,
  buildEmbed,
  LANES,
  resolveWebhook,
  resolveChannel,
  resolveBotToken,
};
