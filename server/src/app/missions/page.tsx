import Link from "next/link";
import type { AgentState, Mission, Prisma } from "@prisma/client";
import { AutoRefresh } from "@/components/AutoRefresh";
import { RelativeTime } from "@/components/agent-board";
import { AgentPicture } from "@/components/robots";
import { RestoreTaskForm } from "@/components/task-admin-panel";
import { agentPictures, asked, needsOk, runOver } from "@/lib/board";
import { prisma } from "@/lib/prisma";
import { isRunning } from "@/lib/task-admin";

export const dynamic = "force-dynamic";

const PAGE = 100;
const OPEN = ["pending", "active", "blocked"];
// "approval" and "questions" are linked from messages, so their names stay.
const FILTERS: Record<string, { label: string; where: Prisma.MissionWhereInput }> = {
  all: { label: "All", where: { status: { notIn: ["deleted", "idea"] } } },
  open: { label: "Open", where: { status: { in: OPEN } } },
  approval: { label: "Needs your OK", where: { approval: "needed", status: { in: ["idea", "pending"] } } },
  questions: { label: "Questions", where: { askedAt: { not: null }, status: { in: OPEN } } },
  completed: { label: "Done", where: { status: "completed" } },
  stopped: { label: "Stopped or failed", where: { status: { in: ["stopped", "failed"] } } },
  deleted: { label: "Deleted", where: { status: "deleted" } },
};

function status(t: Mission): [string, string] {
  if (t.status === "deleted") return ["Deleted", "bg-field"];
  if (asked(t) || needsOk(t)) return [asked(t) ? "Waits for your answer" : "Needs your OK", "bg-you text-you-ink"];
  if (t.status === "blocked" || runOver(t)) return [t.status === "blocked" ? "Blocked" : "Run ended", "bg-you text-you-ink"];
  if (isRunning(t)) return ["Working", "bg-run text-run-ink"];
  if (t.status === "completed") return ["Done", "bg-done"];
  return [{ pending: "Up next", stopped: "Stopped", failed: t.approval === "rejected" ? "Rejected" : "Failed" }[t.status] ?? t.status, "bg-field"];
}

// Every task there is or was, newest first.
export default async function TasksPage({ searchParams }: { searchParams: Promise<{ filter?: string; q?: string; n?: string }> }) {
  const params = await searchParams;
  const filter = params.filter && params.filter in FILTERS ? params.filter : "all";
  const q = String(params.q ?? "").trim().slice(0, 200);
  const take = Math.min(Math.max(Number(params.n) || PAGE, PAGE), 5000);
  const nowMs = new Date().getTime();
  const where: Prisma.MissionWhereInput = {
    ...FILTERS[filter].where,
    ...(q ? { OR: [{ title: { contains: q, mode: "insensitive" } }, { description: { contains: q, mode: "insensitive" } }, { id: { startsWith: q.toLowerCase() } }, { agentId: q.toLowerCase() }] } : {}),
  };
  let tasks: Mission[] = [];
  let total = 0;
  let agents: AgentState[] = [];
  try {
    [tasks, total, agents] = await Promise.all([
      prisma.mission.findMany({ where, orderBy: filter === "deleted" ? { deletedAt: "desc" } : { createdAt: "desc" }, take }),
      prisma.mission.count({ where }),
      prisma.agentState.findMany(),
    ]);
  } catch (error) {
    console.error("[tasks] could not read the tasks:", error);
  }
  const pictures = agentPictures(agents);
  const names = new Map(agents.map((a) => [a.id, a.name]));
  const href = (more: Record<string, string>) => `/missions?${new URLSearchParams({ ...(filter !== "all" ? { filter } : {}), ...(q ? { q } : {}), ...more })}`;

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-5 md:px-6 md:py-8">
      <AutoRefresh interval={5000} />
      <header className="flex flex-wrap items-end justify-between gap-4">
        <h1 className="text-2xl font-bold tracking-tight">All tasks</h1>
        <form action="/missions" className="flex w-full gap-2 sm:w-auto">
          {filter !== "all" ? <input type="hidden" name="filter" value={filter} /> : null}
          <input type="search" name="q" defaultValue={q} aria-label="Search tasks" placeholder="Search" className="min-h-11 w-full rounded-lg border border-line-strong bg-bg px-3 text-base outline-none placeholder:text-ink-3 focus:border-accent focus:ring-1 focus:ring-accent sm:w-72" />
          <button type="submit" className="min-h-11 rounded-lg bg-field px-4 font-semibold hover:bg-field-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">Search</button>
        </form>
      </header>
      <nav aria-label="Which tasks" className="mt-4 flex flex-wrap gap-1">
        {Object.entries(FILTERS).map(([id, f]) => (
          <Link key={id} href={`/missions?${new URLSearchParams({ filter: id, ...(q ? { q } : {}) })}`} aria-current={id === filter ? "page" : undefined} className={`flex min-h-11 items-center rounded-lg px-3 focus-visible:outline-2 focus-visible:outline-accent ${id === filter ? "bg-accent font-semibold text-panel" : "text-ink-2 hover:bg-field hover:text-ink"}`}>{f.label}</Link>
        ))}
      </nav>
      {tasks.length ? (
        <ul className="mt-4 divide-y divide-line">
          {tasks.map((t) => {
            const [text, color] = status(t);
            const agent = t.agentId ? names.get(t.agentId) ?? t.agentId : null;
            return (
              <li key={t.id} className="flex flex-wrap items-center gap-x-3.5 gap-y-2 py-3">
                <AgentPicture picture={t.agentId ? pictures[t.agentId] : null} name={agent} className="w-11" />
                <div className="min-w-0 flex-1 basis-40">
                  <Link href={`/missions/${encodeURIComponent(t.id)}`} className="rounded-sm font-semibold break-words underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-accent">{t.title}</Link>
                  <p className="text-sm text-ink-2 break-words">
                    {agent ?? "No agent"}, {t.status === "deleted"
                      ? <>deleted by {names.get(t.deletedBy ?? "") ?? t.deletedBy} <RelativeTime date={t.deletedAt} nowMs={nowMs} fallback="" />{t.deleteReason ? `: ${t.deleteReason}` : ""}</>
                      : t.completedAt ? <>finished <RelativeTime date={t.completedAt} nowMs={nowMs} fallback="" /></> : <>created <RelativeTime date={t.createdAt} nowMs={nowMs} fallback="" /></>}
                  </p>
                </div>
                {t.status === "deleted" ? <RestoreTaskForm taskId={t.id} /> : <span className={`rounded-md px-2 py-0.5 text-sm font-medium ${color}`}>{text}</span>}
              </li>
            );
          })}
        </ul>
      ) : <p className="mt-8 text-ink-2">{q ? `No task matches "${q}" here.` : "No tasks here."}</p>}
      <div className="mt-4 flex flex-wrap gap-x-6">
        {total > tasks.length ? <Link href={href({ n: String(take + PAGE) })} scroll={false} className="inline-flex min-h-11 items-center rounded-sm font-semibold text-accent underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-accent">Show more ({total - tasks.length} left)</Link> : null}
        <Link href="/chat" className="inline-flex min-h-11 items-center rounded-sm text-ink-2 underline underline-offset-4 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent">Older agent chats</Link>
      </div>
    </div>
  );
}
