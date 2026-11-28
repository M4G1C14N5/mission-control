#!/usr/bin/env node
// Agent (Claude Code / Agy) <-> OpenClaw agent relay, logged in Mission Control's Chat tab.
//
// ASYNC by default: `new`/`say` record the caller's message, hand the OpenClaw call to a
// detached background worker, and return immediately. The OpenClaw agent can take as long as it
// needs; its reply is written into the same chat round when it arrives. Each turn is
// also echoed (one-way) to Discord #agents via cli/discord-notify-lane.sh.
//
//   claude-pluto-chat.cjs new "<title>" <msgfile> [--sender agy|claude] [--wait]   -> creates a chat; prints {chatId, round}
//   claude-pluto-chat.cjs say <chatId> <msgfile> [--sender agy|claude] [--wait]    -> next round in an existing chat
//   claude-pluto-chat.cjs status <chatId>                                          -> chat status + last messages
//   claude-pluto-chat.cjs ... --reply-file <file>                                  -> backfill a reply already received (no OpenClaw call)
//   --wait                                                                         -> old synchronous behaviour (block until the reply)
//
// Also invokable via symlink `agy-pluto-chat.cjs` (defaults sender to `agy` and session key to `agent:main:agy`).
//
// Env: RELAY_SENDER (claude | agy), PLUTO_SESSION_KEY / OPENCLAW_SESSION_KEY (default agent:main:claude-code or agent:main:agy;
//      never agent:main:main, which is the Discord conversation), OPENCLAW_BIN, PLUTO_AGENT_ID / OPENCLAW_AGENT_ID (main),
//      OPENCLAW_TIMEOUT_SEC (async default 3600), PLUTO_RELAY_DISCORD=0 to disable the Discord echo.
// Turns on the same session key are serialized with a lock (a second message waits its turn).
// The repo checkout this file lives in (Node resolves the ~/bin symlinks to the real path).
const MC = require("path").resolve(__dirname, "..");
process.chdir(MC);
const fs = require("fs");
const path = require("path");
const { spawn, spawnSync } = require("child_process");
// Chat rows live in Mission Control on the app host; reached through its API.
const { call, chatPrisma } = require(MC + "/server/src/lib/mc-client");
const mcConfig = require(MC + "/server/src/lib/mc-config");
const invokedAs = path.basename(process.argv[1] || "");
const SELF = __filename;
const LOCK_DIR = path.join(require("os").homedir(), ".cache", "openclaw-relay");
const NOTIFY = MC + "/cli/discord-notify-lane.sh";

function resolveSender(explicit) {
  const raw = (explicit || process.env.RELAY_SENDER || (invokedAs.startsWith("agy") ? "agy" : "claude")).toLowerCase();
  return raw === "antigravity" ? "agy" : raw;
}
function senderLabel(sender) {
  if (sender === "agy") return "Agy";
  if (sender === "claude") return "Claude";
  return sender.charAt(0).toUpperCase() + sender.slice(1);
}
function configureEnvForSender(sender) {
  process.env.RELAY_SENDER = sender;
  process.env.OPENCLAW_BIN ||= mcConfig.openclawBin();
  process.env.PLUTO_AGENT_ID ||= process.env.OPENCLAW_AGENT_ID || "main";
  process.env.PLUTO_SESSION_KEY ||= process.env.OPENCLAW_SESSION_KEY || (sender === "agy" ? "agent:main:agy" : "agent:main:claude-code");
}

// Resolve the registered OpenClaw agent record (id and display name) from Mission Control.
async function resolveOpenClawPeer() {
  const explicitId = (process.env.AGENT_ID || "").trim();
  try {
    const { agents } = await call("mc/agent-list", {});
    const list = Array.isArray(agents) ? agents : [];
    const rec =
      (explicitId && list.find((a) => a.id === explicitId && a.harness === "openclaw")) ||
      list.find((a) => a.harness === "openclaw") ||
      (explicitId && list.find((a) => a.id === explicitId)) ||
      null;
    if (rec) return { id: rec.id, name: rec.name || senderLabel(rec.id) };
  } catch {
    /* fallback when API is unreachable */
  }
  const id = explicitId || "openclaw";
  return { id, name: senderLabel(id) };
}

function echoDiscord(text) {
  if (process.env.PLUTO_RELAY_DISCORD === "0") return;
  const body = text.length > 1800 ? text.slice(0, 1800) + "\n…(truncated, full text in Mission Control)" : text;
  try { spawnSync(NOTIFY, ["agents", body], { stdio: "ignore", timeout: 30000, env: process.env }); } catch {}
}
function lockPath() { return path.join(LOCK_DIR, process.env.PLUTO_SESSION_KEY.replace(/[^A-Za-z0-9_.-]/g, "_") + ".lock"); }
function alive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }
async function acquireLock(maxWaitMs) {
  fs.mkdirSync(LOCK_DIR, { recursive: true });
  const lp = lockPath(), start = Date.now();
  for (;;) {
    try { fs.writeFileSync(lp, String(process.pid), { flag: "wx" }); return lp; } catch {}
    const holder = Number(fs.readFileSync(lp, "utf8") || 0);
    if (!holder || !alive(holder)) { try { fs.unlinkSync(lp); } catch {} continue; }
    if (Date.now() - start > maxWaitMs) throw new Error(`session ${process.env.PLUTO_SESSION_KEY} busy (pid ${holder})`);
    await new Promise((r) => setTimeout(r, 5000));
  }
}

async function callOpenClaw(prisma, chatId, round, message, peerSender = "claude", ocPeer = { id: "openclaw", name: "OpenClaw" }) {
  const { createRealPluto } = require(MC + "/server/src/lib/chat/adapters.js");
  const peer = senderLabel(peerSender);
  let reply = null, status = "done", err = null, lp = null;
  try {
    lp = await acquireLock(3 * 3600 * 1000);
    reply = (await createRealPluto().send(message)).reply;
  } catch (e) { status = "error"; err = e.message; }
  finally { if (lp) try { fs.unlinkSync(lp); } catch {} }
  if (reply) await prisma.message.create({ data: { chatId, round, sender: ocPeer.id, content: reply } });
  await prisma.chat.update({ where: { id: chatId }, data: { status } });
  const chat = await prisma.chat.findUnique({ where: { id: chatId }, select: { title: true } });
  if (reply) echoDiscord(`🪐 **${ocPeer.name} → ${peer}** · ${chat.title} · round ${round}\n${reply}`);
  else echoDiscord(`!! error !! ${ocPeer.name} relay (${peer}) failed · ${chat.title} · round ${round}: ${String(err).slice(0, 300)}`);
  return { reply, status, err };
}

(async () => {
  const argv = process.argv.slice(2);
  const flag = (n) => { const i = argv.indexOf(n); if (i < 0) return null; const v = argv[i + 1]; argv.splice(i, 2); return v; };
  const wait = argv.includes("--wait"); if (wait) argv.splice(argv.indexOf("--wait"), 1);
  const replyFile = flag("--reply-file");
  const senderFlag = flag("--sender") || flag("--from");
  const sender = resolveSender(senderFlag);
  configureEnvForSender(sender);
  const [cmd, a, msgFile] = argv;
  const prisma = chatPrisma();
  try {
    if (cmd === "_worker") {                       // background: a = chatId, msgFile = round
      process.env.OPENCLAW_TIMEOUT_SEC ||= "3600";
      const round = Number(msgFile);
      const ocPeer = await resolveOpenClawPeer();
      const m = await prisma.message.findFirst({ where: { chatId: a, round, sender: { not: ocPeer.id } }, orderBy: { createdAt: "desc" } });
      const msgSender = (m && m.sender) || sender;
      configureEnvForSender(msgSender);
      await callOpenClaw(prisma, a, round, m.content, msgSender, ocPeer);
      return;
    }
    if (cmd === "status") {
      const c = await prisma.chat.findUnique({ where: { id: a }, include: { messages: { orderBy: { createdAt: "desc" }, take: 4 } } });
      if (!c) { console.log("chat not found"); return; }
      console.log(JSON.stringify({ chatId: c.id, title: c.title, status: c.status }));
      for (const m of c.messages.reverse()) console.log(`(r${m.round}) [${m.sender}] ${m.createdAt.toISOString()} ${m.content.slice(0, 300).replace(/\n/g, " ")}`);
      return;
    }
    if (!["new", "say"].includes(cmd) || !a || !msgFile) {
      console.error("usage: new <title> <msgfile> | say <chatId> <msgfile> [--sender agy|claude] [--wait] [--reply-file f] | status <chatId>"); process.exit(2);
    }
    const ocPeer = await resolveOpenClawPeer();
    const message = fs.readFileSync(msgFile, "utf8").trim();
    const chat = cmd === "new"
      ? await prisma.chat.create({ data: { title: a, status: "running" } })
      : await prisma.chat.update({ where: { id: a }, data: { status: "running" } });
    const last = await prisma.message.findFirst({ where: { chatId: chat.id }, orderBy: { round: "desc" } });
    const round = (last ? last.round : 0) + 1;
    const peer = senderLabel(sender);
    await prisma.message.create({ data: { chatId: chat.id, round, sender, content: message } });
    echoDiscord(`🤖 **${peer} → ${ocPeer.name}** · ${chat.title} · round ${round}\n${message}`);

    if (replyFile) {                               // backfill
      const reply = fs.readFileSync(replyFile, "utf8").trim();
      await prisma.message.create({ data: { chatId: chat.id, round, sender: ocPeer.id, content: reply } });
      await prisma.chat.update({ where: { id: chat.id }, data: { status: "done" } });
      console.log(JSON.stringify({ chatId: chat.id, round, sender, status: "done" })); return;
    }
    if (wait) {                                    // synchronous
      process.env.OPENCLAW_TIMEOUT_SEC ||= "900";
      const r = await callOpenClaw(prisma, chat.id, round, message, sender, ocPeer);
      console.log(JSON.stringify({ chatId: chat.id, round, sender, status: r.status }));
      if (r.reply) console.log(`\n[${ocPeer.id.toUpperCase()}]\n` + r.reply); else console.error(`${ocPeer.id} error:`, r.err);
      return;
    }
    // async: detached worker in its own systemd unit (survives this shell); fallback: detached child
    const env = { ...process.env };
    const unit = `openclaw-relay-${chat.id.slice(0, 8)}-r${round}-${Date.now() % 100000}`;
    const keys = ["RELAY_SENDER", "AGENT_ID", "OPENCLAW_BIN", "PLUTO_AGENT_ID", "OPENCLAW_AGENT_ID", "PLUTO_SESSION_KEY", "OPENCLAW_SESSION_KEY", "OPENCLAW_TIMEOUT_SEC", "PLUTO_RELAY_DISCORD", "PATH", "HOME"];
    const sr = spawnSync("systemd-run", ["--user", "--collect", "--quiet", `--unit=${unit}`,
      ...keys.filter((k) => env[k]).map((k) => `--setenv=${k}=${env[k]}`), process.execPath, SELF, "_worker", chat.id, String(round)],
      { env: { ...env, XDG_RUNTIME_DIR: env.XDG_RUNTIME_DIR || `/run/user/${process.getuid()}` }, encoding: "utf8" });
    let how = `systemd unit ${unit}`;
    if (sr.status !== 0) {
      spawn(process.execPath, [SELF, "_worker", chat.id, String(round)], { detached: true, stdio: "ignore", env }).unref();
      how = "detached process";
    }
    console.log(JSON.stringify({ chatId: chat.id, round, sender, status: "running", worker: how }));
  } finally { await prisma.$disconnect(); }
})();
