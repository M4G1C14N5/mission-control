/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS: shared by Next.js and the tests */
/**
 * What the board shows: which column a task is in, its one line, what an agent is doing, and
 * which picture an agent has. Pure, so the rules can be tested without a browser.
 */
const { PICTURES } = require("./agent-record");
const { isRunning } = require("./task-admin");

const COLUMNS = ["idea", "you", "next", "run", "done"];
const DAY = 24 * 3600 * 1000;

const asked = (t) => Boolean(t.askedAt) && ["pending", "active", "blocked"].includes(t.status);
const needsOk = (t) => t.approval === "needed" && ["idea", "pending"].includes(t.status);
const runOver = (t) => ["pending", "active"].includes(t.status) && /^(run ended|launch failed|stopped:)/.test(t.dispatchInfo || "");

/** The task's column, or null when it is only in the list of all tasks. isToday: (date) => boolean. */
function taskColumn(t, { isToday, nowMs }) {
  if (t.status === "deleted") return null;
  if (needsOk(t) || asked(t)) return "you";
  if (t.status === "idea") return "idea";
  if (t.status === "completed") return t.completedAt && isToday(t.completedAt) ? "done" : null;
  // Stopped only to start again with the owner's answer.
  if (t.status === "stopped") return t.resume ? "next" : null;
  if (t.approval === "rejected") return null;
  // A failed task has no end time of its own, so go by when it started.
  if (t.status === "failed") return nowMs - new Date(t.dispatchedAt || t.createdAt).getTime() < DAY ? "you" : null;
  if (t.status === "blocked" || runOver(t)) return "you";
  return isRunning(t) ? "run" : "next";
}

const oneLine = (s, max = 140) => {
  const line = String(s || "").replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
};

/**
 * The line under a card's title. c: { column, name(id), age(date), time(date), question, agent,
 * busy, problem }: `agent` is the record it is assigned to, `busy` whether that agent has a task running.
 */
function cardLine(t, c) {
  const who = t.agentId ? c.name(t.agentId) : null;
  const by = t.createdBy ? c.name(t.createdBy) : null;
  if (c.column === "you") {
    if (asked(t)) return oneLine(c.question) || `${who || "An agent"} asked you something`;
    if (needsOk(t)) {
      if (t.status === "idea") return by ? `Idea from ${by}` : "Idea";
      return by && who && by !== who ? `${by} wants ${who} to do this` : `${who || "This task"} waits for your OK`;
    }
    if (t.status === "blocked") return oneLine(t.note) || "Blocked";
    if (t.status === "failed") return `Failed${t.result ? `: ${oneLine(t.result, 110)}` : ""}`;
    return /^launch failed/.test(t.dispatchInfo) ? `${who || "The agent"} could not start` : "The run ended without finishing";
  }
  if (c.column === "idea") return by ? `From ${by}` : "";
  if (c.column === "done") return `${who ? `${who}, ` : ""}${c.time(t.completedAt)}`;
  if (c.column === "run") return t.dispatchedAt ? `${who || "Somebody"}, started ${c.age(t.dispatchedAt)}` : `${who || "Somebody"} is on it`;
  if (!who) return "Needs an agent";
  if (!c.agent || !c.agent.harness) return `For ${who}`;
  if (c.problem) return `${who} can't start right now`;
  return c.busy ? `${who}, after the current task` : `${who} starts soon`;
}

const working = (since) => (since === "just now" ? "Just started" : `Working for ${since.replace(/ ago$/, "")}`);

/**
 * What an agent is doing, in a few words. tasks: the agent's own cards ({ column, asks, startedAt }).
 * tone: "you" (waits for the owner), "run", "bad" or "".
 */
function agentLine(agent, { tasks = [], problem = null, unwatched = false, age }) {
  if (tasks.some((t) => t.asks)) return { tone: "you", text: "Asked you something" };
  const run = tasks.find((t) => t.column === "run");
  const status = String(agent.status || "").toLowerCase();
  if (problem) return { tone: "bad", text: `Can't start: ${oneLine(problem, 60)}` };
  if (["error", "timed_out"].includes(status)) return { tone: "bad", text: status === "error" ? "Hit an error" : "Timed out" };
  if (run) return { tone: "run", text: run.startedAt ? working(age(run.startedAt)) : "Working" };
  if (unwatched) return { tone: "bad", text: "Not watched" };
  if (["stuck", "degraded"].includes(status)) return { tone: "bad", text: status === "stuck" ? "Stuck" : "Having trouble" };
  if (["thinking", "working", "tool"].includes(status)) return { tone: "run", text: "Working" };
  if (status === "waiting") return { tone: "", text: "Waiting" };
  if (status === "offline") return { tone: "", text: "Offline" };
  return { tone: "", text: "Ready" };
}

// Does it run on something? People (the owner) have neither a harness nor a collector.
const isAi = (a) => Boolean(a.harness || a.runtime);

const hash = (s) => [...String(s)].reduce((h, ch) => (h * 31 + ch.codePointAt(0)) >>> 0, 7);

/**
 * { agentId: robot }: the picture somebody chose, else one nobody else has while there are enough.
 * People get none (the page shows their initial).
 */
function agentPictures(agents) {
  const out = {};
  const used = Object.fromEntries(PICTURES.map((p) => [p, 0]));
  const give = (id, p) => { out[id] = p; used[p] += 1; };
  for (const a of agents) if (PICTURES.includes(a.picture)) give(a.id, a.picture);
  for (const a of [...agents].sort((x, y) => (x.id < y.id ? -1 : 1))) {
    if (out[a.id] || !isAi(a)) continue;
    const least = Math.min(...Object.values(used));
    const start = hash(a.id) % PICTURES.length;
    const order = PICTURES.map((_, i) => PICTURES[(start + i) % PICTURES.length]);
    give(a.id, order.find((p) => used[p] === least));
  }
  return out;
}

module.exports = { COLUMNS, PICTURES, taskColumn, cardLine, agentLine, agentPictures, isAi, asked, needsOk, runOver };
