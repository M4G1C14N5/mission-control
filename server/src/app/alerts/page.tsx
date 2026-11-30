import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Clock,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { AutoRefresh } from "@/components/AutoRefresh";
import { RelativeTime } from "@/components/agent-board";
import {
  AlertsView,
  type AlertCategory,
  type AlertSeverity,
  type MonitoredRuleStatus,
  type NotificationSeverity,
  type SerializedIncident,
  type SerializedNotification,
} from "@/components/alerts-view";
import type { AgentEvent, AgentState, Collector } from "@prisma/client";

export const dynamic = "force-dynamic";

const MIN_MS = 60 * 1000;
const ALERTS_STALE_MS = 60 * 1000;

interface RawStoredIncident {
  type?: "state" | "event";
  title?: string;
  detail?: string;
  severity?: string;
  since?: number;
  lastTrue?: number;
  alertedAt?: number;
  forMs?: number;
  clearMs?: number;
  quietMs?: number;
  count?: number;
  muted?: boolean;
}

interface RawAlertsStore {
  cursor?: number;
  incidents?: Record<string, RawStoredIncident>;
}

function classifyIncidentKey(
  key: string,
  gatewayAgentId: string | null = null,
): {
  category: AlertCategory;
  agentId: string | null;
  provider: string | null;
} {
  if (key === "guard") {
    return { category: "guard", agentId: gatewayAgentId, provider: null };
  }
  if (key.startsWith("quota:")) {
    const parts = key.split(":");
    return {
      category: "quota",
      agentId: parts[1] || null,
      provider: parts[2] || null,
    };
  }
  if (key.startsWith("gateway:")) {
    const parts = key.split(":");
    return { category: "gateway", agentId: parts[2] || gatewayAgentId, provider: null };
  }
  if (
    key.startsWith("stuck:") ||
    key.startsWith("long:") ||
    key.startsWith("error:")
  ) {
    const parts = key.split(":");
    return { category: "turn", agentId: parts[1] || null, provider: null };
  }
  if (key.startsWith("secrets:")) {
    const parts = key.split(":");
    const target = parts[1] || null;
    return {
      category: "secrets",
      agentId: target && target !== "bitwarden" ? target : null,
      provider: null,
    };
  }
  if (key.startsWith("collector:")) {
    return { category: "collector", agentId: null, provider: null };
  }
  return { category: "turn", agentId: null, provider: null };
}

function matchHistoricalEvent(ev: AgentEvent): {
  kind: "trigger" | "recover";
  key: string;
  title?: string;
  detail?: string;
  severity?: AlertSeverity;
  quietMs?: number;
} | null {
  const d = ev.detail || "";
  const quietMs = 30 * MIN_MS;

  if (ev.kind === "guard") {
    return {
      kind: "trigger",
      key: "guard",
      title: "Blocked a forbidden launch",
      detail: d || "An OpenClaw agent tried to start Claude Code or Antigravity",
      severity: "error",
      quietMs,
    };
  }

  const isQuotaHit =
    (ev.kind === "model_call" && /HTTP (429|402)\b/.test(d)) ||
    (ev.kind === "error" && /usage limit|quota|rate.?limit/i.test(d)) ||
    (ev.kind === "failover" &&
      /\((billing|rate_limit|quota|usage_limit)\)/.test(d));
  if (isQuotaHit) {
    const provider = (ev.model || "").split("/")[0] || "provider";
    return {
      kind: "trigger",
      key: `quota:${ev.agentId}:${provider}`,
      title: `Quota / rate limit: ${provider} (${ev.agentId})`,
      detail: d,
      severity: "error",
      quietMs,
    };
  }

  if (ev.kind === "cooldown" && ev.severity === "warn") {
    const provider = (/^(\S+) profile /.exec(d) || [])[1] || "provider";
    return {
      kind: "trigger",
      key: `quota:${ev.agentId}:${provider}`,
      title: `Quota / rate limit: ${provider} (${ev.agentId})`,
      detail: d,
      severity: "warn",
      quietMs,
    };
  }

  if (ev.kind === "cooldown" && ev.severity === "info") {
    const provider = (/^(\S+) profile /.exec(d) || [])[1] || "provider";
    return {
      kind: "recover",
      key: `quota:${ev.agentId}:${provider}`,
    };
  }

  if (ev.kind === "error" && /credential|secret|SecretRef|unresolved/i.test(d)) {
    return {
      kind: "trigger",
      key: `secrets:${ev.agentId}`,
      title: `Secret failure: ${ev.agentId}`,
      detail: d,
      severity: "error",
      quietMs,
    };
  }

  if (ev.kind === "gateway") {
    if (ev.severity === "warn" || /stopping|draining|shut down/i.test(d)) {
      return {
        kind: "trigger",
        key: "gateway:degraded",
        title: "OpenClaw gateway drain / stop",
        detail: d || "Gateway stopping or draining",
        severity: "warn",
        quietMs: 5 * MIN_MS,
      };
    }
    if (/gateway up|gateway starting/i.test(d)) {
      return {
        kind: "recover",
        key: "gateway:degraded",
      };
    }
  }

  if (
    ev.runtime === "openclaw" &&
    (ev.kind === "timeout" ||
      (ev.kind === "run_end" && ev.severity === "error"))
  ) {
    return {
      kind: "trigger",
      key: `error:${ev.agentId}`,
      title:
        ev.kind === "timeout"
          ? `Turn timed out: ${ev.agentId}`
          : `Agent run error: ${ev.agentId}`,
      detail: d || "OpenClaw run failed",
      severity: "error",
      quietMs: 10 * MIN_MS,
    };
  }

  if (
    ev.runtime === "openclaw" &&
    ev.kind === "run_end" &&
    ev.severity === "info"
  ) {
    return {
      kind: "recover",
      key: `error:${ev.agentId}`,
    };
  }

  return null;
}

function buildMonitoredRules(
  openByKey: Map<string, SerializedIncident>
): MonitoredRuleStatus[] {
  const specs: Array<
    Omit<MonitoredRuleStatus, "status" | "openCount"> & {
      match: (key: string) => boolean;
    }
  > = [
    {
      id: "stuck",
      label: "Stuck turn",
      keyPattern: "stuck:<agent>",
      category: "turn",
      severity: "warn",
      ruleDesc: "Agent turn in flight with no transcript activity for over 5 min.",
      holdLabel: "1 min",
      recoverLabel: "not stuck for 1 min",
      match: (k) => k.startsWith("stuck:"),
    },
    {
      id: "long",
      label: "Long turn",
      keyPattern: "long:<agent>",
      category: "turn",
      severity: "warn",
      ruleDesc: "OpenClaw agent continuously busy without a break for over 30 min.",
      holdLabel: "30 min",
      recoverLabel: "not busy for 1 min",
      match: (k) => k.startsWith("long:"),
    },
    {
      id: "error",
      label: "Agent error / timeout",
      keyPattern: "error:<agent>",
      category: "turn",
      severity: "error",
      ruleDesc:
        "OpenClaw card status is error or timed_out (all models failed, lock timeout, run failure).",
      holdLabel: "immediate",
      recoverLabel: "cleared for 1 min",
      match: (k) => k.startsWith("error:"),
    },
    {
      id: "gateway-down",
      label: "Gateway down",
      keyPattern: "gateway:down",
      category: "gateway",
      severity: "error",
      ruleDesc: "OpenClaw gateway offline; OpenClaw agents cannot answer.",
      holdLabel: "1 min",
      recoverLabel: "back for 1 min",
      match: (k) => k === "gateway:down" || k.startsWith("gateway:down:"),
    },
    {
      id: "gateway-degraded",
      label: "Gateway degraded",
      keyPattern: "gateway:degraded",
      category: "gateway",
      severity: "warn",
      ruleDesc: "OpenClaw gateway draining or stopping for an extended period.",
      holdLabel: "2 min",
      recoverLabel: "back for 1 min",
      match: (k) => k === "gateway:degraded" || k.startsWith("gateway:degraded:"),
    },
    {
      id: "quota",
      label: "Quota, rate limit & cooldown",
      keyPattern: "quota:<agent>:<provider>",
      category: "quota",
      severity: "error",
      ruleDesc:
        "Model HTTP 429/402, usage limit error, billing/rate-limit failover, or auth profile entering cooldown.",
      holdLabel: "immediate",
      recoverLabel: "30 min without another hit",
      match: (k) => k.startsWith("quota:"),
    },
    {
      id: "secrets-agent",
      label: "Credential / SecretRef failure",
      keyPattern: "secrets:<agent>",
      category: "secrets",
      severity: "error",
      ruleDesc: "Configured credential or SecretRef unavailable in the active runtime.",
      holdLabel: "immediate",
      recoverLabel: "30 min quiet",
      match: (k) => k.startsWith("secrets:") && k !== "secrets:bitwarden",
    },
    {
      id: "secrets-bw",
      label: "Bitwarden vault locked",
      keyPattern: "secrets:bitwarden",
      category: "secrets",
      severity: "error",
      ruleDesc: "Host Bitwarden vault locked or unauthenticated; SecretRefs cannot resolve.",
      holdLabel: "immediate (10m if unknown)",
      recoverLabel: "unlocked for 1 min",
      match: (k) => k === "secrets:bitwarden",
    },
    {
      id: "guard",
      label: "Forbidden launch guard",
      keyPattern: "guard",
      category: "guard",
      severity: "error",
      ruleDesc:
        "Blocked attempt by an OpenClaw agent to launch Claude Code or Antigravity (openclaw-guard).",
      holdLabel: "immediate",
      recoverLabel: "30 min quiet",
      match: (k) => k === "guard",
    },
    {
      id: "collector",
      label: "Collector down or degraded",
      keyPattern: "collector:<id>",
      category: "collector",
      severity: "error",
      ruleDesc:
        "Collector heartbeat stale (>60s, host 2m, projects 12m), error status for 2m, or exporter stale for 5m.",
      holdLabel: "1 to 5 min",
      recoverLabel: "fresh heartbeat for 1 min",
      match: (k) => k.startsWith("collector:"),
    },
  ];

  const openList = [...openByKey.values()];
  return specs.map(({ match, ...rest }) => {
    const matched = openList.filter((inc) => match(inc.key));
    const hasOpen = matched.some((m) => m.state === "open");
    const hasHolding = matched.some((m) => m.state === "holding");
    return {
      ...rest,
      status: hasOpen ? "open" : hasHolding ? "holding" : "healthy",
      openCount: matched.length,
    };
  });
}

async function getAlertsPageData() {
  const now = new Date();
  const nowMs = now.getTime();

  let agents: AgentState[] = [];
  let collectors: Collector[] = [];
  let events: AgentEvent[] = [];
  let notifyEvents: AgentEvent[] = [];
  let storeRow: { key: string; data: unknown; updatedAt: Date } | null = null;

  try {
    [agents, collectors, events, notifyEvents, storeRow] = await Promise.all([
      prisma.agentState.findMany(),
      prisma.collector.findMany(),
      prisma.agentEvent.findMany({
        orderBy: { ts: "asc" },
        take: 4000,
      }),
      prisma.agentEvent.findMany({
        where: { kind: "notify" },
        orderBy: { ts: "desc" },
        take: 50,
      }),
      prisma.dataStore.findUnique({ where: { key: "alerts" } }),
    ]);
  } catch {
    agents = [];
    collectors = [];
    events = [];
    notifyEvents = [];
    storeRow = null;
  }

  const taskIds = Array.from(
    new Set(
      notifyEvents
        .map((ev) => ev.runId)
        .filter((id): id is string => Boolean(id))
    )
  );
  const taskTitleById = new Map<string, string>();
  if (taskIds.length > 0) {
    try {
      const missions = await prisma.mission.findMany({
        where: { id: { in: taskIds } },
        select: { id: true, title: true },
      });
      for (const m of missions) {
        taskTitleById.set(m.id, m.title);
      }
    } catch {
      /* leave task titles empty on read error */
    }
  }

  const agentById = new Map(agents.map((a) => [a.id, a]));
  const openclawAgent =
    agents.find((a) => a.harness === "openclaw" || a.runtime === "openclaw") ||
    null;
  const gatewayAgentId = openclawAgent ? openclawAgent.id : null;
  const alertsCollector = collectors.find((c) => c.id === "alerts") || null;

  let parsedStore: RawAlertsStore = {};
  if (storeRow && storeRow.data) {
    try {
      parsedStore =
        typeof storeRow.data === "string"
          ? (JSON.parse(storeRow.data) as RawAlertsStore)
          : (storeRow.data as RawAlertsStore);
    } catch {
      parsedStore = {};
    }
  }

  const rawIncidents = parsedStore.incidents || {};
  const openByKey = new Map<string, SerializedIncident>();

  for (const [key, raw] of Object.entries(rawIncidents)) {
    if (!raw || typeof raw !== "object") continue;
    const sinceMs = typeof raw.since === "number" ? raw.since : nowMs;
    const lastTrueMs = typeof raw.lastTrue === "number" ? raw.lastTrue : sinceMs;
    const alertedAtMs =
      typeof raw.alertedAt === "number" ? raw.alertedAt : null;
    const holdMs = typeof raw.forMs === "number" ? raw.forMs : 0;
    const severity: AlertSeverity =
      raw.severity === "error" ? "error" : "warn";
    const state =
      alertedAtMs || raw.type === "event" || nowMs - sinceMs >= holdMs
        ? "open"
        : "holding";
    const meta = classifyIncidentKey(key, gatewayAgentId);
    const agent = meta.agentId ? agentById.get(meta.agentId) : null;

    openByKey.set(key, {
      id: `live-${key}-${sinceMs}`,
      key,
      title: raw.title || key,
      detail: raw.detail || "",
      severity,
      state,
      category: meta.category,
      ruleType: raw.type === "event" ? "event" : "state",
      agentId: meta.agentId,
      agentName: agent?.name || meta.agentId,
      agentEmoji: agent?.emoji || null,
      provider: meta.provider,
      sinceMs,
      lastTrueMs,
      alertedAtMs,
      recoveredAtMs: null,
      durationMs: Math.max(0, nowMs - sinceMs),
      holdMs: typeof raw.forMs === "number" ? raw.forMs : 0,
      recoveryWindowMs:
        typeof raw.quietMs === "number"
          ? raw.quietMs
          : typeof raw.clearMs === "number"
          ? raw.clearMs
          : MIN_MS,
      count: typeof raw.count === "number" && raw.count > 0 ? raw.count : 1,
      muted: Boolean(raw.muted),
    });
  }

  // Reconstruct historical recovered episodes from AgentEvent
  interface Episode {
    key: string;
    title: string;
    detail: string;
    severity: AlertSeverity;
    sinceMs: number;
    lastTrueMs: number;
    quietMs: number;
    count: number;
    explicitRecoverMs: number | null;
  }

  const activeEpisodes = new Map<string, Episode>();
  const finishedEpisodes: Episode[] = [];

  for (const ev of events) {
    const m = matchHistoricalEvent(ev);
    if (!m) continue;
    const tsMs = ev.ts.getTime();

    if (m.kind === "recover") {
      const existing = activeEpisodes.get(m.key);
      if (existing) {
        existing.explicitRecoverMs = tsMs;
        finishedEpisodes.push(existing);
        activeEpisodes.delete(m.key);
      }
      continue;
    }

    const existing = activeEpisodes.get(m.key);
    const quietMs = m.quietMs || 30 * MIN_MS;
    if (existing && tsMs - existing.lastTrueMs >= existing.quietMs) {
      finishedEpisodes.push(existing);
      activeEpisodes.delete(m.key);
    }

    const cur = activeEpisodes.get(m.key);
    if (!cur) {
      activeEpisodes.set(m.key, {
        key: m.key,
        title: m.title || m.key,
        detail: m.detail || "",
        severity: m.severity || "error",
        sinceMs: tsMs,
        lastTrueMs: tsMs,
        quietMs,
        count: 1,
        explicitRecoverMs: null,
      });
    } else {
      cur.lastTrueMs = tsMs;
      cur.title = m.title || cur.title;
      cur.detail = m.detail || cur.detail;
      if (m.severity === "error") cur.severity = "error";
      cur.count += 1;
    }
  }

  for (const ep of activeEpisodes.values()) {
    finishedEpisodes.push(ep);
  }

  const recoveredIncidents: SerializedIncident[] = [];
  for (const ep of finishedEpisodes) {
    const live = openByKey.get(ep.key);
    // Skip if this episode is the currently open incident in DataStore
    if (live && Math.abs(live.sinceMs - ep.sinceMs) < ep.quietMs) {
      continue;
    }
    const naturalRecoverMs = ep.lastTrueMs + ep.quietMs;
    const recoveredAtMs = ep.explicitRecoverMs
      ? ep.explicitRecoverMs
      : naturalRecoverMs <= nowMs
      ? naturalRecoverMs
      : nowMs;

    const meta = classifyIncidentKey(ep.key, gatewayAgentId);
    const agent = meta.agentId ? agentById.get(meta.agentId) : null;

    recoveredIncidents.push({
      id: `hist-${ep.key}-${ep.sinceMs}`,
      key: ep.key,
      title: ep.title,
      detail: ep.detail,
      severity: ep.severity,
      state: "recovered",
      category: meta.category,
      ruleType: "event",
      agentId: meta.agentId,
      agentName: agent?.name || meta.agentId,
      agentEmoji: agent?.emoji || null,
      provider: meta.provider,
      sinceMs: ep.sinceMs,
      lastTrueMs: ep.lastTrueMs,
      alertedAtMs: ep.sinceMs,
      recoveredAtMs,
      durationMs: Math.max(1000, recoveredAtMs - ep.sinceMs),
      holdMs: 0,
      recoveryWindowMs: ep.quietMs,
      count: ep.count,
      muted: false,
    });
  }

  const allIncidents: SerializedIncident[] = [
    ...[...openByKey.values()].sort((a, b) => {
      if (a.state !== b.state) return a.state === "open" ? -1 : 1;
      if (a.severity !== b.severity) return a.severity === "error" ? -1 : 1;
      return b.sinceMs - a.sinceMs;
    }),
    ...recoveredIncidents.sort((a, b) => b.lastTrueMs - a.lastTrueMs),
  ];

  const rules = buildMonitoredRules(openByKey);

  const openList = [...openByKey.values()];
  const openCount = openList.filter((i) => i.state === "open").length;
  const holdingCount = openList.filter((i) => i.state === "holding").length;
  const openErrorCount = openList.filter((i) => i.severity === "error").length;
  const openWarnCount = openList.filter((i) => i.severity === "warn").length;
  const totalErrorCount = allIncidents.filter(
    (i) => i.severity === "error"
  ).length;
  const totalWarnCount = allIncidents.filter(
    (i) => i.severity === "warn"
  ).length;

  const collectorObservedAt =
    alertsCollector?.observedAt || storeRow?.updatedAt || null;
  const isCollectorStale =
    !collectorObservedAt ||
    nowMs - collectorObservedAt.getTime() > ALERTS_STALE_MS;

  const notifications: SerializedNotification[] = notifyEvents.map((ev) => {
    const agent = agentById.get(ev.agentId);
    const sevKey = (ev.severity || "info").toLowerCase();
    const severity: NotificationSeverity =
      sevKey === "error" || sevKey === "warn" || sevKey === "success"
        ? sevKey
        : "info";
    const taskId = ev.runId || null;
    return {
      id: ev.id,
      agentId: ev.agentId,
      agentName: agent?.name || ev.agentId,
      agentEmoji: agent?.emoji || null,
      lane: ev.tool || "alerts",
      severity,
      text: ev.detail || "",
      tsMs: ev.ts.getTime(),
      taskId,
      taskTitle: taskId ? taskTitleById.get(taskId) || null : null,
    };
  });

  return {
    nowMs,
    incidents: allIncidents,
    notifications,
    rules,
    openCount,
    holdingCount,
    openErrorCount,
    openWarnCount,
    totalErrorCount,
    totalWarnCount,
    recoveredCount: recoveredIncidents.length,
    collectorObservedAt,
    alertsCollectorStatus: alertsCollector?.status || "ok",
    isCollectorStale,
  };
}

export default async function AlertsPage() {
  const data = await getAlertsPageData();

  return (
    <div className="mx-auto max-w-6xl p-4 md:p-8">
      <AutoRefresh interval={10000} />

      <header className="mb-6 flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-ink">
            Alerts
          </h1>
          <p className="text-sm text-ink-2 max-w-2xl">
            Agent notifications and debounced incident monitoring for stuck or
            long turns, gateway health, provider quota and cooldowns, credential
            resolution, forbidden launches, and collector heartbeats.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 flex-none">
          <Link
            href="/usage"
            className="inline-flex items-center gap-1.5 rounded-md border border-line bg-panel px-3 py-1.5 text-xs font-medium text-ink-2 hover:bg-panel-muted hover:text-ink transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <span>Usage &amp; quota view</span>
          </Link>

          {data.collectorObservedAt ? (
            <div
              className={`inline-flex items-center gap-2 rounded-md border px-3 py-1.5 text-xs font-medium ${
                data.isCollectorStale || data.alertsCollectorStatus === "error"
                  ? "border-status-warn-border bg-status-warn-bg text-status-warn-fg"
                  : "border-line bg-panel text-ink-2"
              }`}
            >
              {data.isCollectorStale ||
              data.alertsCollectorStatus === "error" ? (
                <AlertTriangle
                  className="h-3.5 w-3.5 flex-none text-status-warn-fg"
                  aria-hidden="true"
                />
              ) : (
                <CheckCircle2
                  className="h-3.5 w-3.5 flex-none text-accent"
                  aria-hidden="true"
                />
              )}
              <span>
                Checked{" "}
                <RelativeTime
                  date={data.collectorObservedAt}
                  nowMs={data.nowMs}
                  fallback="just now"
                  className="font-semibold text-ink"
                />
              </span>
            </div>
          ) : (
            <div className="inline-flex items-center gap-1.5 rounded-md border border-status-warn-border bg-status-warn-bg px-3 py-1.5 text-xs font-medium text-status-warn-fg">
              <Clock className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
              <span>Waiting for alerts collector pass (every 15s)</span>
            </div>
          )}
        </div>
      </header>

      {/* Summary KPI strip */}
      <section
        aria-label="Alert summary metrics"
        className="mb-6 grid grid-cols-2 lg:grid-cols-4 gap-3 md:gap-4"
      >
        <KpiCard
          icon={
            <Bell
              className={`h-4 w-4 ${
                data.openCount > 0 ? "text-status-danger-fg" : "text-accent"
              }`}
              aria-hidden="true"
            />
          }
          label="Open incidents"
          value={String(data.openCount)}
          subLabel={
            data.holdingCount > 0
              ? `${data.holdingCount} in hold window`
              : "0 holding"
          }
          tone={data.openCount > 0 ? "danger" : "neutral"}
        />
        <KpiCard
          icon={
            <XCircle
              className={`h-4 w-4 ${
                data.openErrorCount > 0
                  ? "text-status-danger-fg"
                  : "text-accent"
              }`}
              aria-hidden="true"
            />
          }
          label="Error severity"
          value={`${data.openErrorCount} open`}
          subLabel={`${data.totalErrorCount} total in 14d`}
          tone={data.openErrorCount > 0 ? "danger" : "neutral"}
        />
        <KpiCard
          icon={
            <AlertTriangle
              className={`h-4 w-4 ${
                data.openWarnCount > 0 ? "text-status-warn-fg" : "text-accent"
              }`}
              aria-hidden="true"
            />
          }
          label="Warning severity"
          value={`${data.openWarnCount} open`}
          subLabel={`${data.totalWarnCount} total in 14d`}
          tone={data.openWarnCount > 0 ? "warn" : "neutral"}
        />
        <KpiCard
          icon={
            <ShieldCheck className="h-4 w-4 text-accent" aria-hidden="true" />
          }
          label="Recovered (14d)"
          value={String(data.recoveredCount)}
          subLabel={`${data.rules.length} rules monitored`}
          tone="neutral"
        />
      </section>

      <AlertsView
        incidents={data.incidents}
        notifications={data.notifications}
        rules={data.rules}
        nowMs={data.nowMs}
      />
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
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="text-xl font-semibold tracking-tight text-ink tabular-nums">
          {value}
        </div>
        {subLabel ? (
          <span className="text-xs font-medium text-ink-3">{subLabel}</span>
        ) : null}
      </div>
    </div>
  );
}
