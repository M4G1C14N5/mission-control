import Link from "next/link";
import {
  ArrowLeft,
  AlertTriangle,
  Clock,
  Cpu,
  Lock,
  Terminal,
  Activity,
  XCircle,
} from "lucide-react";
import { prisma } from "@/lib/prisma";
import { AutoRefresh } from "@/components/AutoRefresh";
import {
  AgentStatusBadge,
  EventFeedList,
  HealthStrip,
  RelativeTime,
  StaleBadge,
  formatEasternTime,
  getStaleInfo,
  RETIRED_AGENTS,
} from "@/components/agent-board";
import { DefaultModelForm } from "@/components/default-model-form";
import { loadAgentModels, modelSettable } from "@/lib/agent-model";
import { AgentRoleForm, AgentRunModeForm, AgyModeForm } from "@/components/agent-record-form";
import { AgentHarnesses } from "@/components/agent-harnesses";
import { allOf, asks, label, listKey } from "@/lib/agent-harness";
import { HARNESSES, agyMode, isHeadless } from "@/lib/agent-record";
import type { AgentState, AgentEvent, Claim, Collector } from "@prisma/client";

export const dynamic = "force-dynamic";

async function getAgentDetailData(id: string) {
  const now = new Date();
  let agent: AgentState | null = null;
  let collectors: Collector[] = [];
  let activeClaims: Claim[] = [];
  let events: AgentEvent[] = [];

  try {
    agent = await prisma.agentState.findUnique({ where: { id } });
  } catch {
    agent = null;
  }

  try {
    collectors = await prisma.collector.findMany();
  } catch {
    collectors = [];
  }

  try {
    activeClaims = await prisma.claim.findMany({
      where: {
        ownerAgent: id,
        releasedAt: null,
        expiresAt: { gt: now },
      },
      orderBy: { createdAt: "desc" },
    });
  } catch {
    activeClaims = [];
  }

  try {
    events = await prisma.agentEvent.findMany({
      where: { agentId: id },
      orderBy: { ts: "desc" },
      take: 20,
    });
  } catch {
    events = [];
  }

  return {
    nowMs: now.getTime(),
    agent,
    collectors,
    activeClaims,
    events,
  };
}

export default async function AgentDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const decodedId = decodeURIComponent(id);
  const data = await getAgentDetailData(decodedId);
  const modelsByKey = await loadAgentModels(prisma);
  const models = modelsByKey[decodedId] || [];

  const collectorMap = new Map(data.collectors.map((c) => [c.id, c]));

  if (!data.agent) {
    return (
      <div className="mx-auto max-w-5xl p-4 md:p-8 space-y-6">
        <AutoRefresh interval={5000} />
        <Link
          href="/agents"
          className="inline-flex items-center gap-1.5 text-sm text-ink-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded-sm"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Back to agents</span>
        </Link>
        <HealthStrip collectors={data.collectors} nowMs={data.nowMs} />
        <div className="rounded-lg border border-dashed border-line bg-panel p-8 text-center text-sm text-ink-3">
          Agent <code className="font-mono text-ink">{decodedId}</code> not
          found in AgentState.
        </div>
      </div>
    );
  }

  const { agent } = data;
  const isRetired = RETIRED_AGENTS.has(agent.id.toLowerCase());
  const stale = getStaleInfo(agent, collectorMap, data.nowMs);
  const showStale = stale.isStale && !isRetired;
  const activityDate = agent.lastEventAt || agent.lastActive;
  const isFallbackReported = !agent.lastEventAt && Boolean(agent.lastActive);

  return (
    <div className="mx-auto max-w-5xl p-4 md:p-8 space-y-6">
      <AutoRefresh interval={5000} />

      <div className="space-y-4">
        <Link
          href="/agents"
          className="inline-flex items-center gap-1.5 text-sm text-ink-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded-sm"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Back to agents</span>
        </Link>

        <HealthStrip collectors={data.collectors} nowMs={data.nowMs} />
      </div>

      {/* Summary card */}
      <section
        aria-label="Agent summary"
        className={`rounded-lg border bg-panel p-5 md:p-6 space-y-5 ${
          showStale
            ? "border-status-warn-border ring-1 ring-status-warn-border/50"
            : "border-line"
        }`}
      >
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <div
              className="grid h-12 w-12 flex-none place-items-center rounded-lg border border-line bg-panel-muted text-xl"
              aria-hidden="true"
            >
              {agent.emoji || "🤖"}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-xl font-semibold tracking-tight text-ink">
                  {agent.name}
                </h1>
                <span className="font-mono text-xs text-ink-3">
                  ({agent.id})
                </span>
                {isRetired ? (
                  <span className="rounded-sm border border-status-neutral-border bg-status-neutral-bg px-2 py-0.5 text-xs font-medium text-status-neutral-fg">
                    Retired
                  </span>
                ) : null}
              </div>
              <div className="text-sm text-ink-2 break-words">
                {agent.role || "No role set"}
                {agent.runtime ? ` · runtime: ${agent.runtime}` : ""}
                {agent.source ? ` · source: ${agent.source}` : ""}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <AgentStatusBadge status={agent.status} source={agent.source} />
            {stale.isStale ? (
              <StaleBadge
                reason={stale.reason}
                observedEastern={stale.observedEastern}
              />
            ) : null}
          </div>
        </div>

        {stale.isStale ? (
          <div className="flex items-start gap-2 rounded-md border border-status-warn-border bg-status-warn-bg px-3.5 py-2.5 text-xs text-status-warn-fg">
            <AlertTriangle
              className="h-4 w-4 flex-none mt-0.5"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <span className="font-semibold">Nothing watches this agent: </span>
              <span>{stale.reason}</span>
              {stale.observedEastern ? (
                <span className="block sm:inline sm:ml-1.5 text-ink-2">
                  (last observed {stale.observedEastern})
                </span>
              ) : null}
            </div>
          </div>
        ) : null}

        {agent.statusReason ? (
          <div className="rounded-md border border-line bg-panel-muted/60 px-3.5 py-2.5 text-sm text-ink-2">
            <span className="text-ink-3 font-medium">Status reason: </span>
            <span>{agent.statusReason}</span>
          </div>
        ) : null}

        {agent.lastError ? (
          <div className="flex items-start gap-2 rounded-md border border-status-danger-border bg-status-danger-bg px-3.5 py-2.5 text-sm text-status-danger-fg">
            <XCircle
              className="h-4 w-4 flex-none mt-0.5"
              aria-hidden="true"
            />
            <div className="min-w-0 break-words">
              <span className="font-semibold">Last error: </span>
              <span>{agent.lastError}</span>
            </div>
          </div>
        ) : null}

        <dl className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
          <div className="rounded-md border border-line bg-panel-muted/40 p-3 flex items-center gap-2.5 min-w-0">
            <Clock className="h-4 w-4 text-ink-3 flex-none" aria-hidden="true" />
            <div className="min-w-0">
              <dt className="text-xs font-medium text-ink-3">Last activity</dt>
              <dd className="font-medium text-ink truncate">
                <RelativeTime
                  date={activityDate}
                  nowMs={data.nowMs}
                  suffix={isFallbackReported ? "(reported)" : undefined}
                  fallback="No activity yet"
                />
              </dd>
            </div>
          </div>

          <div className="rounded-md border border-line bg-panel-muted/40 p-3 flex items-center gap-2.5 min-w-0">
            <Cpu className="h-4 w-4 text-ink-3 flex-none" aria-hidden="true" />
            <div className="min-w-0">
              <dt className="text-xs font-medium text-ink-3">Model</dt>
              <dd
                className="font-mono text-xs text-ink truncate"
                title={agent.model || "n/a"}
              >
                {agent.model || "n/a"}
              </dd>
            </div>
          </div>

          <div className="rounded-md border border-line bg-panel-muted/40 p-3 flex items-center gap-2.5 min-w-0">
            <Terminal
              className="h-4 w-4 text-ink-3 flex-none"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <dt className="text-xs font-medium text-ink-3">Session / Run</dt>
              <dd
                className="font-mono text-xs text-ink truncate"
                title={agent.sessionKey || agent.runId || "none"}
              >
                {agent.sessionKey || agent.runId || "none"}
              </dd>
            </div>
          </div>
        </dl>

        <div className="space-y-2 pt-1 text-sm">
          <div className="break-words">
            <span className="text-ink-3">Current task (observed): </span>
            {agent.currentTask ? (
              <span className="font-medium text-ink">{agent.currentTask}</span>
            ) : (
              <span className="text-ink-3">No active task observed</span>
            )}
          </div>
          {agent.reportedTask ? (
            <div className="break-words">
              <span className="mr-2 rounded-sm border border-line bg-panel-muted px-1.5 py-0.5 text-xs font-medium text-ink-3">
                Reported
              </span>
              <span className="text-ink-2">{agent.reportedTask}</span>
            </div>
          ) : null}
        </div>

        <div className="border-t border-line pt-4 space-y-3">
          <AgentRoleForm agentId={agent.id} role={agent.role} />
          {agent.harness && ["claude-code", "minimax-code", "custom"].includes(agent.harness) ? (
            <AgentRunModeForm
              agentId={agent.id}
              headless={isHeadless(agent)}
              unixUser={agent.unixUser}
            />
          ) : null}
          {agent.harness === "antigravity" ? (
            <AgyModeForm agentId={agent.id} mode={agyMode(agent)} />
          ) : null}
          <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-xs sm:grid-cols-2">
            <div className="flex gap-1.5 min-w-0">
              <dt className="text-ink-3">Default harness:</dt>
              <dd className="text-ink truncate">
                {agent.harness ? HARNESSES[agent.harness]?.label || agent.harness : "none (board only, never dispatched)"}
              </dd>
            </div>
            {agent.harness ? (
              <>
                <div className="flex gap-1.5 min-w-0">
                  <dt className="text-ink-3">Runs as:</dt>
                  <dd className="font-mono text-ink truncate" title={agent.workdir || ""}>
                    {agent.unixUser || "the watcher's user"} in {agent.workdir || "~"}
                  </dd>
                </div>
                <div className="flex gap-1.5 min-w-0">
                  <dt className="text-ink-3">Run mode:</dt>
                  <dd className="text-ink truncate">
                    {["claude-code", "minimax-code", "custom"].includes(agent.harness)
                      ? isHeadless(agent)
                        ? "Headless (systemd unit)"
                        : "Interactive tmux (default)"
                      : agent.harness === "antigravity"
                        ? `Interactive tmux as watcher's user (--mode ${agyMode(agent)})`
                        : "Gateway session"}
                  </dd>
                </div>
                {agent.host ? (
                  <div className="flex gap-1.5 min-w-0">
                    <dt className="text-ink-3">Agent box:</dt>
                    <dd className="font-mono text-ink truncate">{agent.host}</dd>
                  </div>
                ) : null}
                {agent.extraArgs ? (
                  <div className="flex gap-1.5 min-w-0">
                    <dt className="text-ink-3">Extra args:</dt>
                    <dd className="font-mono text-ink truncate">{agent.extraArgs}</dd>
                  </div>
                ) : null}
              </>
            ) : null}
          </dl>
          <p className="text-xs text-ink-3">
            Change the rest with <code className="font-mono">mc agent set {agent.id} ...</code> on the agent box
            ({agent.harness ? "harness, user, folder, args, instructions" : "add a harness to make it dispatchable"}).
          </p>
        </div>

        {modelSettable(agent.id, agent.harness) && models.length ? (
          <DefaultModelForm
            agentId={agent.id}
            defaultModel={agent.defaultModel}
            models={models}
          />
        ) : null}

        {agent.harness && agent.harness !== "openclaw" ? (
          <AgentHarnesses
            agentId={agent.id}
            toolLock={Boolean(agent.toolLock)}
            defaultLabel={label(agent.harness)}
            added={allOf(agent).slice(1).map((a) => ({
              harness: a.harness as string,
              label: label(a.harness as string),
              asks: asks(agent, a.harness),
              defaultModel: a.defaultModel,
              unixUser: a.unixUser,
              workdir: a.workdir,
              extraArgs: a.extraArgs,
              models: modelsByKey[listKey(agent, a.harness)] ?? [],
            }))}
            available={["claude-code", "antigravity", "minimax-code"]
              .filter((h) => !allOf(agent).some((a) => a.harness === h))
              .map((h) => ({ harness: h, label: label(h) }))}
          />
        ) : null}

        {/* Active Claims */}
        <div className="border-t border-line pt-4 space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-ink-2">
            <Lock className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            <span>Active claims ({data.activeClaims.length})</span>
          </div>
          {data.activeClaims.length === 0 ? (
            <div className="text-xs text-ink-3">
              No active resource claims for this agent.
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {data.activeClaims.map((claim) => {
                const expiresInSec = Math.max(
                  0,
                  Math.floor(
                    (new Date(claim.expiresAt).getTime() - data.nowMs) / 1000
                  )
                );
                const expiresMin = Math.ceil(expiresInSec / 60);
                const expiresEastern = formatEasternTime(claim.expiresAt);
                const claimTooltip = expiresEastern
                  ? `Expires ${expiresEastern}`
                  : undefined;

                return (
                  <div
                    key={claim.id}
                    className="inline-flex items-center gap-2 rounded-md border border-status-active-border bg-status-active-bg px-2.5 py-1 text-xs text-status-active-fg"
                    title={claimTooltip}
                  >
                    <span className="font-mono font-medium">
                      {claim.resource}
                    </span>
                    {claim.reason ? <span>· {claim.reason}</span> : null}
                    <span className="text-ink-3">
                      (expires in {expiresMin} min)
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Recent Events (last 20) */}
      <section
        aria-label="Recent events"
        className="rounded-lg border border-line bg-panel p-5 md:p-6 space-y-4"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
          <div className="flex items-center gap-2">
            <Activity
              className="h-4 w-4 text-accent flex-none"
              aria-hidden="true"
            />
            <h2 className="text-base font-semibold text-ink">
              Recent events ({data.events.length})
            </h2>
          </div>
          <span className="text-xs text-ink-3">
            Showing up to 20 most recent events · hover time for Eastern (ET)
          </span>
        </div>

        <EventFeedList events={data.events} nowMs={data.nowMs} />
      </section>
    </div>
  );
}
