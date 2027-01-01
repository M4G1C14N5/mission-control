import Link from "next/link";
import { ShieldAlert } from "lucide-react";
import { prisma } from "@/lib/prisma";
import { AutoRefresh } from "@/components/AutoRefresh";
import { NewTaskModal } from "@/components/new-task-modal";
import { RelativeTime, RETIRED_AGENTS } from "@/components/agent-board";
import { RestoreTaskForm } from "@/components/task-admin-panel";
import { MissionCard } from "@/components/mission-cards";
import { addMissionAction } from "@/app/missions/actions";
import { loadAgentModels } from "@/lib/agent-model";
import { harnessChoices } from "@/lib/agent-harness";
import type { AgentState, Mission } from "@prisma/client";

export const dynamic = "force-dynamic";

async function getMissions() {
  const now = new Date();
  let missions: Mission[] = [];
  let rawAgents: AgentState[] = [];
  try {
    [missions, rawAgents] = await Promise.all([
      prisma.mission.findMany({ orderBy: [{ createdAt: "desc" }] }),
      prisma.agentState.findMany({ orderBy: [{ name: "asc" }] }),
    ]);
  } catch {
    missions = [];
    rawAgents = [];
  }

  const agents = rawAgents.filter(
    (a) => !RETIRED_AGENTS.has(a.id.toLowerCase())
  );

  return { nowMs: now.getTime(), missions, agents };
}

const STATUS_COLUMNS = [
  { label: "Pending", value: "pending" },
  { label: "Active", value: "active" },
  { label: "Blocked", value: "blocked" },
  { label: "Stopped", value: "stopped" },
  { label: "Completed", value: "completed" },
  { label: "Failed", value: "failed" },
] as const;

export default async function MissionsPage({
  searchParams,
}: {
  searchParams?: Promise<{ filter?: string }>;
}) {
  const resolvedParams = searchParams ? await searchParams : {};
  const activeFilter =
    resolvedParams?.filter === "approval" || resolvedParams?.filter === "deleted" || resolvedParams?.filter === "questions"
      ? resolvedParams.filter
      : "all";

  const { nowMs, missions: everything, agents } = await getMissions();
  const missions = everything.filter((m) => m.status !== "deleted");
  const deleted = everything
    .filter((m) => m.status === "deleted")
    .sort((a, b) => Number(b.deletedAt) - Number(a.deletedAt));

  const waitingForApproval = missions.filter(
    (mission) => mission.approval === "needed" && ["idea", "pending"].includes(mission.status)
  );
  const questions = missions
    .filter((m) => m.askedAt && ["pending", "active", "blocked"].includes(m.status))
    .sort((a, b) => Number(a.askedAt) - Number(b.askedAt));
  const completedCount = missions.filter(
    (mission) => mission.status === "completed"
  ).length;
  const activeCount = missions.filter(
    (mission) => mission.status === "active"
  ).length;
  const pendingCount = missions.filter(
    (mission) => mission.status === "pending"
  ).length;
  const agentOptions = agents.map((a) => ({
    id: a.id,
    name: a.name,
    defaultModel: a.defaultModel,
    harness: a.harness,
    harnesses: harnessChoices(a),
  }));

  const filteredMissions =
    activeFilter === "approval"
      ? waitingForApproval
      : missions.filter((mission) => mission.status !== "idea");

  return (
    <div className="mx-auto max-w-6xl p-4 md:p-8 space-y-6">
      <AutoRefresh interval={5000} />

      <header className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-ink">
            Missions
          </h1>
          <p className="text-sm text-ink-2 max-w-2xl">
            Tasks created for dispatchable agents by untrusted sources or the
            API, and ideas submitted from the Ideas page, wait for the
            owner&apos;s approval before the dispatcher starts the assigned
            agent.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex flex-wrap gap-2 text-xs">
            <StatPill
              label="Needs approval"
              value={waitingForApproval.length}
              tone={waitingForApproval.length > 0 ? "warn" : "neutral"}
            />
            <StatPill label="Pending" value={pendingCount} />
            <StatPill label="Active" value={activeCount} />
            <StatPill label="Done" value={completedCount} />
          </div>
          <NewTaskModal
            agents={agentOptions}
            modelsByAgent={await loadAgentModels(prisma)}
            action={addMissionAction}
            triggerLabel="Add task"
          />
        </div>
      </header>

      {/* Filter bar */}
      <nav
        aria-label="Mission filter"
        className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3"
      >
        <div className="inline-flex max-w-full flex-wrap items-center gap-1.5 rounded-lg border border-line bg-panel p-1">
          <Link
            href="/missions"
            aria-current={activeFilter === "all" ? "page" : undefined}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
              activeFilter === "all"
                ? "bg-ink text-panel"
                : "text-ink-2 hover:bg-panel-muted hover:text-ink"
            }`}
          >
            <span>All tasks</span>
            <span
              className={`rounded-full px-1.5 py-0.5 text-[11px] tabular-nums ${
                activeFilter === "all"
                  ? "bg-panel/20 text-panel"
                  : "bg-panel-muted text-ink-2"
              }`}
            >
              {missions.filter((m) => m.status !== "idea").length}
            </span>
          </Link>
          <Link
            href="/missions?filter=approval"
            aria-current={activeFilter === "approval" ? "page" : undefined}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
              activeFilter === "approval"
                ? "bg-ink text-panel"
                : waitingForApproval.length > 0
                ? "bg-status-warn-bg text-status-warn-fg hover:opacity-90"
                : "text-ink-2 hover:bg-panel-muted hover:text-ink"
            }`}
          >
            <ShieldAlert className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
            <span>Waiting for approval</span>
            <span
              className={`rounded-full px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ${
                activeFilter === "approval"
                  ? "bg-panel/20 text-panel"
                  : waitingForApproval.length > 0
                  ? "bg-status-warn-border/40 text-status-warn-fg"
                  : "bg-panel-muted text-ink-2"
              }`}
            >
              {waitingForApproval.length}
            </span>
          </Link>
          {questions.length > 0 || activeFilter === "questions" ? (
            <Link
              href="/missions?filter=questions"
              aria-current={activeFilter === "questions" ? "page" : undefined}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                activeFilter === "questions" ? "bg-ink text-panel" : "bg-status-warn-bg text-status-warn-fg hover:opacity-90"
              }`}
            >
              <span>Questions for you</span>
              <span className={`rounded-full px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ${activeFilter === "questions" ? "bg-panel/20 text-panel" : "bg-status-warn-border/40 text-status-warn-fg"}`}>
                {questions.length}
              </span>
            </Link>
          ) : null}
          {deleted.length > 0 || activeFilter === "deleted" ? (
            <Link
              href="/missions?filter=deleted"
              aria-current={activeFilter === "deleted" ? "page" : undefined}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                activeFilter === "deleted" ? "bg-ink text-panel" : "text-ink-2 hover:bg-panel-muted hover:text-ink"
              }`}
            >
              <span>Deleted</span>
              <span className={`rounded-full px-1.5 py-0.5 text-[11px] tabular-nums ${activeFilter === "deleted" ? "bg-panel/20 text-panel" : "bg-panel-muted text-ink-2"}`}>
                {deleted.length}
              </span>
            </Link>
          ) : null}
        </div>

        <span className="text-xs text-ink-3">
          Hover any timestamp for Eastern (ET).{" "}
          <Link href="/chat" className="text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
            Older agent chats
          </Link>
        </span>
      </nav>

      {/* Dedicated Waiting for Approval section (shown when filter=approval or when tasks need approval) */}
      {activeFilter === "approval" || (activeFilter === "all" && waitingForApproval.length > 0) ? (
        <section
          aria-label="Tasks waiting for approval"
          className={`rounded-lg border p-4 space-y-3 ${
            waitingForApproval.length > 0
              ? "border-status-warn-border bg-status-warn-bg/25"
              : "border-line bg-panel"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldAlert
                className={`h-4 w-4 flex-none ${
                  waitingForApproval.length > 0
                    ? "text-status-warn-fg"
                    : "text-ink-3"
                }`}
                aria-hidden="true"
              />
              <h2 className="text-sm font-semibold text-ink">
                Waiting for approval
              </h2>
              <span
                className={`rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums ${
                  waitingForApproval.length > 0
                    ? "border border-status-warn-border bg-status-warn-bg text-status-warn-fg"
                    : "bg-panel-muted text-ink-2"
                }`}
              >
                {waitingForApproval.length}
              </span>
            </div>
            <span className="text-xs text-ink-2">
              Approve or reject to release or cancel dispatched work
            </span>
          </div>

          {waitingForApproval.length === 0 ? (
            <div className="rounded-md border border-dashed border-line bg-panel-muted/30 py-6 text-center text-xs text-ink-3">
              No tasks waiting for approval right now.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {waitingForApproval.map((mission) => (
                <MissionCard
                  key={`approval-${mission.id}`}
                  mission={mission}
                  nowMs={nowMs}
                />
              ))}
            </div>
          )}
        </section>
      ) : null}

      {activeFilter === "questions" ? (
        questions.length ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
            {questions.map((m) => <MissionCard key={m.id} mission={m} nowMs={nowMs} />)}
          </div>
        ) : (
          <p className="py-10 text-center text-sm text-ink-2">No agent is waiting for an answer.</p>
        )
      ) : null}

      {activeFilter === "deleted" ? (
        deleted.length ? (
          <ul className="divide-y divide-line rounded-lg border border-line bg-panel">
            {deleted.map((m) => (
              <li key={m.id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 space-y-0.5">
                  <Link href={`/missions/${encodeURIComponent(m.id)}`} className="text-sm font-medium text-ink break-words hover:text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
                    {m.title}
                  </Link>
                  <p className="text-xs text-ink-2 break-words">
                    Deleted by {m.deletedBy} <RelativeTime date={m.deletedAt} nowMs={nowMs} fallback="" />
                    {m.deleteReason ? `: ${m.deleteReason}` : ""}
                  </p>
                </div>
                <RestoreTaskForm taskId={m.id} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="py-10 text-center text-sm text-ink-2">No deleted tasks.</p>
        )
      ) : null}

      {/* Kanban columns */}
      {activeFilter === "all" ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {STATUS_COLUMNS.map((column) => {
            const columnMissions = filteredMissions.filter(
              (mission) => mission.status === column.value
            );
            return (
              <div
                key={column.value}
                className="rounded-lg border border-line bg-panel p-4"
              >
                <div className="mb-3 flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-ink">
                    {column.label}
                  </h2>
                  <span className="rounded-full bg-panel-muted px-2 py-0.5 text-xs font-medium text-ink-2 tabular-nums">
                    {columnMissions.length}
                  </span>
                </div>

                <div className="space-y-2.5">
                  {columnMissions.map((mission) => (
                    <MissionCard
                      key={mission.id}
                      mission={mission}
                      nowMs={nowMs}
                    />
                  ))}

                  {columnMissions.length === 0 ? (
                    <div className="rounded-md border border-dashed border-line bg-panel-muted/30 py-6 text-center text-xs text-ink-3">
                      No {column.label.toLowerCase()} missions
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function StatPill({
  label,
  value,
  tone = "neutral",
}: {
  label: string;
  value: number;
  tone?: "neutral" | "warn";
}) {
  if (tone === "warn") {
    return (
      <div className="inline-flex items-center gap-1 rounded-full border border-status-warn-border bg-status-warn-bg px-3 py-1 text-xs text-status-warn-fg">
        <ShieldAlert className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
        <span>{label}:</span>{" "}
        <span className="font-semibold tabular-nums">{value}</span>
      </div>
    );
  }
  return (
    <div className="rounded-full border border-line bg-panel px-3 py-1 text-xs">
      <span className="text-ink-2">{label}:</span>{" "}
      <span className="font-semibold text-ink tabular-nums">{value}</span>
    </div>
  );
}
