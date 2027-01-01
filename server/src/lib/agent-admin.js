/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS: shared by Next.js and the API handlers */
/**
 * Saving changes to which harnesses an agent may use: one path for `mc agent harness` and the
 * agent page. Callers make sure the owner asked for it. The rules are in agent-harness.js.
 */
const { Prisma } = require("@prisma/client");
const { asks, changeHarnesses, label, listKey } = require("./agent-harness");
const { loadAgentModels, validateModelForAgent, LIVE_PREFIX } = require("./agent-model");
const { approverId, canAgentApprove, forgetHarnesses, notifyLane, trustedCreator } = require("./mission-service");

const HEALTH_PREFIX = "agent-health:";

// Prisma takes an empty JSON column only as DbNull. Pure.
const dbFields = (data) => ("harnessConfig" in data && data.harnessConfig === null ? { ...data, harnessConfig: Prisma.DbNull } : data);

// Whether an agent's own tasks need approval, and whether it may approve, follow from its
// harness until they are set. Another harness must not change them: write down what they were.
// Callers warm the records first (approverId).
function keepTrust(agent) {
  return {
    ...(typeof agent.needsApproval === "boolean" ? {} : { needsApproval: !trustedCreator(agent.id) }),
    ...(typeof agent.canApprove === "boolean" ? {} : { canApprove: canAgentApprove(agent) }),
  };
}

// The stored model lists and health checks follow their harness when the default changes.
async function swapLists(prisma, agentId, added, old) {
  for (const prefix of [LIVE_PREFIX, HEALTH_PREFIX]) {
    const keys = [`${prefix}${agentId}`, `${prefix}${agentId}@${added}`, `${prefix}${agentId}@${old}`];
    const rows = Object.fromEntries((await prisma.dataStore.findMany({ where: { key: { in: keys } } })).map((r) => [r.key, r.data]));
    await prisma.dataStore.deleteMany({ where: { key: { in: keys } } });
    if (rows[keys[1]]) await prisma.dataStore.create({ data: { key: keys[0], data: rows[keys[1]] } });
    if (rows[keys[0]]) await prisma.dataStore.create({ data: { key: keys[2], data: rows[keys[0]] } });
  }
}

/** change: { op, harness, fields }. Returns { agent, message } or { error }. */
async function saveHarnessChange(prisma, agentId, change, by) {
  await approverId(prisma);
  const agent = agentId ? await prisma.agentState.findUnique({ where: { id: agentId } }) : null;
  if (!agent) return { error: `Unknown agent "${agentId}".` };
  const { op, harness } = change;
  const res = changeHarnesses(agent, change);
  if (res.error) return { error: res.error };
  const model = change.fields && change.fields.defaultModel;
  if (model) {
    const ok = validateModelForAgent(agentId, model, { harness, models: await loadAgentModels(prisma), key: listKey(agent, harness) });
    if (!ok.ok) return { error: ok.error };
    res.entry.defaultModel = ok.model;
  }
  const row = await prisma.$transaction(async (tx) => {
    if (op === "default") {
      await swapLists(tx, agentId, harness, agent.harness);
      // Open tasks that started, or that name a model, stay on the harness that goes with it.
      await tx.mission.updateMany({ where: { agentId, harness: null, OR: [{ model: { not: null } }, { description: { contains: "Model:" } }, { dispatchedAt: { not: null } }], status: { in: ["pending", "active", "blocked", "stopped"] } }, data: { harness: agent.harness } });
      await tx.mission.updateMany({ where: { agentId, harness, status: { in: ["pending", "active", "blocked", "stopped"] } }, data: { harness: null } });
    }
    if (op === "remove") await tx.dataStore.deleteMany({ where: { key: { in: [LIVE_PREFIX, HEALTH_PREFIX].map((p) => `${p}${agentId}@${harness}`) } } });
    return tx.agentState.update({ where: { id: agentId }, data: dbFields({ ...res.data, ...(op === "default" ? keepTrust(agent) : {}) }) });
  });
  forgetHarnesses();
  const how = asks(row, harness) ? "asks the owner each time" : "starts on its own";
  const message = {
    add: `${agentId} can now use ${label(harness)} (${how})`,
    set: `${agentId}'s ${label(harness)} settings changed (${how})`,
    remove: `${agentId} no longer uses ${label(harness)}`,
    default: `${label(harness)} is now ${agentId}'s default harness`,
  }[op];
  await notifyLane("agents", `${by}: ${message}`).catch(() => {});
  return { agent: row, message };
}

module.exports = { dbFields, keepTrust, saveHarnessChange };
