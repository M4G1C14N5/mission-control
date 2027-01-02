"use strict";
// Once a settings password is chosen, the owner's actions need it; AGENT_ID alone is not enough.
// Needs a scratch database (MC_TEST_DATABASE_URL); it wipes the tables it uses.
const test = require("node:test");
const assert = require("node:assert/strict");
process.env.MC_DISCORD_NOTIFY = "0";
process.env.INTERNAL_API_SECRET = "test-secret";
delete process.env.MC_APPROVER_ID;
delete process.env.MC_OWNER_ID;

const url = process.env.MC_TEST_DATABASE_URL;
const skip = url ? false : "MC_TEST_DATABASE_URL is not set";
const PASSWORD = "correct horse";
let prisma, api, svc, settings, session;
const mc = (action, body, opts) => api.handleMc(prisma, action, body, opts);
const waiting = async (data = {}) => (await prisma.mission.create({ data: { title: "T", description: "", status: "pending", agentId: "ada", approval: "needed", createdBy: "pluto", ...data } })).id;
const state = (id) => prisma.mission.findUnique({ where: { id } });

test.before(async () => {
  if (skip) return;
  const { PrismaClient } = require("@prisma/client");
  prisma = new PrismaClient({ datasourceUrl: url });
  api = require("../src/lib/mc-api");
  svc = require("../src/lib/mission-service");
  settings = require("../src/lib/settings");
});
test.beforeEach(async () => {
  if (skip) return;
  await prisma.$executeRawUnsafe('TRUNCATE "AgentState", "Mission", "DataStore", "AgentEvent" CASCADE');
  globalThis.__mcSettingsTries = [];
  svc.resetApproverCache();
  await prisma.agentState.createMany({ data: [
    { id: "sam", name: "Sam", role: "Owner" },
    { id: "ada", name: "Ada", harness: "claude-code" },
    { id: "bo", name: "Bo", harness: "antigravity" },
    { id: "pluto", name: "Pluto", harness: "openclaw", needsApproval: true, canApprove: false },
  ] });
});
test.after(async () => { if (prisma) await prisma.$disconnect(); });

const choose = async () => {
  assert.ok((await settings.choosePassword(prisma, PASSWORD)).ok);
  session = (await mc("sign-in", { password: PASSWORD })).body.session;
  assert.ok(session);
};

test("without a password nothing is asked, as before", { skip }, async () => {
  assert.deepEqual((await mc("sign-in", { check: true })).body, { needed: false });
  assert.equal((await mc("sign-in", { password: "x" })).status, 400);
  assert.equal((await mc("task-approve", { actor: "sam", taskId: await waiting() })).status, 200);
  assert.equal((await mc("task-approve", { actor: "ada", taskId: await waiting() })).status, 200);
  assert.equal((await mc("agent-set", { agent: "ada", fields: { role: "Builder" } })).status, 200);
  assert.equal((await mc("agent-add", { id: "cy", fields: {} })).status, 200);
});

test("the owner's name alone does nothing; with a session it works", { skip }, async () => {
  await choose();
  const id = await waiting();
  const calls = [
    ["task-approve", { taskId: id }], ["task-reject", { taskId: id, reason: "no" }], ["task-add", { title: "x", assignee: "ada" }],
    ["task-edit", { taskId: id, fields: { title: "x" } }], ["task-delete", { taskId: id }], ["task-stop", { taskId: id }], ["chat-send", { taskId: id, text: "go", restart: true }],
    ["agent-harness", { op: "add", agent: "ada", harness: "antigravity" }], ["agent-model", { agent: "ada", clear: true }], ["agent-set", { agent: "ada", fields: { name: "x" } }],
    ["notify", { lane: "alerts", message: "x" }], ["log", { message: "x" }], ["idea-add", { title: "x" }],
  ];
  const old = `${Date.now() - 1000}.${session.split(".")[1]}`;
  for (const [action, body] of calls) {
    for (const s of [undefined, "", "1.x", old, `${Date.now() + 9e9}.${session.split(".")[1]}`, { a: 1 }]) {
      const r = await mc(action, { actor: "sam", ...body, session: s });
      assert.deepEqual([action, r.status, r.body.signIn, r.body.usage], [action, 401, true, true]);
    }
  }
  assert.equal((await state(id)).approval, "needed");
  assert.equal(await prisma.mission.count(), 1);
  const harness = await mc("agent-harness", { actor: "sam", session, op: "add", agent: "ada", harness: "antigravity" });
  assert.equal(harness.status, 200);
  assert.equal((await mc("task-add", { actor: "sam", session, title: "mine", assignee: "ada" })).body.task.approval, null);
  assert.equal((await mc("task-approve", { actor: "sam", session, taskId: id })).body.task.approval, "approved");
});

test("a session ends with a new password, and JSON can't pretend to be the app", { skip }, async () => {
  await choose();
  const taskId = await waiting();
  await settings.changePassword(prisma, "another one");
  assert.equal((await mc("task-approve", { actor: "sam", session, taskId })).status, 401);
  assert.equal((await mc("task-approve", { actor: "sam", taskId, owner: true, "Symbol(owner)": true })).status, 401);
  assert.equal((await mc("task-approve", { actor: "sam", taskId }, { owner: true })).status, 200, "the dashboard, after checking its cookie");
});

test("approving and changing agents: not under another agent's name, unless the owner lets that agent", { skip }, async () => {
  await choose();
  const taskId = await waiting();
  assert.equal((await mc("task-approve", { actor: "bo", taskId })).status, 403);
  assert.equal((await mc("task-reject", { actor: "bo", taskId, reason: "no" })).status, 403);
  assert.equal((await mc("agent-model", { actor: "bo", agent: "ada", clear: true })).status, 403);
  for (const actor of ["bo", "nobody"]) assert.equal((await mc("agent-set", { actor, agent: "bo", fields: { canApprove: true } })).status, 403, actor);
  assert.equal((await mc("agent-set", { agent: "bo", fields: { canApprove: true } })).status, 401, "nobody named");

  assert.equal((await mc("agent-set", { actor: "sam", session, agent: "bo", fields: { canApprove: true } })).status, 200);
  for (const fields of [{ canApprove: true }, { needsApproval: false }, { role: "Owner" }, { harnessConfig: null }, { unixUser: "root" }, { extraArgs: "-x" }, { harness: "custom" }]) {
    assert.equal((await mc("agent-set", { actor: "bo", agent: "ada", fields })).status, 403, JSON.stringify(fields));
  }
  assert.equal((await mc("agent-set", { actor: "bo", agent: "ada", fields: { name: "Ada L" } })).status, 200);
  assert.equal((await mc("task-approve", { actor: "bo", taskId, fromOpenClaw: true })).status, 403);
  assert.equal((await mc("task-approve", { actor: "bo", taskId })).status, 200);
});

test("adding an agent needs the owner; registering the owner on a new box doesn't", { skip }, async () => {
  await choose();
  assert.equal((await mc("agent-add", { id: "cy", fields: { harness: "claude-code" } })).status, 401);
  assert.equal((await mc("agent-add", { id: "cy", fields: { role: "Owner" } })).status, 401, "there is an owner");
  assert.match((await mc("agent-add", { id: "sam", fields: { role: "Owner" } })).body.error, /already exists/, "what install.sh looks for");
  assert.equal((await mc("agent-add", { id: "cy", session, fields: { harness: "claude-code" } })).status, 200);

  await prisma.agentState.delete({ where: { id: "sam" } });
  svc.resetApproverCache();
  assert.equal((await mc("agent-add", { id: "kim", fields: { role: "Owner", harness: "claude-code" } })).status, 401);
  assert.equal((await mc("agent-add", { id: "kim", fields: { role: "Owner" } })).status, 200);
  assert.equal(await svc.approverId(prisma), "kim", "known at once");
  assert.equal((await mc("task-add", { actor: "kim", title: "x" })).status, 401);
});

test("agents go on as they did", { skip }, async () => {
  await choose();
  const made = await mc("task-add", { actor: "ada", title: "own work", assignee: "ada" });
  assert.equal(made.body.task.approval, null);
  const taskId = made.body.task.id;
  for (const [action, body] of [["claim", {}], ["chat-send", { kind: "question", text: "which?" }], ["task-log", { message: "x" }], ["complete", {}]]) {
    assert.equal((await mc(action, { actor: "ada", taskId, ...body })).status, 200, action);
  }
  const idea = (await mc("idea-add", { actor: "pluto", title: "i" })).body.task.id;
  assert.equal((await mc("task-submit", { actor: "pluto", taskId: idea })).status, 200);
  assert.equal((await mc("agent-list", {})).status, 200);
});

test("guessing stops after ten tries", { skip }, async () => {
  await choose();
  for (let i = 0; i < 10; i++) assert.match((await mc("sign-in", { password: `no${i}` })).body.error, /not the password/);
  assert.match((await mc("sign-in", { password: PASSWORD })).body.error, /15 minutes/);
  assert.equal((await mc("sign-in", { password: PASSWORD, fromOpenClaw: true })).status, 403);
});
