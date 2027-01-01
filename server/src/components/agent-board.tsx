import Link from "next/link";
import type { AgentState, AgentEvent, Collector } from "@prisma/client";
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Wrench,
  XCircle,
  Info,
} from "lucide-react";
import { LinkifiedText } from "@/components/linkified-text";

export const RETIRED_AGENTS = new Set(["epsilon", "hercules", "icarus"]);

export const STALE_THRESHOLD_MS = 60_000;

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

// Collectors are only worth a look when one of them fails or stopped on its own.
export function CollectorTrouble({ collectors, nowMs }: { collectors: Collector[]; nowMs: number }) {
  const silentSince = watcherSilentSince(collectors, nowMs);
  if (silentSince) {
    return (
      <p role="alert" className="mb-6 rounded-xl bg-you px-4 py-3 text-you-ink">
        The watcher stopped reporting <RelativeTime date={silentSince} nowMs={nowMs} />. What you see about agents is from then. Run <code className="font-mono text-sm">mc doctor</code> on the agent box.
      </p>
    );
  }
  const bad = collectors.filter((c) => ["error", "degraded"].includes((c.status || "").toLowerCase()) || nowMs - new Date(c.observedAt).getTime() > STALE_THRESHOLD_MS);
  if (!bad.length) return null;
  return (
    <section aria-label="Collector problems" className="mb-6 rounded-xl bg-you px-4 py-3 text-you-ink">
      <h2 className="font-semibold">{bad.length === 1 ? "A collector has a problem" : `${bad.length} collectors have a problem`}</h2>
      <ul>
        {bad.map((c) => (
          <li key={c.id} className="break-words">
            {c.id}: {c.detail || c.status}, last seen <RelativeTime date={c.observedAt} nowMs={nowMs} />
          </li>
        ))}
      </ul>
    </section>
  );
}
