/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS: shared by Next.js, mc-cli.js, and the host watcher */
/**
 * The harnesses an agent may use. The default one is the agent's own columns (harness,
 * defaultModel, unixUser, workdir, extraArgs, harnessConfig); AgentState.harnesses holds the
 * others, with the same fields plus `start`:
 *   "auto"  the dispatcher starts a task on it by itself
 *   "ask"   the owner approves every task that uses it
 * A task names one in Mission.harness (null = the default); text in a task never picks one.
 *
 * Rules the settings can't change: only the owner edits the list; an agent with toolLock
 * (its tools are restricted by its default harness) always asks on every other one; OpenClaw
 * is never one of several, in either direction.
 */
const { HARNESSES, HARNESS_IDS, validateAgentFields } = require("./agent-record");

const STARTS = ["auto", "ask"];
const FIELDS = ["defaultModel", "unixUser", "workdir", "extraArgs", "harnessConfig"];
const label = (h) => (HARNESSES[h] && h !== "custom" ? HARNESSES[h].label : h);

const added = (agent) => (agent && agent.harness && agent.harness !== "openclaw" && Array.isArray(agent.harnesses) ? agent.harnesses.filter((e) => e && HARNESS_IDS.includes(e.harness) && e.harness !== "openclaw" && e.harness !== agent.harness) : []);

// The agent as it runs on this harness (null = its default), or null when it may not use it. Pure.
function runsOn(agent, harness) {
  if (!agent) return null;
  if (!harness || harness === agent.harness) return agent;
  const e = added(agent).find((x) => x.harness === harness);
  return e ? { ...agent, ...Object.fromEntries(FIELDS.map((k) => [k, e[k] ?? null])), harness: e.harness } : null;
}

// Every harness it may use, the default first, each as runsOn() gives it. Pure.
const allOf = (agent) => (agent && agent.harness ? [agent, ...added(agent).map((e) => runsOn(agent, e.harness))] : []);

// Does a task on this harness wait for the owner's approval, whoever made it? Pure.
function asks(agent, harness) {
  const e = harness ? added(agent).find((x) => x.harness === harness) : null;
  return Boolean(e && (e.start !== "auto" || agent.toolLock));
}

// Key of its live model list and health check (DataStore agent-models:<key>, agent-health:<key>). Pure.
const listKey = (agent, harness) => (harness && harness !== agent.harness ? `${agent.id}@${harness}` : agent.id);

// What the forms need to offer a choice. Pure.
const harnessChoices = (agent) => allOf(agent).map((a, i) => ({
  harness: a.harness, label: label(a.harness), isDefault: i === 0, asks: asks(agent, a.harness), defaultModel: a.defaultModel || null, key: listKey(agent, a.harness),
}));

// A task's harness, checked: { harness } (null = the default) or { error }. Pure.
function checkHarness(agent, wanted) {
  const h = typeof wanted === "string" ? wanted.trim() : "";
  if (!h || h === "default") return { harness: null };
  if (!agent) return { error: "Choose an agent before choosing its harness." };
  if (h === agent.harness) return { harness: null };
  if (runsOn(agent, h)) return { harness: h };
  const may = allOf(agent).map((a) => a.harness);
  return { error: `${agent.id} may not use ${h}. ${may.length ? `It can use: ${may.join(", ")}.` : "It has no harness."}` };
}

// One added harness from a form or flags, over what it was. Returns { entry } or { error }. Pure.
function cleanEntry(harness, input, before = {}) {
  const { start, ...fields } = input || {};
  for (const k of Object.keys(fields)) if (!FIELDS.includes(k)) return { error: `"${k}" belongs to the agent, not to one of its harnesses` };
  if (start !== undefined && !STARTS.includes(start)) return { error: `start: one of ${STARTS.join(", ")}` };
  const { defaultModel, ...rest } = fields;
  const checked = validateAgentFields(rest);
  if (checked.error) return { error: checked.error };
  const entry = { harness, start: start || before.start || "ask" };
  for (const k of FIELDS) entry[k] = (k in checked.data ? checked.data[k] : before[k]) ?? null;
  if (defaultModel !== undefined) entry.defaultModel = defaultModel || null;
  if (harness === "antigravity" && entry.unixUser) return { error: "Antigravity runs as the watcher's user; leave the Unix user out" };
  if (harness === "custom" && !(entry.harnessConfig && entry.harnessConfig.command)) return { error: "a custom harness needs a command" };
  return { entry };
}

/**
 * The agent's columns after a change, or { error }. Pure.
 * op: add | set | remove | default (makes an added harness the default and keeps the old one).
 */
function changeHarnesses(agent, { op, harness, fields = {} }) {
  const list = added(agent);
  const at = list.findIndex((e) => e.harness === harness);
  if (!agent.harness) return { error: `${agent.id} has no harness yet; set its default first (mc agent set ${agent.id} --harness <harness>)` };
  if (agent.harness === "openclaw" || harness === "openclaw") return { error: "OpenClaw stays apart: its agents use nothing else, and no other agent uses it" };
  if (!HARNESS_IDS.includes(harness)) return { error: `harness: one of ${HARNESS_IDS.filter((h) => h !== "openclaw").join(", ")}` };
  if (harness === agent.harness) return { error: `${harness} is ${agent.id}'s default harness; change it with mc agent set` };
  if (op === "add") {
    if (at >= 0) return { error: `${agent.id} already has ${harness}` };
    const same = { workdir: agent.workdir, ...(harness === "antigravity" ? {} : { unixUser: agent.unixUser }) };
    const res = cleanEntry(harness, fields, same);
    return res.error ? res : { data: { harnesses: [...list, res.entry] }, entry: res.entry };
  }
  if (at < 0) return { error: `${agent.id} doesn't have ${harness}; add it first` };
  if (op === "set") {
    const res = cleanEntry(harness, fields, list[at]);
    return res.error ? res : { data: { harnesses: list.map((e, i) => (i === at ? res.entry : e)) }, entry: res.entry };
  }
  if (op === "remove") return { data: { harnesses: list.filter((_, i) => i !== at) } };
  if (op === "default") {
    if (agent.toolLock) return { error: `${agent.id}'s tools are restricted by its default harness, so that one stays the default` };
    const old = { harness: agent.harness, start: "auto", ...Object.fromEntries(FIELDS.map((k) => [k, agent[k] ?? null])) };
    const next = list[at];
    return { data: { harness, ...Object.fromEntries(FIELDS.map((k) => [k, next[k] ?? null])), harnesses: [old, ...list.filter((_, i) => i !== at)] } };
  }
  return { error: `unknown change "${op}"` };
}

module.exports = { STARTS, label, runsOn, allOf, asks, listKey, harnessChoices, checkHarness, changeHarnesses };
