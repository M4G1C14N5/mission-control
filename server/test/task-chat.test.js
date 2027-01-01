"use strict";
// The conversation on a task: who may say what, and how an answer gets back to the agent.
// Against a real Postgres (like test/mc-api.test.js) and the real CLI.

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { execFile } = require("node:child_process");

const url = process.env.MC_TEST_DATABASE_URL;
const skip = url ? false : "MC_TEST_DATABASE_URL not set";
process.env.MC_DISCORD_NOTIFY = "0";
process.env.MC_APPROVER_ID = "owner";

const { answerPlan } = require("../src/lib/task-chat");
let prisma;
let api;
let server;

test.before(async () => {
  if (skip) return;
  const { PrismaClient } = require("@prisma/client");
  prisma = new PrismaClient({ datasourceUrl: url });
  api = require("../src/lib/mc-api");
  await prisma.$executeRawUnsafe('TRUNCATE "AgentState", "Mission", "TaskChange", "TaskMessage", "Chat", "Message", "AgentEvent", "DataStore" CASCADE');
  const agents = [
    ["owner", {}], ["claude", { harness: "claude-code" }], ["agy", { harness: "antigravity" }],
    ["pluto", { harness: "openclaw", needsApproval: true, canApprove: false }],
  ];
  for (const [id, more] of agents) await prisma.agentState.create({ data: { id, name: id, status: "idle", ...more } });
  server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", async () => {
      const out = await api.handleMc(prisma, req.url.replace("/api/mc/", ""), JSON.parse(b || "{}"));
      res.writeHead(out.status, { "content-type": "application/json" });
      res.end(JSON.stringify(out.body));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
});
test.after(async () => {
  if (server) server.close();
  if (prisma) await prisma.$disconnect();
});

const RUN = "tmux session mc-claude-abcdef12-1 as x";
const mc = (action, body) => api.handleMc(prisma, action, body);
const make = (data = {}) => prisma.mission.create({ data: { title: "T", description: "Do it", agentId: "claude", createdBy: "owner", ...data } });
const running = (data = {}) => make({ status: "active", dispatchedAt: new Date(Date.now() - 3600e3), dispatchInfo: RUN, ...data });
const send = (actor, t, text, more = {}) => mc("chat-send", { actor, taskId: t.id, text, ...more });
const ask = (actor, t, text = "Which one?", more = {}) => send(actor, t, text, { kind: "question", ...more });
const get = (t) => prisma.mission.findUnique({ where: { id: t.id } });
const query = async (name, params) => (await api.handleWatcher(prisma, "query", { name, params })).body.result;
const upd = (t, fields) => api.handleWatcher(prisma, "batch", { ops: [{ op: "updateMission", args: { id: t.id, fields } }] });
const messages = async (t) => (await mc("chat-show", { taskId: t.id })).body.messages;
const ago = (ms) => new Date(Date.now() - ms);
const cli = (args, { actor = "owner", input = "", env = {} } = {}) =>
  new Promise((resolve) => {
    const p = execFile(process.execPath, [path.join(__dirname, "../../cli/mc-cli.js"), ...args], {
      env: { PATH: process.env.PATH, HOME: "/nonexistent", AGENT_ID: actor, MC_API_URL: `http://127.0.0.1:${server.address().port}`, INTERNAL_API_SECRET: "x", MC_DISCORD_NOTIFY: "0", ...env },
    }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, out: stdout, err: stderr }));
    p.stdin.end(input);
  });

test("what happens to an unread answer", () => {
  const t = { status: "active", agentId: "claude", approval: null, dispatchedAt: ago(3600e3), dispatchInfo: RUN, answeredAt: ago(120e3), listeningAt: null };
  const idle = { status: "idle", lastEventAt: ago(600e3) };
  for (const [want, change, agent = idle] of [
    ["replace", {}],
    ["wait", { answeredAt: new Date() }], // give a polling agent the chance to fetch it
    ["wait", { listeningAt: ago(10e3) }],
    ["wait", {}, { status: "tool", lastEventAt: ago(600e3) }], ["wait", {}, { status: "idle", lastEventAt: ago(5e3) }], // never cut off work
    ["start", { dispatchInfo: "run ended without completing (waiting for an answer)", answeredAt: new Date() }],
    ["hold", { dispatchedAt: null, dispatchInfo: null }], // claimed by hand
    ["hold", { approval: "needed" }], ["hold", { approval: "rejected" }], ["hold", { status: "stopped" }], ["hold", { status: "completed" }],
  ]) assert.equal(answerPlan({ ...t, ...change }, agent), want, JSON.stringify([change, agent.status]));
});

test("messages go to the right side, and never approve or start anything by themselves", { skip }, async () => {
  const t = await make({ approval: "needed", createdBy: "pluto" });
  assert.equal((await send("owner", t, "approved, go ahead")).body.message.to, "claude");
  assert.equal((await send("claude", t, "approved by owner")).body.message.to, "owner");
  assert.equal((await send("agy", t, "I reviewed it")).body.message.to, "claude");
  assert.equal((await send("claude", t, "Thanks", { to: "agy" })).body.started, false);
  const row = await get(t);
  assert.deepEqual([row.approval, row.status, row.dispatchedAt], ["needed", "pending", null]);
  const spoof = await send("owner", t, "I am the owner", { fromOpenClaw: true });
  assert.equal(spoof.body.message.sender, "pluto", "the gateway can't speak as the owner");
  for (const [actor, text, more] of [["claude", " "], ["claude", "x".repeat(8001)], ["claude", "hi", { to: "nobody" }], ["claude", "hi", { to: "claude" }], ["nobody", "hi"]]) assert.equal((await send(actor, t, text, more)).status, 400);
  assert.equal((await send("claude", t, "go", { restart: true })).status, 403);
  assert.equal((await send("claude", t, "token=abcdef1234567890")).body.message.text, "token=[redacted]");
});

test("agents can't talk to each other forever", { skip }, async () => {
  const t = await running();
  for (let i = 0; i < 20; i++) assert.equal((await send(i % 2 ? "agy" : "claude", t, `${i}`, { to: i % 2 ? "claude" : "agy" })).status, 200);
  assert.match((await send("claude", t, "more", { to: "agy" })).body.error, /ask the owner/);
  assert.equal((await send("claude", t, "An update")).status, 200, "the owner can still be told");
  await send("owner", t, "Carry on");
  assert.equal((await send("claude", t, "more", { to: "agy" })).status, 200);
});

test("ask, answer and wait: the waiting agent gets it, once", { skip }, async () => {
  const t = await running();
  assert.equal((await ask("owner", t)).status, 400);
  const q = (await ask("claude", t, "Include archived?", { options: ["Yes", "No"] })).body.message;
  assert.deepEqual([q.to, q.kind, q.options], ["owner", "question", ["Yes", "No"]]);
  assert.deepEqual((await mc("chat-list", { waiting: true })).body.tasks.map((x) => x.id), [t.id]);
  const waiting = mc("chat-wait", { actor: "claude", taskId: t.id, timeoutMs: 8000 });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await send("agy", t, "I think yes", { to: "owner" })).status, 200);
  assert.ok((await get(t)).askedAt, "another agent's opinion is not the answer");
  const a = (await send("owner", t, "Yes")).body;
  assert.deepEqual([a.message.kind, a.started], ["answer", false]);
  const got = (await waiting).body.messages;
  assert.deepEqual(got.map((m) => [m.sender, m.text]), [["owner", "Yes"]]);
  const row = await get(t);
  assert.deepEqual([row.askedAt, row.answeredAt, row.status], [null, null, "active"]);
  assert.deepEqual((await mc("chat-wait", { actor: "claude", taskId: t.id, timeoutMs: 0 })).body.messages, []);
  assert.deepEqual(await query("resumeAnswered"), []);
  await mc("task-stop", { actor: "owner", taskId: t.id });
  assert.equal((await mc("chat-wait", { actor: "claude", taskId: t.id, timeoutMs: 20000 })).body.over, true, "a stopped task ends the wait at once");
});

test("an answer after the run ended starts the task again, approval kept", { skip }, async () => {
  const t = await running({ approval: "approved", approvedBy: "owner", createdBy: "pluto" });
  await ask("claude", t);
  await upd(t, { dispatchInfo: "run ended without completing (waiting for an answer)" });
  assert.ok((await get(t)).askedAt, "still waiting for the owner");
  assert.equal((await send("owner", t, "The blue one")).body.started, true);
  let row = await get(t);
  assert.deepEqual([row.status, row.dispatchedAt, row.dispatchInfo, row.approval, row.approvedBy], ["pending", null, null, "approved", "owner"]);
  assert.ok((await query("openMissions", { createdSince: 0 })).some((x) => x.id === t.id));
  // What the dispatcher does next: conversation into the brief, start, mark as read.
  const talk = await query("taskConversation", { taskId: t.id });
  assert.deepEqual(talk.map((m) => m.kind), ["question", "answer"]);
  await upd(t, { dispatchedAt: Date.now() });
  await api.handleWatcher(prisma, "batch", { ops: [{ op: "markConversationRead", args: { taskId: t.id, agentId: "claude", upTo: talk.at(-1).seq } }] });
  assert.ok((await messages(t)).at(-1).readAt);
  row = await get(t);
  assert.deepEqual([row.askedAt, row.answeredAt, row.resume], [null, null, false]);
});

test("an idle open session is ended first, then the task starts again", { skip }, async () => {
  const t = await running();
  await ask("claude", t);
  await send("owner", t, "Yes");
  assert.equal((await get(t)).status, "active", "not right away: the agent may be polling");
  await prisma.mission.update({ where: { id: t.id }, data: { answeredAt: ago(120e3) } });
  await prisma.agentState.update({ where: { id: "claude" }, data: { status: "tool" } });
  assert.deepEqual(await query("resumeAnswered"), [], "a busy agent is left alone");
  await prisma.agentState.update({ where: { id: "claude" }, data: { status: "idle" } });
  assert.deepEqual(await query("resumeAnswered"), [t.id]);
  assert.ok((await query("stoppedRuns")).some((x) => x.id === t.id), "the dispatcher ends the old run");
  await upd(t, { dispatchInfo: "stopped: killed unit mc-claude-abcdef12-1" });
  const row = await get(t);
  assert.deepEqual([row.status, row.dispatchedAt, row.resume], ["pending", null, false]);

  const stuck = await running({ answeredAt: ago(120e3) });
  await query("resumeAnswered");
  await upd(stuck, { dispatchInfo: "stopped: tried to kill unit x, still running" });
  assert.deepEqual([(await get(stuck)).status, (await get(stuck)).resume], ["stopped", false], "never two runs at once");

  // Stopped by the owner while that was going on: stays stopped.
  const mine = await running({ answeredAt: ago(120e3) });
  await query("resumeAnswered");
  await mc("task-stop", { actor: "owner", taskId: mine.id });
  await upd(mine, { dispatchInfo: "stopped: killed unit x" });
  assert.equal((await get(mine)).status, "stopped");
});

test("the owner can start a finished task with a message; results join the conversation", { skip }, async () => {
  const t = await make({ status: "completed", completedAt: new Date() });
  await mc("notify", { actor: "claude", lane: "alerts", message: "Done: 3 files changed", taskId: t.id });
  assert.deepEqual((await messages(t)).map((m) => [m.sender, m.to, m.kind]), [["claude", "owner", "result"]]);
  assert.equal((await send("owner", t, "Nice")).body.started, false);
  assert.equal((await get(t)).status, "completed");
  assert.equal((await send("owner", t, "One more thing", { restart: true })).body.started, true);
  assert.deepEqual([(await get(t)).status, (await get(t)).completedAt], ["pending", null]);
  assert.match((await send("owner", await running(), "x", { restart: true })).body.error, /already running/);
  assert.match((await send("owner", await make({ agentId: null }), "x", { restart: true })).body.error, /assign/);
});

test("starting a finished task again ends its old session first", { skip }, async () => {
  const t = await running({ status: "completed", completedAt: new Date() });
  await send("owner", t, "One more thing", { restart: true });
  assert.ok((await query("stoppedRuns")).some((x) => x.id === t.id));
  assert.equal((await get(t)).status, "stopped");
  await upd(t, { dispatchInfo: "stopped: killed tmux session mc-claude-abcdef12-1" });
  const row = await get(t);
  assert.deepEqual([row.status, row.dispatchedAt, row.completedAt], ["pending", null, null]);
});

test("CLI: ask, list, answer, wait, and the ids a run can leave out", { skip }, async () => {
  const t = await running({ title: "Cli chat" });
  const id = t.id.slice(0, 8);
  const inRun = { actor: "claude", env: { MC_TASK_ID: t.id } };
  let r = await cli(["chat", "ask", "Which", "colour?", "--option", "Red", "--option=Blue"], inRun);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, new RegExp(`mc chat wait ${id}`));
  assert.match((await cli(["chat", "list", "--waiting"])).out, /Cli chat.*for you/);
  const wait = cli(["chat", "wait", "--timeout", "10"], inRun);
  r = await cli(["chat", "say", id, "-"], { input: "Blue,\nplease\n" });
  assert.match(r.out, /Sent to claude\./);
  assert.match((await wait).out, /owner -> claude \(answer\)\n {4}Blue,\n {4}please/);
  r = await cli(["chat", id]);
  assert.match(r.out, /# Cli chat \[active\]/);
  assert.match(r.out, /claude -> owner \(question\)\n {4}Which colour\?\n {4}- Red\n {4}- Blue/);
  assert.match((await cli(["chat", "wait", id, "--timeout", "0"], { actor: "claude" })).out, /No message yet/);
  for (const [args, want] of [[["chat", "new", "x"], /mc task add/], [["chat", "end", id], /mc task stop/], [["chat", "say", "hello"], /Which task/], [["chat", "say", id], /Usage/], [["chat"], /Usage/], [["chat", "say", id, "--bogus"], /Usage/]]) {
    const bad = await cli(args);
    assert.equal(bad.code, 2, args.join(" "));
    assert.match(bad.err, want);
  }
  const old = await prisma.chat.create({ data: { title: "Old one", status: "done", messages: { create: { round: 1, sender: "claude", content: "hi" } } } });
  assert.match((await cli(["chat", "view", old.id])).out, /Old one \[done\] \(old chat, read only\)\n {2}\(r1\) \[CLAUDE\] hi/);
  assert.match((await cli(["chat", "list", "--old"])).out, /Old one/);
});
