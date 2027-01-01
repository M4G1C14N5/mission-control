"use strict";
// Several harnesses per agent: who may use what, what asks the owner, and the commands, against a
// real Postgres (skipped without MC_TEST_DATABASE_URL; wipes the tables).

const test = require("node:test");
const assert = require("node:assert/strict");

const url = process.env.MC_TEST_DATABASE_URL;
const skip = url ? false : "MC_TEST_DATABASE_URL not set";
process.env.MC_DISCORD_NOTIFY = "0";
process.env.MC_APPROVER_ID = "owner";

const h = require("../src/lib/agent-harness");
const { resetApproverCache } = require("../src/lib/mission-service");
let prisma;
let api;

test.before(async () => {
  if (skip) return;
  const { PrismaClient } = require("@prisma/client");
  prisma = new PrismaClient({ datasourceUrl: url });
  api = require("../src/lib/mc-api");
});
test.beforeEach(async () => {
  if (skip) return;
  await prisma.$executeRawUnsafe('TRUNCATE "AgentState", "Mission", "TaskChange", "AgentEvent", "DataStore" CASCADE');
  const agents = [
    ["owner", {}],
    ["ada", { harness: "claude-code", defaultModel: "sonnet", unixUser: "robin", workdir: "/srv/ada", harnesses: [{ harness: "antigravity", start: "ask", defaultModel: "gemini-pro", workdir: "/srv/ada" }, { harness: "minimax-code", start: "auto" }] }],
    ["bo", { harness: "claude-code" }],
    ["max", { harness: "minimax-code" }],
    ["gate", { harness: "openclaw", needsApproval: true, canApprove: false }],
  ];
  for (const [id, more] of agents) await prisma.agentState.create({ data: { id, name: id, status: "idle", ...more } });
  await prisma.dataStore.createMany({ data: [
    { key: "agent-models:ada", data: { models: [{ id: "sonnet", label: "S" }, { id: "opus", label: "O" }] } },
    { key: "agent-models:ada@antigravity", data: { models: [{ id: "gemini-pro", label: "G" }] } },
    { key: "agent-health:ada@minimax-code", data: { installed: true } },
  ] });
  resetApproverCache();
});
test.after(async () => prisma && prisma.$disconnect());

const mc = (action, body) => api.handleMc(prisma, action, body);
const add = (actor, more) => mc("task-add", { actor, title: "T", assignee: "ada", ...more });
const row = (r) => prisma.mission.findUnique({ where: { id: r.body.task.id } });
const ada = () => prisma.agentState.findUnique({ where: { id: "ada" } });
const change = (op, harness, fields, more = {}) => mc("agent-harness", { actor: "owner", agent: "ada", op, harness, fields, ...more });

test("how an agent runs on each harness, and which ask", () => {
  const a = { id: "ada", name: "Ada", harness: "claude-code", unixUser: "robin", defaultModel: "sonnet", extraArgs: "--x", harnesses: [{ harness: "antigravity", start: "auto" }, { harness: "openclaw", start: "auto" }, { harness: "minimax-code" }] };
  assert.equal(h.runsOn(a, null), a);
  const g = h.runsOn(a, "antigravity");
  assert.deepEqual([g.name, g.harness, g.unixUser, g.defaultModel, g.extraArgs], ["Ada", "antigravity", null, null, null], "nothing of the default leaks over");
  assert.equal(h.runsOn(a, "openclaw"), null, "not even when stored");
  assert.deepEqual(["antigravity", "minimax-code", "claude-code", null].map((x) => h.asks(a, x)), [false, true, false, false]);
  assert.equal(h.asks({ ...a, toolLock: true }, "antigravity"), true, "a tool lock beats the setting");
  assert.deepEqual(h.allOf({ ...a, harness: "openclaw" }).length, 1);
});

test("a task on another harness: checked, and it asks unless the owner picked it", { skip }, async () => {
  let t = await row(await add("owner", { harness: "antigravity", model: "gemini-pro" }));
  assert.deepEqual([t.harness, t.model, t.description, t.approval, t.approvedBy], ["antigravity", "gemini-pro", "", "approved", "owner"]);
  t = await row(await add("bo", { harness: "antigravity" }));
  assert.deepEqual([t.approval, t.approvedBy], ["needed", null]);
  assert.equal((await row(await add("bo", { harness: "minimax-code" }))).approval, null, "starts on its own");
  assert.equal((await row(await add("gate", { harness: "minimax-code" }))).approval, "needed", "the other approval rules still count");
  assert.equal((await row(await add("owner", { harness: "antigravity", fromOpenClaw: true }))).approval, "needed", "a claimed owner inside OpenClaw is not the owner");
  assert.equal((await row(await add("owner", { harness: "claude-code" }))).harness, null, "the default by name");
  assert.match((await add("owner", { harness: "antigravity", model: "opus" })).body.error, /not allowed/);
  assert.match((await add("owner", { harness: "openclaw" })).body.error, /may not use openclaw\. It can use: claude-code, antigravity, minimax-code/);
  assert.match((await add("owner", { assignee: null, harness: "antigravity" })).body.error, /requires --agent/);
  t = await row(await add("bo", { description: "Harness: antigravity\nDo it" }));
  assert.deepEqual([t.harness, t.approval], [null, null], "text never picks a harness");
});

test("only the owner approves a harness that asks each time", { skip }, async () => {
  const made = await add("bo", { harness: "antigravity" });
  const taskId = made.body.task.id;
  assert.equal((await mc("task-approve", { actor: "bo", taskId })).status, 403);
  assert.equal((await mc("task-approve", { actor: "owner", taskId })).status, 200);
});

test("editing: harness and model move together, and can't go around the owner", { skip }, async () => {
  const edit = async (actor, r, fields) => mc("task-edit", { actor, taskId: r.body.task.id, fields });
  let made = await add("owner", { model: "opus" });
  let res = await edit("owner", made, { harness: "antigravity" });
  assert.equal(res.body.droppedModel, "opus");
  let t = await row(made);
  assert.deepEqual([t.harness, t.model, t.approval], ["antigravity", null, "approved"]);
  await edit("bo", made, { title: "Other" });
  assert.equal((await row(made)).approval, "needed", "another text needs a new OK");

  made = await add("bo");
  await edit("bo", made, { harness: "antigravity" });
  assert.equal((await row(made)).approval, "needed");
  res = await edit("owner", made, { agentId: "max" });
  t = await row(made);
  assert.deepEqual([res.body.droppedHarness, t.harness, t.agentId], ["antigravity", null, "max"]);
  assert.match((await edit("owner", made, { harness: "antigravity" })).body.error, /max may not use antigravity/);

  made = await add("owner", { harness: "antigravity" });
  await mc("task-reassign", { actor: "owner", taskId: made.body.task.id, agent: "bo" });
  assert.deepEqual([(await row(made)).harness, (await row(made)).agentId], [null, "bo"]);

  const old = await prisma.mission.create({ data: { title: "Old", description: "Do it\nModel: opus", agentId: "ada", createdBy: "owner" } });
  await edit("owner", { body: { task: old } }, { description: "Do it well" });
  t = await prisma.mission.findUnique({ where: { id: old.id } });
  assert.deepEqual([t.description, t.model], ["Do it well", "opus"], "an old Model line becomes the field");
});

test("changing the list: the owner only, never OpenClaw", { skip }, async () => {
  for (const [actor, more] of [["bo", {}], ["gate", {}], ["owner", { fromOpenClaw: true }]]) assert.equal((await change("set", "antigravity", { start: "auto" }, { actor, ...more })).status, 403, actor);
  assert.equal((await mc("agent-set", { actor: "bo", agent: "ada", fields: { harness: "minimax-code" } })).status, 403);
  assert.equal((await mc("agent-set", { actor: "bo", agent: "ada", fields: { toolLock: false } })).status, 403);
  assert.equal((await mc("agent-set", { actor: "bo", agent: "ada", fields: { role: "Builder" } })).status, 200, "the rest works as before");
  assert.match((await change("add", "openclaw")).body.error, /stays apart/);
  assert.match((await change("add", "antigravity", {}, { agent: "gate" })).body.error, /stays apart/);
  assert.match((await change("add", "antigravity")).body.error, /already has/);
  assert.match((await change("set", "antigravity", { unixUser: "robin" })).body.error, /watcher's user/);
  assert.match((await change("set", "antigravity", { role: "x" })).body.error, /belongs to the agent/);
  assert.match((await change("set", "antigravity", { workdir: "/x; rm" })).body.error, /absolute path/);
  assert.match((await change("set", "antigravity", { defaultModel: "opus" })).body.error, /not allowed/);
  assert.equal((await change("set", "antigravity", { start: "auto" })).status, 200);
  const g = (await ada()).harnesses[0];
  assert.deepEqual([g.start, g.defaultModel, g.workdir], ["auto", "gemini-pro", "/srv/ada"], "the rest of the entry stays");
  assert.equal((await change("remove", "minimax-code")).status, 200);
  assert.equal(await prisma.dataStore.count({ where: { key: "agent-health:ada@minimax-code" } }), 0);

  await mc("agent-harness", { actor: "owner", agent: "bo", op: "add", harness: "minimax-code", fields: {} });
  assert.equal((await prisma.agentState.findUnique({ where: { id: "bo" } })).harnesses[0].start, "ask", "asks until the owner says otherwise");
});

test("another default: settings and lists swap, open tasks stay where they belong", { skip }, async () => {
  const named = await add("owner", { model: "opus" });
  const plain = await add("owner");
  const other = await add("owner", { harness: "antigravity" });
  assert.match((await mc("agent-set", { actor: "owner", agent: "ada", fields: { harness: "antigravity" } })).body.error, /more than one harness/);
  assert.equal((await change("default", "antigravity")).status, 200);
  const a = await ada();
  assert.deepEqual([a.harness, a.defaultModel, a.unixUser, a.harnessConfig], ["antigravity", "gemini-pro", null, null]);
  assert.deepEqual([a.harnesses[0].harness, a.harnesses[0].start, a.harnesses[0].unixUser], ["claude-code", "auto", "robin"]);
  const lists = Object.fromEntries((await prisma.dataStore.findMany({ where: { key: { startsWith: "agent-models:" } } })).map((r) => [r.key, r.data.models[0].id]));
  assert.deepEqual(lists, { "agent-models:ada": "gemini-pro", "agent-models:ada@claude-code": "sonnet" });
  assert.deepEqual([(await row(named)).harness, (await row(plain)).harness, (await row(other)).harness], ["claude-code", null, null]);
  await prisma.agentState.update({ where: { id: "ada" }, data: { toolLock: true } });
  assert.match((await change("default", "claude-code")).body.error, /restricted/);
});

test("another harness never makes an agent trusted", { skip }, async () => {
  assert.equal((await row(await add("max"))).approval, "needed", "before");
  await mc("agent-set", { actor: "owner", agent: "max", fields: { harness: "claude-code" } });
  const m = await prisma.agentState.findUnique({ where: { id: "max" } });
  assert.deepEqual([m.needsApproval, m.canApprove], [true, true], "what it was, written down");
  assert.equal((await row(await add("max"))).approval, "needed", "after");
  await mc("agent-set", { actor: "owner", agent: "bo", fields: { harness: "minimax-code" } });
  assert.equal((await row(await add("bo"))).approval, null, "nor does it take trust away");
});

test("an older watcher gets the Model line, and no task for a harness it would ignore", { skip }, async () => {
  await add("owner", { model: "opus", description: "Do it" });
  await add("owner", { harness: "antigravity" });
  const open = async (params) => (await api.handleWatcher(prisma, "query", { name: "openMissions", params: { createdSince: 0, ...params } })).body.result;
  assert.deepEqual((await open({})).map((t) => t.description), ["Do it\nModel: opus"]);
  assert.equal((await open({ harnesses: true })).length, 2);
  assert.ok((await api.handleWatcher(prisma, "query", { name: "agents", params: {} })).body.result.find((a) => a.id === "ada").harnesses.length === 2);
});
