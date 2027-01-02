import type { AgentEvent, AgentState, Collector, Mission } from "@prisma/client";
import { RETIRED_AGENTS, EASTERN_TIME_ZONE, getStaleInfo, sortAgentsForBoard, watcherSilentSince } from "@/components/agent-board";
import { harnessProblems, type HarnessProblem } from "@/components/agent-setup-notice";
import { agentLine, agentPictures, asked, cardLine, isAi, needsOk, runOver, taskColumn, type Column, type Picture, type Tone } from "@/lib/board";
import { approverId } from "@/lib/mission-service";
import { prisma } from "@/lib/prisma";
import { isRunning } from "@/lib/task-admin";

export type BoardAgent = { id: string; name: string; role: string | null; picture: Picture | null; ai: boolean; tone: Tone; line: string; next: number };
export type BoardCard = {
  id: string; title: string; line: string; column: Column; agentId: string | null; harness: string | null; model: string | null;
  high: boolean; messages: number; needsOk: boolean; idea: boolean; asks: boolean; draggable: boolean;
};
export type LogRow = { id: string; time: string; agentId: string | null; who: string; kind: "done" | "told" | "ask" | "warn" | "error" | "action" | "tool" | ""; text: string; taskId: string | null };

const HOUR = 3600 * 1000;
const dayOf = new Intl.DateTimeFormat("en-CA", { timeZone: EASTERN_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
const clock = new Intl.DateTimeFormat("en-GB", { timeZone: EASTERN_TIME_ZONE, hour: "2-digit", minute: "2-digit" });
const shortDay = new Intl.DateTimeFormat("en-US", { timeZone: EASTERN_TIME_ZONE, month: "short", day: "numeric" });

// One failed read must not take the page down.
async function read<T>(what: string, query: Promise<T>, empty: T): Promise<T> {
  try {
    return await query;
  } catch (error) {
    console.error(`[board] could not read ${what}:`, error);
    return empty;
  }
}

/** The agents with their picture, what they are doing, and what is wrong: for the board and the Agents page. */
export async function loadAgents(nowMs: number, tasks?: Mission[]) {
  const [all, collectors, health] = await Promise.all([
    read("agents", prisma.agentState.findMany({ orderBy: { name: "asc" } }), [] as AgentState[]),
    read("collectors", prisma.collector.findMany(), [] as Collector[]),
    read("agent health", prisma.dataStore.findMany({ where: { key: { startsWith: "agent-health:" } } }), []),
  ]);
  const rows = sortAgentsForBoard(all).activeAgents;
  const open = tasks ?? (await read("tasks", prisma.mission.findMany({ where: { status: { in: ["pending", "active", "blocked"] } } }), [] as Mission[]));
  const pictures = agentPictures(all);
  const problems: HarnessProblem[] = harnessProblems(rows, health, nowMs);
  const byCollector = new Map(collectors.map((c) => [c.id, c]));
  const isToday = (d: Date) => dayOf.format(d) === dayOf.format(nowMs);
  const agents: BoardAgent[] = rows.map((a) => {
    const mine = open.filter((t) => t.agentId === a.id).map((t) => ({ column: taskColumn(t, { isToday, nowMs }), asks: asked(t), over: runOver(t) }));
    const { tone, text } = agentLine(a, {
      tasks: mine.flatMap((t) => (t.column ? [{ ...t, column: t.column }] : [])),
      problem: problems.find((p) => p.id === a.id && p.harness === a.harness)?.detail,
      unwatched: isAi(a) && getStaleInfo(a, byCollector, nowMs).isStale,
    });
    return { id: a.id, name: a.name, role: a.role, picture: pictures[a.id] ?? null, ai: isAi(a), tone, line: isAi(a) ? text : a.role || "", next: mine.filter((t) => t.column === "next").length };
  });
  return { all, rows, agents, pictures, problems, collectors, silentSince: watcherSilentSince(collectors, nowMs) };
}

/** Everything the board shows. */
export async function loadBoard() {
  const nowMs = new Date().getTime();
  const isToday = (d: Date) => dayOf.format(d) === dayOf.format(nowMs);
  const since = (h: number) => new Date(nowMs - h * HOUR);
  const missions = await read("tasks", prisma.mission.findMany({
    where: { OR: [
      { status: { in: ["idea", "pending", "active", "blocked"] } },
      { status: "stopped", resume: true },
      { status: "completed", completedAt: { gte: since(26) } },
      { status: "failed", OR: [{ dispatchedAt: { gte: since(24) } }, { createdAt: { gte: since(24) } }] },
    ] },
    orderBy: { createdAt: "desc" },
  }), [] as Mission[]);
  const ids = missions.map((m) => m.id);
  const [team, counts, questions, ownerId, log] = await Promise.all([
    loadAgents(nowMs, missions),
    read("message counts", prisma.taskMessage.groupBy({ by: ["taskId"], where: { taskId: { in: ids } }, _count: true }), []),
    read("questions", prisma.taskMessage.findMany({ where: { taskId: { in: missions.filter(asked).map((m) => m.id) }, kind: "question" }, orderBy: { seq: "asc" }, select: { taskId: true, text: true } }), []),
    read("the owner", approverId(prisma), ""),
    loadLog(),
  ]);
  const names = new Map(team.all.map((a) => [a.id, a.name]));
  const name = (id: string) => (id === ownerId ? "You" : names.get(id) ?? id);
  const question = new Map(questions.map((q) => [q.taskId, q.text]));
  const messages = new Map(counts.map((c) => [c.taskId, c._count]));
  const columns = missions.map((t) => [t, taskColumn(t, { isToday, nowMs })] as const);
  const busy = new Set(columns.filter(([, c]) => c === "run").map(([t]) => t.agentId));

  const cards: BoardCard[] = columns.flatMap(([t, column]) => {
    if (!column) return [];
    const agent = team.all.find((a) => a.id === t.agentId);
    const problem = team.problems.find((p) => p.id === t.agentId && p.harness === (t.harness || agent?.harness))?.detail;
    const idea = t.status === "idea";
    return [{
      id: t.id, title: t.title, column, agentId: t.agentId, harness: t.harness, model: t.model,
      line: cardLine(t, { column, name, time: (d) => clock.format(d), question: question.get(t.id), agent, busy: busy.has(t.agentId), problem }),
      high: t.priority === "high" && column !== "done", messages: messages.get(t.id) ?? 0,
      needsOk: needsOk(t), idea, asks: asked(t),
      draggable: !idea && ["pending", "blocked"].includes(t.status) && !isRunning(t),
    }];
  });
  // Up next in the order the dispatcher takes them; finished ones newest first.
  const at = new Map(missions.map((m) => [m.id, { created: m.createdAt.getTime(), done: m.completedAt?.getTime() ?? 0 }]));
  cards.sort((a, b) =>
    a.column === "next" && b.column === "next" ? Number(b.high) - Number(a.high) || at.get(a.id)!.created - at.get(b.id)!.created
      : a.column === "done" && b.column === "done" ? at.get(b.id)!.done - at.get(a.id)!.done : 0);

  return { nowMs, ...team, cards, log: log.map((l) => ({ ...l, who: l.agentId === "watcher" ? "Watcher" : l.agentId ? name(l.agentId) : "" })) };
}

const LOGGED: Record<string, [LogRow["kind"], string]> = {
  start: ["", "Started"], complete: ["done", "Finished"], approve: ["action", "Approved"], reject: ["action", "Rejected"], submit: ["ask", "Asked for your OK on"],
  stop: ["action", "Stopped"], restart: ["action", "Started again"], delete: ["action", "Deleted"], restore: ["action", "Restored"], block: ["warn", "Blocked"], run: ["error", "Could not start"],
};
const USED: Record<string, string> = { Bash: "Ran a command", exec: "Ran a command", Read: "Read a file", Edit: "Edited a file", Write: "Wrote a file", MultiEdit: "Edited a file" };
const one = (s: string | null, max = 220) => {
  const line = (s ?? "").replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
};

// One AgentEvent as a line of the log, or null when it says nothing to a person.
function eventLine(e: AgentEvent): Pick<LogRow, "kind" | "text" | "taskId"> | null {
  const bad = e.severity === "error" ? "error" : ["warn", "warning"].includes(e.severity) ? "warn" : null;
  const detail = one(e.detail);
  if (e.kind === "notify") {
    const [title, ...rest] = (e.detail ?? "").split("\n");
    return { kind: "told", text: one(`Notified: ${title}${rest.length ? `${/[.!?:]$/.test(title) ? "" : "."} ${rest.join(" ")}` : ""}`, 300), taskId: e.runId };
  }
  if (e.kind === "alert") return { kind: bad ?? "warn", text: `Alert: ${detail}`, taskId: null };
  if (e.kind === "recovered") return { kind: "done", text: `Alert over: ${detail}`, taskId: null };
  if (bad) return detail ? { kind: bad, text: detail, taskId: null } : null;
  if (e.kind === "tool" && e.tool) return { kind: "tool", text: `${USED[e.tool] ?? `Used ${e.tool}`}${detail && detail !== e.tool ? `: ${detail}` : ""}`, taskId: null };
  return null;
}

/** The activity log, newest first: what happened to tasks, questions, notifications, alerts and the tools agents used. With `agentId` only that agent's. */
export async function loadLog(agentId?: string): Promise<Omit<LogRow, "who">[]> {
  const nowMs = new Date().getTime();
  const today = dayOf.format(nowMs);
  const TAKE = 120;
  const mine = agentId ? (await read("the agent's tasks", prisma.mission.findMany({ where: { agentId }, select: { id: true }, orderBy: { createdAt: "desc" }, take: 200 }), [])).map((t) => t.id) : [];
  const of = agentId ? { agentId } : {};
  const [changes, questions, events, tools] = await Promise.all([
    read("task changes", prisma.taskChange.findMany({
      where: {
        AND: [
          { OR: [{ action: { in: Object.keys(LOGGED).filter((a) => a !== "run").concat("log") } }, { action: "run", text: { startsWith: "launch failed" } }] },
          agentId ? { OR: [{ actor: agentId }, { taskId: { in: mine }, action: { in: ["start", "run"] } }] } : {},
        ],
      },
      orderBy: { at: "desc" }, take: TAKE,
    }), []),
    read("questions", prisma.taskMessage.findMany({ where: { kind: "question", ...(agentId ? { sender: agentId } : {}) }, orderBy: { at: "desc" }, take: 30 }), []),
    read("events", prisma.agentEvent.findMany({ where: { ...of, OR: [{ severity: { in: ["warn", "warning", "error"] } }, { kind: { in: ["notify", "alert", "recovered"] } }] }, orderBy: { ts: "desc" }, take: 80 }), []),
    read("tools", prisma.agentEvent.findMany({ where: { ...of, kind: "tool", severity: "info" }, orderBy: { ts: "desc" }, take: 60 }), []),
  ]);
  const tasks = new Map((await read("task titles", prisma.mission.findMany({ where: { id: { in: [...new Set(changes.map((c) => c.taskId))] } }, select: { id: true, title: true, agentId: true } }), [])).map((t) => [t.id, t]));
  const rows = [
    ...changes.flatMap((c) => {
      const task = tasks.get(c.taskId);
      const [kind, verb] = LOGGED[c.action] ?? ["", ""];
      const text = c.action === "log" ? one(c.text) : `${verb}: ${task?.title ?? "a task"}${c.text && ["block", "stop", "reject", "run"].includes(c.action) ? ` (${one(c.text, 140)})` : ""}`;
      return [{ id: c.id, at: c.at, agentId: ["start", "run"].includes(c.action) ? task?.agentId ?? null : c.actor, kind, text, taskId: task ? c.taskId : null }];
    }),
    ...questions.map((q) => ({ id: q.id, at: q.at, agentId: q.sender, kind: "ask" as const, text: `Asked: ${one(q.text)}`, taskId: q.taskId })),
    ...[...events, ...tools].flatMap((e) => {
      const line = eventLine(e);
      return line ? [{ id: e.id, at: e.ts, agentId: e.agentId, ...line }] : [];
    }),
  ];
  return rows
    .filter((r) => !RETIRED_AGENTS.has((r.agentId ?? "").toLowerCase()))
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, TAKE + 60)
    .map(({ at, ...r }) => ({ ...r, time: dayOf.format(at) === today ? clock.format(at) : shortDay.format(at) }));
}
