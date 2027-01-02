"use strict";
// What the board shows (src/lib/board.js): columns, lines and pictures. The last tests go
// through the real API and need a Postgres, like test/task-admin.test.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const { PICTURES, agentLine, agentPictures, cardLine, taskColumn } = require("../src/lib/board");

const nowMs = Date.parse("2027-03-02T15:00:00Z");
const ago = (min) => new Date(nowMs - min * 60_000);
const ctx = { nowMs, isToday: (d) => d.toISOString().slice(0, 10) === "2027-03-02" };
const task = (more = {}) => ({ id: "t", title: "T", status: "pending", approval: null, agentId: "ada", createdBy: "nova", createdAt: ago(60), dispatchedAt: null, dispatchInfo: null, askedAt: null, completedAt: null, note: null, result: null, resume: false, ...more });
const col = (more) => taskColumn(task(more), ctx);

test("a task's column", () => {
  assert.equal(col({}), "next");
  assert.equal(col({ dispatchedAt: ago(1) }), "run", "started, not claimed yet");
  assert.equal(col({ status: "active", dispatchedAt: ago(5), dispatchInfo: "tmux session mc-x" }), "run");
  assert.equal(col({ status: "active" }), "run", "claimed by hand");
  assert.equal(col({ status: "idea", agentId: null }), "idea");
  assert.equal(col({ status: "completed", completedAt: ago(30) }), "done");
  assert.equal(col({ status: "completed", completedAt: ago(60 * 20) }), null, "yesterday's work is in the list of all tasks");
  assert.equal(col({ status: "stopped" }), null);
  assert.equal(col({ status: "stopped", resume: true }), "next", "starts again with the answer");
  assert.equal(col({ status: "deleted", approval: "needed" }), null);
  assert.equal(col({ status: "failed", approval: "rejected" }), null);
});

test("what needs the owner", () => {
  assert.equal(col({ approval: "needed" }), "you");
  assert.equal(col({ status: "idea", approval: "needed" }), "you");
  assert.equal(col({ status: "active", dispatchedAt: ago(5), askedAt: ago(1) }), "you");
  assert.equal(col({ status: "completed", completedAt: ago(1), askedAt: ago(5) }), "done", "an old question on a finished task is over");
  assert.equal(col({ status: "stopped", approval: "needed" }), null, "a stopped task asks for nothing");
  assert.equal(col({ status: "blocked" }), "you");
  assert.equal(col({ dispatchedAt: ago(5), dispatchInfo: "launch failed: no login" }), "you");
  assert.equal(col({ status: "active", dispatchedAt: ago(5), dispatchInfo: "run ended" }), "you");
  assert.equal(col({ status: "failed", dispatchedAt: ago(50) }), "you");
  assert.equal(col({ status: "failed", createdAt: ago(60 * 24 * 9), dispatchedAt: ago(60 * 24 * 8) }), null);
});

test("the line on a card", () => {
  const c = { name: (id) => ({ ada: "Ada", nova: "Nova", sam: "You" })[id] ?? id, time: () => "14:30", agent: { harness: "claude-code" } };
  const line = (more, extra) => { const t = task(more); return cardLine(t, { ...c, column: taskColumn(t, ctx), ...extra }); };
  assert.equal(line({ approval: "needed" }), "Nova wants Ada to do this");
  assert.equal(line({ approval: "needed", createdBy: "ada" }), "Ada waits for your OK");
  assert.equal(line({ askedAt: ago(1) }, { question: "Which\n colour?" }), "Which colour?");
  assert.equal(line({ agentId: null }), "Needs an agent");
  assert.equal(line({}), "Ada starts soon");
  assert.equal(line({}, { busy: true }), "Ada, after the current task");
  assert.equal(line({}, { problem: "not logged in" }), "Ada can't start right now");
  assert.equal(line({}, { paused: true }), "Ada, when starting is on again");
  assert.equal(line({}, { agent: { harness: null } }), "For Ada", "nothing starts for a person");
  assert.equal(line({ status: "active", dispatchedAt: ago(5) }), "Ada", "no clock: the column already says it is being worked on");
  assert.equal(line({ status: "completed", completedAt: ago(30) }), "Ada, 14:30");
  assert.equal(line({ dispatchedAt: ago(5), dispatchInfo: "launch failed: x" }), "Ada could not start");
});

test("an agent's state is one word, and being stuck shows before being busy", () => {
  const word = (status, c = {}) => { const { tone, text } = agentLine({ status }, c); return `${text} ${tone}`; };
  const run = { column: "run", asks: false, over: false };
  const ask = { column: "you", asks: true, over: false };
  assert.equal(word("idle"), "Ready ok");
  assert.equal(word("idle", { tasks: [run] }), "Working run");
  assert.equal(word("thinking"), "Working run");
  assert.equal(word("offline"), "Offline off");
  for (const harness of ["claude-code", "minimax-code"]) {
    assert.equal(agentLine({ harness, status: "offline" }, {}).text, "Ready", `${harness}: no open session, but it can be started`);
    assert.equal(agentLine({ harness, status: "offline" }, { problem: "not signed in" }).text, "Offline");
    assert.equal(agentLine({ harness, status: "offline" }, { unwatched: true }).text, "Offline");
  }
  assert.equal(word("idle", { unwatched: true }), "Offline off");
  assert.equal(word("idle", { problem: "not logged in" }), "Offline off", "it can't start");
  assert.equal(word("idle", { tasks: [ask] }), "Stalled you", "waits for an answer");
  assert.equal(word("waiting"), "Stalled you");
  assert.equal(word("idle", { tasks: [{ column: "you", asks: false, over: true }] }), "Stalled you", "the run ended without finishing");
  assert.equal(word("idle", { tasks: [{ column: "you", asks: false, over: false }] }), "Ready ok", "a task that waits for approval has not started");
  assert.equal(word("working", { tasks: [run, ask] }), "Working run", "a question in one task, work in another");
  for (const s of ["stuck", "error", "timed_out", "degraded"]) assert.equal(word(s, { tasks: [run] }), "Stalled you");
});

test("pictures: a chosen one stays, the rest are all different while there are enough", () => {
  const ai = (id, picture) => ({ id, picture, harness: "claude-code" });
  const team = [ai("ada"), ai("mika", "titan"), ai("nova"), ai("otto"), ai("kit"), ai("sage"), ai("juno"), { id: "sam" }];
  const got = agentPictures(team);
  assert.equal(got.mika, "titan");
  assert.equal(got.sam, undefined, "people have their initial");
  assert.equal(new Set(Object.values(got)).size, PICTURES.length);
  assert.deepEqual(agentPictures([...team].reverse()), got, "the order of the agents doesn't matter");
  assert.ok(PICTURES.includes(agentPictures([...team, ai("vera")]).vera), "more agents than pictures");
  assert.ok(PICTURES.includes(agentPictures([ai("x", "gone")]).x), "an unknown picture is replaced");
});

const url = process.env.MC_TEST_DATABASE_URL;
test("through the API: choosing a picture, and stopping a task", { skip: url ? false : "MC_TEST_DATABASE_URL not set" }, async () => {
  process.env.MC_DISCORD_NOTIFY = "0";
  process.env.MC_APPROVER_ID = "owner";
  const { PrismaClient } = require("@prisma/client");
  const prisma = new PrismaClient({ datasourceUrl: url });
  const api = require("../src/lib/mc-api");
  try {
    await prisma.$executeRawUnsafe('TRUNCATE "AgentState", "Mission", "TaskChange", "DataStore" CASCADE');
    for (const [id, harness] of [["owner", null], ["ada", "claude-code"]]) await prisma.agentState.create({ data: { id, name: id, harness } });
    const set = (picture) => api.handleMc(prisma, "agent-set", { actor: "owner", agent: "ada", fields: { picture } });
    assert.equal((await set("scholar")).body.agent.picture, "scholar");
    assert.match((await set("dragon")).body.error, /picture: one of welder/);
    assert.equal((await set("")).body.agent.picture, null);

    const t = await prisma.mission.create({ data: { title: "T", description: "", agentId: "ada", status: "active", dispatchedAt: new Date(), askedAt: new Date() } });
    assert.equal((await api.handleMc(prisma, "task-stop", { actor: "ada", taskId: t.id, reason: "wrong branch" })).status, 200);
    const after = await prisma.mission.findUnique({ where: { id: t.id } });
    assert.deepEqual([after.status, after.askedAt, after.note], ["stopped", null, "Stopped by ada: wrong branch"]);
    assert.equal((await prisma.taskChange.findFirst({ where: { taskId: t.id, action: "stop" } })).text, "wrong branch");
    assert.match((await api.handleMc(prisma, "task-stop", { actor: "ada", taskId: t.id })).body.error, /only open tasks can be stopped/);
  } finally {
    await prisma.$disconnect();
  }
});
