import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { AutoRefresh } from "@/components/AutoRefresh";
import { EventFeedList, RelativeTime, formatEasternTime, getStaleInfo, RETIRED_AGENTS } from "@/components/agent-board";
import { TONES } from "@/components/board-tones";
import { PictureForm } from "@/components/picture-form";
import { AgentPicture } from "@/components/robots";
import { PICTURES, asked, needsOk } from "@/lib/board";
import { loadAgents } from "@/lib/board-data";
import { isRunning } from "@/lib/task-admin";
import { DefaultModelForm } from "@/components/default-model-form";
import { loadAgentModels, modelSettable } from "@/lib/agent-model";
import { AgentRoleForm, AgentRunModeForm, AgyModeForm } from "@/components/agent-record-form";
import { AgentHarnesses } from "@/components/agent-harnesses";
import { allOf, asks, label, listKey } from "@/lib/agent-harness";
import { HARNESSES, agyMode, isHeadless } from "@/lib/agent-record";
import type { AgentState, AgentEvent, Claim, Mission } from "@prisma/client";

export const dynamic = "force-dynamic";

async function getAgentDetailData(id: string) {
  const now = new Date();
  let agent: AgentState | null = null;
  let tasks: Mission[] = [];
  let activeClaims: Claim[] = [];
  let events: AgentEvent[] = [];

  try {
    agent = await prisma.agentState.findUnique({ where: { id } });
  } catch {
    agent = null;
  }

  try {
    const [open, done] = await Promise.all([
      prisma.mission.findMany({ where: { agentId: id, status: { in: ["pending", "active", "blocked"] } }, orderBy: { createdAt: "desc" }, take: 30 }),
      prisma.mission.findMany({ where: { agentId: id, status: "completed" }, orderBy: { completedAt: { sort: "desc", nulls: "last" } }, take: 5 }),
    ]);
    tasks = [...open, ...done];
  } catch {
    tasks = [];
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
    tasks,
    team: await loadAgents(now.getTime()),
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

  if (!data.agent) {
    return (
      <div className="px-4 py-16 text-center md:px-6">
        <p>There is no agent <code className="font-mono text-sm break-all">{decodedId}</code>.</p>
        <Link href="/agents" className="mt-2 inline-flex min-h-11 items-center underline underline-offset-4">All agents</Link>
      </div>
    );
  }

  const { agent } = data;
  const isRetired = RETIRED_AGENTS.has(agent.id.toLowerCase());
  const me = data.team.agents.find((a) => a.id === agent.id);
  const picture = data.team.pictures[agent.id] ?? null;
  const problems = data.team.problems.filter((p) => p.id === agent.id);
  const stale = getStaleInfo(agent, new Map(data.team.collectors.map((c) => [c.id, c])), data.nowMs);
  const activityDate = agent.lastEventAt || agent.lastActive;
  const doing = agent.currentTask || agent.reportedTask;

  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-3 md:px-6 md:py-5">
      <AutoRefresh interval={5000} />
      <Link href="/agents" className="inline-flex min-h-11 items-center rounded-sm text-ink-2 underline underline-offset-4 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent">All agents</Link>
      <div className="mt-2 grid gap-x-10 gap-y-6 md:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] lg:grid-cols-[minmax(0,21rem)_minmax(0,1fr)]">
        <div>
          <AgentPicture picture={picture} name={agent.name} className="w-40 md:w-full" />
          <PictureForm agentId={agent.id} current={picture} pictures={PICTURES} />
        </div>
        <div className="min-w-0 space-y-9">
          <header>
            <h1 className="text-[clamp(2.1rem,4vw,2.9rem)] leading-none font-bold tracking-tight break-words">{agent.name}</h1>
            <p className="mt-2 text-lg text-ink-2 break-words">{agent.role || "No role yet"}{isRetired ? " (retired)" : ""}</p>
            <p className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1">
              {me?.ai && me.line ? <span className={TONES[me.tone]}>{me.line}</span> : null}
              {activityDate ? <span className="text-ink-2">Last active <RelativeTime date={activityDate} nowMs={data.nowMs} /></span> : null}
            </p>
            {doing && me?.ai ? <p className="mt-2 break-words">{agent.currentTask ? "On" : "Says it is on"}: {doing}</p> : null}
            {problems.length || (stale.isStale && !isRetired) || agent.lastError || agent.statusReason ? (
              <ul className="mt-3 space-y-1">
                {problems.map((p) => <li key={p.harness} className="text-bad break-words">{label(p.harness)} can&apos;t start as {p.user}: {p.detail}</li>)}
                {stale.isStale && !isRetired ? <li className="text-bad break-words">Nothing watches this agent: {stale.reason}</li> : null}
                {agent.lastError ? <li className="text-bad break-words">Last error: {agent.lastError}</li> : null}
                {agent.statusReason ? <li className="text-ink-2 break-words">{agent.statusReason}</li> : null}
              </ul>
            ) : null}
          </header>

          <section aria-labelledby="agent-tasks">
            <h2 id="agent-tasks" className="text-xl font-bold">Tasks</h2>
            {data.tasks.length ? (
              <ul className="mt-2 divide-y divide-line">
                {data.tasks.map((t) => (
                  <li key={t.id} className="flex items-center justify-between gap-4 py-2.5">
                    <Link href={`/missions/${encodeURIComponent(t.id)}`} className="min-w-0 rounded-sm font-medium break-words underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-accent">{t.title}</Link>
                    <span className="flex-none text-sm text-ink-2">{t.completedAt ? <RelativeTime date={t.completedAt} nowMs={data.nowMs} /> : asked(t) ? "Asked you" : needsOk(t) ? "Needs your OK" : isRunning(t) ? "Working" : t.status === "pending" ? "Up next" : t.status}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="mt-1.5 text-ink-2">No tasks yet.</p>}
          </section>

          <section aria-labelledby="agent-settings" className="space-y-4">
            <h2 id="agent-settings" className="text-xl font-bold">Settings</h2>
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
          <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
            <div className="flex gap-1.5 min-w-0">
              <dt className="text-ink-2">Default harness:</dt>
              <dd className="text-ink truncate">
                {agent.harness ? HARNESSES[agent.harness]?.label || agent.harness : "none (board only, never dispatched)"}
              </dd>
            </div>
            {agent.harness ? (
              <>
                <div className="flex gap-1.5 min-w-0">
                  <dt className="text-ink-2">Runs as:</dt>
                  <dd className="font-mono text-ink truncate" title={agent.workdir || ""}>
                    {agent.unixUser || "the watcher's user"} in {agent.workdir || "~"}
                  </dd>
                </div>
                <div className="flex gap-1.5 min-w-0">
                  <dt className="text-ink-2">Run mode:</dt>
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
                    <dt className="text-ink-2">Agent box:</dt>
                    <dd className="font-mono text-ink truncate">{agent.host}</dd>
                  </div>
                ) : null}
                {agent.extraArgs ? (
                  <div className="flex gap-1.5 min-w-0">
                    <dt className="text-ink-2">Extra args:</dt>
                    <dd className="font-mono text-ink truncate">{agent.extraArgs}</dd>
                  </div>
                ) : null}
              </>
            ) : null}
          </dl>
          <p className="text-sm text-ink-2">
            Change the rest with <code className="font-mono">mc agent set {agent.id} ...</code> on the agent box
            ({agent.harness ? "harness, user, folder, args, instructions" : "add a harness to make it dispatchable"}).
          </p>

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

          </section>

          <details>
            <summary className="min-h-11 cursor-pointer py-2 text-xl font-bold focus-visible:outline-2 focus-visible:outline-accent">Technical details</summary>
            <div className="space-y-6 pt-2">
              <dl className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
                {([["Id", agent.id], ["Status", `${agent.status}${agent.source ? ` (${agent.source})` : ""}`], ["Model in use", agent.model], ["Session", agent.sessionKey || agent.runId], ["Runtime", agent.runtime], ["Observed", formatEasternTime(agent.observedAt)], ["Agent says", agent.reportedTask]] as const).map(([k, v]) => (
                  <div key={k} className="contents"><dt className="text-ink-2">{k}</dt><dd className="break-all">{v || "none"}</dd></div>
                ))}
              </dl>
        {/* Active Claims */}
        <div className="space-y-2">
          <div className="flex items-center gap-1.5 font-semibold">
            <span>Active claims ({data.activeClaims.length})</span>
          </div>
          {data.activeClaims.length === 0 ? (
            <div className="text-sm text-ink-2">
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

              <div className="space-y-2">
                <h3 className="font-semibold">Recent events</h3>
                <EventFeedList events={data.events} nowMs={data.nowMs} />
              </div>
            </div>
          </details>
        </div>
      </div>
    </div>
  );
}
