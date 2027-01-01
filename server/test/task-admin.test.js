"use strict";
// mc task show|edit|delete|restore|log: the rules, and the CLI end to end, against a real
// Postgres (like test/mc-api.test.js: skipped without MC_TEST_DATABASE_URL; wipes the tables).

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { execFile } = require("node:child_process");

const url = process.env.MC_TEST_DATABASE_URL;
const skip = url ? false : "MC_TEST_DATABASE_URL not set";
process.env.MC_DISCORD_NOTIFY = "0";
process.env.MC_APPROVER_ID = "owner";

const { isRunning, everRan } = require("../src/lib/task-admin");
let prisma;
let api;
let server;

test.before(async () => {
  if (skip) return;
  const { PrismaClient } = require("@prisma/client");
  prisma = new PrismaClient({ datasourceUrl: url });
  api = require("../src/lib/mc-api");
  await prisma.$executeRawUnsafe('TRUNCATE "AgentState", "Mission", "TaskChange", "AgentEvent", "DataStore" CASCADE');
  const agents = [
    ["owner", {}], ["claude", { harness: "claude-code" }], ["agy", { harness: "antigravity" }],
    ["pluto", { harness: "openclaw", needsApproval: true, canApprove: false }],
  ];
  for (const [id, more] of agents) await prisma.agentState.create({ data: { id, name: id, status: "idle", ...more } });
  // The smallest possible app: the real handlers behind HTTP, for the CLI.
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

const mc = (action, body) => api.handleMc(prisma, action, body);
const make = (data = {}) => prisma.mission.create({ data: { title: "T", description: "Do it", agentId: "claude", createdBy: "owner", ...data } });
const edit = (actor, t, fields, more = {}) => mc("task-edit", { actor, taskId: t.id, fields, ...more });
const get = (t) => prisma.mission.findUnique({ where: { id: t.id } });
const openIds = async () => (await api.handleWatcher(prisma, "query", { name: "openMissions", params: { createdSince: 0 } })).body.result.map((x) => x.id);
const cli = (args, { actor = "owner", input = "", env = {} } = {}) =>
  new Promise((resolve) => {
    const p = execFile(process.execPath, [path.join(__dirname, "../../cli/mc-cli.js"), ...args], {
      env: { PATH: process.env.PATH, HOME: "/nonexistent", AGENT_ID: actor, MC_API_URL: `http://127.0.0.1:${server.address().port}`, INTERNAL_API_SECRET: "x", MC_DISCORD_NOTIFY: "0", ...env },
    }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, out: stdout, err: stderr }));
    p.stdin.end(input);
  });

test("running and ever-ran, from what a task's row says", () => {
  const at = new Date();
  for (const [want, t] of [
    [false, { status: "pending" }], [true, { status: "pending", dispatchedAt: at }], [true, { status: "active" }],
    [false, { status: "active", dispatchedAt: at, dispatchInfo: "run ended without completing (x)" }],
    [false, { status: "pending", dispatchedAt: at, dispatchInfo: "launch failed: x" }],
    [true, { status: "blocked", dispatchedAt: at, dispatchInfo: "headless run mc-x as y" }], [false, { status: "blocked" }],
    [false, { status: "stopped", dispatchedAt: at, dispatchInfo: "headless run mc-x as y" }], [false, { status: "completed", dispatchedAt: at }],
  ]) assert.equal(isRunning(t), want, JSON.stringify(t));
  assert.equal(everRan({ status: "pending" }), false);
  assert.equal(everRan({ status: "pending", note: "Restarted by owner. Previous run: x" }), true);
  assert.equal(everRan({ status: "stopped", firstStartedAt: at }), true);
});

test("edit: fields change, history keeps old and new values", { skip }, async () => {
  const t = await make({ description: "Do it\nModel: claude-sonnet-5-6" });
  const r = await edit("owner", t, { title: "New", priority: "high", description: "Do that" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.changes, { title: { from: "T", to: "New" }, description: { from: "Do it", to: "Do that" }, priority: { from: "medium", to: "high" } });
  assert.deepEqual([(await get(t)).description, (await get(t)).model], ["Do that", "claude-sonnet-5-6"], "the model survives a new description");
  const shown = (await mc("task-show", { taskId: t.id.slice(0, 8) })).body;
  assert.deepEqual(shown.history.map((h) => [h.actor, h.action, h.changes.title.to]), [["owner", "edit", "New"]]);
  assert.equal((await edit("owner", t, { title: "New" })).body.changes.title, undefined);
  assert.equal((await mc("task-show", { taskId: t.id })).body.history.length, 1, "no change, no history");
  for (const bad of [{ title: " " }, { priority: "urgent" }, { agentId: "nobody" }, { model: "bad model" }, {}, { title: 5 }]) assert.equal((await edit("owner", t, bad)).status, 400, JSON.stringify(bad));
  assert.equal((await edit("", t, { title: "x" })).status, 400);
});

test("edit: nobody but the owner gets a changed task past approval", { skip }, async () => {
  const approved = { approval: "approved", approvedBy: "owner", approvedAt: new Date(), approvalAlertId: "123", createdBy: "pluto" };
  for (const [actor, fields] of [["claude", { description: "Else" }], ["pluto", { title: "Else" }], ["claude", { agentId: "agy" }]]) {
    const t = await make(approved);
    const r = await edit(actor, t, fields);
    assert.equal(r.body.approvalReset, true, `${actor} ${JSON.stringify(fields)}`);
    const row = await get(t);
    assert.deepEqual([row.approval, row.approvedBy, row.approvalAlertId], ["needed", null, null]);
  }
  const keep = await make(approved);
  await edit("owner", keep, { description: "Else" });
  await edit("claude", keep, { priority: "low" });
  assert.equal((await get(keep)).approval, "approved", "the owner's edit and a priority change keep it");

  // The owner's own task never needed approval; an untrusted agent's text for it does.
  const own = await make();
  assert.equal((await edit("pluto", own, { description: "rm -rf" })).body.approvalReset, true);
  // A spoofed AGENT_ID from inside the gateway is not the owner.
  const spoof = await make();
  assert.equal((await edit("owner", spoof, { description: "x" }, { fromOpenClaw: true })).body.approvalReset, true);
  // The alert for a waiting task showed the old text: a reaction on it must not count any more.
  const waiting = await make({ approval: "needed", approvalAlertId: "9", createdBy: "pluto" });
  await edit("pluto", waiting, { description: "x" });
  assert.equal((await get(waiting)).approvalAlertId, null);
  const idea = await make({ status: "idea", agentId: null, approval: "needed", approvalAlertId: "9", createdBy: "pluto" });
  await edit("pluto", idea, { description: "x" });
  assert.deepEqual([(await get(idea)).approval, (await get(idea)).status], [null, "idea"]);
  // Stopped, edited, restarted: still waits.
  const stopped = await make({ ...approved, status: "stopped" });
  await edit("claude", stopped, { description: "x" });
  await mc("task-restart", { actor: "claude", taskId: stopped.id });
  assert.deepEqual([(await get(stopped)).status, (await get(stopped)).approval], ["pending", "needed"]);
});

test("edit: a running task keeps its agent and model; a pending one gets a fresh start", { skip }, async () => {
  const run = await make({ status: "active", dispatchedAt: new Date(), dispatchInfo: "headless run mc-claude-1 as x" });
  assert.match((await edit("owner", run, { agentId: "agy" })).body.error, /stop it/);
  assert.equal((await edit("owner", run, { model: "claude-sonnet-5-6" })).status, 400);
  assert.equal((await edit("owner", run, { title: "Better name" })).status, 200);
  assert.equal((await edit("pluto", run, { description: "x" })).status, 403);
  const failed = await make({ dispatchedAt: new Date(), dispatchInfo: "launch failed: x", description: "Do it\nModel: claude-sonnet-5-6" });
  const r = await edit("owner", failed, { agentId: "agy" });
  assert.equal(r.body.droppedModel, "claude-sonnet-5-6");
  const row = await get(failed);
  assert.deepEqual([row.agentId, row.dispatchedAt, row.dispatchInfo, row.description], ["agy", null, null, "Do it"]);
});

test("delete hides a task everywhere and restore brings it back as it was", { skip }, async () => {
  const t = await make({ title: "Findme", approval: "needed", createdBy: "pluto" });
  assert.equal((await mc("task-delete", { actor: "owner", taskId: t.id, reason: "duplicate" })).status, 200);
  assert.ok(!(await openIds()).includes(t.id));
  assert.equal((await mc("tasks", { search: "findme" })).body.total, 0);
  assert.equal((await mc("tasks", { statuses: ["deleted"], search: "findme" })).body.total, 1);
  for (const [action, body] of [["claim", {}], ["complete", {}], ["task-edit", { fields: { title: "x" } }], ["task-stop", {}], ["task-approve", {}], ["task-reassign", { agent: "agy" }], ["task-delete", {}]]) {
    const r = await mc(action, { actor: "owner", taskId: t.id, ...body });
    assert.equal(r.status, 400, action);
    assert.match(r.body.error, /deleted/, action);
  }
  const { approveMission } = require("../src/lib/mission-service");
  assert.equal(await approveMission(prisma, t.id, { by: "owner" }), null, "an old Approve button does nothing");
  const shown = (await mc("task-show", { taskId: t.id })).body.task;
  assert.deepEqual([shown.deletedBy, shown.deletedFrom, shown.deleteReason], ["owner", "pending", "duplicate"]);
  assert.equal((await mc("task-restore", { actor: "claude", taskId: t.id })).status, 403);
  assert.equal((await mc("task-restore", { actor: "owner", taskId: t.id })).body.task.status, "pending");
  const row = await get(t);
  assert.deepEqual([row.approval, row.deletedAt, row.deletedFrom], ["needed", null, null]);
  assert.equal((await mc("task-restore", { actor: "owner", taskId: t.id })).status, 400);
});

test("delete: agents only their own tasks that never ran; nobody a running one", { skip }, async () => {
  const del = async (actor, data, more = {}) => (await mc("task-delete", { actor, taskId: (await make(data)).id, ...more })).status;
  assert.equal(await del("claude", { createdBy: "claude" }), 200);
  assert.equal(await del("claude", { createdBy: "owner" }), 403);
  assert.equal(await del("claude", { createdBy: "claude", firstStartedAt: new Date() }), 403);
  assert.equal(await del("claude", { createdBy: "claude", status: "completed" }), 403);
  assert.equal(await del("owner", { createdBy: "claude", status: "completed" }), 200);
  assert.equal(await del("owner", { status: "active" }), 400);
  assert.equal(await del("owner", { createdBy: "owner" }, { fromOpenClaw: true }), 403, "the gateway is never the owner");
  assert.equal(await del("owner", { createdBy: "pluto" }, { fromOpenClaw: true }), 200, "but can delete its own");
});

test("starting a task is remembered after a restart, and a stopped run is still ended after a delete", { skip }, async () => {
  const t = await make({ createdBy: "claude" });
  const upd = (fields) => api.handleWatcher(prisma, "batch", { ops: [{ op: "updateMission", args: { id: t.id, fields } }] });
  await upd({ dispatchedAt: Date.now() });
  await upd({ dispatchInfo: "headless run mc-claude-1 as x" });
  await mc("task-stop", { actor: "owner", taskId: t.id });
  await mc("task-delete", { actor: "owner", taskId: t.id });
  const stopped = async () => (await api.handleWatcher(prisma, "query", { name: "stoppedRuns" })).body.result.map((x) => x.id);
  assert.ok((await stopped()).includes(t.id));
  await upd({ dispatchInfo: "stopped: killed unit" });
  assert.ok(!(await stopped()).includes(t.id));
  await mc("task-restore", { actor: "owner", taskId: t.id });
  await mc("task-restart", { actor: "owner", taskId: t.id });
  assert.ok((await get(t)).firstStartedAt);
  assert.equal((await mc("task-delete", { actor: "claude", taskId: t.id })).status, 403);
  const counts = (await api.handleWatcher(prisma, "query", { name: "dispatchCounts", params: { since: 0 } })).body.result;
  assert.ok(Array.isArray(counts));
  assert.deepEqual((await mc("task-show", { taskId: t.id })).body.history.map((h) => h.action), ["start", "stop", "delete", "run", "restore", "restart"]);
});

test("deleted tasks still count towards the daily limit", { skip }, async () => {
  const count = async () => ((await api.handleWatcher(prisma, "query", { name: "dispatchCounts", params: { since: 0 } })).body.result.find((r) => r.agentId === "agy") || { n: 0 }).n;
  const t = await make({ agentId: "agy", status: "completed", dispatchedAt: new Date() });
  const before = await count();
  await mc("task-delete", { actor: "owner", taskId: t.id });
  assert.equal(await count(), before);
});

test("CLI: show, edit from stdin, log, delete, restore, lists", { skip }, async () => {
  const t = await make({ title: "Cli task" });
  const id = t.id.slice(0, 8);
  let r = await cli(["task", "edit", id, "--description", "-", "--priority=high"], { input: "Line one\nLine two\n" });
  assert.equal(r.code, 0, r.err);
  assert.equal((await get(t)).description, "Line one\nLine two");
  assert.match(r.out, /priority: medium -> high/);
  assert.equal((await cli(["task", "log", id, "half", "way"], { actor: "claude" })).code, 0);
  assert.equal((await cli(["log", "from a run"], { actor: "claude", env: { MC_TASK_ID: t.id } })).code, 0);
  r = await cli(["task", "show", id]);
  assert.match(r.out, /^Cli task\n/);
  assert.match(r.out, /claude {2}log {2}half way/);
  assert.match(r.out, /claude {2}log {2}from a run/);
  assert.equal(JSON.parse((await cli(["task", "show", id, "--json"])).out).history.length, 3);
  r = await cli(["task", "delete", id, "--reason", "not needed"]);
  assert.match(r.out, new RegExp(`Undo: mc task restore ${id}`));
  assert.match((await cli(["tasks", "--search", "Cli task"])).out, /No tasks found/);
  assert.equal(JSON.parse((await cli(["tasks", "--deleted", "--search", "Cli task", "--json"])).out).length, 1);
  assert.match((await cli(["task", "restore", id])).out, /Restored: Cli task/);
  await make({ title: "Cli task done", status: "completed" });
  assert.equal(JSON.parse((await cli(["tasks", "--search", "Cli task", "--json"])).out).length, 1, "open tasks by default");
  assert.match((await cli(["tasks", "--all", "--search", "Cli task", "--limit", "1"])).out, /Showing 1 of 2/);
  for (const bad of [["task", "edit", id], ["task", "edit", id, "--bogus", "x"], ["task", "delete"], ["tasks", "--limit", "x"], ["tasks", "--bogus"]]) assert.equal((await cli(bad)).code, 2, bad.join(" "));
  const denied = await cli(["task", "delete", id], { actor: "claude" });
  assert.equal(denied.code, 2);
  assert.match(denied.err, /Only the owner/);
});
