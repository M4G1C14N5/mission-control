/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS: shared by Next.js, mc-cli.js, and the host watcher */
/**
 * Per-agent default model and allowlist (MC tasks 401e8d2b, 718d073d).
 *
 * Tom picks a default model for the agents the dispatcher starts (claude, agy, max);
 * it lives in AgentState.defaultModel (null = the harness default). OpenClaw agents are
 * not here: their model is OpenClaw config, managed in OpenClaw.
 *
 * The single source of truth for allowed models per agent is config/agent-models.json,
 * verified against each harness and served at GET /api/agents/models.
 *
 * Model choice for a dispatched task, first match wins:
 *   1. the task's own model (Mission.model; older tasks: a "Model: <id>" line in the description)
 *   2. the agent's default model on the harness the task uses
 *   3. the harness's own default (no --model flag)
 * The same id check guards all three, because the id ends up on a command line.
 */

const { runsOn, listKey, checkHarness } = require("./agent-harness");
const allowlistConfig = require("../../config/agent-models.json");

const AGENT_MODELS = Object.freeze(
  Object.fromEntries(
    Object.entries(allowlistConfig.agents || {}).map(([agentId, list]) => [
      agentId,
      Object.freeze(list.map((entry) => Object.freeze({ id: entry.id, label: entry.label }))),
    ]),
  ),
);

const MODEL_AGENTS = Object.freeze(Object.keys(AGENT_MODELS));
const MODEL_CONFIG_VERSION = allowlistConfig.version || 1;

// Plain ids or provider/model ids; no shell characters, no "..".
const MODEL_ID = /^[A-Za-z0-9._-]{2,64}(?:\/[A-Za-z0-9._-]{2,64})?$/;

function validModelId(id) {
  const s = typeof id === "string" ? id.trim() : "";
  return MODEL_ID.test(s) && !s.includes("..") ? s : null;
}

function getAllowedModels(agentId) {
  const id = typeof agentId === "string" ? agentId.trim() : "";
  return AGENT_MODELS[id] ? [...AGENT_MODELS[id]] : [];
}

function getAllowedModelIds(agentId) {
  return getAllowedModels(agentId).map((m) => m.id);
}

function isModelAllowedForAgent(agentId, modelId) {
  const clean = validModelId(modelId);
  if (!clean) return null;
  const allowed = getAllowedModelIds(agentId);
  return allowed.includes(clean) ? clean : null;
}

function getModelLabel(agentId, modelId) {
  const clean = typeof modelId === "string" ? modelId.trim() : "";
  const match = getAllowedModels(agentId).find((m) => m.id === clean);
  return match ? match.label : null;
}

// Can this agent have a model chosen in Mission Control? Not openclaw agents (their
// model is OpenClaw config). Agents with any other harness can; so can the legacy ids in
// config/agent-models.json for rows that predate harness records. Pure.
function modelSettable(agentId, harness) {
  const id = typeof agentId === "string" ? agentId.trim() : "";
  if (!id || harness === "openclaw") return false;
  return Boolean(harness) || MODEL_AGENTS.includes(id);
}

// opts.models: { [agentId]: [{ id, label }] } (loadAgentModels: live harness lists over the
// static file); opts.harness: the agent's harness. With a list the model must be on it; an
// agent with a harness but no list yet (custom command, never probed) takes any valid id.
function validateModelForAgent(agentId, modelId, opts = {}) {
  const id = typeof agentId === "string" ? agentId.trim() : "";
  const harness = opts.harness || null;
  if (harness === "openclaw") {
    return {
      ok: false,
      error: `${id}'s model is OpenClaw config, managed in OpenClaw; it cannot be set from Mission Control.`,
    };
  }
  if (!modelSettable(id, harness)) {
    return {
      ok: false,
      error: `"${id}" has no harness, so the dispatcher never starts it and it has no model. Set one with mc agent set ${id} --harness <harness>.`,
    };
  }
  const raw = typeof modelId === "string" ? modelId.trim() : "";
  const key = opts.key || id;
  const list = (opts.models && opts.models[key]) || AGENT_MODELS[key] || [];
  const allowed = list.map((m) => m.id);
  const clean = validModelId(raw);
  if (clean && (allowed.includes(clean) || (!allowed.length && harness))) return { ok: true, model: clean };
  const shown = (raw || String(modelId ?? "")).slice(0, 80);
  return {
    ok: false,
    error: allowed.length
      ? `Model "${shown}" is not allowed for ${id}. Allowed models for ${id}: ${allowed.join(", ")}.`
      : `Model "${shown}" is not a valid model id.`,
  };
}

// Live model lists probed from each agent's harness (the watcher and `mc agent add` store
// them in DataStore "agent-models:<agentId>"), over the static config/agent-models.json.
const LIVE_PREFIX = "agent-models:";
async function loadAgentModels(prisma) {
  const out = { ...AGENT_MODELS };
  try {
    const rows = await prisma.dataStore.findMany({ where: { key: { startsWith: LIVE_PREFIX } } });
    for (const r of rows) {
      const list = r.data && Array.isArray(r.data.models) ? r.data.models : null;
      const clean = list && list.map((m) => ({ id: validModelId(m && m.id), label: String((m && m.label) || (m && m.id) || "").slice(0, 80) })).filter((m) => m.id);
      if (clean && clean.length) out[r.key.slice(LIVE_PREFIX.length)] = clean;
    }
  } catch {
    /* static lists only */
  }
  return out;
}

// A task's harness and model for this agent record: { harness, model } (null = the default) or { error }.
async function checkTaskChoice(prisma, agent, { harness, model }) {
  const h = checkHarness(agent, harness);
  if (h.error) return h;
  const wanted = typeof model === "string" ? model.trim() : "";
  if (!wanted) return { harness: h.harness, model: null };
  if (!agent) return { error: "Choose an agent before setting a model." };
  const on = runsOn(agent, h.harness);
  const m = validateModelForAgent(agent.id, wanted, { harness: on.harness, models: await loadAgentModels(prisma), key: listKey(agent, h.harness) });
  return m.ok ? { harness: h.harness, model: m.model } : { error: m.error };
}

// The model a task names, or null. Pure.
const taskModel = (t) => (t && (validModelId(t.model) || modelHint(t.description))) || null;

// The task-level override: the Model line of a description. Pure.
function modelHint(description) {
  const m = /^\s*model\s*:\s*([A-Za-z0-9._-]{2,64}(?:\/[A-Za-z0-9._-]{2,64})?)\s*$/im.exec(description || "");
  if (!m || m[1].includes("..")) return null;
  return m[1];
}

// A description with its Model line set to `model` (replacing any existing ones). Pure.
function withModelLine(description, model) {
  const rest = String(description || "")
    .split("\n")
    .filter((l) => !/^\s*model\s*:/i.test(l))
    .join("\n")
    .trimEnd();
  return rest ? `${rest}\nModel: ${model}` : `Model: ${model}`;
}

// A description with any Model line removed, for display when the model is shown separately. Pure.
function stripModelLine(description) {
  return String(description || "")
    .split("\n")
    .filter((l) => !/^\s*model\s*:/i.test(l))
    .join("\n")
    .trim();
}

// Reconcile the new-task form's model picker when the selected agent changes (MC task 6e40f275).
// Keeps the current model only if it is in the new agent's allowlist; otherwise clears to "".
// Unassigned or agents without an allowlist disable the picker and clear the model. Pure.
function reconcileModelSelection(nextAgentId, currentModel, modelsByAgent = AGENT_MODELS) {
  const agent = typeof nextAgentId === "string" ? nextAgentId.trim() : "";
  const models =
    agent && modelsByAgent && Array.isArray(modelsByAgent[agent])
      ? [...modelsByAgent[agent]]
      : [];
  const enabled = models.length > 0;
  const clean = typeof currentModel === "string" ? currentModel.trim() : "";
  const model = enabled && clean && models.some((m) => m && m.id === clean) ? clean : "";
  return { models, enabled, model };
}

// Which model a task runs with, and why. agents: { [id]: agent record }. Pure.
function resolveModel(task, agents = {}) {
  const hint = taskModel(task);
  if (hint) return { model: hint, from: "task" };
  const id = task && task.agentId;
  const on = runsOn(agents[id], task && task.harness);
  const a = on && modelSettable(id, on.harness) ? on : null;
  const def = a ? validModelId(a.defaultModel) : null;
  if (def) return { model: def, from: "agent default" };
  return { model: null, from: "harness default" };
}

// Set (model = id) or clear (model = null) an agent's default.
// Returns { agent } or { error, status } (400 caller mistake, 404 unknown agent).
async function setAgentDefaultModel(prisma, agentId, model) {
  const id = typeof agentId === "string" ? agentId.trim() : "";
  const row = id ? await prisma.agentState.findUnique({ where: { id } }) : null;
  if (!row) return { status: 404, error: `Unknown agent "${id}".` };
  if (!modelSettable(id, row.harness)) {
    const check = validateModelForAgent(id, model || "x", { harness: row.harness });
    return { status: 400, error: check.error };
  }
  let value = null;
  if (model !== null) {
    const check = validateModelForAgent(id, model, { harness: row.harness, models: await loadAgentModels(prisma) });
    if (!check.ok) {
      return { status: 400, error: check.error };
    }
    value = check.model;
  }
  const agent = await prisma.agentState.update({ where: { id }, data: { defaultModel: value }, select: { id: true, defaultModel: true } });
  return { agent };
}

module.exports = {
  MODEL_AGENTS,
  MODEL_CONFIG_VERSION,
  AGENT_MODELS,
  validModelId,
  getAllowedModels,
  getAllowedModelIds,
  getModelLabel,
  isModelAllowedForAgent,
  validateModelForAgent,
  modelSettable,
  loadAgentModels,
  LIVE_PREFIX,
  modelHint,
  taskModel,
  checkTaskChoice,
  withModelLine,
  stripModelLine,
  reconcileModelSelection,
  resolveModel,
  setAgentDefaultModel,
};
