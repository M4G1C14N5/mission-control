import { prisma } from "@/lib/prisma";
import { AutoRefresh } from "@/components/AutoRefresh";
import {
  HealthStrip,
  AgentBoardSection,
  RETIRED_AGENTS,
} from "@/components/agent-board";
import type { AgentState, AgentEvent, Claim, Collector } from "@prisma/client";

export const dynamic = "force-dynamic";

async function getAgentsPageData() {
  const now = new Date();
  let rawAgents: AgentState[] = [];
  let collectors: Collector[] = [];
  let activeClaims: Claim[] = [];
  let recentEvents: AgentEvent[] = [];

  try {
    rawAgents = await prisma.agentState.findMany({ orderBy: { name: "asc" } });
  } catch {
    rawAgents = [];
  }

  const agents = rawAgents.filter(
    (a) => !RETIRED_AGENTS.has(a.id.toLowerCase())
  );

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

  return {
    nowMs: now.getTime(),
    agents,
    collectors,
    eventsByAgent,
    claimsByAgent,
  };
}

export default async function AgentsPage() {
  const data = await getAgentsPageData();

  return (
    <div className="mx-auto max-w-6xl p-4 md:p-8">
      <AutoRefresh interval={5000} />

      <header className="mb-6 space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">
          Agents
        </h1>
        <p className="text-sm text-ink-2">
          Live observed state from host collectors, active resource claims, and
          recent events per agent. Self-reports via{" "}
          <code className="rounded-sm border border-line bg-panel-muted px-1.5 py-0.5 font-mono text-xs text-ink">
            POST /api/agents/state
          </code>{" "}
          appear separately as reported tasks.
        </p>
      </header>

      <HealthStrip collectors={data.collectors} nowMs={data.nowMs} />

      <AgentBoardSection
        agents={data.agents}
        eventsByAgent={data.eventsByAgent}
        claimsByAgent={data.claimsByAgent}
        collectors={data.collectors}
        nowMs={data.nowMs}
      />
    </div>
  );
}
