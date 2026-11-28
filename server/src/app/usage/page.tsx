import { CheckCircle2, Clock, ShieldAlert } from "lucide-react";
import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { AutoRefresh } from "@/components/AutoRefresh";
import { RelativeTime, RETIRED_AGENTS } from "@/components/agent-board";
import {
  UsageView,
  type SerializedAuthProfile,
  type SerializedQuotaIncident,
  type SerializedUsageRow,
} from "@/components/usage-view";
import { SubscriptionLimits } from "@/components/subscription-limits";
import { loadUsageSummary } from "@/lib/usage-data";
import type { UsageSummary } from "@/lib/usage-summary";
import type { AgentState, AuthProfile, UsageHourly } from "@prisma/client";

export const dynamic = "force-dynamic";

interface RawStoredIncident {
  title?: string;
  detail?: string;
  severity?: string;
  since?: number;
  lastTrue?: number;
  count?: number;
}

async function getUsagePageData() {
  const now = new Date();
  const nowMs = now.getTime();

  let rawUsage: UsageHourly[] = [];
  let rawProfiles: AuthProfile[] = [];
  let agents: AgentState[] = [];
  let alertsStore: { key: string; data: unknown; updatedAt: Date } | null =
    null;

  try {
    [rawUsage, rawProfiles, agents, alertsStore] = await Promise.all([
      prisma.usageHourly.findMany({
        orderBy: [{ hour: "desc" }, { updatedAt: "desc" }],
      }),
      prisma.authProfile.findMany({
        orderBy: [{ agentId: "asc" }, { provider: "asc" }],
      }),
      prisma.agentState.findMany(),
      prisma.dataStore.findUnique({ where: { key: "alerts" } }),
    ]);
  } catch {
    rawUsage = [];
    rawProfiles = [];
    agents = [];
    alertsStore = null;
  }

  const agentById = new Map(agents.map((a) => [a.id, a]));

  let newestUpdatedAt: Date | null = null;
  const rows: SerializedUsageRow[] = rawUsage.map((u) => {
    if (
      u.updatedAt &&
      (!newestUpdatedAt || u.updatedAt.getTime() > newestUpdatedAt.getTime())
    ) {
      newestUpdatedAt = u.updatedAt;
    }
    const agent = agentById.get(u.agentId);
    return {
      id: u.id,
      agentId: u.agentId,
      agentName: agent?.name || u.agentId,
      agentEmoji: agent?.emoji || null,
      runtime: u.runtime,
      provider: u.provider,
      model: u.model,
      hourMs: u.hour.getTime(),
      calls: u.calls,
      errors: u.errors,
      limited: u.limited,
      tokensIn: u.tokensIn,
      tokensOut: u.tokensOut,
      cacheRead: u.cacheRead,
      costUsd: u.costUsd,
      updatedAtMs: u.updatedAt.getTime(),
    };
  });

  const profiles: SerializedAuthProfile[] = rawProfiles.map((p) => {
    const agent = agentById.get(p.agentId);
    const cooldownUntilMs = p.cooldownUntil ? p.cooldownUntil.getTime() : null;
    const disabledUntilMs = p.disabledUntil ? p.disabledUntil.getTime() : null;

    let isBlocked = false;
    let blockUntilMs: number | null = null;
    let blockReason: string | null = null;

    if (disabledUntilMs && disabledUntilMs > nowMs) {
      isBlocked = true;
      blockUntilMs = disabledUntilMs;
      blockReason = `disabled: ${p.disabledReason || "unknown"}`;
    } else if (cooldownUntilMs && cooldownUntilMs > nowMs) {
      isBlocked = true;
      blockUntilMs = cooldownUntilMs;
      blockReason = p.cooldownReason || "cooldown";
    }

    return {
      id: p.id,
      agentId: p.agentId,
      agentName: agent?.name || p.agentId,
      agentEmoji: agent?.emoji || null,
      runtime: p.runtime,
      provider: p.provider,
      profileId: p.profileId,
      type: p.type,
      cooldownUntilMs,
      cooldownReason: p.cooldownReason,
      disabledUntilMs,
      disabledReason: p.disabledReason,
      observedAtMs: p.observedAt.getTime(),
      isBlocked,
      blockUntilMs,
      blockReason,
    };
  }).filter((p) => p.isBlocked || !RETIRED_AGENTS.has(p.agentId.toLowerCase()));

  const quotaIncidents: SerializedQuotaIncident[] = [];
  if (alertsStore && alertsStore.data) {
    try {
      const parsed =
        typeof alertsStore.data === "string"
          ? JSON.parse(alertsStore.data)
          : alertsStore.data;
      const incMap = (parsed?.incidents || {}) as Record<
        string,
        RawStoredIncident
      >;
      for (const [key, inc] of Object.entries(incMap)) {
        if (!key.startsWith("quota:") || !inc) continue;
        const parts = key.split(":");
        const agentId = parts[1] || null;
        const provider = parts[2] || null;
        const agent = agentId ? agentById.get(agentId) : null;
        quotaIncidents.push({
          key,
          title: inc.title || key,
          detail: inc.detail || "",
          severity: inc.severity === "error" ? "error" : "warn",
          agentId,
          agentName: agent?.name || agentId,
          provider,
          sinceMs: typeof inc.since === "number" ? inc.since : nowMs,
          lastTrueMs: typeof inc.lastTrue === "number" ? inc.lastTrue : nowMs,
          count: typeof inc.count === "number" && inc.count > 0 ? inc.count : 1,
        });
      }
    } catch {
      // ignore malformed JSON
    }
  }

  return {
    nowMs,
    rows,
    profiles,
    quotaIncidents,
    newestUpdatedAt,
  };
}

export default async function UsagePage() {
  const data = await getUsagePageData();
  let summary: UsageSummary | null = null;
  try {
    summary = await loadUsageSummary(data.nowMs);
  } catch {
    summary = null;
  }
  const activeQuotaCount =
    data.profiles.filter((p) => p.isBlocked).length +
    data.quotaIncidents.length;

  return (
    <div className="mx-auto max-w-6xl p-4 md:p-8">
      <AutoRefresh interval={15000} />

      <header className="mb-6 flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-ink">
            Usage &amp; Quota
          </h1>
          <p className="text-sm text-ink-2 max-w-2xl">
            Hourly model calls, prompt and output tokens, cache reads, and
            credential cooldowns per agent and provider.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 flex-none">
          <Link
            href="/alerts"
            className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
              activeQuotaCount > 0
                ? "border-status-danger-border bg-status-danger-bg text-status-danger-fg"
                : "border-line bg-panel text-ink-2 hover:bg-panel-muted hover:text-ink"
            }`}
          >
            <ShieldAlert className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
            <span>
              Quota alerts: <strong>{activeQuotaCount}</strong>
            </span>
          </Link>

          {data.newestUpdatedAt ? (
            <div className="inline-flex items-center gap-2 rounded-md border border-line bg-panel px-3 py-1.5 text-xs font-medium text-ink-2">
              <CheckCircle2
                className="h-3.5 w-3.5 flex-none text-accent"
                aria-hidden="true"
              />
              <span>
                Updated{" "}
                <RelativeTime
                  date={data.newestUpdatedAt}
                  nowMs={data.nowMs}
                  fallback="just now"
                  className="font-semibold text-ink"
                />
              </span>
            </div>
          ) : (
            <div className="inline-flex items-center gap-1.5 rounded-md border border-line bg-panel px-3 py-1.5 text-xs font-medium text-ink-3">
              <Clock className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
              <span>Waiting for model calls</span>
            </div>
          )}
        </div>
      </header>

      <SubscriptionLimits summary={summary} />

      <UsageView
        rows={data.rows}
        profiles={data.profiles}
        quotaIncidents={data.quotaIncidents}
        nowMs={data.nowMs}
      />
    </div>
  );
}
