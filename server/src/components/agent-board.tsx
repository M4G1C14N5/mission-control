import Link from "next/link";
import type { AgentState, AgentEvent, Claim, Collector } from "@prisma/client";
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Clock,
  Cpu,
  HelpCircle,
  Lock,
  MinusCircle,
  PauseCircle,
  Radio,
  Sparkles,
  Terminal,
  Wrench,
  Activity,
  ChevronRight,
  XCircle,
  Info,
} from "lucide-react";
import { LinkifiedText } from "@/components/linkified-text";

export const RETIRED_AGENTS = new Set(["epsilon", "hercules", "icarus"]);

export const EXPECTED_COLLECTORS = [
  "openclaw",
  "claude-code",
  "antigravity",
  "minimax-code",
  "host",
] as const;

export const STALE_THRESHOLD_MS = 60_000;

export const ACTIVE_STATUSES = new Set([
  "thinking",
  "tool",
  "waiting",
  "online",
  "working",
]);

// Display time zone for the dashboard: NEXT_PUBLIC_MC_TIMEZONE, inlined at build time
// (deploy/.env.example). Default UTC.
export const EASTERN_TIME_ZONE = process.env.NEXT_PUBLIC_MC_TIMEZONE || "UTC";

const easternDateTimeFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: EASTERN_TIME_ZONE,
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
  hour12: true,
  timeZoneName: "short",
});

export function formatEasternTime(
  date: Date | string | null | undefined
): string | null {
  if (!date) return null;
  const d = typeof date === "string" ? new Date(date) : date;
  if (Number.isNaN(d.getTime())) return null;
  return easternDateTimeFormatter.format(d);
}

export function formatAge(
  date: Date | string | null | undefined,
  nowMs: number
): string | null {
  if (!date) return null;
  const ts =
    typeof date === "string" ? new Date(date).getTime() : date.getTime();
  if (Number.isNaN(ts)) return null;
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 5) return "just now";
  if (diffSec < 60) return `${diffSec} sec ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} min ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} hr ago`;
  const diffDays = Math.floor(diffHr / 24);
  return diffDays === 1 ? "1 day ago" : `${diffDays} days ago`;
}

export function RelativeTime({
  date,
  nowMs,
  fallback = "no activity yet",
  suffix,
  className = "",
}: {
  date: Date | string | null | undefined;
  nowMs: number;
  fallback?: string;
  suffix?: string;
  className?: string;
}) {
  const relative = formatAge(date, nowMs);
  const eastern = formatEasternTime(date);
  if (!relative || !eastern) {
    return <span className={`text-ink-3 ${className}`}>{fallback}</span>;
  }
  const iso =
    typeof date === "string"
      ? new Date(date).toISOString()
      : date?.toISOString();

  return (
    <time
      dateTime={iso}
      title={`${eastern} (${EASTERN_TIME_ZONE})`}
      className={`decoration-line-strong decoration-dotted underline-offset-2 hover:underline cursor-help ${className}`}
    >
      {relative}
      {suffix ? ` ${suffix}` : ""}
    </time>
  );
}

type StatusIconKind =
  | "offline"
  | "ok"
  | "active"
  | "tool"
  | "waiting"
  | "warn"
  | "danger"
  | "unknown";

interface StatusMeta {
  label: string;
  cls: string;
  dot: string;
  icon: StatusIconKind;
  pulse?: boolean;
}

const CONTRACT_STATUS_META: Record<string, StatusMeta> = {
  offline: {
    label: "Offline",
    cls: "bg-status-neutral-bg text-status-neutral-fg border-status-neutral-border",
    dot: "bg-status-neutral-dot",
    icon: "offline",
  },
  idle: {
    label: "Ready",
    cls: "bg-status-ok-bg text-status-ok-fg border-status-ok-border",
    dot: "bg-status-ok-dot",
    icon: "ok",
  },
  online: {
    label: "Online",
    cls: "bg-status-ok-bg text-status-ok-fg border-status-ok-border",
    dot: "bg-status-ok-dot",
    icon: "ok",
  },
  thinking: {
    label: "Working",
    cls: "bg-status-active-bg text-status-active-fg border-status-active-border",
    dot: "bg-status-active-dot",
    icon: "active",
    pulse: true,
  },
  working: {
    label: "Working",
    cls: "bg-status-active-bg text-status-active-fg border-status-active-border",
    dot: "bg-status-active-dot",
    icon: "active",
    pulse: true,
  },
  tool: {
    label: "Running tool",
    cls: "bg-status-active-bg text-status-active-fg border-status-active-border",
    dot: "bg-status-active-dot",
    icon: "tool",
    pulse: true,
  },
  waiting: {
    label: "Waiting",
    cls: "bg-status-warn-bg text-status-warn-fg border-status-warn-border",
    dot: "bg-status-warn-dot",
    icon: "waiting",
    pulse: true,
  },
  stuck: {
    label: "Stuck",
    cls: "bg-status-warn-bg text-status-warn-fg border-status-warn-border",
    dot: "bg-status-warn-dot",
    icon: "warn",
  },
  degraded: {
    label: "Degraded",
    cls: "bg-status-warn-bg text-status-warn-fg border-status-warn-border",
    dot: "bg-status-warn-dot",
    icon: "warn",
  },
  timed_out: {
    label: "Timed out",
    cls: "bg-status-danger-bg text-status-danger-fg border-status-danger-border",
    dot: "bg-status-danger-dot",
    icon: "danger",
  },
  error: {
    label: "Error",
    cls: "bg-status-danger-bg text-status-danger-fg border-status-danger-border",
    dot: "bg-status-danger-dot",
    icon: "danger",
  },
};

const NEUTRAL_STATUS_META: StatusMeta = {
  label: "Unknown",
  cls: "bg-status-neutral-bg text-status-neutral-fg border-status-neutral-border",
  dot: "bg-status-neutral-dot",
  icon: "unknown",
};

export function getStatusMeta(status: string | null | undefined): StatusMeta {
  const key = (status || "").trim().toLowerCase();
  if (key in CONTRACT_STATUS_META) {
    return CONTRACT_STATUS_META[key];
  }
  return {
    ...NEUTRAL_STATUS_META,
    label: key ? key.charAt(0).toUpperCase() + key.slice(1) : "Unknown",
  };
}

function StatusIcon({
  kind,
  pulse,
}: {
  kind: StatusIconKind;
  pulse?: boolean;
}) {
  const baseCls = `h-3.5 w-3.5 flex-none ${pulse ? "animate-pulse" : ""}`;
  switch (kind) {
    case "ok":
      return <CheckCircle2 className={baseCls} aria-hidden="true" />;
    case "active":
      return <Sparkles className={baseCls} aria-hidden="true" />;
    case "tool":
      return <Wrench className={baseCls} aria-hidden="true" />;
    case "waiting":
      return <PauseCircle className={baseCls} aria-hidden="true" />;
    case "warn":
      return <AlertTriangle className={baseCls} aria-hidden="true" />;
    case "danger":
      return <XCircle className={baseCls} aria-hidden="true" />;
    case "offline":
      return <MinusCircle className={baseCls} aria-hidden="true" />;
    default:
      return <HelpCircle className={baseCls} aria-hidden="true" />;
  }
}

// Is anything still reporting? One fresh collector is enough: they share one process.
export function watcherSilentSince(collectors: Iterable<Collector>, nowMs: number): Date | null {
  const last = Math.max(0, ...[...collectors].map((c) => new Date(c.observedAt).getTime()));
  return last && nowMs - last > STALE_THRESHOLD_MS ? new Date(last) : null;
}

// An agent nobody watches, while the watcher itself works. A silent watcher is said once, at the
// top (HealthStrip), not on every card. Records without a harness (people) have nothing to watch.
export function getStaleInfo(
  agent: AgentState,
  collectorMap: Map<string, Collector>,
  nowMs: number
): { isStale: boolean; reason: string | null; observedEastern: string | null } {
  const observedEastern = formatEasternTime(agent.observedAt);
  const fresh = agent.observedAt && nowMs - new Date(agent.observedAt).getTime() <= STALE_THRESHOLD_MS;
  if (fresh || (!agent.harness && !agent.observedAt) || watcherSilentSince(collectorMap.values(), nowMs)) {
    return { isStale: false, reason: null, observedEastern };
  }
  const where = agent.host ? ` on ${agent.host}` : "";
  return {
    isStale: true,
    reason: `${agent.observedAt ? `last seen ${formatAge(agent.observedAt, nowMs)}` : "never seen"}. Run mc doctor${where} to find out why.`,
    observedEastern,
  };
}

export function sortAgentsForBoard(agents: AgentState[]): {
  activeAgents: AgentState[];
  retiredAgents: AgentState[];
} {
  const harnessOrder: Record<string, number> = {
    openclaw: 1,
    "claude-code": 2,
    antigravity: 3,
    "minimax-code": 4,
    custom: 5,
  };
  const preferredOrder: Record<string, number> = {
    claude: 2,
    agy: 3,
    max: 4,
  };

  const activeAgents: AgentState[] = [];
  const retiredAgents: AgentState[] = [];

  for (const agent of agents) {
    if (RETIRED_AGENTS.has(agent.id.toLowerCase())) {
      retiredAgents.push(agent);
    } else {
      activeAgents.push(agent);
    }
  }

  activeAgents.sort((a, b) => {
    const orderA =
      (a.harness ? harnessOrder[a.harness] : undefined) ??
      preferredOrder[a.id.toLowerCase()] ??
      99;
    const orderB =
      (b.harness ? harnessOrder[b.harness] : undefined) ??
      preferredOrder[b.id.toLowerCase()] ??
      99;
    if (orderA !== orderB) return orderA - orderB;
    return a.name.localeCompare(b.name);
  });

  retiredAgents.sort((a, b) => a.name.localeCompare(b.name));

  return { activeAgents, retiredAgents };
}

export function AgentStatusBadge({
  status,
  source,
}: {
  status: string | null | undefined;
  source?: string | null;
}) {
  const meta = getStatusMeta(status);
  const isReportedOnly = source === "reported";
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${meta.cls}`}
      title={
        isReportedOnly
          ? `Self-reported status: ${meta.label}`
          : `Observed status: ${meta.label}`
      }
    >
      <StatusIcon kind={meta.icon} pulse={meta.pulse} />
      <span>{meta.label}</span>
    </span>
  );
}

export function StaleBadge({
  reason,
  observedEastern,
}: {
  reason: string | null;
  observedEastern?: string | null;
}) {
  const tooltip = observedEastern
    ? `Nothing watches this agent: ${reason}. Last observed: ${observedEastern}`
    : `Nothing watches this agent: ${reason}`;

  return (
    <span
      className="inline-flex items-center gap-1 rounded-full border border-status-warn-border bg-status-warn-bg px-2.5 py-0.5 text-xs font-medium text-status-warn-fg"
      title={tooltip}
    >
      <AlertTriangle className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
      <span>Not watched</span>
    </span>
  );
}

export function HealthStrip({
  collectors,
  nowMs,
}: {
  collectors: Collector[];
  nowMs: number;
}) {
  const byId = new Map(collectors.map((c) => [c.id, c]));
  const silentSince = watcherSilentSince(collectors, nowMs);

  return (
    <>
    {silentSince ? (
      <p role="alert" className="mb-3 flex items-start gap-2 rounded-lg border border-status-danger-border bg-status-danger-bg px-3.5 py-2.5 text-sm text-status-danger-fg">
        <AlertTriangle className="mt-0.5 h-4 w-4 flex-none" aria-hidden="true" />
        <span>The watcher stopped reporting <RelativeTime date={silentSince} nowMs={nowMs} />. What you see about agents is from then.</span>
      </p>
    ) : null}
    <section
      aria-label="Collector health"
      className="mb-6 rounded-lg border border-line bg-panel p-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3"
    >
      <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-ink-2">
        <Radio className="h-4 w-4 text-accent flex-none" aria-hidden="true" />
        <span>Collectors</span>
      </div>

      {collectors.length === 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          {EXPECTED_COLLECTORS.map((id) => (
            <span
              key={id}
              className="inline-flex items-center gap-1.5 rounded-md border border-line bg-panel-muted px-2.5 py-1 text-xs text-ink-3"
            >
              <MinusCircle className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
              <span className="font-mono font-medium text-ink-2">{id}</span>
              <span>· waiting</span>
            </span>
          ))}
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {EXPECTED_COLLECTORS.map((id) => {
            const c = byId.get(id);
            if (!c) {
              return (
                <div
                  key={id}
                  className="inline-flex items-center gap-1.5 rounded-md border border-status-warn-border bg-status-warn-bg px-2.5 py-1 text-xs text-status-warn-fg"
                >
                  <AlertTriangle
                    className="h-3.5 w-3.5 flex-none"
                    aria-hidden="true"
                  />
                  <span className="font-mono font-medium">{id}</span>
                  <span>· missing</span>
                </div>
              );
            }

            const ageMs = nowMs - new Date(c.observedAt).getTime();
            const isStale = ageMs > STALE_THRESHOLD_MS;
            const statusKey = (c.status || "ok").toLowerCase();
            const eastern = formatEasternTime(c.observedAt);

            let chipCls = "border-line bg-panel-muted/60 text-ink-2";
            let statusLabel = c.status || "ok";
            let IconComp = CheckCircle2;
            let iconCls = "text-accent";

            if (statusKey === "error") {
              chipCls =
                "border-status-danger-border bg-status-danger-bg text-status-danger-fg";
              IconComp = XCircle;
              iconCls = "text-status-danger-fg";
            } else if (statusKey === "degraded" || isStale) {
              chipCls =
                "border-status-warn-border bg-status-warn-bg text-status-warn-fg";
              IconComp = AlertTriangle;
              iconCls = "text-status-warn-fg";
              if (isStale && statusKey === "ok") {
                statusLabel = "stale";
              }
            }

            const detailTip = c.detail ? `${id}: ${c.detail}` : `${id} (${statusLabel})`;
            const fullTip = eastern
              ? `${detailTip} · Observed ${eastern}`
              : detailTip;

            return (
              <div
                key={id}
                className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs ${chipCls}`}
                title={fullTip}
              >
                <IconComp
                  className={`h-3.5 w-3.5 flex-none ${iconCls}`}
                  aria-hidden="true"
                />
                <span className="font-mono font-medium text-ink">{id}</span>
                <span>· {statusLabel}</span>
                <span className="text-ink-3">
                  ·{" "}
                  <RelativeTime
                    date={c.observedAt}
                    nowMs={nowMs}
                    fallback="just now"
                  />
                </span>
              </div>
            );
          })}
        </div>
      )}
    </section>
    </>
  );
}

export function SeverityBadge({ severity }: { severity: string }) {
  const key = (severity || "info").toLowerCase();
  if (key === "error") {
    return (
      <span className="inline-flex items-center gap-1 rounded-sm border border-status-danger-border bg-status-danger-bg px-1.5 py-0.5 text-xs font-medium text-status-danger-fg">
        <XCircle className="h-3 w-3 flex-none" aria-hidden="true" />
        <span>Error</span>
      </span>
    );
  }
  if (key === "warn" || key === "warning") {
    return (
      <span className="inline-flex items-center gap-1 rounded-sm border border-status-warn-border bg-status-warn-bg px-1.5 py-0.5 text-xs font-medium text-status-warn-fg">
        <AlertTriangle className="h-3 w-3 flex-none" aria-hidden="true" />
        <span>Warn</span>
      </span>
    );
  }
  if (key === "success" || key === "ok") {
    return (
      <span className="inline-flex items-center gap-1 rounded-sm border border-status-ok-border bg-status-ok-bg px-1.5 py-0.5 text-xs font-medium text-status-ok-fg">
        <CheckCircle2 className="h-3 w-3 flex-none" aria-hidden="true" />
        <span>Success</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-sm border border-status-neutral-border bg-status-neutral-bg px-1.5 py-0.5 text-xs font-medium text-status-neutral-fg">
      <Info className="h-3 w-3 flex-none" aria-hidden="true" />
      <span>Info</span>
    </span>
  );
}

export function EventFeedList({
  events,
  nowMs,
  compact = false,
}: {
  events: AgentEvent[];
  nowMs: number;
  compact?: boolean;
}) {
  if (events.length === 0) {
    return (
      <div className="rounded-md border border-dashed border-line bg-panel-muted/40 px-3 py-4 text-center text-xs text-ink-3">
        No recorded events yet.
      </div>
    );
  }

  return (
    <div
      className={`space-y-1.5 ${
        compact ? "max-h-64 overflow-y-auto pr-1" : ""
      }`}
    >
      {events.map((ev) => {
        const sev = (ev.severity || "info").toLowerCase();
        const isNotify = ev.kind === "notify";
        const rowTone =
          sev === "error"
            ? "border-status-danger-border bg-status-danger-bg/50 text-status-danger-fg"
            : sev === "warn" || sev === "warning"
            ? "border-status-warn-border bg-status-warn-bg/50 text-status-warn-fg"
            : sev === "success" || sev === "ok"
            ? "border-status-ok-border bg-status-ok-bg/40 text-ink"
            : "border-line bg-panel-muted/40 text-ink-2";

        return (
          <div
            key={ev.id}
            className={`flex flex-col sm:flex-row sm:items-start justify-between gap-1.5 rounded-md border px-3 py-2 text-xs ${rowTone}`}
          >
            <div className="flex flex-wrap items-center gap-1.5 min-w-0 flex-1">
              <SeverityBadge severity={ev.severity} />
              <span className="font-mono font-medium text-ink">{ev.kind}</span>
              {ev.tool ? (
                isNotify ? (
                  <span className="inline-flex items-center gap-1 rounded-sm border border-line bg-panel px-1.5 py-0.5 font-mono text-xs text-ink-2">
                    <Bell className="h-3 w-3 flex-none text-accent" aria-hidden="true" />
                    <span>#{ev.tool}</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-sm border border-status-active-border bg-status-active-bg px-1.5 py-0.5 font-mono text-xs text-status-active-fg">
                    <Wrench className="h-3 w-3 flex-none" aria-hidden="true" />
                    <span>{ev.tool}</span>
                  </span>
                )
              ) : null}
              {isNotify && ev.runId ? (
                <Link
                  href={`/missions/${encodeURIComponent(ev.runId)}`}
                  className="inline-flex items-center rounded-sm border border-line bg-panel px-1.5 py-0.5 font-mono text-xs font-medium text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  task {ev.runId.slice(0, 8)}
                </Link>
              ) : null}
              {ev.model && !compact ? (
                <span className="rounded-sm border border-line bg-panel px-1.5 py-0.5 font-mono text-xs text-ink-2">
                  {ev.model}
                </span>
              ) : null}
              {ev.detail ? (
                <span
                  className={
                    isNotify && !compact
                      ? "basis-full pt-0.5 text-ink whitespace-pre-wrap break-words"
                      : "break-words sm:truncate max-w-full sm:max-w-md text-ink-2"
                  }
                >
                  {isNotify ? <LinkifiedText text={ev.detail} /> : ev.detail}
                </span>
              ) : null}
            </div>
            <div className="text-xs text-ink-3 whitespace-nowrap flex-none">
              <RelativeTime date={ev.ts} nowMs={nowMs} fallback="just now" />
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function AgentBoardCard({
  agent,
  events,
  claims,
  collectorMap,
  nowMs,
  retired = false,
}: {
  agent: AgentState;
  events: AgentEvent[];
  claims: Claim[];
  collectorMap: Map<string, Collector>;
  nowMs: number;
  retired?: boolean;
}) {
  const stale = getStaleInfo(agent, collectorMap, nowMs);
  const showStale = stale.isStale && !retired;
  const activityDate = agent.lastEventAt || agent.lastActive;
  const isFallbackReported = !agent.lastEventAt && Boolean(agent.lastActive);

  return (
    <article
      className={`rounded-lg border bg-panel p-4 md:p-5 flex flex-col justify-between gap-4 transition-colors ${
        showStale
          ? "border-status-warn-border ring-1 ring-status-warn-border/50"
          : "border-line"
      } ${retired ? "bg-panel-muted/50 opacity-80 hover:opacity-100" : ""}`}
    >
      <div className="space-y-3.5">
        {/* Header: emoji, name, role, status badge */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className="grid h-10 w-10 flex-none place-items-center rounded-md border border-line bg-panel-muted text-lg"
              aria-hidden="true"
            >
              {agent.emoji || "🤖"}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <Link
                  href={`/agents/${encodeURIComponent(agent.id)}`}
                  className="text-base font-semibold text-ink hover:text-accent hover:underline truncate focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded-sm"
                >
                  {agent.name}
                </Link>
                {retired ? (
                  <span className="rounded-sm border border-status-neutral-border bg-status-neutral-bg px-1.5 py-0.5 text-xs font-medium text-status-neutral-fg">
                    Retired
                  </span>
                ) : null}
              </div>
              <div className="text-xs text-ink-3 truncate">
                {agent.role || agent.id}
                {agent.runtime ? ` · ${agent.runtime}` : ""}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-1.5 flex-none">
            <AgentStatusBadge status={agent.status} source={agent.source} />
            {showStale ? (
              <StaleBadge
                reason={stale.reason}
                observedEastern={stale.observedEastern}
              />
            ) : null}
          </div>
        </div>

        {/* Clear stale callout banner */}
        {showStale ? (
          <div className="flex items-start gap-2 rounded-md border border-status-warn-border bg-status-warn-bg px-3 py-2 text-xs text-status-warn-fg">
            <AlertTriangle
              className="h-4 w-4 flex-none mt-0.5"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <span className="font-semibold">Nothing watches this agent: </span>
              <span>{stale.reason}</span>
            </div>
          </div>
        ) : null}

        {/* Error banner */}
        {agent.lastError ? (
          <div className="flex items-start gap-2 rounded-md border border-status-danger-border bg-status-danger-bg px-3 py-2 text-xs text-status-danger-fg">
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

        {/* Observed task & status reason */}
        <div className="rounded-md border border-line bg-panel-muted/50 px-3 py-2.5 space-y-1.5">
          <div className="flex items-start gap-2 text-sm">
            <Terminal
              className="h-4 w-4 text-ink-3 mt-0.5 flex-none"
              aria-hidden="true"
            />
            <div className="min-w-0 flex-1 break-words">
              <span className="text-xs font-medium text-ink-3 mr-1.5">
                Task:
              </span>
              {agent.currentTask ? (
                <span className="font-medium text-ink">
                  {agent.currentTask}
                </span>
              ) : (
                <span className="text-ink-3">No active task observed</span>
              )}
            </div>
          </div>

          {agent.statusReason ? (
            <div className="pl-6 text-xs text-ink-2 break-words">
              <span className="text-ink-3">Note: </span>
              <span>{agent.statusReason}</span>
            </div>
          ) : null}

          {agent.reportedTask ? (
            <div className="pl-6 text-xs text-ink-2 break-words">
              <span className="mr-1.5 rounded-sm border border-line bg-panel px-1.5 py-0.5 text-xs font-medium text-ink-3">
                Reported
              </span>
              <span>{agent.reportedTask}</span>
            </div>
          ) : null}
        </div>

        {/* Metadata row: responsive stack on phone & narrow retired cards, 2-col on active cards */}
        <dl
          className={`grid grid-cols-1 ${
            retired ? "" : "sm:grid-cols-2"
          } gap-2 text-xs`}
        >
          <div className="flex items-center justify-between gap-2 rounded-md border border-line bg-panel px-3 py-2 min-w-0">
            <dt className="inline-flex items-center gap-1.5 text-ink-3 flex-none">
              <Clock className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Last activity</span>
            </dt>
            <dd className="font-medium text-ink truncate">
              <RelativeTime
                date={activityDate}
                nowMs={nowMs}
                suffix={isFallbackReported ? "(reported)" : undefined}
                fallback="No activity yet"
              />
            </dd>
          </div>

          <div className="flex items-center justify-between gap-2 rounded-md border border-line bg-panel px-3 py-2 min-w-0">
            <dt className="inline-flex items-center gap-1.5 text-ink-3 flex-none">
              <Cpu className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Model</span>
            </dt>
            <dd
              className="font-mono text-ink truncate"
              title={`${agent.model || "Not set"}${agent.defaultModel ? ` (default for new tasks: ${agent.defaultModel})` : ""}`}
            >
              {agent.model || "n/a"}
              {agent.defaultModel && agent.defaultModel !== agent.model ? (
                <span className="text-ink-3"> · default {agent.defaultModel}</span>
              ) : null}
            </dd>
          </div>
        </dl>

        {/* Active claims: quiet single-line when empty, clear badges when present */}
        {claims.length === 0 ? (
          <div className="flex items-center gap-1.5 text-xs text-ink-3 px-0.5">
            <Lock className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
            <span>No active resource claims</span>
          </div>
        ) : (
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-xs font-medium text-ink-2">
              <Lock className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              <span>Active claims ({claims.length})</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {claims.map((claim) => {
                const expiresInSec = Math.max(
                  0,
                  Math.floor(
                    (new Date(claim.expiresAt).getTime() - nowMs) / 1000
                  )
                );
                const expiresMin = Math.ceil(expiresInSec / 60);
                const expiresEastern = formatEasternTime(claim.expiresAt);
                const claimTooltip = [
                  claim.reason
                    ? `${claim.resource}: ${claim.reason}`
                    : claim.resource,
                  expiresEastern ? `Expires ${expiresEastern}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ");

                return (
                  <div
                    key={claim.id}
                    className="inline-flex items-center gap-1.5 rounded-md border border-status-active-border bg-status-active-bg px-2.5 py-1 text-xs text-status-active-fg"
                    title={claimTooltip}
                  >
                    <span className="font-mono font-medium">
                      {claim.resource}
                    </span>
                    {claim.reason ? (
                      <span className="truncate max-w-40">
                        · {claim.reason}
                      </span>
                    ) : null}
                    <span className="text-ink-3">({expiresMin} min left)</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Footer: Recent Events + Detail link */}
      <div className="border-t border-line pt-3">
        {events.length === 0 ? (
          <div className="flex items-center justify-between text-xs text-ink-3">
            <span className="inline-flex items-center gap-1.5">
              <Activity className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
              <span>No recent events</span>
            </span>
            <Link
              href={`/agents/${encodeURIComponent(agent.id)}`}
              className="inline-flex items-center gap-0.5 font-medium text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded-sm"
            >
              <span>Details</span>
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>
        ) : (
          <details className="group">
            <summary className="cursor-pointer list-none flex items-center justify-between gap-2 text-xs text-ink-2 hover:text-ink select-none">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <Activity
                  className="h-3.5 w-3.5 text-accent flex-none"
                  aria-hidden="true"
                />
                <span>Recent events ({events.length})</span>
              </span>
              <div className="flex items-center gap-3">
                <span className="text-ink-3 group-open:hidden">Show feed</span>
                <span className="text-ink-3 hidden group-open:inline">
                  Hide feed
                </span>
                <Link
                  href={`/agents/${encodeURIComponent(agent.id)}`}
                  className="inline-flex items-center gap-0.5 font-medium text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded-sm"
                >
                  <span>Details</span>
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              </div>
            </summary>
            <div className="mt-3 border-t border-line pt-2.5">
              <EventFeedList events={events} nowMs={nowMs} compact />
            </div>
          </details>
        )}
      </div>
    </article>
  );
}

export function AgentBoardSection({
  agents,
  eventsByAgent,
  claimsByAgent,
  collectors,
  nowMs,
}: {
  agents: AgentState[];
  eventsByAgent: Map<string, AgentEvent[]>;
  claimsByAgent: Map<string, Claim[]>;
  collectors: Collector[];
  nowMs: number;
}) {
  const collectorMap = new Map(collectors.map((c) => [c.id, c]));
  const { activeAgents } = sortAgentsForBoard(agents);

  if (activeAgents.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-line bg-panel p-8 text-center text-sm text-ink-3">
        No agents registered yet. Waiting for collectors or seed data.
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      {activeAgents.map((agent) => (
        <AgentBoardCard
          key={agent.id}
          agent={agent}
          events={eventsByAgent.get(agent.id) || []}
          claims={claimsByAgent.get(agent.id) || []}
          collectorMap={collectorMap}
          nowMs={nowMs}
        />
      ))}
    </div>
  );
}
