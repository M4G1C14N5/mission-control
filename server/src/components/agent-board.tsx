import type { AgentState, Collector } from "@prisma/client";
import { collectorStaleMs } from "@/lib/collector-age";

export const RETIRED_AGENTS = new Set(["epsilon", "hercules", "icarus"]);

export const STALE_THRESHOLD_MS = 60_000;

// Display time zone: the one on the Settings page (the layout tells the browser), else
// NEXT_PUBLIC_MC_TIMEZONE, inlined at build time (deploy/.env.example), else UTC.
export function timeZone(): string {
  const g = globalThis as { __mcOverrides?: Record<string, string>; __mcTimeZone?: string };
  return g.__mcOverrides?.MC_TIMEZONE || g.__mcTimeZone || process.env.NEXT_PUBLIC_MC_TIMEZONE || "UTC";
}

/** A date format in the display time zone, whatever that is when it is used. */
export function inZone(locale: string, options: Intl.DateTimeFormatOptions) {
  const made = new Map<string, Intl.DateTimeFormat>();
  return {
    format(d: Date | number) {
      const tz = timeZone();
      if (!made.has(tz)) made.set(tz, new Intl.DateTimeFormat(locale, { ...options, timeZone: tz }));
      return made.get(tz)!.format(d);
    },
  };
}

const easternDateTimeFormatter = inZone("en-US", {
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
      title={`${eastern} (${timeZone()})`}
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

/** What is wrong with a collector, or null. Turned off is not wrong. */
export function collectorTrouble(c: Collector, nowMs: number): string | null {
  const status = (c.status || "").toLowerCase();
  if (nowMs - new Date(c.observedAt).getTime() > collectorStaleMs(c.id)) return `Not heard from since ${formatAge(c.observedAt, nowMs)}.`;
  return ["error", "degraded"].includes(status) ? c.detail || "It reports a problem." : null;
}

// Only when the watcher itself is silent; a single collector with a problem is on the Settings page.
export function WatcherSilence({ collectors, nowMs }: { collectors: Collector[]; nowMs: number }) {
  const silentSince = watcherSilentSince(collectors, nowMs);
  if (!silentSince) return null;
  return (
    <p role="alert" className="mb-6 rounded-xl bg-you px-4 py-3 text-you-ink">
      The watcher stopped reporting <RelativeTime date={silentSince} nowMs={nowMs} />. What you see about agents is from then. Run <code className="font-mono text-sm">mc doctor</code> on the agent box.
    </p>
  );
}
