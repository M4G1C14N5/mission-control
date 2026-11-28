"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bot,
  CheckCircle2,
  Clock,
  Coins,
  Cpu,
  Database,
  Layers,
  ShieldAlert,
  Sparkles,
  XCircle,
  Zap,
} from "lucide-react";
import { RelativeTime, formatEasternTime, EASTERN_TIME_ZONE } from "@/components/agent-board";

export interface SerializedUsageRow {
  id: string;
  agentId: string;
  agentName: string;
  agentEmoji: string | null;
  runtime: string;
  provider: string;
  model: string;
  hourMs: number;
  calls: number;
  errors: number;
  limited: number;
  tokensIn: number;
  tokensOut: number;
  cacheRead: number;
  costUsd: number;
  updatedAtMs: number;
}

export interface SerializedAuthProfile {
  id: string;
  agentId: string;
  agentName: string;
  agentEmoji: string | null;
  runtime: string;
  provider: string;
  profileId: string;
  type: string | null;
  cooldownUntilMs: number | null;
  cooldownReason: string | null;
  disabledUntilMs: number | null;
  disabledReason: string | null;
  observedAtMs: number;
  isBlocked: boolean;
  blockUntilMs: number | null;
  blockReason: string | null;
}

export interface SerializedQuotaIncident {
  key: string;
  title: string;
  detail: string;
  severity: "error" | "warn";
  agentId: string | null;
  agentName: string | null;
  provider: string | null;
  sinceMs: number;
  lastTrueMs: number;
  count: number;
}

type TimeRangeKey = "24h" | "7d" | "30d" | "90d";
type ChartMetric = "tokens" | "calls";
type GroupMode = "agent" | "provider";

const TIME_RANGES: Array<{
  key: TimeRangeKey;
  label: string;
  ms: number;
  bucketMs: number;
}> = [
  {
    key: "24h",
    label: "Last 24h",
    ms: 24 * 3600 * 1000,
    bucketMs: 3600 * 1000,
  },
  {
    key: "7d",
    label: "7 days",
    ms: 7 * 24 * 3600 * 1000,
    bucketMs: 24 * 3600 * 1000,
  },
  {
    key: "30d",
    label: "30 days",
    ms: 30 * 24 * 3600 * 1000,
    bucketMs: 24 * 3600 * 1000,
  },
  {
    key: "90d",
    label: "90 days",
    ms: 90 * 24 * 3600 * 1000,
    bucketMs: 24 * 3600 * 1000,
  },
];

const SERIES_STYLES = [
  {
    bar: "bg-accent",
    dot: "bg-accent",
    badge: "border-status-ok-border bg-status-ok-bg text-status-ok-fg",
  },
  {
    bar: "bg-status-active-dot",
    dot: "bg-status-active-dot",
    badge:
      "border-status-active-border bg-status-active-bg text-status-active-fg",
  },
  {
    bar: "bg-status-warn-dot",
    dot: "bg-status-warn-dot",
    badge: "border-status-warn-border bg-status-warn-bg text-status-warn-fg",
  },
  {
    bar: "bg-status-neutral-dot",
    dot: "bg-status-neutral-dot",
    badge:
      "border-status-neutral-border bg-status-neutral-bg text-status-neutral-fg",
  },
];

const easternHourFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: EASTERN_TIME_ZONE,
  month: "short",
  day: "numeric",
  hour: "numeric",
  hour12: true,
});

const easternDayFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: EASTERN_TIME_ZONE,
  month: "short",
  day: "numeric",
});

export function formatCompactNumber(n: number): string {
  if (!Number.isFinite(n)) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(2)}k`;
  return n.toLocaleString("en-US");
}

export function formatCostUsd(cost: number): string {
  if (!Number.isFinite(cost) || cost <= 0) return "$0.00";
  if (cost < 0.01) return `<$0.01`;
  return `$${cost.toFixed(2)}`;
}

export function QuotaStrip({
  profiles,
  quotaIncidents,
  nowMs,
}: {
  profiles: SerializedAuthProfile[];
  quotaIncidents: SerializedQuotaIncident[];
  nowMs: number;
}) {
  const blockedProfiles = profiles.filter((p) => p.isBlocked);
  const healthyProfiles = profiles.filter((p) => !p.isBlocked);
  const hasIssues = blockedProfiles.length > 0 || quotaIncidents.length > 0;

  return (
    <section
      aria-label="Quota and credential cooldown status"
      className={`mb-6 rounded-lg border p-4 space-y-3 ${
        hasIssues
          ? "border-status-danger-border bg-status-danger-bg/30"
          : "border-line bg-panel"
      }`}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {hasIssues ? (
            <ShieldAlert
              className="h-4 w-4 text-status-danger-fg flex-none"
              aria-hidden="true"
            />
          ) : (
            <CheckCircle2
              className="h-4 w-4 text-accent flex-none"
              aria-hidden="true"
            />
          )}
          <h2 className="text-sm font-semibold text-ink">
            Quota &amp; Auth Profile Cooldowns
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {hasIssues ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-status-danger-border bg-status-danger-bg px-2.5 py-0.5 font-semibold text-status-danger-fg">
              <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {blockedProfiles.length} profile cooldown
                {blockedProfiles.length === 1 ? "" : "s"} ·{" "}
                {quotaIncidents.length} open quota alert
                {quotaIncidents.length === 1 ? "" : "s"}
              </span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full border border-status-ok-border bg-status-ok-bg px-2.5 py-0.5 font-medium text-status-ok-fg">
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>No active cooldowns or quota limits</span>
            </span>
          )}
          <Link
            href="/alerts"
            className="font-medium text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded-sm"
          >
            View alerts
          </Link>
        </div>
      </div>

      {/* Blocked Auth Profiles */}
      {blockedProfiles.length > 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          {blockedProfiles.map((prof) => (
            <div
              key={prof.id}
              className="rounded-md border border-status-danger-border bg-panel p-3 flex flex-col justify-between gap-1.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1 rounded-sm border border-status-danger-border bg-status-danger-bg px-1.5 py-0.5 text-xs font-semibold text-status-danger-fg">
                    <Clock className="h-3 w-3" aria-hidden="true" />
                    <span>Cooldown</span>
                  </span>
                  <span className="font-mono text-xs font-semibold text-ink">
                    {prof.profileId}
                  </span>
                </div>
                <span className="text-xs text-ink-2">
                  {prof.agentEmoji ? `${prof.agentEmoji} ` : ""}
                  {prof.agentName} ({prof.provider})
                </span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-2">
                <span>
                  Reason:{" "}
                  <strong className="font-mono text-ink">
                    {prof.blockReason || "cooldown"}
                  </strong>
                </span>
                {prof.blockUntilMs ? (
                  <span>
                    Until{" "}
                    <strong className="text-ink">
                      {formatEasternTime(new Date(prof.blockUntilMs)) ||
                        "soon"}
                    </strong>
                  </span>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {/* Open Quota Incidents from DataStore key="alerts" */}
      {quotaIncidents.length > 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          {quotaIncidents.map((inc) => (
            <div
              key={inc.key}
              className="rounded-md border border-status-warn-border bg-panel p-3 flex flex-col justify-between gap-1.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <AlertTriangle
                    className="h-3.5 w-3.5 text-status-warn-fg flex-none"
                    aria-hidden="true"
                  />
                  <span className="text-xs font-semibold text-ink">
                    {inc.title}
                  </span>
                </div>
                {inc.count > 1 ? (
                  <span className="rounded-sm border border-line bg-panel-muted px-1.5 py-0.5 font-mono text-[11px] font-semibold text-ink tabular-nums">
                    {inc.count}x hits
                  </span>
                ) : null}
              </div>
              {inc.detail ? (
                <div className="font-mono text-xs text-ink-2 break-words">
                  {inc.detail}
                </div>
              ) : null}
              <div className="text-[11px] text-ink-3">
                Last hit{" "}
                <RelativeTime
                  date={new Date(inc.lastTrueMs).toISOString()}
                  nowMs={nowMs}
                  fallback="just now"
                />
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {/* Healthy profiles summary */}
      {healthyProfiles.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <span className="text-xs text-ink-3">Active auth profiles:</span>
          {healthyProfiles.map((prof) => (
            <span
              key={prof.id}
              className="inline-flex items-center gap-1.5 rounded-md border border-line bg-panel-muted/60 px-2.5 py-1 text-xs text-ink-2"
              title={`Observed ${
                formatEasternTime(new Date(prof.observedAtMs)) || "recently"
              }`}
            >
              <CheckCircle2
                className="h-3 w-3 text-accent flex-none"
                aria-hidden="true"
              />
              <span className="font-mono font-medium text-ink">
                {prof.profileId}
              </span>
              <span className="text-ink-3">({prof.agentName})</span>
            </span>
          ))}
        </div>
      ) : !hasIssues ? (
        <p className="text-xs text-ink-3">
          OpenClaw auth profiles and model responses are polled continuously;
          any HTTP 429/402 responses or profile cooldowns appear here and in{" "}
          <Link href="/alerts" className="text-accent hover:underline">
            Alerts
          </Link>
          .
        </p>
      ) : null}
    </section>
  );
}

export function UsageView({
  rows,
  profiles,
  quotaIncidents,
  nowMs,
}: {
  rows: SerializedUsageRow[];
  profiles: SerializedAuthProfile[];
  quotaIncidents: SerializedQuotaIncident[];
  nowMs: number;
}) {
  const [rangeKey, setRangeKey] = useState<TimeRangeKey>("24h");
  const [agentFilter, setAgentFilter] = useState<string>("all");
  const [providerFilter, setProviderFilter] = useState<string>("all");
  const [metric, setMetric] = useState<ChartMetric>("tokens");
  const [groupBy, setGroupBy] = useState<GroupMode>("agent");

  const selectedRange =
    TIME_RANGES.find((r) => r.key === rangeKey) || TIME_RANGES[0];

  const availableAgents = useMemo(() => {
    const map = new Map<
      string,
      { id: string; name: string; emoji: string | null }
    >();
    for (const r of rows) {
      if (!map.has(r.agentId)) {
        map.set(r.agentId, {
          id: r.agentId,
          name: r.agentName,
          emoji: r.agentEmoji,
        });
      }
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [rows]);

  const availableProviders = useMemo(() => {
    const set = new Set<string>();
    for (const r of rows) set.add(r.provider);
    return [...set].sort();
  }, [rows]);

  const filteredRows = useMemo(() => {
    const cutoff = nowMs - selectedRange.ms;
    return rows.filter((r) => {
      if (r.hourMs < cutoff) return false;
      if (agentFilter !== "all" && r.agentId !== agentFilter) return false;
      if (providerFilter !== "all" && r.provider !== providerFilter) {
        return false;
      }
      return true;
    });
  }, [rows, nowMs, selectedRange, agentFilter, providerFilter]);

  // Summary totals
  const totals = useMemo(() => {
    let calls = 0;
    let errors = 0;
    let limited = 0;
    let tokensIn = 0;
    let tokensOut = 0;
    let cacheRead = 0;
    let costUsd = 0;
    for (const r of filteredRows) {
      calls += r.calls;
      errors += r.errors;
      limited += r.limited;
      tokensIn += r.tokensIn;
      tokensOut += r.tokensOut;
      cacheRead += r.cacheRead;
      costUsd += r.costUsd;
    }
    const totalTokens = tokensIn + tokensOut;
    const cacheSharePct =
      tokensIn > 0 ? Math.round((cacheRead / tokensIn) * 100) : 0;
    return {
      calls,
      errors,
      limited,
      tokensIn,
      tokensOut,
      totalTokens,
      cacheRead,
      cacheSharePct,
      costUsd,
    };
  }, [filteredRows]);

  // Agent breakdown
  const byAgent = useMemo(() => {
    const map = new Map<
      string,
      {
        agentId: string;
        agentName: string;
        agentEmoji: string | null;
        runtime: string;
        providers: Set<string>;
        models: Set<string>;
        calls: number;
        errors: number;
        limited: number;
        tokensIn: number;
        tokensOut: number;
        cacheRead: number;
        costUsd: number;
        lastHourMs: number;
      }
    >();

    for (const r of filteredRows) {
      const cur = map.get(r.agentId) || {
        agentId: r.agentId,
        agentName: r.agentName,
        agentEmoji: r.agentEmoji,
        runtime: r.runtime,
        providers: new Set<string>(),
        models: new Set<string>(),
        calls: 0,
        errors: 0,
        limited: 0,
        tokensIn: 0,
        tokensOut: 0,
        cacheRead: 0,
        costUsd: 0,
        lastHourMs: 0,
      };
      cur.providers.add(r.provider);
      cur.models.add(r.model);
      cur.calls += r.calls;
      cur.errors += r.errors;
      cur.limited += r.limited;
      cur.tokensIn += r.tokensIn;
      cur.tokensOut += r.tokensOut;
      cur.cacheRead += r.cacheRead;
      cur.costUsd += r.costUsd;
      if (r.hourMs > cur.lastHourMs) cur.lastHourMs = r.hourMs;
      map.set(r.agentId, cur);
    }

    return [...map.values()].sort(
      (a, b) => b.tokensIn + b.tokensOut - (a.tokensIn + a.tokensOut)
    );
  }, [filteredRows]);

  // Provider + Model breakdown
  const byProviderModel = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        provider: string;
        model: string;
        agents: Map<string, string>;
        runtimes: Set<string>;
        calls: number;
        errors: number;
        limited: number;
        tokensIn: number;
        tokensOut: number;
        cacheRead: number;
        costUsd: number;
        lastHourMs: number;
      }
    >();

    for (const r of filteredRows) {
      const key = `${r.provider}|${r.model}`;
      const cur = map.get(key) || {
        key,
        provider: r.provider,
        model: r.model,
        agents: new Map<string, string>(),
        runtimes: new Set<string>(),
        calls: 0,
        errors: 0,
        limited: 0,
        tokensIn: 0,
        tokensOut: 0,
        cacheRead: 0,
        costUsd: 0,
        lastHourMs: 0,
      };
      cur.agents.set(r.agentId, r.agentName);
      cur.runtimes.add(r.runtime);
      cur.calls += r.calls;
      cur.errors += r.errors;
      cur.limited += r.limited;
      cur.tokensIn += r.tokensIn;
      cur.tokensOut += r.tokensOut;
      cur.cacheRead += r.cacheRead;
      cur.costUsd += r.costUsd;
      if (r.hourMs > cur.lastHourMs) cur.lastHourMs = r.hourMs;
      map.set(key, cur);
    }

    return [...map.values()].sort(
      (a, b) => b.tokensIn + b.tokensOut - (a.tokensIn + a.tokensOut)
    );
  }, [filteredRows]);

  // Time series buckets
  const timeSeries = useMemo(() => {
    const bucketMs = selectedRange.bucketMs;
    const seriesKeys = new Map<string, string>(); // key -> display label
    const bucketsMap = new Map<
      number,
      {
        bucketStartMs: number;
        totalValue: number;
        calls: number;
        tokens: number;
        errors: number;
        limited: number;
        bySeries: Map<string, number>;
      }
    >();

    for (const r of filteredRows) {
      const bStart = Math.floor(r.hourMs / bucketMs) * bucketMs;
      const sKey = groupBy === "agent" ? r.agentId : r.provider;
      const sLabel = groupBy === "agent" ? r.agentName : r.provider;
      seriesKeys.set(sKey, sLabel);

      const val = metric === "tokens" ? r.tokensIn + r.tokensOut : r.calls;
      const bucket = bucketsMap.get(bStart) || {
        bucketStartMs: bStart,
        totalValue: 0,
        calls: 0,
        tokens: 0,
        errors: 0,
        limited: 0,
        bySeries: new Map<string, number>(),
      };
      bucket.totalValue += val;
      bucket.calls += r.calls;
      bucket.tokens += r.tokensIn + r.tokensOut;
      bucket.errors += r.errors;
      bucket.limited += r.limited;
      bucket.bySeries.set(sKey, (bucket.bySeries.get(sKey) || 0) + val);
      bucketsMap.set(bStart, bucket);
    }

    const sortedBuckets = [...bucketsMap.values()].sort(
      (a, b) => a.bucketStartMs - b.bucketStartMs
    );
    const maxVal = sortedBuckets.reduce(
      (m, b) => Math.max(m, b.totalValue),
      0
    );
    const seriesList = [...seriesKeys.entries()].map(([key, label], idx) => ({
      key,
      label,
      style: SERIES_STYLES[idx % SERIES_STYLES.length],
    }));

    return {
      buckets: sortedBuckets,
      maxVal,
      seriesList,
      isHourly: bucketMs === 3600 * 1000,
    };
  }, [filteredRows, selectedRange, metric, groupBy]);

  return (
    <div className="space-y-8">
      {/* Quota & AuthProfile Cooldown Strip */}
      <QuotaStrip
        profiles={profiles}
        quotaIncidents={quotaIncidents}
        nowMs={nowMs}
      />

      {/* Filter Bar */}
      <section
        aria-label="Usage time range and filters"
        className="rounded-lg border border-line bg-panel p-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
      >
        <div className="flex flex-wrap items-center gap-2">
          {/* Time range selector */}
          <div
            role="group"
            aria-label="Time range"
            className="inline-flex flex-wrap items-center gap-1 rounded-md border border-line bg-panel-muted/60 p-1"
          >
            {TIME_RANGES.map((tr) => {
              const active = rangeKey === tr.key;
              return (
                <button
                  key={tr.key}
                  type="button"
                  onClick={() => setRangeKey(tr.key)}
                  aria-pressed={active}
                  className={`rounded-sm px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                    active
                      ? "bg-panel text-ink shadow-xs"
                      : "text-ink-2 hover:text-ink"
                  }`}
                >
                  {tr.label}
                </button>
              );
            })}
          </div>

          {/* Agent filter */}
          <div className="inline-flex items-center gap-1.5">
            <label htmlFor="usage-agent-filter" className="sr-only">
              Filter by agent
            </label>
            <select
              id="usage-agent-filter"
              value={agentFilter}
              onChange={(e) => setAgentFilter(e.target.value)}
              className="rounded-md border border-line bg-panel px-2.5 py-1.5 text-xs font-medium text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <option value="all">All agents</option>
              {availableAgents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.id})
                </option>
              ))}
            </select>
          </div>

          {/* Provider filter */}
          <div className="inline-flex items-center gap-1.5">
            <label htmlFor="usage-provider-filter" className="sr-only">
              Filter by provider
            </label>
            <select
              id="usage-provider-filter"
              value={providerFilter}
              onChange={(e) => setProviderFilter(e.target.value)}
              className="rounded-md border border-line bg-panel px-2.5 py-1.5 text-xs font-medium text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <option value="all">All providers</option>
              {availableProviders.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Chart Metric & Grouping Controls */}
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Chart metric"
            className="inline-flex items-center gap-1 rounded-md border border-line bg-panel-muted/60 p-1"
          >
            {(
              [
                { id: "tokens", label: "Tokens" },
                { id: "calls", label: "Model calls" },
              ] as const
            ).map((m) => {
              const active = metric === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setMetric(m.id)}
                  aria-pressed={active}
                  className={`rounded-sm px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                    active
                      ? "bg-panel text-ink shadow-xs"
                      : "text-ink-2 hover:text-ink"
                  }`}
                >
                  {m.label}
                </button>
              );
            })}
          </div>

          <div
            role="group"
            aria-label="Group chart by"
            className="inline-flex items-center gap-1 rounded-md border border-line bg-panel-muted/60 p-1"
          >
            {(
              [
                { id: "agent", label: "By agent" },
                { id: "provider", label: "By provider" },
              ] as const
            ).map((g) => {
              const active = groupBy === g.id;
              return (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => setGroupBy(g.id)}
                  aria-pressed={active}
                  className={`rounded-sm px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                    active
                      ? "bg-panel text-ink shadow-xs"
                      : "text-ink-2 hover:text-ink"
                  }`}
                >
                  {g.label}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Summary KPI Cards */}
      <section
        aria-label="Usage summary metrics"
        className="grid grid-cols-2 lg:grid-cols-4 gap-3 md:gap-4"
      >
        <KpiCard
          icon={<Activity className="h-4 w-4 text-accent" aria-hidden="true" />}
          label={`Model calls (${selectedRange.label})`}
          value={totals.calls.toLocaleString("en-US")}
          subLabel={
            totals.limited > 0 || totals.errors > 0
              ? `${totals.limited} rate-limited · ${totals.errors} errors`
              : "0 HTTP errors or 429s"
          }
          tone={
            totals.limited > 0
              ? "danger"
              : totals.errors > 0
              ? "warn"
              : "neutral"
          }
        />
        <KpiCard
          icon={<Sparkles className="h-4 w-4 text-accent" aria-hidden="true" />}
          label="Total tokens"
          value={formatCompactNumber(totals.totalTokens)}
          subLabel={`In ${formatCompactNumber(
            totals.tokensIn
          )} · Out ${formatCompactNumber(totals.tokensOut)}`}
        />
        <KpiCard
          icon={<Database className="h-4 w-4 text-accent" aria-hidden="true" />}
          label="Prompt cache read"
          value={formatCompactNumber(totals.cacheRead)}
          subLabel={
            totals.cacheRead > 0
              ? `${totals.cacheSharePct}% of prompt tokens`
              : "OpenClaw transcript cache"
          }
        />
        <KpiCard
          icon={<Coins className="h-4 w-4 text-accent" aria-hidden="true" />}
          label="Reported API cost"
          value={formatCostUsd(totals.costUsd)}
          subLabel="Claude & Agy use subscriptions"
        />
      </section>

      {/* Usage Over Time Chart */}
      <section
        aria-label="Usage over time"
        className="rounded-lg border border-line bg-panel p-4 md:p-5 space-y-4"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-ink flex items-center gap-2">
              <BarChart3
                className="h-4 w-4 text-accent flex-none"
                aria-hidden="true"
              />
              <span>
                {metric === "tokens" ? "Token Volume" : "Model Calls"} Over Time
              </span>
            </h2>
            <p className="text-xs text-ink-2">
              {timeSeries.isHourly
                ? "Hourly buckets in Eastern Time (ET)"
                : "Daily buckets in Eastern Time (ET)"}{" "}
              · stacked by {groupBy}
            </p>
          </div>

          {/* Series legend */}
          {timeSeries.seriesList.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              {timeSeries.seriesList.map((s) => (
                <span
                  key={s.key}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${s.style.badge}`}
                >
                  <span
                    className={`h-2 w-2 rounded-full ${s.style.dot}`}
                    aria-hidden="true"
                  />
                  <span>{s.label}</span>
                </span>
              ))}
            </div>
          ) : null}
        </div>

        {timeSeries.buckets.length === 0 ? (
          <div className="rounded-md border border-dashed border-line bg-panel-muted/30 py-8 text-center text-xs text-ink-3">
            No usage buckets recorded in this time window.
          </div>
        ) : (
          <div className="space-y-3">
            {timeSeries.buckets.map((b) => {
              const dateObj = new Date(b.bucketStartMs);
              const bucketLabel = timeSeries.isHourly
                ? easternHourFormatter.format(dateObj)
                : easternDayFormatter.format(dateObj);
              const fullEastern = formatEasternTime(dateObj) || bucketLabel;

              return (
                <div
                  key={b.bucketStartMs}
                  className="rounded-md border border-line bg-panel-muted/30 p-3 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <span
                        className="font-mono font-semibold text-ink"
                        title={fullEastern}
                      >
                        {bucketLabel}
                      </span>
                      {b.limited > 0 ? (
                        <span className="inline-flex items-center gap-1 rounded-sm border border-status-danger-border bg-status-danger-bg px-1.5 py-0.5 text-[11px] font-semibold text-status-danger-fg">
                          <XCircle className="h-3 w-3" aria-hidden="true" />
                          <span>{b.limited} rate-limited (429/402)</span>
                        </span>
                      ) : b.errors > 0 ? (
                        <span className="inline-flex items-center gap-1 rounded-sm border border-status-warn-border bg-status-warn-bg px-1.5 py-0.5 text-[11px] font-semibold text-status-warn-fg">
                          <AlertTriangle
                            className="h-3 w-3"
                            aria-hidden="true"
                          />
                          <span>{b.errors} HTTP error(s)</span>
                        </span>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap items-center gap-3 text-ink-2 tabular-nums">
                      <span>
                        <strong className="text-ink">
                          {formatCompactNumber(b.tokens)}
                        </strong>{" "}
                        tokens
                      </span>
                      <span>
                        <strong className="text-ink">
                          {b.calls.toLocaleString("en-US")}
                        </strong>{" "}
                        calls
                      </span>
                    </div>
                  </div>

                  {/* Stacked bar */}
                  <div
                    className="flex h-3 w-full overflow-hidden rounded-full bg-panel border border-line"
                    role="img"
                    aria-label={`${bucketLabel}: ${formatCompactNumber(
                      b.tokens
                    )} tokens, ${b.calls} calls`}
                  >
                    {timeSeries.seriesList.map((s) => {
                      const val = b.bySeries.get(s.key) || 0;
                      if (val <= 0 || timeSeries.maxVal <= 0) return null;
                      const widthPct = Math.max(
                        2,
                        (val / timeSeries.maxVal) * 100
                      );
                      return (
                        <div
                          key={s.key}
                          className={`${s.style.bar} h-full transition-all`}
                          style={{ width: `${widthPct}%` }}
                          title={`${s.label}: ${
                            metric === "tokens"
                              ? `${formatCompactNumber(val)} tokens`
                              : `${val} calls`
                          }`}
                        />
                      );
                    })}
                  </div>

                  {/* Per-series breakdown pills */}
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-ink-2">
                    {timeSeries.seriesList.map((s) => {
                      const val = b.bySeries.get(s.key) || 0;
                      if (val <= 0) return null;
                      return (
                        <span
                          key={s.key}
                          className="inline-flex items-center gap-1 rounded-sm border border-line bg-panel px-2 py-0.5 tabular-nums"
                        >
                          <span
                            className={`h-2 w-2 rounded-full ${s.style.dot}`}
                            aria-hidden="true"
                          />
                          <span className="font-medium text-ink">
                            {s.label}:
                          </span>
                          <span>
                            {metric === "tokens"
                              ? `${formatCompactNumber(val)} tok`
                              : `${val} calls`}
                          </span>
                        </span>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Two-column breakdown: By Agent & By Provider/Model */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Usage by Agent */}
        <section
          aria-label="Usage by agent"
          className="rounded-lg border border-line bg-panel p-4 md:p-5 space-y-4"
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-ink flex items-center gap-2">
                <Bot
                  className="h-4 w-4 text-accent flex-none"
                  aria-hidden="true"
                />
                <span>By Agent</span>
              </h2>
              <p className="text-xs text-ink-2">
                Calls, prompt/output tokens, and quota hits per agent
              </p>
            </div>
            <span className="text-xs font-medium text-ink-3 tabular-nums">
              {byAgent.length} agent{byAgent.length === 1 ? "" : "s"}
            </span>
          </div>

          {byAgent.length === 0 ? (
            <div className="rounded-md border border-dashed border-line bg-panel-muted/30 py-6 text-center text-xs text-ink-3">
              No agent usage in this period.
            </div>
          ) : (
            <div className="space-y-3">
              {byAgent.map((ag) => {
                const agTokens = ag.tokensIn + ag.tokensOut;
                const sharePct =
                  totals.totalTokens > 0
                    ? Math.round((agTokens / totals.totalTokens) * 100)
                    : 0;
                const isSubscription =
                  ag.runtime === "claude-code" || ag.runtime === "antigravity";

                return (
                  <div
                    key={ag.agentId}
                    className="rounded-md border border-line bg-panel-muted/30 p-3.5 space-y-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className="grid h-8 w-8 flex-none place-items-center rounded-md border border-line bg-panel text-base"
                          aria-hidden="true"
                        >
                          {ag.agentEmoji || "🤖"}
                        </span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <Link
                              href={`/agents/${encodeURIComponent(ag.agentId)}`}
                              className="text-sm font-semibold text-ink hover:text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded-sm"
                            >
                              {ag.agentName}
                            </Link>
                            <span className="rounded-sm border border-line bg-panel px-1.5 py-0.5 font-mono text-[11px] text-ink-3">
                              {ag.runtime}
                            </span>
                          </div>
                          <div className="text-xs text-ink-3 truncate">
                            Providers: {[...ag.providers].join(", ")}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 flex-none">
                        {isSubscription && ag.costUsd <= 0 ? (
                          <span className="rounded-full border border-status-neutral-border bg-status-neutral-bg px-2.5 py-0.5 text-xs font-medium text-status-neutral-fg">
                            Subscription
                          </span>
                        ) : (
                          <span className="rounded-full border border-status-ok-border bg-status-ok-bg px-2.5 py-0.5 text-xs font-semibold text-status-ok-fg tabular-nums">
                            {formatCostUsd(ag.costUsd)}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Share bar */}
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-panel border border-line">
                      <div
                        className="h-full bg-accent"
                        style={{ width: `${Math.max(2, sharePct)}%` }}
                      />
                    </div>

                    <dl className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                      <div className="rounded-sm border border-line bg-panel px-2.5 py-1.5">
                        <dt className="text-ink-3">Calls</dt>
                        <dd className="font-semibold text-ink tabular-nums">
                          {ag.calls.toLocaleString("en-US")}
                        </dd>
                      </div>
                      <div className="rounded-sm border border-line bg-panel px-2.5 py-1.5">
                        <dt className="text-ink-3">Prompt (in)</dt>
                        <dd className="font-semibold text-ink tabular-nums">
                          {formatCompactNumber(ag.tokensIn)}
                        </dd>
                      </div>
                      <div className="rounded-sm border border-line bg-panel px-2.5 py-1.5">
                        <dt className="text-ink-3">Output (out)</dt>
                        <dd className="font-semibold text-ink tabular-nums">
                          {formatCompactNumber(ag.tokensOut)}
                        </dd>
                      </div>
                      <div className="rounded-sm border border-line bg-panel px-2.5 py-1.5">
                        <dt className="text-ink-3">Errors / 429</dt>
                        <dd
                          className={`font-semibold tabular-nums ${
                            ag.limited > 0
                              ? "text-status-danger-fg"
                              : ag.errors > 0
                              ? "text-status-warn-fg"
                              : "text-ink"
                          }`}
                        >
                          {ag.errors} / {ag.limited}
                        </dd>
                      </div>
                    </dl>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Usage by Provider & Model */}
        <section
          aria-label="Usage by provider and model"
          className="rounded-lg border border-line bg-panel p-4 md:p-5 space-y-4"
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-ink flex items-center gap-2">
                <Layers
                  className="h-4 w-4 text-accent flex-none"
                  aria-hidden="true"
                />
                <span>By Provider &amp; Model</span>
              </h2>
              <p className="text-xs text-ink-2">
                Breakdown across model providers and active models
              </p>
            </div>
            <span className="text-xs font-medium text-ink-3 tabular-nums">
              {byProviderModel.length} model
              {byProviderModel.length === 1 ? "" : "s"}
            </span>
          </div>

          {byProviderModel.length === 0 ? (
            <div className="rounded-md border border-dashed border-line bg-panel-muted/30 py-6 text-center text-xs text-ink-3">
              No provider usage in this period.
            </div>
          ) : (
            <div className="space-y-3">
              {byProviderModel.map((pm) => {
                const pmTokens = pm.tokensIn + pm.tokensOut;
                return (
                  <div
                    key={pm.key}
                    className="rounded-md border border-line bg-panel-muted/30 p-3.5 space-y-2.5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="inline-flex items-center gap-1 rounded-sm border border-status-active-border bg-status-active-bg px-2 py-0.5 font-mono text-xs font-semibold text-status-active-fg">
                            <Zap className="h-3 w-3" aria-hidden="true" />
                            <span>{pm.provider}</span>
                          </span>
                          <span className="font-mono text-sm font-semibold text-ink break-all">
                            {pm.model}
                          </span>
                        </div>
                        <div className="text-xs text-ink-3">
                          Used by: {[...pm.agents.values()].join(", ")}
                        </div>
                      </div>

                      <div className="text-right text-xs text-ink-3 flex-none">
                        <div className="font-semibold text-ink tabular-nums">
                          {formatCompactNumber(pmTokens)} tokens
                        </div>
                        <div>
                          Last hour{" "}
                          <RelativeTime
                            date={new Date(pm.lastHourMs).toISOString()}
                            nowMs={nowMs}
                            fallback="just now"
                          />
                        </div>
                      </div>
                    </div>

                    <dl className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                      <div className="rounded-sm border border-line bg-panel px-2.5 py-1.5">
                        <dt className="text-ink-3">Calls</dt>
                        <dd className="font-semibold text-ink tabular-nums">
                          {pm.calls.toLocaleString("en-US")}
                        </dd>
                      </div>
                      <div className="rounded-sm border border-line bg-panel px-2.5 py-1.5">
                        <dt className="text-ink-3">Tokens In / Out</dt>
                        <dd className="font-semibold text-ink tabular-nums">
                          {formatCompactNumber(pm.tokensIn)} /{" "}
                          {formatCompactNumber(pm.tokensOut)}
                        </dd>
                      </div>
                      <div className="rounded-sm border border-line bg-panel px-2.5 py-1.5">
                        <dt className="text-ink-3">Cache read</dt>
                        <dd className="font-semibold text-ink tabular-nums">
                          {formatCompactNumber(pm.cacheRead)}
                        </dd>
                      </div>
                      <div className="rounded-sm border border-line bg-panel px-2.5 py-1.5">
                        <dt className="text-ink-3">Errors / 429</dt>
                        <dd
                          className={`font-semibold tabular-nums ${
                            pm.limited > 0
                              ? "text-status-danger-fg"
                              : pm.errors > 0
                              ? "text-status-warn-fg"
                              : "text-ink"
                          }`}
                        >
                          {pm.errors} / {pm.limited}
                        </dd>
                      </div>
                    </dl>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Hourly Buckets Table */}
      <section
        aria-label="Hourly usage buckets"
        className="rounded-lg border border-line bg-panel p-4 md:p-5 space-y-3"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-ink flex items-center gap-2">
              <Cpu
                className="h-4 w-4 text-accent flex-none"
                aria-hidden="true"
              />
              <span>Hourly Usage Buckets</span>
            </h2>
            <p className="text-xs text-ink-2">
              Raw hourly records from UsageHourly (kept 90 days), shown in
              Eastern Time (ET)
            </p>
          </div>
          <span className="text-xs text-ink-3 tabular-nums">
            Showing {Math.min(filteredRows.length, 50)} of {filteredRows.length}{" "}
            bucket{filteredRows.length === 1 ? "" : "s"}
          </span>
        </div>

        {filteredRows.length === 0 ? (
          <div className="rounded-md border border-dashed border-line bg-panel-muted/30 py-6 text-center text-xs text-ink-3">
            No hourly usage rows match the selected filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-line text-ink-3 font-medium">
                  <th className="py-2 pr-3">Hour (ET)</th>
                  <th className="py-2 px-3">Agent</th>
                  <th className="py-2 px-3">Provider</th>
                  <th className="py-2 px-3">Model</th>
                  <th className="py-2 px-3 text-right">Calls</th>
                  <th className="py-2 px-3 text-right">Tokens In</th>
                  <th className="py-2 px-3 text-right">Tokens Out</th>
                  <th className="py-2 px-3 text-right">Cache Read</th>
                  <th className="py-2 pl-3 text-right">Err / 429</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filteredRows.slice(0, 50).map((r) => (
                  <tr key={r.id} className="hover:bg-panel-muted/40">
                    <td className="py-2.5 pr-3 font-mono text-ink-2 whitespace-nowrap">
                      {easternHourFormatter.format(new Date(r.hourMs))}
                    </td>
                    <td className="py-2.5 px-3 font-medium text-ink whitespace-nowrap">
                      <Link
                        href={`/agents/${encodeURIComponent(r.agentId)}`}
                        className="hover:text-accent hover:underline"
                      >
                        {r.agentEmoji ? `${r.agentEmoji} ` : ""}
                        {r.agentName}
                      </Link>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-ink-2 whitespace-nowrap">
                      {r.provider}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-ink whitespace-nowrap">
                      {r.model}
                    </td>
                    <td className="py-2.5 px-3 text-right font-semibold text-ink tabular-nums">
                      {r.calls.toLocaleString("en-US")}
                    </td>
                    <td className="py-2.5 px-3 text-right text-ink-2 tabular-nums">
                      {r.tokensIn.toLocaleString("en-US")}
                    </td>
                    <td className="py-2.5 px-3 text-right text-ink-2 tabular-nums">
                      {r.tokensOut.toLocaleString("en-US")}
                    </td>
                    <td className="py-2.5 px-3 text-right text-ink-3 tabular-nums">
                      {r.cacheRead.toLocaleString("en-US")}
                    </td>
                    <td
                      className={`py-2.5 pl-3 text-right font-semibold tabular-nums ${
                        r.limited > 0
                          ? "text-status-danger-fg"
                          : r.errors > 0
                          ? "text-status-warn-fg"
                          : "text-ink-3"
                      }`}
                    >
                      {r.errors} / {r.limited}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function KpiCard({
  icon,
  label,
  value,
  subLabel,
  tone = "neutral",
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  subLabel?: string;
  tone?: "neutral" | "warn" | "danger";
}) {
  const borderCls =
    tone === "danger"
      ? "border-status-danger-border bg-status-danger-bg/30"
      : tone === "warn"
      ? "border-status-warn-border bg-status-warn-bg/30"
      : "border-line bg-panel";

  return (
    <div
      className={`rounded-lg border p-4 flex flex-col justify-between gap-1.5 ${borderCls}`}
    >
      <div className="flex items-center gap-1.5 text-xs font-medium text-ink-3">
        {icon}
        <span className="leading-snug">{label}</span>
      </div>
      <div className="space-y-0.5">
        <div className="text-xl font-semibold tracking-tight text-ink tabular-nums">
          {value}
        </div>
        {subLabel ? (
          <div className="text-xs font-medium text-ink-3">{subLabel}</div>
        ) : null}
      </div>
    </div>
  );
}
