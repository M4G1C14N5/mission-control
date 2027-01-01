import { prisma } from "@/lib/prisma";
import {
  Bot,
  Bell,
  ListTodo,
  Lightbulb,
  Activity,
  ArrowRight,
  ShieldAlert,
} from "lucide-react";
import Link from "next/link";
import { AutoRefresh } from "@/components/AutoRefresh";
import { NewTaskModal } from "@/components/new-task-modal";
import {
  HealthStrip,
  AgentBoardSection,
  ACTIVE_STATUSES,
  RETIRED_AGENTS,
} from "@/components/agent-board";
import { MissionCard } from "@/components/mission-cards";
import { addMissionAction } from "@/app/missions/actions";
import { loadAgentModels } from "@/lib/agent-model";
import { harnessChoices } from "@/lib/agent-harness";
import { AgentSetupNotice, harnessProblems } from "@/components/agent-setup-notice";
import type {
  AgentState,
  AgentEvent,
  Claim,
  Collector,
  Mission,
} from "@prisma/client";

export const dynamic = "force-dynamic";

async function getDashboardData() {
  const now = new Date();
  const startOfDay = new Date(now);
  startOfDay.setHours(0, 0, 0, 0);

  let rawAgents: AgentState[] = [];
  let allMissions: Mission[] = [];
  let pendingIdeas = 0;
  let collectors: Collector[] = [];
  let activeClaims: Claim[] = [];
  let recentEvents: AgentEvent[] = [];
  let openAlertsCount = 0;

  try {
    [rawAgents, allMissions, pendingIdeas] = await Promise.all([
      prisma.agentState.findMany({ orderBy: { name: "asc" } }),
      prisma.mission.findMany({ where: { status: { not: "deleted" } }, orderBy: { createdAt: "desc" } }),
      prisma.mission.count({ where: { status: "idea" } }),
    ]);
  } catch {
    rawAgents = [];
    allMissions = [];
    pendingIdeas = 0;
  }

  try {
    const alertsStore = await prisma.dataStore.findUnique({
      where: { key: "alerts" },
    });
    if (alertsStore && alertsStore.data) {
      const parsed =
        typeof alertsStore.data === "string"
          ? JSON.parse(alertsStore.data)
          : alertsStore.data;
      const inc = parsed?.incidents || {};
      openAlertsCount = Object.values(inc).filter(
        (i) => i && typeof i === "object" && "alertedAt" in i && Boolean((i as { alertedAt?: unknown }).alertedAt)
      ).length;
    }
  } catch {
    openAlertsCount = 0;
  }

  const agents = rawAgents.filter(
    (a) => !RETIRED_AGENTS.has(a.id.toLowerCase())
  );

  let healthRows: { key: string; data: unknown }[] = [];
  try {
    healthRows = await prisma.dataStore.findMany({ where: { key: { startsWith: "agent-health:" } } });
  } catch {
    healthRows = [];
  }
  const problems = harnessProblems(rawAgents, healthRows, now.getTime());
  const hasAiAgents = rawAgents.some((a) => a.harness);
  const modelsByAgent = await loadAgentModels(prisma);

  try {
    collectors = await prisma.collector.findMany();
  } catch {
    collectors = [];
  }

  try {
    activeClaims = await prisma.claim.findMany({
      where: {
        releasedAt: null,
        expiresAt: { gt: now },
      },
      orderBy: { createdAt: "desc" },
    });
  } catch {
    activeClaims = [];
  }

  try {
    const perAgentEvents = await Promise.all(
      agents.map((a) =>
        prisma.agentEvent.findMany({
          where: { agentId: a.id },
          orderBy: { ts: "desc" },
          take: 20,
        })
      )
    );
    recentEvents = perAgentEvents.flat();
  } catch {
    recentEvents = [];
  }

  const eventsByAgent = new Map<string, AgentEvent[]>();
  for (const ev of recentEvents) {
    const list = eventsByAgent.get(ev.agentId) || [];
    if (list.length < 20) {
      list.push(ev);
      eventsByAgent.set(ev.agentId, list);
    }
  }

  const claimsByAgent = new Map<string, Claim[]>();
  for (const cl of activeClaims) {
    const list = claimsByAgent.get(cl.ownerAgent) || [];
    list.push(cl);
    claimsByAgent.set(cl.ownerAgent, list);
  }

  const onlineCount = agents.filter(
    (a) =>
      a.status === "idle" ||
      ACTIVE_STATUSES.has((a.status || "").toLowerCase())
  ).length;

  const missionsDoneToday = allMissions.filter(
    (m) =>
      m.status === "completed" && m.completedAt && m.completedAt >= startOfDay
  ).length;
  const completedTasks = allMissions.filter(
    (m) => m.status === "completed"
  ).length;
  const totalTasks = allMissions.filter((m) => m.status !== "idea").length;
  const needsApprovalCount = allMissions.filter(
    (m) => m.approval === "needed" && ["idea", "pending"].includes(m.status)
  ).length;

  const questionCount = allMissions.filter(
    (m) => m.askedAt && ["pending", "active", "blocked"].includes(m.status)
  ).length;

  const boardMissions = allMissions.filter(
    (m) =>
      m.status !== "completed" ||
      (m.completedAt && m.completedAt >= startOfDay)
  );

  return {
    nowMs: now.getTime(),
    agents,
    collectors,
    eventsByAgent,
    claimsByAgent,
    online: onlineCount,
    total: agents.length,
    completedTasks,
    totalTasks,
    missionsDoneToday,
    needsApprovalCount,
    questionCount,
    openAlertsCount,
    pendingIdeas,
    missions: boardMissions,
    problems,
    hasAiAgents,
    modelsByAgent,
  };
}

export default async function HomePage() {
  const s = await getDashboardData();
  const agentOptions = s.agents.map((a) => ({
    id: a.id,
    name: a.name,
    defaultModel: a.defaultModel,
    harness: a.harness,
    harnesses: harnessChoices(a),
  }));

  return (
    <div className="mx-auto max-w-6xl p-4 md:p-8">
      <AutoRefresh interval={5000} />

      <header className="mb-6 flex flex-col sm:flex-row sm:items-end justify-between gap-2">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-ink">
            Mission Control
          </h1>
          <p className="text-sm text-ink-2">
            Observed agent status, collector health, active resource claims, and
            recent activity.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Link
            href="/alerts"
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
              s.openAlertsCount > 0
                ? "border-status-danger-border bg-status-danger-bg text-status-danger-fg hover:opacity-90"
                : "border-line bg-panel text-ink-2 hover:bg-panel-muted"
            }`}
          >
            <Bell className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
            <span>Open alerts:</span>
            <span className="font-semibold tabular-nums">
              {s.openAlertsCount}
            </span>
          </Link>
          <Link
            href="/missions?filter=approval"
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
              s.needsApprovalCount > 0
                ? "border-status-warn-border bg-status-warn-bg text-status-warn-fg hover:opacity-90"
                : "border-line bg-panel text-ink-2 hover:bg-panel-muted"
            }`}
          >
            <ShieldAlert className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
            <span>Needs approval:</span>
            <span className="font-semibold tabular-nums">
              {s.needsApprovalCount}
            </span>
          </Link>
          {s.questionCount > 0 ? (
            <Link
              href="/missions?filter=questions"
              className="inline-flex items-center gap-1.5 rounded-full border border-status-warn-border bg-status-warn-bg px-3 py-1 text-xs font-medium text-status-warn-fg hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <span>Questions for you:</span>
              <span className="font-semibold tabular-nums">{s.questionCount}</span>
            </Link>
          ) : null}
          <Link
            href="/agents"
            className="inline-flex items-center gap-1 text-sm font-medium text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded-sm"
          >
            <span>Full agent board</span>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        </div>
      </header>

      <HealthStrip collectors={s.collectors} nowMs={s.nowMs} />

      <section
        aria-label="Key metrics"
        className="mb-8 grid grid-cols-2 lg:grid-cols-4 gap-3 md:gap-4"
      >
        <Kpi
          icon={<Bot className="h-4 w-4 text-accent" aria-hidden="true" />}
          label="Agents ready / active"
          value={`${s.online} / ${s.total}`}
        />
        <Kpi
          icon={<Activity className="h-4 w-4 text-accent" aria-hidden="true" />}
          label="Tasks completed"
          value={`${s.completedTasks} / ${s.totalTasks}`}
          subLabel={
            s.needsApprovalCount > 0
              ? `${s.needsApprovalCount} waiting for approval`
              : "0 waiting for approval"
          }
          subTone={s.needsApprovalCount > 0 ? "warn" : "neutral"}
          subHref="/missions?filter=approval"
        />
        <Kpi
          icon={<ListTodo className="h-4 w-4 text-accent" aria-hidden="true" />}
          label="Missions done today"
          value={String(s.missionsDoneToday)}
        />
        <Kpi
          icon={
            <Lightbulb className="h-4 w-4 text-accent" aria-hidden="true" />
          }
          label="Ideas to review"
          value={String(s.pendingIdeas)}
        />
      </section>

      <AgentSetupNotice hasAiAgents={s.hasAiAgents} registered={s.agents.map((a) => a.id)} problems={s.problems} />

      <section aria-label="Agent board" className="mb-10">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-semibold text-ink">Agent Board</h2>
          <Link
            href="/agents"
            className="inline-flex items-center gap-1 text-sm font-medium text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded-sm"
          >
            <span>View all agents</span>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        </div>

        <AgentBoardSection
          agents={s.agents}
          eventsByAgent={s.eventsByAgent}
          claimsByAgent={s.claimsByAgent}
          collectors={s.collectors}
          nowMs={s.nowMs}
        />
      </section>

      <section aria-label="Tasks board">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-base font-semibold text-ink">Tasks (Kanban)</h2>
            <Link
              href="/missions?filter=approval"
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                s.needsApprovalCount > 0
                  ? "border-status-warn-border bg-status-warn-bg text-status-warn-fg hover:opacity-90"
                  : "border-line bg-panel text-ink-3 hover:bg-panel-muted hover:text-ink-2"
              }`}
            >
              <ShieldAlert
                className="h-3 w-3 flex-none"
                aria-hidden="true"
              />
              <span>{s.needsApprovalCount} waiting for approval</span>
            </Link>
          </div>
          <div className="flex items-center gap-2.5">
            <Link
              href="/missions"
              className="text-xs font-medium text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded-sm"
            >
              All missions
            </Link>
            <NewTaskModal
              agents={agentOptions}
              modelsByAgent={s.modelsByAgent}
              action={addMissionAction}
              triggerLabel="Add task"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {[
            { name: "To Do", status: "pending" },
            { name: "In Progress", status: "active" },
            { name: "Done", status: "completed" },
          ].map((col) => {
            const colMissions = s.missions.filter(
              (m) => m.status === col.status
            );
            return (
              <div
                key={col.name}
                className="rounded-lg border border-line bg-panel p-4"
              >
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-ink">{col.name}</h3>
                  <span className="rounded-full bg-panel-muted px-2 py-0.5 text-xs font-medium text-ink-2 tabular-nums">
                    {colMissions.length}
                  </span>
                </div>
                <div className="space-y-2.5">
                  {colMissions.map((m) => (
                    <MissionCard
                      key={m.id}
                      mission={m}
                      nowMs={s.nowMs}
                      compact
                      showClaimButton={false}
                    />
                  ))}
                  {colMissions.length === 0 ? (
                    <div className="rounded-md border border-dashed border-line bg-panel-muted/30 py-6 text-center text-xs text-ink-3">
                      No tasks in {col.name.toLowerCase()}
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}

function Kpi({
  icon,
  label,
  value,
  subLabel,
  subTone = "neutral",
  subHref,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  subLabel?: string;
  subTone?: "neutral" | "warn";
  subHref?: string;
}) {
  return (
    <div className="rounded-lg border border-line bg-panel p-4 flex flex-col justify-between gap-1.5">
      <div className="flex items-center gap-1.5 text-xs font-medium text-ink-3">
        {icon}
        <span className="leading-snug">{label}</span>
      </div>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="text-xl font-semibold tracking-tight text-ink tabular-nums">
          {value}
        </div>
        {subLabel && subHref ? (
          <Link
            href={subHref}
            className={`text-xs font-medium hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded-sm ${
              subTone === "warn" ? "text-status-warn-fg" : "text-ink-3"
            }`}
          >
            {subLabel}
          </Link>
        ) : subLabel ? (
          <span
            className={`text-xs font-medium ${
              subTone === "warn" ? "text-status-warn-fg" : "text-ink-3"
            }`}
          >
            {subLabel}
          </span>
        ) : null}
      </div>
    </div>
  );
}
